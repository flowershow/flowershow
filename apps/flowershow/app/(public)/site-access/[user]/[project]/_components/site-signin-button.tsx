/**
 * Sign in with a Flowershow account instead of the visitor password. `href` is
 * the site host's own `/_flowershow/site/signin?return=…`; the handshake comes
 * back to the same page.
 */
export function SiteSignInButton({ href }: { href: string }) {
  return (
    <div className="mt-6 border-t border-stone-200 pt-6">
      <p className="text-sm text-stone-600">
        Have an account on this site? Sign in instead of using the password.
      </p>
      <a
        href={href}
        className="mt-3 flex h-10 w-full items-center justify-center rounded-md border border-stone-200 bg-white text-sm font-medium text-stone-600 transition-colors duration-75 hover:bg-stone-50 active:bg-stone-100"
      >
        Sign in
      </a>
    </div>
  );
}
