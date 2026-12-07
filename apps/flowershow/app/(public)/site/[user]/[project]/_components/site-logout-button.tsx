'use client';

import { LogOutIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';

// Client copy of SITE_PATHS.signout: lib/site-owner-session imports jose.
const SITE_SIGNOUT_PATH = '/_flowershow/site/signout';

/**
 * Sign out of a restricted site on this host: clears the visitor password
 * cookie and the site-session cookie (whichever the visitor holds), then
 * re-renders, which sends them to the sign-in page.
 */
export default function SiteAuthButton({
  siteId,
  sitename,
}: {
  siteId: string;
  sitename: string;
}) {
  const router = useRouter();

  const handleSignOutFromSite = async () => {
    await Promise.all([
      fetch(`/api/sites/id/${siteId}/logout`, {
        method: 'POST',
        credentials: 'include',
      }),
      fetch(SITE_SIGNOUT_PATH, {
        method: 'POST',
        credentials: 'same-origin',
      }),
    ]).catch(() => {});
    router.refresh();
  };

  return (
    <button
      onClick={handleSignOutFromSite}
      type="button"
      className="visitor-logout-button"
      title={`Sign out from ${sitename}`}
    >
      <LogOutIcon aria-hidden="true" className="visitor-logout-button-icon" />
    </button>
  );
}
