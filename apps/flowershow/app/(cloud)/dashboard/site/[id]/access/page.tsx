import { notFound } from 'next/navigation';
import ReadAccessForm from '@/components/dashboard/form/read-access-form';
import MembersPanel from '@/components/dashboard/members-panel';
import { getEntitlements } from '@/lib/entitlements';
import { Feature, isFeatureEnabled } from '@/lib/feature-flags';
import { toResult } from '@/lib/member-action-result';
import { isMembersOnly } from '@/lib/privacy-mode';
import type { InvitableRole } from '@/lib/site-authz';
import { api } from '@/trpc/server';

export default async function SiteAccessPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const siteId = decodeURIComponent(id);

  const site = await api.site.getById.query({ id: siteId });
  if (!site) notFound();
  const data = await api.siteMember.list.query({ siteId });
  // Only the owner has a Billing section to go to.
  const isPremium = getEntitlements(site).isPaid;
  const upgrade =
    data.role === 'owner'
      ? {
          href: `/site/${site.id}/settings#billing`,
          // Only for analytics, so the page does without it if it fails.
          siteCount: isPremium
            ? undefined
            : await api.stripe.getSiteBillingStatus
                .query({ siteId: site.id })
                .then((status) => status?.siteCount)
                .catch(() => undefined),
        }
      : undefined;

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
          People with access
        </h2>
        <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
          They sign in with their own account, no password needed. Admins manage
          settings and members and can invite people. Editors publish and
          moderate annotations. Commenters read and leave notes; viewers read.
          Only the owner can change an admin, billing, the domain or delete the
          site.
        </p>
      </div>
      <MembersPanel
        role={data.role}
        owner={data.owner}
        members={data.members}
        invites={'invites' in data ? data.invites : []}
        isPremium={isPremium}
        upgrade={upgrade}
        defaultInviteRole={
          isMembersOnly(site.privacyMode) ? 'VIEWER' : 'EDITOR'
        }
        hasPassword={site.privacyMode === 'PASSWORD'}
        actions={{ invite, setRole, revokeInvite, remove, leave }}
      />
      <div className="pt-6">
        <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
          Everyone else
        </h2>
        <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
          What people you haven&apos;t invited can do.
        </p>
      </div>
      <ReadAccessForm
        siteId={site.id}
        upgrade={upgrade}
        features={{
          password: isFeatureEnabled(Feature.PasswordProtection, site),
          invited: isFeatureEnabled(Feature.InvitedReaders, site),
        }}
      />
    </div>
  );
}
