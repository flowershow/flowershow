import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Nav from './nav';

// Render the menus open, so the switcher's links are in the document.
vi.mock('@headlessui/react', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Disclosure: ({ children }: { children?: ReactNode }) => (
      <nav>{children}</nav>
    ),
    Menu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    MenuButton: ({ children }: { children?: ReactNode }) => (
      <button type="button">{children}</button>
    ),
    MenuItems: ({ children }: { children?: ReactNode }) => (
      <div>{children}</div>
    ),
    MenuItem: Pass,
  };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'mine' }),
  useSelectedLayoutSegments: () => ['site'],
}));
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { reset: vi.fn() } }));
vi.mock('@/components/dashboard/feedback', () => ({ default: () => null }));
vi.mock('@/providers/modal-provider', () => ({ useModal: () => null }));
vi.mock('@/lib/app-config', () => ({
  getConfig: () => ({ logo: '/logo.svg' }),
}));
vi.mock('@/env.mjs', () => ({
  env: {
    NEXT_PUBLIC_VERCEL_ENV: 'development',
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.local',
    NEXT_PUBLIC_ROOT_DOMAIN: 'flowershow.local',
  },
}));

const site = (id: string, role: string, extra: object = {}) => ({
  id,
  projectName: id,
  subdomain: `${id}-sub`,
  customDomain: null,
  plan: 'PREMIUM',
  role,
  lapsed: false,
  ownerUsername: 'bob',
  privacyMode: 'PUBLIC',
  ...extra,
});

vi.mock('@/trpc/react', () => ({
  api: {
    user: {
      getSites: {
        useQuery: () => ({
          data: [
            site('mine', 'owner'),
            site('edited', 'editor'),
            site('viewed', 'viewer', {
              customDomain: 'live.example.com',
              customDomainLiveAt: new Date('2026-01-01'),
            }),
            // A custom domain that is not live yet may point anywhere.
            site('commented', 'commenter', {
              customDomain: 'notes.example.com',
              customDomainLiveAt: null,
            }),
          ],
        }),
      },
    },
  },
}));

afterEach(cleanup);

describe('Nav project switcher', () => {
  it('the project switcher links reader sites to the site URL and publisher sites to the dashboard', () => {
    render(<Nav>me</Nav>);
    const link = (name: string) =>
      screen
        .getAllByRole('link')
        .find((a) => a.textContent === name) as HTMLAnchorElement;

    expect(link('mine')).toHaveAttribute('href', '/site/mine/settings');
    expect(link('mine')).not.toHaveAttribute('target');
    expect(link('edited')).toHaveAttribute('href', '/site/edited/history');

    expect(link('viewed')).toHaveAttribute('href', 'http://live.example.com');
    expect(link('viewed')).toHaveAttribute('target', '_blank');
    expect(link('commented')).toHaveAttribute(
      'href',
      'http://commented-sub.flowershow.local',
    );
    expect(link('commented')).toHaveAttribute('target', '_blank');
  });
});
