import { cleanup, render, screen, within } from '@testing-library/react';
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

function renderPanel(role: 'owner' | 'admin') {
  return render(
    <MembersPanel
      role={role}
      owner={{ username: 'olly' }}
      members={members}
      invites={invites}
      isPremium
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

  it('admin sees a dropdown for editors only; admins and the owner are plain text', () => {
    renderPanel('admin');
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

  it('invite form has a role picker with Editor (default) and Admin', () => {
    for (const role of ['owner', 'admin'] as const) {
      renderPanel(role);
      const picker = screen.getByRole('combobox', { name: 'Role' });
      expect(picker).toHaveValue('EDITOR');
      expect(
        within(picker)
          .getAllByRole('option')
          .map((o) => [o.getAttribute('value'), o.textContent]),
      ).toEqual([
        ['EDITOR', 'Editor'],
        ['ADMIN', 'Admin'],
      ]);
      cleanup();
    }
  });
});
