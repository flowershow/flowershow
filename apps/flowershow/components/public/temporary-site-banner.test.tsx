import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const visitor = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('@/lib/client-anonymous-user', () => ({
  getAnonymousUserId: () => visitor.id,
}));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));

import { hashAnonymousUserId } from '@/lib/anonymous-user';
import { TemporarySiteBanner } from './temporary-site-banner';

const OWNER = '3b241101-e2bb-4255-8caf-4136c566a962';
const banner = () =>
  render(
    <TemporarySiteBanner
      siteId="site-1"
      expiresAt={new Date(Date.now() + 86_400_000)}
      anonymousOwnerId={hashAnonymousUserId(OWNER)}
    />,
  );

// jsdom has neither Blob.arrayBuffer nor crypto.subtle.
vi.stubGlobal('Blob', NodeBlob);
vi.stubGlobal('crypto', webcrypto);

afterEach(cleanup);
beforeEach(() => {
  visitor.id = null;
});

it("shows the claim link in the owner's browser", async () => {
  visitor.id = OWNER;
  banner();
  expect(await screen.findByText(/Claim this site/)).toBeTruthy();
});

it.each([null, '7c9e6679-7425-40de-944b-e07fc1f90ae7'])(
  'shows nothing to a visitor with ID %s',
  async (id) => {
    visitor.id = id;
    banner();
    await waitFor(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/Claim this site/)).toBeNull();
  },
);
