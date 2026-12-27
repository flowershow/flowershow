import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getBlob: vi.fn(),
  push: vi.fn(),
  fetch: vi.fn(),
  status: {} as object,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));
// jsdom has no File.arrayBuffer
vi.mock('@/lib/client-sha256', () => ({ sha256Hex: async () => 'sha' }));
vi.mock('@/providers/modal', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/trpc/react', () => ({
  api: {
    useUtils: () => ({
      site: {
        getBlob: { fetch: mocks.getBlob },
        getLatestPublishState: { invalidate: vi.fn() },
      },
    }),
  },
}));

import PasteMarkdownModal from './paste-markdown-modal';

const notFound = Object.assign(new Error('nope'), {
  data: { code: 'NOT_FOUND' },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getBlob.mockRejectedValue(notFound);
  mocks.status = { status: 'complete' };
  mocks.fetch.mockImplementation(async (url: string) =>
    url.endsWith('/status')
      ? Response.json(mocks.status)
      : url.startsWith('/api/')
        ? Response.json({
            files: [{ path: 'x', uploadUrl: 'https://r2.test/put' }],
            publishId: 'pub-1',
          })
        : new Response(null),
  );
  vi.stubGlobal('fetch', mocks.fetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = (target?: 'home' | 'page') =>
  render(
    <PasteMarkdownModal
      siteId="s1"
      siteUrl="https://me.flowershow.me"
      showModal
      setShowModal={vi.fn()}
      target={target}
    />,
  );
const paste = (value: string) =>
  fireEvent.change(screen.getByLabelText('Markdown content'), {
    target: { value },
  });
const publish = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
const publishedPath = () =>
  JSON.parse(mocks.fetch.mock.calls[0]![1].body).files[0].path;

describe('PasteMarkdownModal', () => {
  it('publishes a new site’s home page as README.md', async () => {
    open();
    paste('# Welcome');
    publish();
    await screen.findByText('Published successfully!');
    expect(publishedPath()).toBe('README.md');
    expect(mocks.getBlob.mock.calls[0]![0]).toEqual({
      siteId: 's1',
      slug: '/',
    });
  });

  it('names a new page after its heading and links to it', async () => {
    open('page');
    paste('# About us');
    expect(screen.getByLabelText('Page name')).toHaveValue('About us');
    expect(screen.getByText('Address: /about-us')).toBeInTheDocument();
    publish();
    await screen.findByText('Published successfully!');
    expect(publishedPath()).toBe('about-us.md');
    expect(screen.getByRole('link', { name: 'View page' })).toHaveAttribute(
      'href',
      'https://me.flowershow.me/about-us',
    );
  });

  it('keeps a typed name when the text changes', () => {
    open('page');
    fireEvent.change(screen.getByLabelText('Page name'), {
      target: { value: 'Team' },
    });
    paste('# About us');
    expect(screen.getByLabelText('Page name')).toHaveValue('Team');
  });

  it('needs a usable page name', () => {
    open('page');
    paste('no heading');
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Page name'), {
      target: { value: 'index' },
    });
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
  });

  it.each(['home', 'page'] as const)(
    'never replaces what is already there (%s), and keeps the text',
    async (target) => {
      mocks.getBlob.mockResolvedValue({ id: 'b1' });
      open(target);
      paste('# About us');
      publish();
      await screen.findByText(/Your site already has a/);
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Markdown content')).toHaveValue(
        '# About us',
      );
    },
  );

  it('does not publish when the address check fails', async () => {
    mocks.getBlob.mockRejectedValue(new Error('offline'));
    open('page');
    paste('# About us');
    publish();
    await screen.findByText(/Could not check that address/);
    await waitFor(() => expect(mocks.fetch).not.toHaveBeenCalled());
  });

  it('looks an accented name up at the address it will be stored under', async () => {
    open('page');
    paste('# Über uns');
    expect(screen.getByText('Address: /über-uns')).toBeInTheDocument();
    publish();
    await screen.findByText('Published successfully!');
    expect(mocks.getBlob.mock.calls[0]![0].slug).toBe('/%C3%BCber-uns');
    expect(publishedPath()).toBe('über-uns.md');
  });

  it('reports a page that failed to process', async () => {
    mocks.status = { status: 'error', errors: [{ error: 'Bad frontmatter' }] };
    open('page');
    paste('# About us');
    publish();
    await screen.findByText('Bad frontmatter');
    expect(screen.queryByText('Published successfully!')).toBeNull();

    // The page may be live by now: fixing it must not count as a clash.
    mocks.status = { status: 'complete' };
    mocks.getBlob.mockResolvedValue({ id: 'b1' });
    publish();
    await screen.findByText('Published successfully!');
  });

  it.each(['permalink: /about', 'publish: false'])(
    'refuses text with "%s"',
    (line) => {
      open('page');
      paste(`---\n${line}\n---\n# About us`);
      publish();
      expect(screen.getByText(/Remove that line/)).toBeInTheDocument();
      expect(mocks.fetch).not.toHaveBeenCalled();
    },
  );
});
