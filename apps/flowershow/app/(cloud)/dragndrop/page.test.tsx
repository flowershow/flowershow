import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  setAnonymousToken: vi.fn(),
  status: {} as object,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
// jsdom has no File.arrayBuffer
vi.mock('@/lib/client-sha256', () => ({ sha256Hex: async () => 'sha' }));
vi.mock('@/lib/client-anonymous-user', () => ({
  getOrCreateAnonymousUserId: () => 'browser-id',
  setAnonymousToken: mocks.setAnonymousToken,
}));
vi.mock('@/providers/modal', () => ({
  default: ({
    showModal,
    children,
  }: {
    showModal: boolean;
    children: React.ReactNode;
  }) => (showModal ? children : null),
}));
vi.mock('@/trpc/react', () => ({
  api: { site: { getMany: { useQuery: () => ({ refetch: vi.fn() }) } } },
}));

import PublishPage from './page';

const liveUrl = 'https://abc-anon.flowershow.me';

beforeEach(() => {
  vi.clearAllMocks();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  mocks.status = { status: 'complete' };
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url === '/api/sites/publish-anon') {
      return Response.json({
        siteId: 's1',
        publishId: 'p1',
        files: [{ fileName: 'README.md', uploadUrl: 'https://r2.test/put' }],
        liveUrl,
        ownershipToken: 'token',
      });
    }
    if (url.endsWith('/status')) return Response.json(mocks.status);
    return new Response(null);
  });
  vi.stubGlobal('fetch', mocks.fetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const box = () => screen.getByLabelText('Text to publish');
const pasteAndPublish = (value: string) => {
  render(<PublishPage />);
  fireEvent.change(box(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
};

describe('/dragndrop', () => {
  it('turns pasted text into a live site that can be claimed', async () => {
    pasteAndPublish('# Hi');
    await screen.findByText(/Your site is live/);
    expect(screen.getByText(liveUrl)).toBeInTheDocument();
    const request = JSON.parse(mocks.fetch.mock.calls[0]![1].body);
    expect(request).toMatchObject({
      files: [{ fileName: 'README.md', fileSize: 4 }],
      anonymousUserId: 'browser-id',
    });
    expect(mocks.setAnonymousToken).toHaveBeenCalledWith('token');
    fireEvent.click(screen.getByRole('button', { name: 'Publish another' }));
    expect(box()).toHaveValue('');
  });

  it('still shows the link, and keeps the text, when processing has a problem', async () => {
    mocks.status = { status: 'error', errors: [{ error: 'Bad frontmatter.' }] };
    pasteAndPublish('# Hi');
    await screen.findByText('Published, with a problem');
    expect(screen.getByRole('alert')).toHaveTextContent('Bad frontmatter.');
    expect(screen.getByText(liveUrl)).toBeInTheDocument();
    expect(mocks.setAnonymousToken).toHaveBeenCalledWith('token');
    expect(localStorage.getItem('flowershow_site_ids')).toBe('["s1"]');
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit and publish again' }),
    );
    expect(box()).toHaveValue('# Hi');
  });

  it('keeps the text when the site could not be created', async () => {
    mocks.fetch.mockResolvedValue(
      Response.json({ error: 'Too many sites' }, { status: 429 }),
    );
    pasteAndPublish('# Hi');
    await screen.findByText('Too many sites');
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(box()).toHaveValue('# Hi');
  });

  it('refuses text marked publish: false', async () => {
    pasteAndPublish('---\npublish: false\n---\nHi');
    expect(screen.getByText(/would not go live/)).toBeInTheDocument();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
