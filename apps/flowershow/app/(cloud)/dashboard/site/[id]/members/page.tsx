import { notFound } from 'next/navigation';
import MembersPanel from '@/components/dashboard/members-panel';
import { getEntitlements } from '@/lib/entitlements';
import { toResult } from '@/lib/member-action-result';
import { isMembersOnly } from '@/lib/privacy-mode';
import type { InvitableRole } from '@/lib/site-authz';
import { api } from '@/trpc/server';

export default async function SiteMembersPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const siteId = decodeURIComponent(id);

  const site = await api.site.getById.query({ id: siteId });
  if (!site) notFound();
  const data = await api.siteMember.list.query({ siteId });

  const invite = async (email: string, role: InvitableRole) => {
    'use server';
    return toResult(() =>
      api.siteMember.invite.mutate({ siteId, email, role }),
    );
  };
  const setRole = async (userId: string, role: InvitableRole) => {
    'use server';
    return toResult(() =>
      api.siteMember.setRole.mutate({ siteId, userId, role }),
    );
  };
  const revokeInvite = async (inviteId: string) => {
    'use server';
    return toResult(() =>
      api.siteMember.revokeInvite.mutate({ siteId, inviteId }),
    );
  };
  const remove = async (userId: string) => {
    'use server';
    return toResult(() => api.siteMember.remove.mutate({ siteId, userId }));
  };
  const leave = async () => {
    'use server';
    return toResult(() => api.siteMember.leave.mutate({ siteId }));
  };

  return (
    <div className="mt-6 flex flex-col space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
          Members
        </h2>
        <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
          Admins manage settings and members and can invite people. Editors
          publish and moderate annotations. Commenters read and leave notes;
          viewers read. Only the owner can change an admin, billing, the domain
          or delete the site.
        </p>
      </div>
      <MembersPanel
        role={data.role}
        owner={data.owner}
        members={data.members}
        invites={'invites' in data ? data.invites : []}
        isPremium={getEntitlements(site).isPaid}
        defaultInviteRole={
          isMembersOnly(site.privacyMode) ? 'VIEWER' : 'EDITOR'
        }
        actions={{ invite, setRole, revokeInvite, remove, leave }}
      />
    </div>
  );
}
