'use client';

import { useState } from 'react';
import { env } from '@/env.mjs';

// Client copy of SITE_PATHS.signout: lib/site-owner-session imports jose.
const SITE_SIGNOUT_PATH = '/_flowershow/site/signout';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const cloud = `${isSecure ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;

/**
 * **Use a different account**: clears the site cookie on this host, then signs
 * out of the account on the cloud host (NextAuth asks to confirm) and comes
 * back through authorize. That call carries no `state`, so authorize restarts
 * sign-in at this site's own signin. The `callbackUrl` is on the cloud origin
 * because NextAuth only follows first-party hosts.
 */
export function SwitchAccountButton({
  siteId,
  returnPath,
}: {
  siteId: string;
  returnPath: string;
}) {
  const [busy, setBusy] = useState(false);

  async function switchAccount() {
    setBusy(true);
    await fetch(SITE_SIGNOUT_PATH, {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => {});
    const authorize = `${cloud}/api/sites/id/${encodeURIComponent(siteId)}/owner/authorize?return=${encodeURIComponent(returnPath)}`;
    window.location.assign(
      `${cloud}/api/auth/signout?callbackUrl=${encodeURIComponent(authorize)}`,
    );
  }

  return (
    <button
      type="button"
      onClick={switchAccount}
      disabled={busy}
      className="font-medium text-stone-900 underline underline-offset-2 hover:text-stone-600 disabled:opacity-50"
    >
      Use a different account
    </button>
  );
}
