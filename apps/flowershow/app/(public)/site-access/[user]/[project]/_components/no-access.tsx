import { SwitchAccountButton } from './switch-account-button';

/**
 * The visitor is signed in to this site with an account that cannot read it:
 * not a member, or a member of a site whose Premium has lapsed. Never shows
 * the account's email: this page is on the site's origin, where the site's own
 * HTML could read it. Offers **Use a different account**.
 */
export function NoAccess({
  lapsed,
  siteId,
  returnPath,
}: {
  lapsed: boolean;
  siteId: string;
  returnPath: string;
}) {
  return (
    <div className="text-sm text-stone-600">
      <p>
        {lapsed
          ? "This site's Premium has lapsed, so only its owner can read it right now."
          : "You're signed in, but this account doesn't have access to this site. Ask the person who runs it."}
      </p>
      <p className="mt-3">
        <SwitchAccountButton siteId={siteId} returnPath={returnPath} />
      </p>
    </div>
  );
}
