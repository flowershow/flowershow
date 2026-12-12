// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCardFontCache,
  loadGoogleFont,
  loadThemeCss,
  withoutSubstitutions,
} from './social-card-fonts';

const face = (weight: number, file: string, style = 'normal') =>
  `@font-face { font-family: 'Lora'; font-style: ${style}; font-weight: ${weight}; src: url(${file}) format('truetype'); }`;
const G = 'https://fonts.gstatic.com/s/lora/v1';
const bytes = (n = 2048) => new Uint8Array(n).fill(1);

type Handler = (url: string) => Response | Promise<Response>;
const fetcher = (handler: Handler) =>
  vi.fn(async (url: string | URL | Request) =>
    handler(String(url)),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

beforeEach(() => clearCardFontCache());

describe('loadGoogleFont', () => {
  it('loads the regular and semibold as TTF from Google Fonts', async () => {
    const fetchImpl = fetcher((url) =>
      url.startsWith(
        'https://fonts.googleapis.com/css2?family=Nata+Sans:wght@400;600',
      )
        ? new Response(
            face(400, `${G}/r.ttf`) +
              face(400, `${G}/i.ttf`, 'italic') +
              face(600, `${G}/s.ttf`),
          )
        : new Response(bytes()),
    );
    const fonts = await loadGoogleFont('Nata Sans', { fetchImpl });
    expect(fonts?.map((f) => [f.name, f.weight, f.style])).toEqual([
      ['Nata Sans', 400, 'normal'],
      ['Nata Sans', 600, 'normal'],
    ]);
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([
      'https://fonts.googleapis.com/css2?family=Nata+Sans:wght@400;600',
      `${G}/r.ttf`,
      `${G}/s.ttf`,
    ]);
  });

  it('asks for the regular alone when the family has no semibold', async () => {
    const fetchImpl = fetcher((url) =>
      url.includes('wght@')
        ? new Response('', { status: 400 })
        : url.includes('googleapis')
          ? new Response(face(400, `${G}/r.ttf`))
          : new Response(bytes()),
    );
    const fonts = await loadGoogleFont('Lora', { fetchImpl });
    expect(fonts?.map((f) => f.weight)).toEqual([400]);
  });

  it('fetches each family once, however often it is asked for', async () => {
    const fetchImpl = fetcher((url) =>
      url.includes('googleapis')
        ? new Response(face(400, `${G}/r.ttf`))
        : new Response(bytes()),
    );
    const [a, b] = await Promise.all([
      loadGoogleFont('Lora', { fetchImpl }),
      loadGoogleFont('lora', { fetchImpl }),
    ]);
    await loadGoogleFont('Lora', { fetchImpl });
    expect(a).toBe(b);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the stylesheet is missing', () => new Response('', { status: 404 })],
    ['the network fails', () => Promise.reject(new Error('down'))],
    [
      'the font file is not on fonts.gstatic.com',
      (url: string) =>
        url.includes('googleapis')
          ? new Response(face(400, 'https://evil.test/r.ttf'))
          : new Response(bytes()),
    ],
    [
      'the font file is too big',
      (url: string) =>
        url.includes('googleapis')
          ? new Response(face(400, `${G}/r.ttf`))
          : new Response(bytes(1_600_000)),
    ],
    [
      'the font file fails',
      (url: string) =>
        url.includes('googleapis')
          ? new Response(face(400, `${G}/r.ttf`))
          : new Response('', { status: 500 }),
    ],
    [
      'only WOFF2 is offered',
      () =>
        new Response(
          `@font-face { font-style: normal; font-weight: 400; src: url(${G}/r.woff2) format('woff2'); }`,
        ),
    ],
  ])('gives null, never throws, when %s', async (_n, handler) => {
    const fetchImpl = fetcher(handler as Handler);
    await expect(loadGoogleFont('Lora', { fetchImpl })).resolves.toBeNull();
    expect(
      fetchImpl.mock.calls.every((c) => !String(c[0]).includes('evil.test')),
    ).toBe(true);
  });

  it('does not retry a failed family for ten minutes, then tries again', async () => {
    let up = false;
    const fetchImpl = fetcher((url) =>
      !up
        ? new Response('', { status: 503 })
        : url.includes('googleapis')
          ? new Response(face(400, `${G}/r.ttf`))
          : new Response(bytes()),
    );
    let t = 1_000_000;
    const now = () => t;
    expect(await loadGoogleFont('Lora', { fetchImpl, now })).toBeNull();
    up = true;
    t += 9 * 60_000;
    expect(await loadGoogleFont('Lora', { fetchImpl, now })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    expect(await loadGoogleFont('Lora', { fetchImpl, now })).not.toBeNull();
  });

  it('never fetches for a name that is not a font family', async () => {
    const fetchImpl = fetcher(() => new Response(''));
    for (const name of ['', 'a&family=b', '../x', 'x'.repeat(80), 'A:wght@1'])
      expect(await loadGoogleFont(name, { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps a bounded number of families', async () => {
    const fetchImpl = fetcher((url) =>
      url.includes('googleapis')
        ? new Response(face(400, `${G}/r.ttf`))
        : new Response(bytes()),
    );
    for (let i = 0; i < 45; i++)
      await loadGoogleFont(`Family ${i}`, { fetchImpl });
    const before = fetchImpl.mock.calls.length;
    await loadGoogleFont('Family 44', { fetchImpl }); // still cached
    expect(fetchImpl.mock.calls.length).toBe(before);
    await loadGoogleFont('Family 0', { fetchImpl }); // evicted: fetched again
    expect(fetchImpl.mock.calls.length).toBe(before + 2);
  });
});

describe('withoutSubstitutions', () => {
  it('renames the GSUB table in the directory and leaves the input alone', () => {
    const font = new Uint8Array(12 + 32);
    const view = new DataView(font.buffer);
    view.setUint32(0, 0x00010000);
    view.setUint16(4, 2);
    font.set(new TextEncoder().encode('GSUB'), 12);
    font.set(new TextEncoder().encode('cmap'), 28);
    const out = new Uint8Array(withoutSubstitutions(font.buffer));
    const tag = (b: Uint8Array, at: number) =>
      new TextDecoder().decode(b.slice(at, at + 4));
    expect(tag(out, 12)).toBe('GSUX');
    expect(tag(out, 28)).toBe('cmap');
    expect(tag(font, 12)).toBe('GSUB');
  });

  it('copes with a truncated file', () => {
    const short = new Uint8Array([0, 1, 0, 0, 0, 9]).buffer;
    expect(withoutSubstitutions(short).byteLength).toBe(6);
  });
});

describe('loadThemeCss', () => {
  const URL_ = 'https://cdn.jsdelivr.net/gh/flowershow/themes/leaf/theme.css';

  it("reads an official theme's stylesheet once an hour", async () => {
    const fetchImpl = fetcher(() => new Response(':root{}'));
    let t = 0;
    const now = () => t;
    expect(await loadThemeCss(URL_, { fetchImpl, now })).toBe(':root{}');
    t += 59 * 60_000;
    await loadThemeCss(URL_, { fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    await loadThemeCss(URL_, { fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never fetches a stylesheet from anywhere else', async () => {
    const fetchImpl = fetcher(() => new Response(':root{}'));
    for (const url of [
      null,
      'https://example.com/theme.css',
      'http://169.254.169.254/latest',
      'https://cdn.jsdelivr.net/gh/someone/else/theme.css',
    ])
      expect(await loadThemeCss(url, { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('gives null, never throws, on a failure or an oversized file', async () => {
    for (const handler of [
      () => new Response('', { status: 503 }),
      () => Promise.reject(new Error('down')),
      () => new Response('x'.repeat(500_000)),
    ] as Handler[]) {
      clearCardFontCache();
      await expect(
        loadThemeCss(URL_, { fetchImpl: fetcher(handler) }),
      ).resolves.toBeNull();
    }
  });
});
