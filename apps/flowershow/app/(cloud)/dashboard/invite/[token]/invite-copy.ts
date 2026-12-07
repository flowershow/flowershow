import type { SiteMemberRole } from '@prisma/client';
import { siteInviteVerb } from '@/emails/site-invite';

export type InviteState =
  | 'ok'
  | 'not_found'
  | 'expired'
  | 'lapsed'
  | 'inviter_lost_access'
  | 'owner'
  | 'email_mismatch'
  | 'email_untrusted'
  | 'already_member';

export type InviteView = {
  state: InviteState;
  siteId?: string;
  projectName?: string;
  ownerUsername?: string;
  inviterName?: string;
  role?: SiteMemberRole;
  invitedEmail?: string;
  landing?: string;
};

/**
 * "Ada invited you to view notes", naming whoever sent the invite (owner or
 * admin) and what the role allows. Used by the invite page and the dashboard
 * banner.
 */
export function inviteTitle(invite: {
  inviterName?: string;
  ownerUsername?: string;
  projectName?: string;
  role?: SiteMemberRole;
}): string {
  const verb = siteInviteVerb(invite.role ?? 'VIEWER');
  // No inviter name (their account is gone): name the owner instead.
  const from = invite.inviterName ?? invite.ownerUsername ?? 'Someone';
  return `${from} invited you to ${verb} ${invite.projectName}`;
}

/**
 * The message for each non-actionable invite state. `ok` has no message (it
 * renders the Accept form); `already_member` renders a link instead.
 */
export function inviteMessage(
  view: InviteView,
  signedInEmail?: string | null,
): string | null {
  switch (view.state) {
    case 'ok':
    case 'already_member':
      return null;
    case 'email_mismatch':
      return `This invite was sent to ${view.invitedEmail}. You are signed in as ${signedInEmail ?? 'a different account'}.`;
    case 'email_untrusted':
      return `Confirm ${view.invitedEmail} by signing in with an email link`;
    case 'expired':
      return `This invite has expired. Ask ${view.inviterName ?? view.ownerUsername} to invite you again.`;
    case 'lapsed':
      return "This site is no longer on Premium, so the invite can't be used. Ask the owner.";
    case 'inviter_lost_access':
      return 'This invite is no longer valid. Ask for a new invite.';
    case 'owner':
      return 'You own this site.';
    case 'not_found':
      return 'This invite link is not valid. It may have been revoked.';
  }
}

export const ACCEPT_FAILED_MESSAGE =
  "We couldn't accept the invite. Please try again.";
