import type { SiteMemberRole } from '@prisma/client';
import { Button, Heading, Link, Markdown, Text } from '@react-email/components';
import { EmailLayout } from './components/email-layout';

/** The roles an invite email can name. */
export type SiteInviteRole = SiteMemberRole;

const INVITE_VERB: Readonly<Record<SiteMemberRole, string>> = {
  VIEWER: 'view',
  COMMENTER: 'comment on',
  EDITOR: 'edit',
  ADMIN: 'help run',
};

/** What the invite lets someone do: view, comment on, edit or help run a site. */
export function siteInviteVerb(role: SiteMemberRole): string {
  return INVITE_VERB[role];
}

/** The subject and preview line, shared with the router. */
export function siteInviteSubject(
  inviterName: string,
  projectName: string,
  role: SiteInviteRole,
): string {
  // "a Flowershow site", not "on Flowershow": "comment on notes on Flowershow" reads badly.
  return `${inviterName} invited you to ${siteInviteVerb(role)} ${projectName}, a Flowershow site`;
}

interface SiteInviteEmailProps {
  inviterName: string;
  projectName: string;
  role: SiteInviteRole;
  acceptUrl: string;
}

export function SiteInviteEmail({
  inviterName = 'Someone',
  projectName = 'my-site',
  role = 'VIEWER',
  acceptUrl = 'https://flowershow.app/invite/token',
}: SiteInviteEmailProps) {
  const verb = siteInviteVerb(role);
  return (
    <EmailLayout
      previewText={siteInviteSubject(inviterName, projectName, role)}
    >
      <Heading className="text-2xl font-bold text-[#1a1a1a] m-0 mb-4">
        {`You're invited to ${verb} a site`}
      </Heading>
      {/* User-controlled values are JSX text (escaped), never Markdown. */}
      <Text className="text-base leading-[26px] text-[#484848]">
        <strong>{inviterName}</strong>
        {` invited you to ${verb} `}
        <strong>{projectName}</strong>, a Flowershow site.
      </Text>
      <Button
        className="bg-black rounded-md text-white text-base text-center block py-3 px-6 my-6"
        href={acceptUrl}
      >
        Accept invite
      </Button>
      <Markdown
        markdownCustomStyles={{
          p: { fontSize: '16px', lineHeight: '26px', color: '#484848' },
          link: { color: '#000000', textDecoration: 'underline' },
        }}
      >
        {`This invite link expires in 14 days. Sign in with the email address this message was sent to in order to accept it. If you weren't expecting it, you can ignore this email.

— The Flowershow team`}
      </Markdown>
      <Text className="m-0 text-xs leading-5 text-[#6b7280]">
        Sent with{' '}
        <Link
          href="https://flowershow.app"
          className="text-[#6b7280] underline"
        >
          Flowershow
        </Link>
        . You can publish your own site too, free.
      </Text>
    </EmailLayout>
  );
}

export default SiteInviteEmail;
