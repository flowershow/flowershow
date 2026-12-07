/**
 * Site-host paths of the sign-in handshake (every role). Underscore prefix
 * like `/_login`, `/_og`. No imports, so client components can use them
 * (`lib/site-owner-session` pulls in jose).
 */
export const SITE_PATHS = {
  signin: '/_flowershow/site/signin',
  callback: '/_flowershow/site/callback',
  me: '/_flowershow/site/me',
  signout: '/_flowershow/site/signout',
} as const;
