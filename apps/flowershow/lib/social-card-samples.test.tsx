// @vitest-environment node
// Sample cards for visual review. Skipped unless SOCIAL_SAMPLE_DIR is set:
//   SOCIAL_SAMPLE_DIR=/tmp/cards SOCIAL_SAMPLE_PHOTO=/tmp/photo.jpg pnpm vitest run --project=unit lib/social-card-samples.test.tsx
// Uses the network (Google Fonts) for the site-font samples.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { renderSocialCard } from './social-card-render';
import { parseCardStyle, parseImagePosition } from './social-card-style';
import type { CardInputs } from './social-preview';

const dir = process.env.SOCIAL_SAMPLE_DIR;
const photoPath = process.env.SOCIAL_SAMPLE_PHOTO;

const DESCRIPTION =
  'Seven working principles for giving that does more good: start from evidence, fund what is neglected, and stay honest about what you do not know.';
const SITE_CSS = `@import url("https://fonts.googleapis.com/css2?family=Piazzolla:ital,opsz,wght@0,8..30,300..800&display=swap");
:root { --color-l-background: #ffffff; --color-l-foreground: #101418; --color-l-accent: #b5532a;
  --font-heading: "Piazzolla", Georgia, serif; --font-body: "Piazzolla", Georgia, serif; }`;
const DARK_CSS = `@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;600&display=swap');
:root { --color-d-background: #0f172a; --color-d-foreground: #cbd5e1; --color-d-accent: #38bdf8; --font-heading: 'Space Grotesk'; --font-body: 'Space Grotesk'; }`;

const base: CardInputs = {
  siteName: 'GiveWiser',
  logo: null,
  showMark: false,
  image: null,
  page: {
    title: 'Principles',
    description: DESCRIPTION,
    section: null,
    sha: 'a',
  },
  style: null,
  themeUrl: null,
  mode: 'light',
};
const LONG =
  'Why most giving does less good than it could, and seven things donors can do about it this year';
const image = { src: 'https://g.test/a.jpg', sitePath: 'a.jpg' };
const page = (over: Partial<NonNullable<CardInputs['page']>>) => ({
  page: { ...base.page!, ...over },
});

describe.skipIf(!dir)('social card samples (visual review)', () => {
  it('renders the sample set', async () => {
    const photo = photoPath
      ? readFileSync(photoPath)
      : await sharp({
          create: {
            width: 1600,
            height: 1000,
            channels: 3,
            background: '#7a8f6a',
          },
        })
          .jpeg()
          .toBuffer();
    const readSiteFile = async () => photo;
    const site = { style: parseCardStyle(SITE_CSS) };
    const samples: Record<string, Partial<CardInputs>> = {
      '01-default-text-description': {},
      '02-default-text-no-description': page({ description: null }),
      '03-default-text-long-title': page({ title: LONG, section: 'Blog' }),
      '04-default-picture-description': {
        image,
        ...page({ section: 'Guides' }),
      },
      '05-default-picture-long-title': {
        image,
        ...page({ title: LONG, section: 'Blog' }),
      },
      '06-default-picture-no-description': {
        image,
        ...page({ description: null }),
      },
      '07-site-text-description': { ...site },
      '08-site-text-long-title': {
        ...site,
        ...page({ title: LONG, section: 'Blog' }),
      },
      '09-site-picture-description': { ...site, image },
      '10-site-picture-left-bottom': {
        ...site,
        image: { ...image, focus: parseImagePosition('left bottom')! },
      },
      '11-site-picture-right-top': {
        ...site,
        image: { ...image, focus: parseImagePosition('right top')! },
      },
      '12-site-home': {
        ...site,
        ...page({
          title: 'Give wiser, not just more',
          description: 'A short guide to giving that does more good.',
        }),
      },
      '13-dark-site-text': {
        style: parseCardStyle(DARK_CSS),
        mode: 'dark',
        siteName: 'Night Notes',
        showMark: true,
        ...page({ title: 'Notes on building in the open', section: 'Notes' }),
      },
      '14-site-only': { ...site, page: null },
      '15-cjk-description': page({
        title: '数字花园的笔记与想法',
        description: '关于在公开场合写作和思考的一些笔记。'.repeat(8),
      }),
    };
    for (const [name, over] of Object.entries(samples)) {
      const card = await renderSocialCard(
        { ...base, ...over },
        'givewiser.org',
        {
          readSiteFile,
        },
      );
      expect(card.body.byteLength).toBeGreaterThan(1000);
      writeFileSync(join(dir!, `${name}.jpg`), Buffer.from(card.body));
    }
  }, 180_000);
});
