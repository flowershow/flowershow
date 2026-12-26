import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FullSite } from '@/server/api/types';
import SiteSettingsHeader from './header';

const state = vi.hoisted(() => ({ failedFiles: 0 }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/dashboard/onboarding/paste-markdown-modal', () => ({
  default: () => null,
}));
vi.mock('@/lib/get-site-url', () => ({ getSiteUrl: () => 'https://x.test' }));
vi.mock('@/trpc/react', () => ({
  api: {
    site: {
      getLatestPublishState: {
        useQuery: () => ({
          data: {
            isUnpublished: false,
            isInProgress: false,
            lastPublishedAt: new Date('2026-12-26T10:00:00Z'),
            hasLiveContent: true,
            failedFiles: state.failedFiles,
          },
        }),
      },
    },
  },
}));

const site = { id: 'site-1', projectName: 'notes' } as FullSite;

afterEach(cleanup);

describe('SiteSettingsHeader', () => {
  it.each([
    [1, '1 file has an error'],
    [3, '3 files have errors'],
  ])('links to the history when %i files failed', (failedFiles, text) => {
    state.failedFiles = failedFiles;
    render(<SiteSettingsHeader site={site} />);
    expect(screen.getByRole('link', { name: text })).toHaveAttribute(
      'href',
      '/site/site-1/history',
    );
    expect(screen.getByTestId('publish-status')).toHaveTextContent('Published');
  });

  it('shows no error link when every file was published', () => {
    state.failedFiles = 0;
    render(<SiteSettingsHeader site={site} />);
    expect(screen.queryByText(/error/)).toBeNull();
  });
});
