/**
 * Sign in with a Flowershow account. One link for signing in and signing up:
 * the account login page creates the account when the address is new. A new
 * account only gets in if its address was invited, so the text says which
 * address to use. `href` is the site host's own
 * `/_flowershow/site/signin?return=…`; the handshake comes back to the page.
 */
export function SignInLink({ href }: { href: string }) {
  return (
    <>
      <p className="text-sm text-stone-600">
        Use the email address you were invited with. No account yet? Signing up
        is free.
      </p>
      <a
        href={href}
        className="mt-6 flex h-10 w-full items-center justify-center rounded-md border border-black bg-black text-sm font-medium text-white transition-colors duration-75 hover:bg-stone-800 active:bg-stone-700"
      >
        Sign in or sign up
      </a>
    </>
  );
}
