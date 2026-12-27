/* Satori (next/og) layout: inline styles only, every multi-child div is flex. */

import { mix } from '@/lib/social-card-style';

export const ACCENT = '#EA580C';
export const PAPER = '#FAF8F3';

/** The card's colours. */
export interface CardPalette {
  paper: string;
  ink: string; // title
  body: string; // description
  wordmark: string;
  faint: string; // domain
  rule: string;
  accent: string; // section label
}

export const DEFAULT_PALETTE: CardPalette = {
  paper: PAPER,
  ink: '#16130F',
  body: '#5C564C',
  wordmark: '#2B2721',
  faint: '#8A8478',
  rule: '#CFC9BD',
  accent: ACCENT,
};

/** A palette from a site's own background and text colours (`#rrggbb`), light or dark. */
export function sitePalette(c: {
  background: string;
  foreground: string;
  accent?: string;
  dark?: boolean;
}): CardPalette {
  // Titles are a step stronger than body text, as on the site.
  const ink = mix(c.foreground, c.dark ? '#ffffff' : '#000000', 0.4);
  return {
    paper: c.background,
    ink,
    body: mix(c.foreground, c.background, 0.15),
    wordmark: mix(ink, c.background, 0.1),
    faint: mix(c.foreground, c.background, 0.4),
    rule: mix(c.foreground, c.background, 0.8),
    accent: c.accent ?? mix(c.foreground, c.background, 0.4),
  };
}

export const DEFAULT_HEADING_FONT = 'Source Serif 4';
export const DEFAULT_BODY_FONT = 'Inter';

const W = 1200;
const H = 630;
const PICTURE_WIDTH = 520;

export interface SocialCardProps {
  siteName: string;
  logoSrc: string | null; // data URI, or null → monogram
  title: string;
  section: string | null; // label above the title
  domain: string;
  showMark: boolean;
  markSrc: string; // data URI
  pictureSrc: string | null; // data URI (cropped to the column) → card A; null → card C
  description?: string | null; // under the title, quieter
  palette?: CardPalette;
  headingFont?: string; // a loaded font's name
  bodyFont?: string;
}

const palette = (p: SocialCardProps) => p.palette ?? DEFAULT_PALETTE;

export function clampText(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max
    ? s
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

// CJK, fullwidth forms and emoji take about twice the width of a Latin letter.
const WIDE_RE =
  /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;
const units = (c: string) => (WIDE_RE.test(c) ? 2 : 1);

/** Title length in Latin-letter widths. */
export function titleUnits(title: string): number {
  return Array.from(title).reduce((n, c) => n + units(c), 0);
}

/** Clamps a title to `max` Latin-letter widths, so wide scripts can't overflow the card. */
export function clampTitle(title: string, max = 84): string {
  if (titleUnits(title) <= max) return title;
  let n = 1; // the ellipsis
  let out = '';
  for (const c of Array.from(title)) {
    if (n + units(c) > max) break;
    n += units(c);
    out += c;
  }
  return `${out.trimEnd()}…`;
}

/** Steps down so a title fits its column; one step smaller again to leave room for a description. */
export function titleFontSize(
  title: string,
  withDescription = false,
): 72 | 60 | 50 | 44 {
  const n = titleUnits(title);
  if (withDescription) return n > 55 ? 44 : n > 28 ? 50 : 60;
  return n > 55 ? 50 : n > 28 ? 60 : 72;
}

/** Lines of description that fit under a title of this length. */
export function descriptionLines(title: string): 2 | 3 {
  return titleUnits(title) > 55 ? 2 : 3;
}

/**
 * Logo + site name: the one place the site is named, at the foot of both
 * cards. The name is left out when the title already is the site name (home
 * pages), unless there's no logo to show instead.
 */
function Wordmark(p: SocialCardProps) {
  const showName = !p.logoSrc || p.title !== p.siteName;
  if (p.logoSrc && !showName) {
    return (
      <img
        src={p.logoSrc}
        width={64}
        height={64}
        style={{ borderRadius: 10, objectFit: 'contain' }}
      />
    );
  }
  if (!p.logoSrc && p.title === p.siteName) return null;
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        fontSize: 26,
        fontWeight: 600,
        color: palette(p).wordmark,
      }}
    >
      {p.logoSrc ? (
        <img
          src={p.logoSrc}
          width={44}
          height={44}
          style={{ borderRadius: 8, objectFit: 'contain' }}
        />
      ) : null}
      <div style={{ display: 'flex' }}>{clampText(p.siteName, 32)}</div>
    </div>
  );
}

function Domain(p: SocialCardProps) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        fontSize: 22,
        color: palette(p).faint,
      }}
    >
      <div style={{ display: 'flex' }}>{clampText(p.domain, 40)}</div>
      {p.showMark ? <img src={p.markSrc} width={24} height={24} /> : null}
    </div>
  );
}

function Label({ section, color }: { section: string | null; color: string }) {
  return section ? (
    <div
      style={{
        display: 'flex',
        fontSize: 26,
        fontWeight: 600,
        letterSpacing: '0.12em',
        textTransform: 'uppercase',
        color,
        marginBottom: 18,
      }}
    >
      {section}
    </div>
  ) : null;
}

function Title({
  p,
  title,
  centred,
}: {
  p: SocialCardProps;
  title: string;
  centred?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        fontFamily: p.headingFont ?? DEFAULT_HEADING_FONT,
        fontWeight: 600,
        fontSize: titleFontSize(title, !!p.description) + (centred ? 8 : 0),
        lineHeight: 1.08,
        color: palette(p).ink,
        ...(centred
          ? { maxWidth: 820, justifyContent: 'center', textAlign: 'center' }
          : {}),
      }}
    >
      {title}
    </div>
  );
}

function Description({
  p,
  title,
  centred,
}: {
  p: SocialCardProps;
  title: string;
  centred?: boolean;
}) {
  if (!p.description) return null;
  return (
    <div
      style={{
        display: 'block',
        lineClamp: descriptionLines(title),
        marginTop: centred ? 22 : 20,
        fontSize: centred ? 30 : 27,
        lineHeight: 1.36,
        color: palette(p).body,
        ...(centred ? { maxWidth: 820, textAlign: 'center' } : {}),
      }}
    >
      {clampText(p.description, 220)}
    </div>
  );
}

/** Card A: the picture fills a column on the left; label, title and wordmark on paper. */
function PictureCard(p: SocialCardProps & { pictureSrc: string }) {
  const title = clampTitle(p.title);
  return (
    <div
      style={{
        display: 'flex',
        width: W,
        height: H,
        background: palette(p).paper,
        fontFamily: p.bodyFont ?? DEFAULT_BODY_FONT,
      }}
    >
      <img src={p.pictureSrc} width={PICTURE_WIDTH} height={H} />
      <div
        style={{
          display: 'flex',
          width: 2,
          height: H,
          background: palette(p).rule,
        }}
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          flex: 1,
          padding: '56px 60px 44px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            marginTop: 40,
            overflow: 'hidden',
            maxHeight: 410,
          }}
        >
          <Label section={p.section} color={palette(p).accent} />
          <Title p={p} title={title} />
          <Description p={p} title={title} />
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderTop: `2px solid ${palette(p).rule}`,
            paddingTop: 22,
          }}
        >
          <Wordmark {...p} />
          <Domain {...p} />
        </div>
      </div>
    </div>
  );
}

/** Card C: no picture; label, title and wordmark centred in a ruled frame (survives a square crop). */
function TextCard(p: SocialCardProps) {
  const title = clampTitle(p.title);
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        width: W,
        height: H,
        background: palette(p).paper,
        fontFamily: p.bodyFont ?? DEFAULT_BODY_FONT,
      }}
    >
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          top: 32,
          left: 32,
          right: 32,
          bottom: 32,
          border: `2px solid ${palette(p).rule}`,
        }}
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          overflow: 'hidden',
          maxHeight: 380,
        }}
      >
        <Label section={p.section} color={palette(p).accent} />
        <Title p={p} title={title} centred />
        <Description p={p} title={title} centred />
      </div>
      <div style={{ display: 'flex', marginTop: 40 }}>
        <Wordmark {...p} />
      </div>
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          bottom: 52,
          left: 0,
          right: 0,
          justifyContent: 'center',
        }}
      >
        <Domain {...p} />
      </div>
    </div>
  );
}

export function SocialCard(p: SocialCardProps) {
  return p.pictureSrc ? (
    <PictureCard {...p} pictureSrc={p.pictureSrc} />
  ) : (
    <TextCard {...p} />
  );
}
