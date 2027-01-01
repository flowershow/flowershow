import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MembersPanel from './members-panel';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

afterEach(cleanup);

const ok = async () => ({});
const actions = {
  invite: vi.fn(ok),
  setRole: vi.fn(ok),
  revokeInvite: vi.fn(ok),
  remove: vi.fn(ok),
  leave: vi.fn(ok),
};
const members = [
  {
    userId: 'u-admin',
    username: 'alice',
    name: null,
    role: 'ADMIN' as const,
    createdAt: '2026-11-01',
  },
  {
    userId: 'u-editor',
    username: 'eve',
    name: null,
    email: 'eve@example.com',
    role: 'EDITOR' as const,
    createdAt: '2026-11-02',
  },
  {
    userId: 'u-commenter',
    username: 'cora',
    name: null,
    role: 'COMMENTER' as const,
    createdAt: '2026-11-03',
  },
  {
    userId: 'u-viewer',
    username: 'vic',
    name: null,
    role: 'VIEWER' as const,
    createdAt: '2026-11-04',
  },
];
const invites = [
  {
    id: 'i-admin',
    email: 'a@example.com',
    role: 'ADMIN' as const,
    expiresAt: '2026-12-20',
    createdAt: '2026-12-01',
  },
  {
    id: 'i-editor',
    email: 'e@example.com',
    role: 'EDITOR' as const,
    expiresAt: '2026-12-20',
    createdAt: '2026-12-01',
  },
];

function renderPanel(
  role: 'owner' | 'admin',
  defaultInviteRole: 'VIEWER' | 'EDITOR' = 'EDITOR',
  hasPassword = false,
  isPremium = true,
) {
  return render(
    <MembersPanel
      role={role}
      defaultInviteRole={defaultInviteRole}
      owner={{ username: 'olly' }}
      members={members}
      invites={invites}
      isPremium={isPremium}
      hasPassword={hasPassword}
      actions={actions}
    />,
  );
}

const row = (text: string) => screen.getByText(text).closest('li')!;

describe('MembersPanel', () => {
  it('owner sees a role dropdown for admins and editors', () => {
    renderPanel('owner');
    expect(
      screen.getByRole('combobox', { name: 'Role for alice' }),
    ).toHaveValue('ADMIN');
    expect(screen.getByRole('combobox', { name: 'Role for eve' })).toHaveValue(
      'EDITOR',
    );
    expect(
      within(row('alice')).getByRole('button', { name: 'Remove' }),
    ).toBeTruthy();
    expect(
      within(row('a@example.com')).getByRole('button', { name: 'Revoke' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Leave site' })).toBeNull();
  });

  it('admin sees a dropdown for viewers, commenters and editors; admins and the owner are plain text', () => {
    renderPanel('admin');
    for (const [name, value] of [
      ['cora', 'COMMENTER'],
      ['vic', 'VIEWER'],
    ]) {
      const select = screen.getByRole('combobox', { name: `Role for ${name}` });
      expect(select).toHaveValue(value);
      expect(
        within(select)
          .getAllByRole('option')
          .map((o) => o.getAttribute('value')),
      ).toEqual(['VIEWER', 'COMMENTER', 'EDITOR', 'ADMIN']);
    }
    expect(
      screen.queryByRole('combobox', { name: 'Role for alice' }),
    ).toBeNull();
    expect(within(row('alice')).getByText('Admin')).toBeTruthy();
    expect(within(row('alice')).queryByRole('button')).toBeNull();
    expect(within(row('olly')).getByText('Owner')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Role for eve' })).toBeTruthy();
    expect(
      within(row('eve')).getByRole('button', { name: 'Remove' }),
    ).toBeTruthy();
    // Invites: an admin may revoke an editor invite but not an admin one.
    expect(within(row('a@example.com')).queryByRole('button')).toBeNull();
    expect(
      within(row('e@example.com')).getByRole('button', { name: 'Revoke' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leave site' })).toBeTruthy();
  });

  it.each(['owner', 'admin'] as const)('%s sees member emails', (role) => {
    renderPanel(role);
    expect(within(row('eve')).getByText('eve@example.com')).toBeTruthy();
  });

  it('on a password site, removing someone first says the password still works', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const remove = () =>
      fireEvent.click(
        within(row('vic')).getByRole('button', { name: 'Remove' }),
      );
    actions.remove.mockClear();

    renderPanel('owner', 'EDITOR', true);
    remove();
    expect(confirm.mock.calls[0]?.[0]).toMatch(/if they know the password/);
    expect(actions.remove).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    remove();
    expect(actions.remove).toHaveBeenCalledWith('u-viewer');
    cleanup();

    confirm.mockClear();
    renderPanel('owner');
    remove();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('without Premium, says members have no access and leaves out changing the password', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPanel('owner', 'EDITOR', true, false);
    expect(
      screen.getByText(/Members can’t sign in .* until Premium is renewed/),
    ).toBeTruthy();
    fireEvent.click(within(row('vic')).getByRole('button', { name: 'Remove' }));
    expect(confirm.mock.calls[0]?.[0]).toMatch(/if they know the password\.$/);
    confirm.mockRestore();
  });

  it('invite role picker lists Viewer, Commenter, Editor, Admin with the given default', () => {
    for (const role of ['owner', 'admin'] as const) {
      for (const defaultRole of ['VIEWER', 'EDITOR'] as const) {
        renderPanel(role, defaultRole);
        const picker = screen.getByRole('combobox', { name: 'Role' });
        expect(picker).toHaveValue(defaultRole);
        expect(
          within(picker)
            .getAllByRole('option')
            .map((o) => [o.getAttribute('value'), o.textContent]),
        ).toEqual([
          ['VIEWER', 'Viewer'],
          ['COMMENTER', 'Commenter'],
          ['EDITOR', 'Editor'],
          ['ADMIN', 'Admin'],
        ]);
        cleanup();
      }
    }
  });
});

describe('MembersPanel on a site without Premium', () => {
  const panel = (props: { isPremium: boolean; upgrade?: { href: string } }) => (
    <MembersPanel
      role="owner"
      owner={{ username: 'olga' }}
      members={[]}
      invites={[]}
      defaultInviteRole="EDITOR"
      hasPassword={false}
      actions={actions}
      {...props}
    />
  );
  const link = () => screen.queryByRole('link', { name: 'See plans' });

  it('links the note to Billing only when given somewhere to go', () => {
    const upgrade = { href: '/site/s1/settings#billing' };
    const { rerender } = render(panel({ isPremium: false, upgrade }));
    expect(link()?.getAttribute('href')).toBe(upgrade.href);

    rerender(panel({ isPremium: false }));
    expect(screen.getByText(/Inviting people needs Premium/)).toBeTruthy();
    expect(link()).toBeNull();

    rerender(panel({ isPremium: true, upgrade }));
    expect(link()).toBeNull();
  });
});
