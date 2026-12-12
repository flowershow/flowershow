/**
 * Loads a site's Google Font for its social card. Satori needs TTF or OTF
 * (not WOFF2), which Google Fonts serves to clients it doesn't recognise.
 * Fonts are kept in memory. A family that can't be used at all (no such
 * family, too big, a format Satori can't read) is remembered as such; one
 * that failed to download is retried after a while. Never throws.
 */

export type CardFont = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 600;
  style: 'normal';
};

/**
 * Fonts to draw with; an empty list when the family can't be used (settled:
 * the card is complete with the built-in fonts); null when the download
 * failed (transient: the card should be retried soon).
 */
export type FontResult = CardFont[] | null;

type Entry = { at: number; failed: boolean; fonts: Promise<FontResult> };

const cache = new Map<string, Entry>();
const MAX_FAMILIES = 20;
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_FONT_BYTES = 1_500_000; // Latin families are well under; huge CJK files are skipped
const CSS_HOST = 'https://fonts.googleapis.com/css2';
const FILE_PREFIX = 'https://fonts.gstatic.com/';
const FAMILY_RE = /^[\p{L}\p{N}][\p{L}\p{N} ]{0,59}$/u;
const UNUSABLE: CardFont[] = [];

type Opts = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
};

/** Reads a body up to `maxBytes`; null when it is larger. */
async function readCapped(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length')) > maxBytes) return null;
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** TrueType or OpenType (CFF) outlines in an sfnt wrapper: what Satori reads and `withoutSubstitutions` patches. */
function isSfnt(data: ArrayBuffer): boolean {
  if (data.byteLength < 12) return false;
  const tag = new DataView(data).getUint32(0);
  return tag === 0x00010000 || tag === 0x4f54544f; // 'OTTO'
}

async function fetchFamily(
  family: string,
  { fetchImpl = fetch, timeoutMs = 2500 }: Opts,
): Promise<FontResult> {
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
    // 4xx: Google has no such family (settled). Anything else: try again later.
    if (res.status < 400 || res.status >= 500) return null;
    if (res.status !== 400) return UNUSABLE;
  }
  if (!css) return UNUSABLE;

  const faces: Array<{ weight: 400 | 600; url: string }> = [];
  for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
    if (!/font-style:\s*normal/.test(block)) continue;
    const weight = Number(block.match(/font-weight:\s*(\d+)/)?.[1] ?? 400);
    const url = block.match(
      /url\((https:[^)]+)\)\s*format\('(?:truetype|opentype)'\)/,
    )?.[1];
    if (!url?.startsWith(FILE_PREFIX)) continue;
    if (weight !== 400 && weight !== 600) continue;
    if (!faces.some((f) => f.weight === weight)) faces.push({ weight, url });
  }
  if (!faces.length) return UNUSABLE;

  const fonts: CardFont[] = [];
  for (const result of await Promise.all(
    faces.map(async ({ weight, url }) => {
      const res = await fetchImpl(url, { signal });
      if (!res.ok) return res.status >= 500 ? null : UNUSABLE;
      const bytes = await readCapped(res, MAX_FONT_BYTES);
      const data = bytes?.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer | undefined;
      if (!data || !isSfnt(data)) return UNUSABLE;
      return [
        {
          name: family,
          data: withoutSubstitutions(data),
          weight,
          style: 'normal' as const,
        },
      ];
    }),
  )) {
    if (result === null) return null;
    if (!result.length) return UNUSABLE;
    fonts.push(...result);
  }
  return fonts;
}

/**
 * Hides the font's GSUB table (ligatures, alternates) by renaming it in the
 * table directory. Satori's font parser throws on substitution lookups it
 * doesn't support, which many Google fonts use; a card needs none of them.
 */
export function withoutSubstitutions(data: ArrayBuffer): ArrayBuffer {
  const out = data.slice(0);
  if (!isSfnt(out)) return out;
  const view = new DataView(out);
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    if (at + 16 > out.byteLength) break;
    // 'GSUB' → 'GSUX'
    if (view.getUint32(at) === 0x47535542) view.setUint32(at, 0x47535558);
  }
  return out;
}

/**
 * The family's regular and semibold (when it has one) as card fonts. An empty
 * list: the family can't be used. Null: it couldn't be downloaded just now.
 * The family is asked for exactly as spelled (Google Fonts names are
 * case-sensitive), so one site's misspelling can't cost another its font.
 */
export function loadGoogleFont(
  family: string,
  opts: Opts = {},
): Promise<FontResult> {
  if (!FAMILY_RE.test(family)) return Promise.resolve(UNUSABLE);
  const now = (opts.now ?? Date.now)();
  const hit = cache.get(family);
  if (hit && (!hit.failed || now - hit.at < RETRY_AFTER_MS)) return hit.fonts;

  const entry: Entry = {
    at: now,
    failed: false,
    fonts: fetchFamily(family, opts)
      .catch(() => null)
      .then((fonts) => {
        entry.failed = fonts === null;
        return fonts;
      }),
  };
  remember(family, entry);
  return entry.fonts;
}

function remember(family: string, entry: Entry) {
  cache.delete(family);
  cache.set(family, entry);
  // Oldest first: a Map keeps insertion order.
  while (cache.size > MAX_FAMILIES)
    cache.delete(cache.keys().next().value as string);
}

/** Records that Satori couldn't draw with this family, so it isn't tried again. */
export function markFontUnusable(family: string, now = Date.now()) {
  remember(family, {
    at: now,
    failed: false,
    fonts: Promise.resolve(UNUSABLE),
  });
}

const THEME_HOST = 'cdn.jsdelivr.net';
const THEME_PATH = '/gh/flowershow/themes';
const MAX_THEME_BYTES = 400_000;
const THEME_TTL_MS = 60 * 60_000;
const themes = new Map<
  string,
  { at: number; failed: boolean; css: Promise<string | null> }
>();

/**
 * Whether a theme stylesheet is one the card will read: Flowershow's own
 * themes on jsDelivr. The path is checked after URL normalisation, so a
 * theme name with `..` in it can't point elsewhere on the CDN.
 */
export function isOfficialThemeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.host === THEME_HOST &&
      (u.pathname.startsWith(`${THEME_PATH}/`) ||
        u.pathname.startsWith(`${THEME_PATH}@`))
    );
  } catch {
    return false;
  }
}

/** An official theme's stylesheet, kept for an hour. Never throws. Empty when there is none to read; null when it couldn't be downloaded just now. */
export function loadThemeCss(
  url: string | null,
  { fetchImpl = fetch, timeoutMs = 1500, now = Date.now }: Opts = {},
): Promise<string | null> {
  if (!url || !isOfficialThemeUrl(url)) return Promise.resolve(null);
  const t = now();
  const hit = themes.get(url);
  if (hit && t - hit.at < (hit.failed ? RETRY_AFTER_MS : THEME_TTL_MS))
    return hit.css;
  const entry = {
    at: t,
    failed: false,
    css: (async () => {
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      // No such theme, or an oversized file, is settled: nothing to read.
      if (!res.ok) return res.status >= 500 ? null : '';
      const bytes = await readCapped(res, MAX_THEME_BYTES);
      return bytes ? new TextDecoder().decode(bytes) : '';
    })()
      .catch(() => null)
      .then((css) => {
        entry.failed = css === null;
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
