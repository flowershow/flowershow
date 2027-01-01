import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mutate, site } = vi.hoisted(() => ({
  mutate: vi.fn(),
  site: { current: { id: 'site-1', privacyMode: 'PUBLIC' } },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/trpc/react', () => ({
  api: {
    site: {
      getById: {
        useQuery: () => ({
          data: site.current,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      setReadAccess: {
        useMutation: () => ({ mutate, isLoading: false }),
      },
    },
  },
}));

import ReadAccessForm from './read-access-form';

const PAID = { password: true, invited: true };
const UNPAID = { password: false, invited: false };
const MEMBERS_NOTE =
  'Only the people above can open the site. Giscus comments are off on a private site.';
const PREMIUM_NOTE = 'Closing your site or adding a password needs Premium.';

function radio(name: string) {
  return screen.getByRole('radio', { name }) as HTMLInputElement;
}

beforeEach(() => {
  mutate.mockReset();
  site.current = { id: 'site-1', privacyMode: 'PUBLIC' };
});
afterEach(cleanup);

describe('ReadAccessForm', () => {
  it('shows Everyone else with three options and the password field under the second', () => {
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    expect(screen.getByRole('group', { name: 'Everyone else' })).toBeTruthy();
    expect(
      screen.getAllByRole('radio').map((r) => r.closest('label')?.textContent),
    ).toEqual(['Can read', 'Can read with a password', 'Can’t read']);
    expect(radio('Can read').checked).toBe(true);
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.queryByText(PREMIUM_NOTE)).toBeNull();

    fireEvent.click(radio('Can read with a password'));
    const pw = screen.getByLabelText('New password') as HTMLInputElement;
    expect(pw.required).toBe(true);
    expect(screen.queryByText(MEMBERS_NOTE)).toBeNull();

    fireEvent.click(radio('Can’t read'));
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.getByText(MEMBERS_NOTE)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mutate).toHaveBeenCalledWith({
      id: 'site-1',
      mode: 'MEMBERS',
      password: undefined,
    });
  });

  it('sends the password only with Can read with a password', () => {
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    fireEvent.click(radio('Can read with a password'));
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'correct horse' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mutate).toHaveBeenCalledWith({
      id: 'site-1',
      mode: 'PASSWORD',
      password: 'correct horse',
    });
  });

  it('the password is optional when the site already has one', () => {
    site.current = { id: 'site-1', privacyMode: 'PASSWORD' };
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    expect(
      (screen.getByLabelText('New password') as HTMLInputElement).required,
    ).toBe(false);
  });

  it('warns that switching from the password to invited people cuts off password users', () => {
    const warning = /Everyone using the password will lose access/;
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    fireEvent.click(radio('Can’t read'));
    expect(screen.queryByText(warning)).toBeNull();
    cleanup();

    site.current = { id: 'site-1', privacyMode: 'PASSWORD' };
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(radio('Can’t read'));
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it('without Premium, the restricted options are disabled and say why', () => {
    render(<ReadAccessForm siteId="site-1" features={UNPAID} />);
    expect(radio('Can read').disabled).toBe(false);
    expect(radio('Can read with a password').disabled).toBe(true);
    expect(radio('Can’t read').disabled).toBe(true);
    expect(screen.getByText(PREMIUM_NOTE)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Save Changes',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('a lapsed restricted site may still be opened to everyone', () => {
    site.current = { id: 'site-1', privacyMode: 'MEMBERS' };
    render(<ReadAccessForm siteId="site-1" features={UNPAID} />);
    expect(radio('Can’t read').checked).toBe(true);
    fireEvent.click(radio('Can read'));
    expect(screen.getByText('This makes the whole site public.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mutate).toHaveBeenCalledWith({
      id: 'site-1',
      mode: 'PUBLIC',
      password: undefined,
    });
  });

  it('links the Premium note to Billing only when given somewhere to go', () => {
    const { rerender } = render(
      <ReadAccessForm
        siteId="site-1"
        features={UNPAID}
        upgrade={{ href: '/site/site-1/settings#billing' }}
      />,
    );
    expect(
      screen.getByRole('link', { name: 'See plans' }).getAttribute('href'),
    ).toBe('/site/site-1/settings#billing');

    rerender(<ReadAccessForm siteId="site-1" features={UNPAID} />);
    expect(screen.getByText(PREMIUM_NOTE)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();

    rerender(
      <ReadAccessForm
        siteId="site-1"
        features={PAID}
        upgrade={{ href: '/x' }}
      />,
    );
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });
});
