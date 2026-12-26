import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { ImageResponse } from 'next/og';
// Spike: the real module is native; this one throws and cards go without a picture.
import sharpStub from '@/spike/sharp-stub';
import {
  DEFAULT_PALETTE,
  PAPER,
  SocialCard,
  sitePalette,
} from '@/components/og/social-card';
import {
  isOfficialThemeUrl,
  loadGoogleFont,
  markFontUnusable,
  loadThemeCss,
} from '@/lib/social-card-fonts';
import { mergeCardStyle, parseCardStyle } from '@/lib/social-card-style';
import type { RenderedCard } from '@/lib/social-card-response';
import type { CardImage, CardInputs } from '@/lib/social-preview';

const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/svg+xml']);

let assets: Promise<{
  fonts: NonNullable<ConstructorParameters<typeof ImageResponse>[1]>['fonts'];
  markSrc: string;
}> | null = null;

// Spike: Workers have no project files on disk; read them from static assets.
const asset = async (name: string) => {
  const { env } = getCloudflareContext() as unknown as { env: { ASSETS: Fetcher } };
  const res = await env.ASSETS.fetch(`https://assets/_og/${name}`);
  return Buffer.from(await res.arrayBuffer());
};

function loadAssets() {
  assets ??= (async () => {
    const [serif, inter400, inter600, mark] = await Promise.all([
      asset('SourceSerif4-SemiBold.woff'),
      asset('Inter-Regular.woff'),
      asset('Inter-SemiBold.woff'),
      asset('flowershow-mark.png'),
    ]);
    return {
      fonts: [
        {
          name: 'Source Serif 4',
          data: serif,
          weight: 600 as const,
          style: 'normal' as const,
        },
        {
          name: 'Inter',
          data: inter400,
          weight: 400 as const,
          style: 'normal' as const,
        },
        {
          name: 'Inter',
          data: inter600,
          weight: 600 as const,
          style: 'normal' as const,
        },
      ],
      markSrc: `data:image/png;base64,${mark.toString('base64')}`,
    };
  })();
  // Don't cache a failed load forever.
  assets.catch(() => {
    assets = null;
  });
  return assets;
}

const sharp = sharpStub as unknown as typeof import('sharp').default;

type Resolver = (host: string) => Promise<string[]>;

const defaultResolve: Resolver = async (host) =>
  (await lookup(host, { all: true })).map((r) => r.address);

function isPrivateV4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true; // unparseable → treat as unsafe
  const [a, b] = p as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind !== 6) return true;
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  // IPv4-mapped, dotted (::ffff:1.2.3.4) or hex (::ffff:7f00:1)
  const dotted = v.match(/^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateV4(dotted[1]!);
  const hex = v.match(/^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const first = parseInt(v.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/** SSRF guard: https (http outside production), no internal hostnames, no private IPs (also after DNS). */
export async function isFetchableImageUrl(
  url: string,
  { resolve = defaultResolve }: { resolve?: Resolver } = {},
): Promise<boolean> {
  try {
    const u = new URL(url);
    if (
      u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && process.env.NODE_ENV !== 'production')
    )
      return false;
    const host = u.hostname
      .replace(/^\[|\]$/g, '')
      .toLowerCase()
      .replace(/\.$/, '');
    if (!host) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    )
      return false;
    if (isIP(host)) return !isPrivateIp(host);
    const addrs = await resolve(host);
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a));
  } catch {
    return false;
  }
}

const MAX_REDIRECTS = 3;

async function readCapped(
  res: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > maxBytes) return null;
  if (!res.body) return null;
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
  return Buffer.concat(chunks);
}

type FetchOpts = {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  resolve?: Resolver;
};

/** SSRF-guarded fetch of an external image of an allowed type. Never throws. */
async function fetchImage(
  url: string,
  allowed: Set<string>,
  {
    timeoutMs = 1500,
    maxBytes = 2_000_000,
    fetchImpl = fetch,
    resolve,
  }: FetchOpts,
): Promise<{ type: string; buf: Buffer } | null> {
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!(await isFetchableImageUrl(current, { resolve }))) return null;
      const res = await fetchImpl(current, { signal, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) return null;
      const type = (res.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim();
      if (!allowed.has(type)) return null;
      const buf = await readCapped(res, maxBytes);
      return buf ? { type, buf } : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Fetches a logo for the card. Never throws; anything unusable → null (monogram). */
export async function loadImageDataUri(
  url: string | null,
  opts: FetchOpts = {},
): Promise<string | null> {
  if (!url || !/^https?:\/\//.test(url)) return null; // emoji, unresolved relative path
  const img = await fetchImage(url, ALLOWED, opts);
  return img ? `data:${img.type};base64,${img.buf.toString('base64')}` : null;
}

/** The picture column of card A, in px. */
export const PICTURE_WIDTH = 520;
const PICTURE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/gif',
]);
const PICTURE_MAX_BYTES = 8_000_000;

export type ReadSiteFile = (
  path: string,
  maxBytes: number,
) => Promise<Buffer | null>;

/**
 * The card picture, cropped to fill the column and re-encoded as JPEG (Satori
 * reads neither WebP nor AVIF). Site files come from storage; external images
 * through the SSRF guard. Never throws: anything unusable → null (text card).
 */
export async function loadPictureDataUri(
  img: CardImage,
  {
    readSiteFile,
    background = PAPER,
    ...opts
  }: FetchOpts & { readSiteFile: ReadSiteFile; background?: string },
): Promise<string | null> {
  try {
    const buf = img.sitePath
      ? await readSiteFile(img.sitePath, PICTURE_MAX_BYTES)
      : (
          await fetchImage(img.src, PICTURE_TYPES, {
            timeoutMs: 2500,
            maxBytes: PICTURE_MAX_BYTES,
            ...opts,
          })
        )?.buf;
    if (!buf) return null;
    const base = sharp(buf, { limitInputPixels: 50_000_000 })
      .rotate()
      .flatten({ background });
    let sized = base.resize(PICTURE_WIDTH, 630, { fit: 'cover' });
    if (img.focus) {
      // Scale to cover the column, then keep the part around the focal point.
      const meta = await sharp(buf, {
        limitInputPixels: 50_000_000,
      }).metadata();
      const turned = (meta.orientation ?? 1) >= 5; // EXIF: rotated a quarter turn
      const w = (turned ? meta.height : meta.width) ?? 0;
      const h = (turned ? meta.width : meta.height) ?? 0;
      if (w > 0 && h > 0) {
        const scale = Math.max(PICTURE_WIDTH / w, 630 / h);
        const rw = Math.max(PICTURE_WIDTH, Math.round(w * scale));
        const rh = Math.max(630, Math.round(h * scale));
        const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
        sized = base.resize(rw, rh, { fit: 'fill' }).extract({
          left: Math.round((rw - PICTURE_WIDTH) * clamp01(img.focus[0])),
          top: Math.round((rh - 630) * clamp01(img.focus[1])),
          width: PICTURE_WIDTH,
          height: 630,
        });
      }
    }
    const jpeg = await sized.jpeg({ quality: 88 }).toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Renders the card fully (so render errors surface here, not mid-stream), as
 * JPEG. `complete` is false when a picture, a fetchable logo, the theme's
 * stylesheet or the site's font failed to load, so the response isn't cached
 * for long. None of those can fail the card: it falls back to the default look.
 */
export async function renderSocialCard(
  inputs: CardInputs,
  domain: string,
  {
    readSiteFile,
    fetchImpl,
  }: { readSiteFile: ReadSiteFile; fetchImpl?: typeof fetch },
): Promise<RenderedCard> {
  const net = fetchImpl ? { fetchImpl } : {};
  // The site's stylesheet over its theme's: fonts and colours for the card.
  const themeCss = await loadThemeCss(inputs.themeUrl, net);
  const style = mergeCardStyle(
    parseCardStyle(themeCss),
    inputs.style,
    inputs.mode,
  );
  const palette = style.colours
    ? sitePalette({ ...style.colours, dark: style.mode === 'dark' })
    : DEFAULT_PALETTE;
  const families = [
    ...new Set([style.headingFont, style.bodyFont].filter(Boolean)),
  ] as string[];

  const [{ fonts, markSrc }, logoSrc, pictureSrc, ...siteFonts] =
    await Promise.all([
      loadAssets(),
      loadImageDataUri(inputs.logo),
      inputs.image
        ? loadPictureDataUri(inputs.image, {
            readSiteFile,
            background: palette.paper,
          })
        : Promise.resolve(null),
      ...families.map((f) => loadGoogleFont(f, net)),
    ]);
  // An empty result is settled (the family can't be used); null is a failed download.
  const loaded = new Set(families.filter((_, i) => siteFonts[i]?.length));
  const fontPending = siteFonts.some((f) => f === null);
  const fontName = (f: string | undefined) =>
    f && loaded.has(f) ? f : undefined;
  const draw = async (withSiteFonts: boolean) => {
    const res = new ImageResponse(
      <SocialCard
        siteName={inputs.siteName}
        logoSrc={logoSrc}
        title={inputs.page?.title ?? inputs.siteName}
        description={inputs.page?.description ?? null}
        section={inputs.page?.section ?? null}
        domain={domain}
        showMark={inputs.showMark}
        markSrc={markSrc}
        pictureSrc={pictureSrc}
        palette={palette}
        headingFont={withSiteFonts ? fontName(style.headingFont) : undefined}
        bodyFont={withSiteFonts ? fontName(style.bodyFont) : undefined}
      />,
      {
        width: 1200,
        height: 630,
        // Site fonts first; the built-in ones still cover glyphs they lack.
        fonts: [
          ...(withSiteFonts ? siteFonts.flatMap((f) => f ?? []) : []),
          ...(fonts ?? []),
        ],
        emoji: 'twemoji',
      },
    );
    return Buffer.from(await res.arrayBuffer());
  };
  let png: Buffer;
  try {
    png = await draw(true);
  } catch (err) {
    // A font Satori can't read must not cost the page its card.
    if (!loaded.size) throw err;
    console.warn('[og] site font failed to render; using the default', err);
    // Settled: don't fetch or try these again, and cache the card as usual.
    for (const family of loaded) markFontUnusable(family);
    png = await draw(false);
  }
  // Spike: no sharp on Workers, so the card stays a PNG.
  const jpeg = png;
  const logoMissing = !logoSrc && /^https?:\/\//.test(inputs.logo ?? '');
  const styleMissing =
    (!!inputs.themeUrl &&
      themeCss === null &&
      isOfficialThemeUrl(inputs.themeUrl)) ||
    fontPending;
  return {
    body: jpeg.buffer.slice(
      jpeg.byteOffset,
      jpeg.byteOffset + jpeg.byteLength,
    ) as ArrayBuffer,
    complete: !(inputs.image && !pictureSrc) && !logoMissing && !styleMissing,
  };
}
