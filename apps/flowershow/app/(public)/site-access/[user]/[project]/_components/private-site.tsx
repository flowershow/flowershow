/**
 * A members-only site, and the visitor is not signed in to it. Shows the site
 * name only and one **Sign in** link; `signinHref` is the site host's own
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
      <a
        href={signinHref}
        className="mt-8 flex h-10 w-full items-center justify-center rounded-md border border-stone-200 bg-white text-sm font-medium text-stone-600 transition-colors duration-75 hover:bg-stone-50 active:bg-stone-100"
      >
        Sign in
      </a>
    </>
  );
}
