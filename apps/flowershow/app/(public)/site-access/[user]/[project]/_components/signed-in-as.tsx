import { SwitchAccountButton } from './switch-account-button';

/**
 * Shown on the password page when the visitor is signed in to this site with
 * an account that cannot read it (not a member, or a lapsed one).
 */
export function SignedInAs({
  email,
  siteId,
  returnPath,
}: {
  email: string | null;
  siteId: string;
  returnPath: string;
}) {
  return (
    <p className="mt-6 border-t border-stone-200 pt-6 text-sm text-stone-600">
      Signed in as {email ?? 'an account'}; this account isn&apos;t a member of
      this site. Enter the password or{' '}
      <SwitchAccountButton siteId={siteId} returnPath={returnPath} />.
    </p>
  );
}
