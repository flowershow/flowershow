/**
 * The look a site gives its social card: its own fonts and colours, read from
 * the CSS the site already publishes (its `custom.css`, and the official theme
 * it uses). Pure parsing and colour maths: no I/O here.
 */

export type CardMode = 'light' | 'dark';

export interface CardColours {
  background?: string;
  foreground?: string;
  accent?: string;
}

/** What one stylesheet says about fonts and colours. Small and JSON-safe: it is cached and hashed into the card URL. */
export interface CardStyleSource {
  /** First family of `--font-heading` / `--font-body`, whatever its origin. */
  headingFont?: string;
  bodyFont?: string;
  /** Families the stylesheet loads from Google Fonts. */
  googleFamilies?: string[];
  light?: CardColours;
  dark?: CardColours;
}

/** The style a card is drawn with. Every field is optional: unset → the default card. */
export interface CardStyle {
  /** Google Fonts family for the title. */
  headingFont?: string;
  /** Google Fonts family for everything else. */
  bodyFont?: string;
  colours?: { background: string; foreground: string; accent?: string };
  mode?: CardMode;
}

const MAX_CSS_CHARS = 500_000;
const FAMILY_RE = /^[\p{L}\p{N}][\p{L}\p{N} ]{0,59}$/u;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const cleanFamily = (raw: string): string | undefined => {
  const name = raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return FAMILY_RE.test(name) ? name : undefined;
};

function googleFamilies(css: string): string[] {
  const out = new Set<string>();
  for (const m of css.matchAll(
    /fonts\.googleapis\.com\/css2?\?([^"')\s]+)/gi,
  )) {
    for (const part of m[1]!.split(/&(?:amp;)?/)) {
      if (!part.startsWith('family=')) continue;
      let value: string;
      try {
        value = decodeURIComponent(part.slice(7).replace(/\+/g, ' '));
      } catch {
        continue;
      }
      // css (v1) joins families with `|`; both forms put axes after `:`.
      for (const fam of value.split('|')) {
        const name = cleanFamily(fam.split(':')[0]!);
        if (name) out.add(name);
      }
    }
  }
  return [...out].slice(0, 20);
}

/** Every value the stylesheet gives a variable, in order. */
function values(css: string, name: string): string[] {
  const re = new RegExp(`(?:^|[{;\\s])${name}\\s*:\\s*([^;}]+)`, 'g');
  return Array.from(css.matchAll(re), (m) =>
    m[1]!.replace(/!important/i, '').trim(),
  );
}

/** As in CSS, the last declaration wins; ones the card can't use (`var()`, `oklch()`) are passed over. */
function lastUsable<T>(
  css: string,
  name: string,
  read: (value: string) => T | undefined,
): T | undefined {
  const all = values(css, name);
  for (let i = all.length - 1; i >= 0; i--) {
    const v = read(all[i]!);
    if (v !== undefined) return v;
  }
  return undefined;
}

const fontVariable = (css: string, name: string) =>
  lastUsable(css, name, (value) =>
    /^var\(/i.test(value) ? undefined : cleanFamily(value.split(',')[0]!),
  );

const hexVariable = (css: string, name: string) =>
  lastUsable(css, name, (value) => {
    if (!HEX_RE.test(value)) return undefined;
    const hex = value.slice(1).toLowerCase();
    return `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}`;
  });

function colours(css: string, prefix: 'l' | 'd'): CardColours | undefined {
  // A stylesheet may set the mode's variables or, for light, the plain ones.
  const pick = (key: string) =>
    hexVariable(css, `--color-${prefix}-${key}`) ??
    (prefix === 'l' ? hexVariable(css, `--color-${key}`) : undefined);
  const c: CardColours = {
    background: pick('background'),
    foreground: pick('foreground'),
    accent: pick('accent'),
  };
  for (const k of Object.keys(c) as Array<keyof CardColours>)
    if (!c[k]) delete c[k];
  return Object.keys(c).length ? c : undefined;
}

/** Linear-time on any input (a regex here would backtrack on unclosed comments). */
function stripComments(css: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const open = css.indexOf('/*', i);
    if (open < 0) return out + css.slice(i);
    out += `${css.slice(i, open)} `;
    const close = css.indexOf('*/', open + 2);
    if (close < 0) return out;
    i = close + 2;
  }
}

/** Reads fonts and colours from a stylesheet. Never throws; null when it says nothing useful. */
export function parseCardStyle(
  css: string | null | undefined,
): CardStyleSource | null {
  if (!css) return null;
  const text = stripComments(css.slice(0, MAX_CSS_CHARS));
  const src: CardStyleSource = {
    headingFont: fontVariable(text, '--font-heading'),
    bodyFont: fontVariable(text, '--font-body'),
    light: colours(text, 'l'),
    dark: colours(text, 'd'),
  };
  const families = googleFamilies(text);
  if (families.length) src.googleFamilies = families;
  for (const k of Object.keys(src) as Array<keyof CardStyleSource>)
    if (src[k] === undefined) delete src[k];
  return Object.keys(src).length ? src : null;
}

const sameFamily = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

// Flowershow's default theme, for a stylesheet that sets only one of the pair.
const DEFAULTS: Record<CardMode, { background: string; foreground: string }> = {
  light: { background: '#ffffff', foreground: '#525252' },
  dark: { background: '#0c0a09', foreground: '#d6d3d1' },
};

/**
 * The site's stylesheet over its theme's. A font counts only when one of the
 * two loads it from Google Fonts (the one source the card can fetch); colours
 * only when they are readable together.
 */
export function mergeCardStyle(
  theme: CardStyleSource | null,
  custom: CardStyleSource | null,
  mode: CardMode = 'light',
): CardStyle {
  const loaded = [
    ...(theme?.googleFamilies ?? []),
    ...(custom?.googleFamilies ?? []),
  ];
  const google = (family: string | undefined) =>
    family && loaded.find((f) => sameFamily(f, family));
  const style: CardStyle = {};
  const heading = google(custom?.headingFont ?? theme?.headingFont);
  const body = google(custom?.bodyFont ?? theme?.bodyFont);
  if (heading) style.headingFont = heading;
  if (body) style.bodyFont = body;

  const key = mode === 'dark' ? 'dark' : 'light';
  const c = { ...theme?.[key], ...custom?.[key] };
  if (c.background || c.foreground) {
    const background = c.background ?? DEFAULTS[key].background;
    const foreground = c.foreground ?? DEFAULTS[key].foreground;
    if (contrast(background, foreground) >= 3) {
      style.colours = { background, foreground };
      if (c.accent && contrast(background, c.accent) >= 2)
        style.colours.accent = c.accent;
      style.mode = luminance(background) < 0.4 ? 'dark' : 'light';
    }
  }
  return style;
}

const rgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** Mixes `a` towards `b`: 0 → a, 1 → b. Both `#rrggbb`. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i]! - v) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** A focal point for cropping, as fractions of the spare width and height. */
export type Focus = [x: number, y: number];

const X = new Map([
  ['left', 0],
  ['right', 1],
]);
const Y = new Map([
  ['top', 0],
  ['bottom', 1],
]);
const isCentre = (t: string) => t === 'center' || t === 'centre';
const percent = (t: string): number | undefined => {
  const m = t.match(/^(\d{1,3}(?:\.\d+)?)%$/);
  return m ? Math.min(100, Number(m[1])) / 100 : undefined;
};

/**
 * `imagePosition`, read like CSS `object-position`: keywords ("left bottom",
 * "top") or percentages ("30% 70%", across then down). Null for the centre
 * (the default) and for anything unreadable.
 */
export function parseImagePosition(raw: unknown): Focus | null {
  if (typeof raw !== 'string') return null;
  let parts = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 1)
    parts = Y.has(parts[0]!) ? ['center', parts[0]!] : [parts[0]!, 'center'];
  if (parts.length !== 2) return null;
  // Keywords may come in either order ("bottom left").
  if (Y.has(parts[0]!) || X.has(parts[1]!)) parts.reverse();
  const [a, b] = parts as [string, string];
  const x = X.get(a) ?? (isCentre(a) ? 0.5 : percent(a));
  const y = Y.get(b) ?? (isCentre(b) ? 0.5 : percent(b));
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  return x === 0.5 && y === 0.5 ? null : [x, y];
}
