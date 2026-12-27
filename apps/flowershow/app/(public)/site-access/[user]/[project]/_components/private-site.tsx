import { SignInLink } from './sign-in-link';

/**
 * A members-only site, and the visitor is not signed in to it. Shows the site
 * name only and one sign-in link; `signinHref` is the site host's own
 * `/_flowershow/site/signin?return=…`, so the handshake comes back here.
 */
export function PrivateSite({
  siteName,
  signinHref,
}: {
  siteName: string;
  signinHref: string;
}) {
  return (
    <>
      <h1 className="mt-6 text-center font-dashboard-heading text-3xl">
        This site is private
      </h1>
      <p className="mt-2 text-sm text-stone-600">{siteName}</p>
      <div className="mt-8">
        <SignInLink href={signinHref} />
      </div>
    </>
  );
}
