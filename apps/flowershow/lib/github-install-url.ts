import { env } from '@/env.mjs';

/**
 * Where a person installs the GitHub App, or changes which repositories it can
 * read. Points at our own /api/github-app/install route, which mints the
 * single-use state and sets its nonce cookie on the cloud host before
 * redirecting to GitHub. The installation is linked to the Flowershow account
 * signed in there. `suggestedTargetId` is a GitHub account id to preselect.
 */
export function githubAppInstallUrl(suggestedTargetId?: string): string {
  const secure =
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  const url = new URL(
    '/api/github-app/install',
    `${secure ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
  );
  if (suggestedTargetId) {
    url.searchParams.set('suggested_target_id', suggestedTargetId);
  }
  return url.toString();
}
