/**
 * Loads a site's Google Font for its social card. Satori needs TTF/OTF/WOFF
 * (not WOFF2), which Google Fonts serves to clients it doesn't recognise.
 * Fonts are kept in memory; a family that can't be loaded is not retried for
 * a while, and the card falls back to its built-in fonts. Never throws.
 */

export type CardFont = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 600;
  style: 'normal';
};

type Entry = {
  at: number;
  ok: boolean | null;
  fonts: Promise<CardFont[] | null>;
};

const cache = new Map<string, Entry>();
const MAX_FAMILIES = 40;
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_FONT_BYTES = 1_500_000; // Latin families are well under; huge CJK files are skipped
const CSS_HOST = 'https://fonts.googleapis.com/css2';
const FILE_PREFIX = 'https://fonts.gstatic.com/';
const FAMILY_RE = /^[\p{L}\p{N}][\p{L}\p{N} ]{0,59}$/u;

type Opts = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
};

async function fetchFamily(
  family: string,
  { fetchImpl = fetch, timeoutMs = 2500 }: Opts,
): Promise<CardFont[] | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  const name = encodeURIComponent(family).replace(/%20/g, '+');
  // A plain user agent gets TTF. Families without a 600 weight answer 400: ask for the regular alone.
  let css: string | null = null;
  for (const query of [`${name}:wght@400;600`, name]) {
    const res = await fetchImpl(`${CSS_HOST}?family=${query}`, {
      signal,
      headers: { 'user-agent': 'node' },
    });
    if (res.ok) {
      css = await res.text();
      break;
    }
    if (res.status !== 400) return null;
  }
  if (!css) return null;

  const faces: Array<{ weight: 400 | 600; url: string }> = [];
  for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
    if (!/font-style:\s*normal/.test(block)) continue;
    const weight = Number(block.match(/font-weight:\s*(\d+)/)?.[1] ?? 400);
    const url = block.match(
      /url\((https:[^)]+)\)\s*format\('(?:truetype|opentype|woff)'\)/,
    )?.[1];
    if (!url?.startsWith(FILE_PREFIX)) continue;
    if (weight !== 400 && weight !== 600) continue;
    if (!faces.some((f) => f.weight === weight)) faces.push({ weight, url });
  }
  if (!faces.length) return null;

  const fonts = await Promise.all(
    faces.map(async ({ weight, url }) => {
      const res = await fetchImpl(url, { signal });
      if (!res.ok) return null;
      if (Number(res.headers.get('content-length')) > MAX_FONT_BYTES)
        return null;
      const data = await res.arrayBuffer();
      if (data.byteLength > MAX_FONT_BYTES || data.byteLength < 100)
        return null;
      return {
        name: family,
        data: withoutSubstitutions(data),
        weight,
        style: 'normal' as const,
      };
    }),
  );
  return fonts.every(Boolean) ? (fonts as CardFont[]) : null;
}

/**
 * Hides the font's GSUB table (ligatures, alternates) by renaming it in the
 * table directory. Satori's font parser throws on substitution lookups it
 * doesn't support, which many Google fonts use; a card needs none of them.
 */
export function withoutSubstitutions(data: ArrayBuffer): ArrayBuffer {
  const out = data.slice(0);
  const view = new DataView(out);
  if (out.byteLength < 12) return out;
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    if (at + 16 > out.byteLength) break;
    // 'GSUB' → 'GSUX'
    if (view.getUint32(at) === 0x47535542) view.setUint32(at, 0x47535558);
  }
  return out;
}

/** The family's regular and semibold (when it has one) as card fonts; null when it can't be loaded. */
export function loadGoogleFont(
  family: string,
  opts: Opts = {},
): Promise<CardFont[] | null> {
  if (!FAMILY_RE.test(family)) return Promise.resolve(null);
  const now = (opts.now ?? Date.now)();
  const key = family.toLowerCase();
  const hit = cache.get(key);
  if (hit && (hit.ok !== false || now - hit.at < RETRY_AFTER_MS))
    return hit.fonts;

  const entry: Entry = {
    at: now,
    ok: null,
    fonts: fetchFamily(family, opts)
      .catch(() => null)
      .then((fonts) => {
        entry.ok = fonts !== null;
        return fonts;
      }),
  };
  cache.delete(key);
  cache.set(key, entry);
  // Oldest first: a Map keeps insertion order.
  while (cache.size > MAX_FAMILIES)
    cache.delete(cache.keys().next().value as string);
  return entry.fonts;
}

const THEME_PREFIX = 'https://cdn.jsdelivr.net/gh/flowershow/themes';
const MAX_THEME_BYTES = 400_000;
const THEME_TTL_MS = 60 * 60_000;
const themes = new Map<
  string,
  { at: number; ok: boolean | null; css: Promise<string | null> }
>();

/** Whether a theme stylesheet is one the card will read. */
export const isOfficialThemeUrl = (url: string) => url.startsWith(THEME_PREFIX);

/** An official theme's stylesheet (Flowershow's own CDN path only), kept for an hour. Never throws. */
export function loadThemeCss(
  url: string | null,
  { fetchImpl = fetch, timeoutMs = 1500, now = Date.now }: Opts = {},
): Promise<string | null> {
  if (!url?.startsWith(THEME_PREFIX)) return Promise.resolve(null);
  const t = now();
  const hit = themes.get(url);
  if (hit && t - hit.at < (hit.ok === false ? RETRY_AFTER_MS : THEME_TTL_MS))
    return hit.css;
  const entry = {
    at: t,
    ok: null as boolean | null,
    css: (async () => {
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      if (!res.ok) return null;
      const text = await res.text();
      return text.length > MAX_THEME_BYTES ? null : text;
    })()
      .catch(() => null)
      .then((css) => {
        entry.ok = css !== null;
        return css;
      }),
  };
  themes.delete(url);
  themes.set(url, entry);
  while (themes.size > 50) themes.delete(themes.keys().next().value as string);
  return entry.css;
}

/** For tests. */
export function clearCardFontCache() {
  cache.clear();
  themes.clear();
}
