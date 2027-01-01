'use client';

import type { SiteMemberRole } from '@prisma/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import LeaveSiteButton from '@/components/dashboard/leave-site-button';
import { UpgradeLink } from '@/components/dashboard/upgrade-prompt';
import type { MemberActionResult } from '@/lib/member-action-result';
import {
  canManageMember,
  INVITABLE_ROLES,
  type InvitableRole,
} from '@/lib/site-authz';
import type { UpgradeTarget } from '@/lib/upgrade-events';

interface Member {
  userId: string;
  username: string;
  name: string | null;
  email?: string | null;
  role: SiteMemberRole;
  createdAt: Date | string;
}

interface Invite {
  id: string;
  email: string;
  role: SiteMemberRole;
  expiresAt: Date | string;
  createdAt: Date | string;
}

interface MembersPanelProps {
  // Only owners and admins reach this panel (`siteMember.list` is admin-only).
  role: 'owner' | 'admin';
  owner: { username: string };
  members: Member[];
  invites: Invite[];
  isPremium: boolean;
  /** The site's Billing section, for its owner. */
  upgrade?: UpgradeTarget;
  /** The invite form's starting role: Viewer on a members-only site, else Editor. */
  defaultInviteRole: InvitableRole;
  /** The site opens with a password, which a removed member may still know. */
  hasPassword: boolean;
  actions: {
    invite: (email: string, role: InvitableRole) => Promise<MemberActionResult>;
    setRole: (
      userId: string,
      role: InvitableRole,
    ) => Promise<MemberActionResult>;
    revokeInvite: (inviteId: string) => Promise<MemberActionResult>;
    remove: (userId: string) => Promise<MemberActionResult>;
    leave: () => Promise<MemberActionResult>;
  };
}

const ROLE_LABEL: Record<SiteMemberRole, string> = {
  ADMIN: 'Admin',
  EDITOR: 'Editor',
  COMMENTER: 'Commenter',
  VIEWER: 'Viewer',
};

const isInvitable = (r: string): r is InvitableRole =>
  (INVITABLE_ROLES as readonly string[]).includes(r);

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1 text-sm hover:bg-stone-50 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-900';

const selectClass =
  'rounded-md border border-stone-300 py-1 pl-2 pr-8 text-sm disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-950';

const listClass =
  'divide-y divide-stone-100 rounded-md border border-stone-200 bg-white dark:divide-zinc-800 dark:border-zinc-700 dark:bg-zinc-950';

const mutedClass = 'text-xs text-stone-500 dark:text-zinc-400';

const formatDate = (d: Date | string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(d));

export default function MembersPanel({
  role,
  owner,
  members,
  invites,
  isPremium,
  upgrade,
  defaultInviteRole,
  hasPassword,
  actions,
}: MembersPanelProps) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  // Null until picked, so the default follows a change to Everyone else below.
  const [pickedRole, setPickedRole] = useState<InvitableRole | null>(null);
  const inviteRole = pickedRole ?? defaultInviteRole;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (
    key: string,
    action: () => Promise<MemberActionResult>,
    done: string,
    onDone?: () => void,
  ) => {
    setBusy(key);
    setError(null);
    let result: MemberActionResult;
    try {
      result = await action();
    } catch {
      result = { error: 'Something went wrong. Please try again.' };
    } finally {
      setBusy(null);
    }
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success(done);
    if (onDone) onDone();
    else router.refresh();
  };

  const isOwner = role === 'owner';
  const sorted = [...members].sort((a, b) =>
    a.username.localeCompare(b.username),
  );

  return (
    <div className="flex flex-col space-y-8">
      <section className="flex flex-col space-y-2">
        <h3 className="text-sm font-semibold text-stone-800 dark:text-zinc-100">
          Invite someone
        </h3>
        {!isPremium && (
          <p className="text-sm text-stone-500 dark:text-zinc-400">
            Inviting people needs Premium. You can still remove members and
            revoke invites.
            {members.length > 0 &&
              ' Members can’t sign in to read or edit this site until Premium is renewed.'}
            {upgrade && (
              <>
                {' '}
                <UpgradeLink
                  href={upgrade.href}
                  prompt={{
                    source: 'site_access',
                    plan: 'PREMIUM',
                    siteCount: upgrade.siteCount,
                    setting: 'invite',
                  }}
                  className="underline hover:text-stone-700 dark:hover:text-zinc-200"
                >
                  See plans
                </UpgradeLink>
              </>
            )}
          </p>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              'invite',
              () => actions.invite(email, inviteRole),
              'Invite sent',
              () => {
                setEmail('');
                setPickedRole(null);
                router.refresh();
              },
            );
          }}
        >
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            disabled={!isPremium}
            className="w-72 rounded-md border border-stone-300 px-3 py-1 text-sm dark:border-zinc-600 dark:bg-zinc-950"
          />
          <select
            aria-label="Role"
            value={inviteRole}
            onChange={(e) => {
              if (isInvitable(e.target.value)) setPickedRole(e.target.value);
            }}
            disabled={!isPremium}
            className={selectClass}
          >
            {INVITABLE_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className={buttonClass}
            disabled={!isPremium || busy === 'invite'}
          >
            Invite
          </button>
        </form>
      </section>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <section className="flex flex-col space-y-2">
        <h3 className="text-sm font-semibold text-stone-800 dark:text-zinc-100">
          Members
        </h3>
        <ul className={listClass}>
          <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <span>{owner.username}</span>
            <span className={mutedClass}>Owner</span>
          </li>
          {sorted.map((m) => {
            const manageable = canManageMember(role, m.role);
            const options = INVITABLE_ROLES.filter((r) =>
              canManageMember(role, m.role, r),
            );
            return (
              <li
                key={m.userId}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <span>
                  {m.username}
                  {m.name ? ` (${m.name})` : ''}
                  {m.email ? (
                    <span className={`ml-2 ${mutedClass}`}>{m.email}</span>
                  ) : null}
                </span>
                <span className="flex items-center gap-3">
                  {manageable && isInvitable(m.role) ? (
                    <select
                      aria-label={`Role for ${m.username}`}
                      value={m.role}
                      disabled={busy === `role:${m.userId}`}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (!isInvitable(next) || next === m.role) return;
                        run(
                          `role:${m.userId}`,
                          () => actions.setRole(m.userId, next),
                          'Role changed',
                        );
                      }}
                      className={selectClass}
                    >
                      {options.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={mutedClass}>{ROLE_LABEL[m.role]}</span>
                  )}
                  {manageable && (
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy === `remove:${m.userId}`}
                      onClick={() => {
                        if (
                          hasPassword &&
                          !window.confirm(
                            `Remove ${m.username}? They can still open the site if they know the password.${isPremium ? ' To keep them out, change the password too.' : ''}`,
                          )
                        )
                          return;
                        run(
                          `remove:${m.userId}`,
                          () => actions.remove(m.userId),
                          'Member removed',
                        );
                      }}
                    >
                      Remove
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      {invites.length > 0 && (
        <section className="flex flex-col space-y-2">
          <h3 className="text-sm font-semibold text-stone-800 dark:text-zinc-100">
            Pending invites
          </h3>
          <ul className={listClass}>
            {invites.map((i) => (
              <li
                key={i.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <span>
                  {i.email}
                  <span className={`ml-2 ${mutedClass}`}>
                    {ROLE_LABEL[i.role]}, expires {formatDate(i.expiresAt)}
                  </span>
                </span>
                {canManageMember(role, i.role) && (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy === `revoke:${i.id}`}
                    onClick={() =>
                      run(
                        `revoke:${i.id}`,
                        () => actions.revokeInvite(i.id),
                        'Invite revoked',
                      )
                    }
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!isOwner && <LeaveSiteButton leave={actions.leave} />}
    </div>
  );
}
