import { SwitchAccountButton } from './switch-account-button';

/**
 * Shown on the password page when the visitor is signed in to this site with
 * an account that cannot read it (not a member, or a lapsed one). Never shows
 * the account's email: this page is on the site's origin, where the site's
 * own HTML could read it.
 */
export function SignedInAs({
  siteId,
  returnPath,
}: {
  siteId: string;
  returnPath: string;
}) {
  return (
    <div className="mt-6 border-t border-stone-200 pt-6 text-sm text-stone-600">
      <p>
        You&apos;re signed in, but this account doesn&apos;t have access to this
        site. Ask the person who runs it.
      </p>
      <p className="mt-3">
        <SwitchAccountButton siteId={siteId} returnPath={returnPath} />
      </p>
    </div>
  );
}
