import { describe, expect, it } from 'vitest';
import {
  contrast,
  mergeCardStyle,
  mix,
  parseCardStyle,
  parseImagePosition,
} from './social-card-style';

const SITE_CSS = `@import url("https://fonts.googleapis.com/css2?family=Piazzolla:ital,opsz,wght@0,8..30,300..800;1,8..30,300..800&display=swap");
/* --font-heading: "Commented Out"; */
:root {
  --color-l-background: #FFF;
  --color-l-foreground: #101418;
  --color-l-accent: #b5532a;
  --color-d-background: #0c0a09;
  --font-heading: "Piazzolla", Georgia, serif;
  --font-body: 'Piazzolla', Georgia, serif;
}`;

describe('parseCardStyle', () => {
  it('reads the font variables, Google Fonts families and colours', () => {
    expect(parseCardStyle(SITE_CSS)).toEqual({
      headingFont: 'Piazzolla',
      bodyFont: 'Piazzolla',
      googleFamilies: ['Piazzolla'],
      light: {
        background: '#ffffff',
        foreground: '#101418',
        accent: '#b5532a',
      },
      dark: { background: '#0c0a09' },
    });
  });

  it('reads several families from one import, v1 and v2 urls, and plus signs', () => {
    expect(
      parseCardStyle(
        `@import url('https://fonts.googleapis.com/css2?family=Nata+Sans:wght@100..900&family=Fraunces&display=swap');
         @import url(https://fonts.googleapis.com/css?family=Open+Sans:400,700|Lora);`,
      )?.googleFamilies,
    ).toEqual(['Nata Sans', 'Fraunces', 'Open Sans', 'Lora']);
  });

  it('takes the plain colour variables as the light ones', () => {
    expect(
      parseCardStyle(
        ':root{--color-background:#f9f2e2;--color-foreground: #333}',
      ),
    ).toEqual({ light: { background: '#f9f2e2', foreground: '#333333' } });
  });

  it('takes the last usable declaration, as CSS does', () => {
    expect(
      parseCardStyle(
        `.dark{--color-background:#000000}
         :root{--color-d-background: var(--color-l-foreground); --color-d-background:#0f172a;
               --color-background:#ffffff; --font-heading: Lora; --font-heading: var(--x)}
         :root{--color-background:#fdf6ec; --font-heading: 'Fraunces', serif}`,
      ),
    ).toEqual({
      headingFont: 'Fraunces',
      light: { background: '#fdf6ec' },
      dark: { background: '#0f172a' },
    });
  });

  it.each([
    ['nothing', ''],
    ['null', null],
    ['unrelated css', 'a { color: red }'],
    ['a variable reference', ':root{--font-heading: var(--next-font-heading)}'],
    ['a colour function', ':root{--color-l-background: oklch(0.9 0 0)}'],
    ['a family with markup', ':root{--font-heading: "<script>"}'],
    ['a similarly named variable', ':root{--my-font-heading: Lora}'],
  ])('gives null for %s', (_n, css) => {
    expect(parseCardStyle(css)).toBeNull();
  });

  it('survives a huge or malformed stylesheet', () => {
    expect(() => parseCardStyle('/*'.repeat(400_000))).not.toThrow();
    // Unclosed comments, a long run of spaces: must stay fast.
    const started = Date.now();
    parseCardStyle('/*a'.repeat(200_000));
    parseCardStyle(`--font-heading${' '.repeat(400_000)}x`);
    parseCardStyle(`${'--font-heading:'.repeat(30_000)}`);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(
      parseCardStyle('/* a */:root{--font-body:Lora}/* unclosed')?.bodyFont,
    ).toBe('Lora');
    expect(() =>
      parseCardStyle('fonts.googleapis.com/css2?family=%E0%A4%A&family=Lora'),
    ).not.toThrow();
  });
});

describe('mergeCardStyle', () => {
  const custom = parseCardStyle(SITE_CSS);

  it("uses the site's font when it is loaded from Google Fonts, and its colours", () => {
    expect(mergeCardStyle(null, custom)).toEqual({
      headingFont: 'Piazzolla',
      bodyFont: 'Piazzolla',
      colours: {
        background: '#ffffff',
        foreground: '#101418',
        accent: '#b5532a',
      },
      mode: 'light',
    });
  });

  it('is empty (the default card) when nothing is set', () => {
    expect(mergeCardStyle(null, null)).toEqual({});
  });

  it('skips a font no stylesheet loads from Google Fonts, rather than use the theme font the site replaced', () => {
    const theme = parseCardStyle(
      `@import url('https://fonts.googleapis.com/css2?family=Fraunces');:root{--font-heading:'Fraunces'}`,
    );
    expect(mergeCardStyle(theme, null).headingFont).toBe('Fraunces');
    expect(
      mergeCardStyle(theme, { headingFont: 'Helvetica Neue' }).headingFont,
    ).toBeUndefined();
    // The theme's import counts for a font the site's stylesheet names.
    expect(mergeCardStyle(theme, { bodyFont: 'fraunces' }).bodyFont).toBe(
      'Fraunces',
    );
  });

  it('lays the site colours over the theme, filling a missing one from the default theme', () => {
    const theme = { light: { background: '#f9f2e2', accent: '#7c2d12' } };
    expect(mergeCardStyle(theme, null).colours).toEqual({
      background: '#f9f2e2',
      foreground: '#525252',
      accent: '#7c2d12',
    });
    expect(
      mergeCardStyle(theme, {
        light: { background: '#000000', foreground: '#eeeeee' },
      }),
    ).toMatchObject({
      colours: { background: '#000000', foreground: '#eeeeee' },
      mode: 'dark',
    });
  });

  it('uses the dark colours for a site whose default mode is dark', () => {
    const src = {
      light: { background: '#ffffff', foreground: '#111111' },
      dark: { background: '#0f172a', foreground: '#cbd5e1' },
    };
    expect(mergeCardStyle(null, src, 'dark')).toMatchObject({
      colours: { background: '#0f172a' },
      mode: 'dark',
    });
    // No dark colours set: the default card, not the light ones.
    expect(
      mergeCardStyle(null, { light: src.light }, 'dark').colours,
    ).toBeUndefined();
  });

  it('drops colours that would be unreadable together', () => {
    expect(
      mergeCardStyle(null, {
        light: { background: '#777777', foreground: '#808080' },
      }).colours,
    ).toBeUndefined();
    // A faint accent is left out; the pair stays.
    expect(
      mergeCardStyle(null, {
        light: {
          background: '#ffffff',
          foreground: '#111111',
          accent: '#fefefe',
        },
      }).colours,
    ).toEqual({ background: '#ffffff', foreground: '#111111' });
  });
});

describe('colour maths', () => {
  it('mixes and measures contrast', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#102030', '#ffffff', 0)).toBe('#102030');
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#ffffff', '#ffffff')).toBe(1);
  });
});

describe('parseImagePosition', () => {
  it.each([
    ['left bottom', [0, 1]],
    ['bottom left', [0, 1]],
    ['right top', [1, 0]],
    ['top', [0.5, 0]],
    ['left', [0, 0.5]],
    ['center right', [1, 0.5]],
    ['centre top', [0.5, 0]],
    ['30% 70%', [0.3, 0.7]],
    ['25%', [0.25, 0.5]],
    ['left 20%', [0, 0.2]],
    ['  RIGHT   Bottom ', [1, 1]],
    ['150% 0%', [1, 0]],
  ])('%s → %j', (raw, expected) => {
    expect(parseImagePosition(raw)).toEqual(expected);
  });

  it.each([
    'center',
    'center center',
    '50% 50%',
    '',
    'left right',
    'top bottom',
    'left top bottom',
    '10px 20px',
    'nonsense',
    'constructor',
    '__proto__ toString',
    'valueOf',
  ])('%s → null (the centre)', (raw) => {
    expect(parseImagePosition(raw)).toBeNull();
  });

  it('ignores non-strings', () => {
    for (const raw of [null, undefined, 3, ['left'], { x: 0 }])
      expect(parseImagePosition(raw)).toBeNull();
  });
});
