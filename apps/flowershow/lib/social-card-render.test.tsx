// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  SocialCard,
  clampText,
  clampTitle,
  DEFAULT_PALETTE,
  descriptionLines,
  sitePalette,
  titleFontSize,
  titleUnits,
} from '@/components/og/social-card';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  isFetchableImageUrl,
  loadImageDataUri,
  loadPictureDataUri,
  renderSocialCard,
} from './social-card-render';
import { clearCardFontCache } from './social-card-fonts';
import { contrast } from './social-card-style';

const PUBLIC = async () => ['93.184.216.34'];

const PNG_1x1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zx9QAAAAASUVORK5CYII=',
  ),
  (c) => c.charCodeAt(0),
);
const fakeFetch = (body: BodyInit, type: string, status = 200) =>
  vi.fn(
    async () =>
      new Response(body, { status, headers: { 'content-type': type } }),
  ) as unknown as typeof fetch;

describe('clampText / titleFontSize (Review Focus 2)', () => {
  it('leaves short text alone and clamps long text with an ellipsis', () => {
    expect(clampText('short', 10)).toBe('short');
    expect(clampText('a'.repeat(300), 90)).toHaveLength(90);
    expect(clampText('a'.repeat(300), 90).endsWith('…')).toBe(true);
  });
  it('does not split a surrogate pair (emoji)', () => {
    const out = clampText('🌸'.repeat(200), 50);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/[\uD800-\uDBFF]…$/);
  });
  it('steps the title size down', () => {
    expect(titleFontSize('a'.repeat(20))).toBe(72);
    expect(titleFontSize('a'.repeat(50))).toBe(60);
    expect(titleFontSize('a'.repeat(80))).toBe(50);
  });
  it('steps the title one size smaller, and long titles get two lines of description, when there is one', () => {
    expect(titleFontSize('a'.repeat(20), true)).toBe(60);
    expect(titleFontSize('a'.repeat(50), true)).toBe(50);
    expect(titleFontSize('a'.repeat(80), true)).toBe(44);
    expect(descriptionLines('a'.repeat(50))).toBe(3);
    expect(descriptionLines('a'.repeat(80))).toBe(2);
  });
});

describe('loadImageDataUri (Review Focus 3)', () => {
  it('returns a data uri for png', async () => {
    const uri = await loadImageDataUri('https://x/l.png', {
      fetchImpl: fakeFetch(PNG_1x1, 'image/png'),
      resolve: PUBLIC,
    });
    expect(uri).toMatch(/^data:image\/png;base64,/);
  });
  it.each([
    ['null url', null, fakeFetch(PNG_1x1, 'image/png')],
    ['emoji', '🌸', fakeFetch(PNG_1x1, 'image/png')],
    ['relative path', '/assets/logo.png', fakeFetch(PNG_1x1, 'image/png')],
    ['webp', 'https://x/l.webp', fakeFetch(PNG_1x1, 'image/webp')],
    ['404', 'https://x/l.png', fakeFetch('nope', 'text/html', 404)],
    [
      'too big',
      'https://x/l.png',
      fakeFetch(new Uint8Array(3_000_000), 'image/png'),
    ],
  ])('returns null for %s', async (_n, url, fetchImpl) => {
    expect(
      await loadImageDataUri(url as string | null, { fetchImpl }),
    ).toBeNull();
  });
  it('returns null on timeout', async () => {
    const slow = vi.fn(
      (_u: string, init?: RequestInit) =>
        new Promise<Response>((_res, rej) =>
          init?.signal?.addEventListener('abort', () =>
            rej(new Error('aborted')),
          ),
        ),
    ) as unknown as typeof fetch;
    expect(
      await loadImageDataUri('https://x/l.png', {
        fetchImpl: slow,
        resolve: PUBLIC,
        timeoutMs: 20,
      }),
    ).toBeNull();
  });
});

describe('isFetchableImageUrl (SSRF guard)', () => {
  const ok = (u: string, resolve = PUBLIC) =>
    isFetchableImageUrl(u, { resolve });
  it.each([
    'https://127.0.0.1/a.png',
    'https://10.1.2.3/a.png',
    'https://172.16.0.1/a.png',
    'https://172.31.255.255/a.png',
    'https://192.168.1.1/a.png',
    'https://169.254.169.254/latest',
    'https://100.64.0.1/a.png',
    'https://0.0.0.0/a.png',
    'https://[::1]/a.png',
    'https://[::]/a.png',
    'https://[fc00::1]/a.png',
    'https://[fd12:3456::1]/a.png',
    'https://[fe80::1]/a.png',
    'https://[::ffff:127.0.0.1]/a.png',
    'https://[::ffff:10.0.0.1]/a.png',
    'https://localhost/a.png',
    'https://foo.localhost/a.png',
    'https://printer.local/a.png',
    'https://db.internal/a.png',
  ])('rejects %s', async (u) => {
    expect(await ok(u)).toBe(false);
  });
  it('accepts public hosts and ips', async () => {
    expect(await ok('https://cdn.example.com/a.png')).toBe(true);
    expect(await ok('https://8.8.8.8/a.png')).toBe(true);
    expect(await ok('https://172.32.0.1/a.png')).toBe(true);
  });
  it('rejects http in production, allows it in dev', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(await ok('http://cdn.example.com/a.png')).toBe(false);
    vi.stubEnv('NODE_ENV', 'development');
    expect(await ok('http://cdn.example.com/a.png')).toBe(true);
    vi.unstubAllEnvs();
  });
  it('rejects a hostname resolving to a private address (any of several)', async () => {
    expect(
      await ok('https://evil.example/a.png', async () => ['10.0.0.1']),
    ).toBe(false);
    expect(
      await ok('https://evil.example/a.png', async () => [
        '8.8.8.8',
        '10.0.0.1',
      ]),
    ).toBe(false);
    expect(await ok('https://evil.example/a.png', async () => [])).toBe(false);
  });
  it('rejects redirects to private hosts and follows public ones', async () => {
    const redirect = (loc: string) =>
      vi.fn(async (u: string) =>
        u === 'https://cdn.example.com/l.png'
          ? new Response(null, { status: 302, headers: { location: loc } })
          : new Response(PNG_1x1, {
              status: 200,
              headers: { 'content-type': 'image/png' },
            }),
      ) as unknown as typeof fetch;
    expect(
      await loadImageDataUri('https://cdn.example.com/l.png', {
        fetchImpl: redirect('http://127.0.0.1/x.png'),
        resolve: PUBLIC,
      }),
    ).toBeNull();
    expect(
      await loadImageDataUri('https://cdn.example.com/l.png', {
        fetchImpl: redirect('https://r2.example.net/x.png'),
        resolve: PUBLIC,
      }),
    ).toMatch(/^data:image\/png;base64,/);
  });
  it('gives up after 3 redirects', async () => {
    const loop = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/l.png' },
        }),
    ) as unknown as typeof fetch;
    expect(
      await loadImageDataUri('https://cdn.example.com/l.png', {
        fetchImpl: loop,
        resolve: PUBLIC,
      }),
    ).toBeNull();
    expect(loop).toHaveBeenCalledTimes(4);
  });
  it('rejects early on a large content-length', async () => {
    const f = vi.fn(
      async () =>
        new Response(PNG_1x1, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': '9999999' },
        }),
    ) as unknown as typeof fetch;
    expect(
      await loadImageDataUri('https://cdn.example.com/l.png', {
        fetchImpl: f,
        resolve: PUBLIC,
      }),
    ).toBeNull();
  });
});

const photo = (width: number, height: number, format: 'png' | 'webp' = 'png') =>
  sharp({
    create: { width, height, channels: 3, background: '#7a9e7e' },
  })
    .toFormat(format)
    .toBuffer();

const jpegSize = async (buf: ArrayBuffer | Buffer) => {
  const meta = await sharp(Buffer.from(buf as ArrayBuffer)).metadata();
  return { format: meta.format, width: meta.width, height: meta.height };
};

describe('loadPictureDataUri', () => {
  const site = { src: 'https://g.test/a.png', sitePath: 'a.png' };

  it('reads a site file from storage and crops it to the column as jpeg', async () => {
    const readSiteFile = vi.fn(async () => photo(1024, 1024));
    const uri = await loadPictureDataUri(site, { readSiteFile });
    expect(readSiteFile).toHaveBeenCalledWith('a.png', expect.any(Number));
    expect(uri).toMatch(/^data:image\/jpeg;base64,/);
    const buf = Buffer.from(uri!.split(',')[1]!, 'base64');
    expect(await jpegSize(buf)).toEqual({
      format: 'jpeg',
      width: 520,
      height: 630,
    });
  });

  it('crops around the focal point (imagePosition), the centre by default', async () => {
    // Left half red, right half blue, wider than the column.
    const half = (background: string) =>
      sharp({
        create: { width: 800, height: 630, channels: 3, background },
      })
        .png()
        .toBuffer();
    const wide = await sharp({
      create: { width: 1600, height: 630, channels: 3, background: '#000' },
    })
      .composite([
        { input: await half('#ff0000'), left: 0, top: 0 },
        { input: await half('#0000ff'), left: 800, top: 0 },
      ])
      .png()
      .toBuffer();
    const leftPixel = async (focus?: [number, number]) => {
      const uri = await loadPictureDataUri(
        { ...site, ...(focus ? { focus } : {}) },
        { readSiteFile: async () => wide },
      );
      const { data } = await sharp(Buffer.from(uri!.split(',')[1]!, 'base64'))
        .raw()
        .toBuffer({ resolveWithObject: true });
      return data[0]! > 200 ? 'red' : data[2]! > 200 ? 'blue' : 'other';
    };
    expect(await leftPixel([0, 0.5])).toBe('red');
    expect(await leftPixel([1, 1])).toBe('blue');
    // Centre crop of 1600 → 520 starts at x=540: still the red half.
    expect(await leftPixel()).toBe('red');
    expect(await leftPixel([0.6, 0.5])).toBe('red'); // 648
    expect(await leftPixel([0.8, 0.5])).toBe('blue'); // 864
  });

  it('keeps the whole height of a tall picture reachable by the focal point', async () => {
    const uri = await loadPictureDataUri(
      { ...site, focus: [0.5, 1] },
      { readSiteFile: async () => photo(600, 3000) },
    );
    const buf = Buffer.from(uri!.split(',')[1]!, 'base64');
    expect(await jpegSize(buf)).toEqual({
      format: 'jpeg',
      width: 520,
      height: 630,
    });
  });

  it('fetches an external webp through the guard and converts it', async () => {
    const uri = await loadPictureDataUri(
      { src: 'https://cdn.example.com/p.webp', sitePath: null },
      {
        readSiteFile: vi.fn(),
        fetchImpl: fakeFetch(
          new Uint8Array(await photo(1200, 800, 'webp')),
          'image/webp',
        ),
        resolve: PUBLIC,
      },
    );
    expect(uri).toMatch(/^data:image\/jpeg;base64,/);
  });

  it.each([
    ['a missing site file', async () => null],
    ['a corrupt site file', async () => Buffer.from('not an image')],
  ])('returns null for %s', async (_n, readSiteFile) => {
    expect(await loadPictureDataUri(site, { readSiteFile })).toBeNull();
  });

  it('returns null for an external image on a private host', async () => {
    expect(
      await loadPictureDataUri(
        { src: 'https://cdn.example.com/p.png', sitePath: null },
        {
          readSiteFile: vi.fn(),
          fetchImpl: fakeFetch(
            new Uint8Array(await photo(800, 800)),
            'image/png',
          ),
          resolve: async () => ['10.0.0.1'],
        },
      ),
    ).toBeNull();
  });
});

describe('SocialCard layouts', () => {
  const props = {
    siteName: 'S',
    logoSrc: null,
    title: '数'.repeat(300),
    section: 'Blog',
    domain: 'garden.test',
    showMark: true,
    markSrc: 'data:image/png;base64,AA==',
  };
  const text = (node: any): string[] =>
    node == null || typeof node === 'boolean'
      ? []
      : typeof node === 'string'
        ? [node]
        : Array.isArray(node)
          ? node.flatMap(text)
          : typeof node.type === 'function'
            ? text(node.type(node.props))
            : text(node.props?.children);

  it('card C (no picture) clamps the title and shows label, wordmark and domain', () => {
    const shown = text(SocialCard({ ...props, pictureSrc: null }));
    expect(shown).toContain('Blog');
    expect(shown).toContain('S');
    expect(shown).toContain('garden.test');
    const title = shown.find((s) => s.startsWith('数'))!;
    expect(title.endsWith('…')).toBe(true);
    expect(titleUnits(title)).toBeLessThanOrEqual(84);
  });

  it('counts wide characters double when clamping titles', () => {
    expect(clampTitle('a'.repeat(84))).toBe('a'.repeat(84));
    expect(Array.from(clampTitle('a'.repeat(200)))).toHaveLength(84);
    expect(Array.from(clampTitle('数'.repeat(200)))).toHaveLength(42); // 41 + …
    expect(titleFontSize('数'.repeat(30))).toBe(50);
  });

  it('names the site once on a home card (title is the site name)', () => {
    const home = {
      ...props,
      title: 'Garden',
      siteName: 'Garden',
      pictureSrc: null,
    };
    const count = (shown: string[]) =>
      shown.filter((s) => s === 'Garden').length;
    expect(count(text(SocialCard({ ...home, logoSrc: 'data:l' })))).toBe(1);
    expect(count(text(SocialCard(home)))).toBe(1);
    // An inner page names the site in the wordmark, with or without a logo.
    expect(
      text(SocialCard({ ...props, siteName: 'Garden', pictureSrc: null })),
    ).toContain('Garden');
  });

  it('shows the description under the title on both cards, and nothing extra without one', () => {
    const base = { ...props, title: 'Principles' };
    for (const pictureSrc of [null, 'data:x']) {
      const withDescription = text(
        SocialCard({ ...base, pictureSrc, description: 'How we choose.' }),
      );
      expect(withDescription).toContain('How we choose.');
      expect(withDescription.indexOf('How we choose.')).toBeGreaterThan(
        withDescription.indexOf('Principles'),
      );
      const without = text(SocialCard({ ...base, pictureSrc }));
      expect(without).toEqual(
        text(SocialCard({ ...base, pictureSrc, description: null })),
      );
      expect(without).toHaveLength(withDescription.length - 1);
    }
  });

  it('shows a home page title with the site name below it', () => {
    const shown = text(
      SocialCard({
        ...props,
        title: 'Give wiser',
        siteName: 'GiveWiser',
        section: null,
        pictureSrc: null,
      }),
    );
    expect(shown).toContain('Give wiser');
    expect(shown).toContain('GiveWiser');
  });

  it('builds a readable palette from site colours, light or dark', () => {
    for (const [background, foreground, dark] of [
      ['#ffffff', '#101418', false],
      ['#0f172a', '#cbd5e1', true],
    ] as const) {
      const p = sitePalette({ background, foreground, dark });
      expect(p.paper).toBe(background);
      expect(contrast(p.paper, p.ink)).toBeGreaterThan(7);
      expect(contrast(p.paper, p.body)).toBeGreaterThan(4.5);
      expect(contrast(p.paper, p.faint)).toBeGreaterThan(2.5);
      expect(contrast(p.paper, p.ink)).toBeGreaterThan(
        contrast(p.paper, p.body),
      );
    }
    expect(
      sitePalette({
        background: '#ffffff',
        foreground: '#101418',
        accent: '#b5532a',
      }).accent,
    ).toBe('#b5532a');
    expect(DEFAULT_PALETTE.paper).toBe('#FAF8F3');
  });

  it('card A draws the picture in the left column', () => {
    const tree = SocialCard({ ...props, pictureSrc: 'data:x' }) as any;
    const card = tree.type(tree.props);
    expect(card.props.children[0].props).toMatchObject({
      src: 'data:x',
      width: 520,
      height: 630,
    });
  });
});

describe('renderSocialCard', () => {
  const inputs = {
    siteName: 'Ana’s Garden',
    logo: null,
    showMark: true,
    image: null,
    page: {
      title: 'Why I moved my notes to a public digital garden',
      description: null as string | null,
      section: 'Notes',
      sha: 'a',
    },
    style: null,
    themeUrl: null,
    mode: 'light' as const,
  };
  const readSiteFile = vi.fn(async () => photo(1200, 800));
  const render = (over: object, domain = 'notes-ana.flowershow.me') =>
    renderSocialCard({ ...inputs, ...over }, domain, { readSiteFile });
  const isCard = async (card: { body: ArrayBuffer }) =>
    expect(await jpegSize(card.body)).toEqual({
      format: 'jpeg',
      width: 1200,
      height: 630,
    });

  it('renders a complete 1200x630 jpeg for a page, a site card and a picture card', async () => {
    for (const card of [
      await render({}),
      await render({ page: null }),
      await render({
        image: { src: 'https://g.test/a.png', sitePath: 'a.png' },
      }),
    ]) {
      await isCard(card);
      expect(card.complete).toBe(true);
    }
  }, 30_000);

  it('falls back to the text card, marked incomplete, when the picture cannot be read', async () => {
    const missing = vi.fn(async () => null);
    const card = await renderSocialCard(
      {
        ...inputs,
        image: { src: 'https://g.test/a.png', sitePath: 'gone.png' },
      },
      'x',
      { readSiteFile: missing },
    );
    await isCard(card);
    expect(card.complete).toBe(false);
  }, 20_000);

  it('a relative or emoji logo is not a failure; an unreachable logo URL is', async () => {
    expect((await render({ logo: '/assets/logo.png' })).complete).toBe(true);
    expect((await render({ logo: 'https://127.0.0.1/l.png' })).complete).toBe(
      false,
    );
  }, 20_000);

  it('renders a description, however long or wide, under any title', async () => {
    for (const [title, description] of [
      [
        'Principles',
        'Seven working principles for giving that does more good.',
      ],
      ['h'.repeat(400), 'd'.repeat(220)],
      ['数字花园的笔记与想法', '关于在公开场合写作的笔记。'.repeat(15)],
    ]) {
      for (const image of [
        null,
        { src: 'https://g.test/a.png', sitePath: 'a.png' },
      ]) {
        const card = await render({
          image,
          page: { ...inputs.page, title, description },
        });
        await isCard(card);
        expect(card.complete).toBe(true);
      }
    }
  }, 60_000);

  describe('site fonts and colours', () => {
    const style = {
      headingFont: 'Testfont',
      bodyFont: 'Testfont',
      googleFamilies: ['Testfont'],
      light: { background: '#102030', foreground: '#e0e6ee' },
    };
    const corner = async (card: { body: ArrayBuffer }) => {
      const { data } = await sharp(Buffer.from(card.body))
        .raw()
        .toBuffer({ resolveWithObject: true });
      return [data[0]!, data[1]!, data[2]!];
    };

    it("paints the card in the site's colours", async () => {
      clearCardFontCache();
      const fetchImpl = vi.fn(
        async () => new Response('', { status: 500 }),
      ) as unknown as typeof fetch;
      const card = await renderSocialCard(
        { ...inputs, style: { light: style.light } },
        'x',
        { readSiteFile, fetchImpl },
      );
      await isCard(card);
      expect(card.complete).toBe(true);
      expect(fetchImpl).not.toHaveBeenCalled(); // no font to fetch
      const [r, g, b] = await corner(card);
      expect(
        Math.abs(r! - 0x10) + Math.abs(g! - 0x20) + Math.abs(b! - 0x30),
      ).toBeLessThan(12);
    }, 20_000);

    it('falls back to the built-in fonts, marked incomplete, when the site font cannot be fetched', async () => {
      clearCardFontCache();
      const fetchImpl = vi.fn(async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch;
      const card = await renderSocialCard({ ...inputs, style }, 'x', {
        readSiteFile,
        fetchImpl,
      });
      await isCard(card);
      expect(card.complete).toBe(false);
      expect(fetchImpl).toHaveBeenCalled();
    }, 20_000);

    it('falls back to the built-in fonts, as a complete card, when the site font can never be used', async () => {
      clearCardFontCache();
      const fetchImpl = vi.fn(
        async () => new Response('', { status: 404 }),
      ) as unknown as typeof fetch;
      const card = await renderSocialCard({ ...inputs, style }, 'x', {
        readSiteFile,
        fetchImpl,
      });
      await isCard(card);
      expect(card.complete).toBe(true);
    }, 20_000);

    it('falls back to the built-in fonts when the site font cannot be drawn, and does not try it again', async () => {
      clearCardFontCache();
      // An sfnt header with nothing usable behind it.
      const garbage = new Uint8Array(4096).fill(7);
      garbage.set([0, 1, 0, 0, 0, 0], 0);
      const fetchImpl = vi.fn(async (url: string) =>
        String(url).includes('googleapis')
          ? new Response(
              "@font-face { font-style: normal; font-weight: 400; src: url(https://fonts.gstatic.com/s/t/x.ttf) format('truetype'); }",
            )
          : new Response(garbage),
      ) as unknown as typeof fetch;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const card = await renderSocialCard({ ...inputs, style }, 'x', {
        readSiteFile,
        fetchImpl,
      });
      await isCard(card);
      expect(card.complete).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      // Remembered as unusable: no second fetch, no second failed draw.
      const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
        .calls.length;
      const again = await renderSocialCard({ ...inputs, style }, 'x', {
        readSiteFile,
        fetchImpl,
      });
      expect(again.complete).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(
        (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBe(calls);
      warn.mockRestore();
    }, 20_000);

    it('reads fonts and colours from the official theme, marked incomplete when it cannot be loaded', async () => {
      clearCardFontCache();
      const themeUrl =
        'https://cdn.jsdelivr.net/gh/flowershow/themes/leaf/theme.css';
      const ok = vi.fn(
        async () =>
          new Response(
            ':root { --color-background: #102030; --color-foreground: #e0e6ee; }',
          ),
      ) as unknown as typeof fetch;
      const themed = await renderSocialCard({ ...inputs, themeUrl }, 'x', {
        readSiteFile,
        fetchImpl: ok,
      });
      expect(themed.complete).toBe(true);
      expect((await corner(themed))[2]).toBeLessThan(0x40);

      clearCardFontCache();
      const down = vi.fn(
        async () => new Response('', { status: 503 }),
      ) as unknown as typeof fetch;
      const plain = await renderSocialCard({ ...inputs, themeUrl }, 'x', {
        readSiteFile,
        fetchImpl: down,
      });
      await isCard(plain);
      expect(plain.complete).toBe(false);
      expect((await corner(plain))[2]).toBeGreaterThan(0xe0); // default paper
    }, 20_000);
  });

  it('renders pathological titles without throwing', async () => {
    for (const title of [
      'h'.repeat(400),
      '数字花园的笔记与想法'.repeat(10),
      '🌸🌼🌻'.repeat(30),
    ]) {
      await isCard(await render({ page: { ...inputs.page, title } }, 'x'));
    }
  }, 60_000);

  it('renders samples (saved for visual review)', async () => {
    const dir = process.env.SOCIAL_SAMPLE_DIR;
    const samples = {
      'card-a': await render({
        image: { src: 'https://g.test/a.png', sitePath: 'a.png' },
      }),
      'card-c': await render({}),
      'card-c-site': await render({ page: null }),
      'card-c-worst': await render({
        page: { ...inputs.page, title: '数'.repeat(300) },
      }),
    };
    for (const buf of Object.values(samples)) await isCard(buf);
    if (dir)
      for (const [name, buf] of Object.entries(samples))
        writeFileSync(join(dir, `${name}.jpg`), Buffer.from(buf.body));
  }, 60_000);
});
