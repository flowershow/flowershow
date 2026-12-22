import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const EMAIL = 'reader@example.com';

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({
  redirect: (to: string) => redirect(to),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// The visitor-password cookie the request carries, if any.
let visitorCookieValue: string | undefined;
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'notes.test.localhost' })),
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'site_access_site-1' && visitorCookieValue
        ? { name, value: visitorCookieValue }
        : undefined,
  })),
}));
// Any visitor cookie presented here verifies.
vi.mock('jose', () => ({ jwtVerify: vi.fn(async () => ({ payload: {} })) }));
vi.mock('@/styles/fonts-dashboard', () => ({
  fontBrand: { variable: '' },
  fontDashboardBody: { variable: '' },
  fontDashboardHeading: { variable: '' },
}));
vi.mock('@/lib/get-site', () => ({ getSite: vi.fn() }));
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));
vi.mock('@/lib/protected-card-source', () => ({
  loadProtectedCardSource: vi.fn(async () => ({ dbConfig: null })),
}));
vi.mock('@/lib/custom-domain-redirect', () => ({
  markCustomDomainLive: vi.fn(async () => {}),
}));
vi.mock('@/lib/db/internal', () => ({
  internalGetSiteById: vi.fn(async () => ({ id: 'site-1', tokenVersion: 1 })),
}));
vi.mock('@/trpc/server', () => ({
  api: { site: { getSiteBranding: { query: vi.fn(async () => null) } } },
}));
// The account's email is one query away; the page must never make it.
vi.mock('@/server/db', () => ({
  default: { user: { findUnique: vi.fn(async () => ({ email: EMAIL })) } },
}));

import { getSite } from '@/lib/get-site';
import type { SiteRole } from '@/lib/site-authz';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import LoginPage from './page';

const site = (privacyMode: string) => ({
  id: 'site-1',
  projectName: 'notes',
  privacyMode,
});

async function renderPage(returnTo = '/secret') {
  const ui = await LoginPage({
    params: Promise.resolve({ user: 'alice', project: 'notes' }),
    searchParams: Promise.resolve({ returnTo }),
  });
  return render(ui).container;
}

const as = (role: SiteRole | null) =>
  vi.mocked(getSiteViewer).mockResolvedValue({ userId: 'u-1', role });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSiteViewer).mockResolvedValue(null);
  visitorCookieValue = undefined;
});
afterEach(cleanup);

describe('/_login on a MEMBERS site', () => {
  it('signed out: "This site is private" with one sign-in link back to the page', async () => {
    vi.mocked(getSite).mockResolvedValue(site('MEMBERS') as never);
    const page = await renderPage();

    expect(page.querySelector('h1')?.textContent).toBe('This site is private');
    expect(page.textContent).toContain('notes');
    const links = page.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe('Sign in or sign up');
    expect(links[0]?.getAttribute('href')).toBe(
      '/_flowershow/site/signin?return=%2Fsecret',
    );
    expect(page.querySelector('input[type="password"]')).toBeNull();
  });

  it('signed in without access: the no-access text and Use a different account, never the email', async () => {
    vi.mocked(getSite).mockResolvedValue(site('MEMBERS') as never);
    as(null);
    const page = await renderPage();

    expect(page.textContent).toContain(
      "You're signed in, but this account doesn't have access to this site. Ask the person who runs it.",
    );
    expect(page.querySelector('button')?.textContent).toBe(
      'Use a different account',
    );
    expect(page.querySelector('input[type="password"]')).toBeNull();
    expect(page.innerHTML).not.toContain(EMAIL);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('a lapsed member sees the lapsed text and Use a different account, never the email', async () => {
    vi.mocked(getSite).mockResolvedValue(site('MEMBERS') as never);
    as('lapsed');
    const page = await renderPage();

    expect(page.textContent).toContain(
      "This site's Premium has lapsed, so only its owner can read it right now.",
    );
    expect(page.textContent).not.toContain("You're signed in");
    expect(page.querySelector('button')?.textContent).toBe(
      'Use a different account',
    );
    expect(page.innerHTML).not.toContain(EMAIL);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('a visitor-cookie holder still sees "This site is private" and is not redirected', async () => {
    vi.mocked(getSite).mockResolvedValue(site('MEMBERS') as never);
    visitorCookieValue = 'valid.visitor.jwt';
    const page = await renderPage();

    expect(redirect).not.toHaveBeenCalled();
    expect(page.querySelector('h1')?.textContent).toBe('This site is private');
  });

  it('a reader goes straight back to the page', async () => {
    vi.mocked(getSite).mockResolvedValue(site('MEMBERS') as never);
    as('viewer');
    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT /secret');
  });
});

describe('/_login on a PASSWORD site', () => {
  it('keeps the password form; a signed-in non-member sees the no-access text, never the email', async () => {
    vi.mocked(getSite).mockResolvedValue(site('PASSWORD') as never);
    as(null);
    const page = await renderPage();

    expect(page.querySelector('input[type="password"]')).not.toBeNull();
    expect(page.textContent).toContain(
      "You're signed in, but this account doesn't have access to this site.",
    );
    expect(page.innerHTML).not.toContain(EMAIL);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('a lapsed member gets the plain no-access text, not the lapsed one: the password still works', async () => {
    vi.mocked(getSite).mockResolvedValue(site('PASSWORD') as never);
    as('lapsed');
    const page = await renderPage();

    expect(page.querySelector('input[type="password"]')).not.toBeNull();
    expect(page.textContent).toContain(
      "You're signed in, but this account doesn't have access to this site.",
    );
    expect(page.textContent).not.toContain('Premium has lapsed');
  });

  it('a visitor-cookie holder goes straight back to the page', async () => {
    vi.mocked(getSite).mockResolvedValue(site('PASSWORD') as never);
    visitorCookieValue = 'valid.visitor.jwt';
    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT /secret');
  });

  it('signed out: the password and the invite as two separate ways in', async () => {
    vi.mocked(getSite).mockResolvedValue(site('PASSWORD') as never);
    const page = await renderPage();

    const password = page.querySelector('[aria-labelledby="with-password"]');
    const invited = page.querySelector('[aria-labelledby="with-invite"]');
    expect(password?.querySelector('input[type="password"]')).not.toBeNull();
    expect(password?.querySelector('a')).toBeNull();
    // The label is tied to the field, for clicks and screen readers.
    expect(screen.getByLabelText('Visitor password')).toBe(
      password?.querySelector('input'),
    );
    const link = invited?.querySelector('a');
    expect(link?.textContent).toBe('Sign in or sign up');
    expect(link?.getAttribute('href')).toBe(
      '/_flowershow/site/signin?return=%2Fsecret',
    );
    expect(invited?.textContent).toContain(
      'Use the email address you were invited with.',
    );
  });
});
