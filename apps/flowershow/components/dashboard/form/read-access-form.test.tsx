import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mutate, site } = vi.hoisted(() => ({
  mutate: vi.fn(),
  site: { current: { id: 'site-1', privacyMode: 'PUBLIC' } },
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
  'Only people you invite on the Members tab can read. Giscus comments are off on a private site.';
const PREMIUM_NOTE = 'Invited readers and the password need Premium';

function radio(name: string) {
  return screen.getByRole('radio', { name }) as HTMLInputElement;
}

beforeEach(() => {
  mutate.mockReset();
  site.current = { id: 'site-1', privacyMode: 'PUBLIC' };
});
afterEach(cleanup);

describe('ReadAccessForm', () => {
  it('shows Who can read with three options and the password field under the second', () => {
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    expect(screen.getByRole('group', { name: 'Who can read' })).toBeTruthy();
    expect(
      screen.getAllByRole('radio').map((r) => r.closest('label')?.textContent),
    ).toEqual(['Anyone', 'Anyone with the password', 'Only invited people']);
    expect(radio('Anyone').checked).toBe(true);
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.queryByText(PREMIUM_NOTE)).toBeNull();

    fireEvent.click(radio('Anyone with the password'));
    const pw = screen.getByLabelText('New password') as HTMLInputElement;
    expect(pw.required).toBe(true);
    expect(screen.queryByText(MEMBERS_NOTE)).toBeNull();

    fireEvent.click(radio('Only invited people'));
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.getByText(MEMBERS_NOTE)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mutate).toHaveBeenCalledWith({
      id: 'site-1',
      mode: 'MEMBERS',
      password: undefined,
    });
  });

  it('sends the password only with Anyone with the password', () => {
    render(<ReadAccessForm siteId="site-1" features={PAID} />);
    fireEvent.click(radio('Anyone with the password'));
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

  it('without Premium, the restricted options are disabled and say why', () => {
    render(<ReadAccessForm siteId="site-1" features={UNPAID} />);
    expect(radio('Anyone').disabled).toBe(false);
    expect(radio('Anyone with the password').disabled).toBe(true);
    expect(radio('Only invited people').disabled).toBe(true);
    expect(screen.getByText(PREMIUM_NOTE)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Save Changes',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('a lapsed restricted site may still choose Anyone', () => {
    site.current = { id: 'site-1', privacyMode: 'MEMBERS' };
    render(<ReadAccessForm siteId="site-1" features={UNPAID} />);
    expect(radio('Only invited people').checked).toBe(true);
    fireEvent.click(radio('Anyone'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mutate).toHaveBeenCalledWith({
      id: 'site-1',
      mode: 'PUBLIC',
      password: undefined,
    });
  });
});
