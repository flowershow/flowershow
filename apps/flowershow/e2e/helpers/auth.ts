import type { BrowserContext } from '@playwright/test';
import { encode } from 'next-auth/jwt';

/** The dashboard (cloud) host. */
export const CLOUD = `http://${process.env.NEXT_PUBLIC_CLOUD_DOMAIN || 'cloud.flowershow.local:3000'}`;

export type E2EUser = {
  id: string;
  username: string;
  email: string;
  name: string;
};

/**
 * Sign `user` in for every request from `context` (the browser and
 * `page.request`): set the next-auth session cookie a real sign-in would,
 * encoded with the server's NEXTAUTH_SECRET.
 */
export async function signInAs(
  context: BrowserContext,
  user: E2EUser,
): Promise<void> {
  const token = await encode({
    token: {
      sub: user.id,
      id: user.id,
      name: user.name,
      email: user.email,
      username: user.username,
      role: 'USER',
    },
    secret: process.env.NEXTAUTH_SECRET as string,
  });
  const cookieDomain = `.${new URL(CLOUD).hostname.split('.').slice(-2).join('.')}`;
  await context.addCookies([
    {
      name: 'next-auth.session-token',
      value: token,
      domain: cookieDomain,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
}
