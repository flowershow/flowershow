import type { ReactNode } from 'react';

/**
 * The two ways into a password site, as equals: the shared password, or an
 * account that was invited. Side by side from `md`, stacked below it.
 */
export function PasswordOrInvite({
  password,
  invited,
}: {
  password: ReactNode;
  invited: ReactNode;
}) {
  return (
    <div className="mt-10 grid gap-8 text-left md:grid-cols-[1fr_auto_1fr]">
      <section aria-labelledby="with-password">
        <h2 id="with-password" className="font-dashboard-heading text-lg">
          I have the password
        </h2>
        <div className="mt-2">{password}</div>
      </section>
      <div
        aria-hidden="true"
        className="flex items-center gap-3 text-xs uppercase text-stone-500 md:flex-col"
      >
        <span className="h-px flex-1 bg-stone-200 md:h-auto md:w-px" />
        or
        <span className="h-px flex-1 bg-stone-200 md:h-auto md:w-px" />
      </div>
      <section aria-labelledby="with-invite">
        <h2 id="with-invite" className="font-dashboard-heading text-lg">
          I&apos;ve been invited
        </h2>
        <div className="mt-2">{invited}</div>
      </section>
    </div>
  );
}
