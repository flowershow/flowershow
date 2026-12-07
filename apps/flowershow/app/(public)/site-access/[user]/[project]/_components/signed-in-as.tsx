import { NoAccess } from './no-access';

/**
 * Shown under the password form when the visitor is signed in to this site
 * with an account that cannot read it (not a member, or a lapsed one). Same
 * text and button as the members-only no-access page; never the email.
 */
export function SignedInAs({
  lapsed,
  siteId,
  returnPath,
}: {
  lapsed: boolean;
  siteId: string;
  returnPath: string;
}) {
  return (
    <div className="mt-6 border-t border-stone-200 pt-6">
      <NoAccess lapsed={lapsed} siteId={siteId} returnPath={returnPath} />
    </div>
  );
}
