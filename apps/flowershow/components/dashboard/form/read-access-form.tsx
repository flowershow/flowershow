'use client';
import clsx from 'clsx';
import { ExternalLinkIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { UpgradeLink } from '@/components/dashboard/upgrade-prompt';
import LoadingDots from '@/components/icons/loading-dots';
import { isMembersOnly, isRestricted } from '@/lib/privacy-mode';
import type { UpgradeTarget } from '@/lib/upgrade-events';
import { api } from '@/trpc/react';
import { PasswordInput } from '../password-input';

type ReadMode = 'PUBLIC' | 'PASSWORD' | 'MEMBERS';

const PASSWORD_PATTERN = /^(?=.{8,128}$)[!-~](?:[ -~]*[!-~])?$/;

/**
 * Everyone else: what someone who isn't invited can do (Who can read). The server (`site.setReadAccess`) enforces the
 * role and the plan; this only renders. An unpaid site may always pick
 * Anyone, so a site restricted before Premium lapsed can still be opened.
 */
export default function ReadAccessForm({
  siteId,
  features,
  upgrade,
}: {
  siteId: string;
  features: { password: boolean; invited: boolean };
  /** The site's Billing section, for its owner. */
  upgrade?: UpgradeTarget;
}) {
  const {
    data: site,
    isLoading: isLoadingData,
    refetch,
  } = api.site.getById.useQuery({ id: siteId });

  const router = useRouter();
  const dbMode = site?.privacyMode as ReadMode | undefined;
  const [mode, setMode] = useState<ReadMode>('PUBLIC');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    if (dbMode) setMode(dbMode);
  }, [dbMode]);

  const showPassword = mode === 'PASSWORD';
  // A stored hash exists only while the site is on the password, so any
  // switch to it needs a new one.
  const passwordRequired = showPassword && dbMode !== 'PASSWORD';

  const passwordIsValid = useMemo(
    () => PASSWORD_PATTERN.test(newPassword),
    [newPassword],
  );

  const setReadAccess = api.site.setReadAccess.useMutation({
    onSuccess: async () => {
      toast.success('Access updated.');
      setNewPassword('');
      await refetch();
      // The people list on the same page depends on the mode.
      router.refresh();
    },
    onError: (error) => {
      toast.error(error.message);
      if ((error as any).data?.code === 'UNAUTHORIZED') {
        setTimeout(() => signOut(), 3000);
      }
    },
  });

  const pending = isLoadingData || setReadAccess.isLoading;
  const changed = !!dbMode && mode !== dbMode;
  const canSave = changed || (showPassword && passwordIsValid);
  const options: Array<{
    value: ReadMode;
    label: string;
    disabled: boolean;
  }> = [
    { value: 'PUBLIC', label: 'Can read', disabled: false },
    {
      value: 'PASSWORD',
      label: 'Can read with a password',
      disabled: !features.password,
    },
    {
      value: 'MEMBERS',
      label: 'Can’t read',
      disabled: !features.invited,
    },
  ];

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!site) return;

    if (showPassword && (passwordRequired || newPassword) && !passwordIsValid) {
      toast.error(
        'Set a valid password first (8–128 characters, no leading/trailing spaces).',
      );
      return;
    }
    setReadAccess.mutate({
      id: site.id,
      mode,
      password: showPassword && newPassword ? newPassword : undefined,
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="isolate rounded-lg border border-stone-200 bg-white dark:border-zinc-700 dark:bg-zinc-950"
    >
      <fieldset
        className="relative flex flex-col space-y-4 p-5 sm:p-10"
        disabled={pending}
      >
        {/* The visible heading is the page's, beside People with access. */}
        <legend className="sr-only">Everyone else</legend>

        {(!features.password || !features.invited) && (
          <p className="text-sm text-stone-500 dark:text-zinc-400">
            Closing your site or adding a password needs Premium.
            {upgrade && (
              <>
                {' '}
                <UpgradeLink
                  href={upgrade.href}
                  prompt={{
                    source: 'site_access',
                    plan: 'PREMIUM',
                    siteCount: upgrade.siteCount,
                    setting: 'privacy',
                  }}
                  className="underline hover:text-stone-700 dark:hover:text-zinc-200"
                >
                  See plans
                </UpgradeLink>
              </>
            )}
          </p>
        )}

        <div className="space-y-3">
          {options.map((option) => (
            <div key={option.value} className="space-y-2">
              <label
                className={clsx(
                  'flex items-center gap-3 text-sm',
                  option.disabled
                    ? 'cursor-not-allowed text-stone-400 dark:text-zinc-500'
                    : 'cursor-pointer text-stone-800 dark:text-zinc-100',
                )}
              >
                <input
                  type="radio"
                  name="readAccess"
                  value={option.value}
                  // Nothing selected until the site's own mode has loaded.
                  checked={!!dbMode && mode === option.value}
                  disabled={option.disabled}
                  onChange={() => setMode(option.value)}
                  className="h-4 w-4 border-stone-300 text-indigo-600 focus:ring-indigo-600 dark:border-zinc-600"
                />
                {option.label}
              </label>

              {option.value === mode && showPassword && (
                <div className="pl-7">
                  <PasswordInput
                    label="New password"
                    minLength={8}
                    maxLength={128}
                    required={passwordRequired}
                    pattern={PASSWORD_PATTERN.source}
                    helpText="8–128 printable characters. No leading/trailing spaces. Note: We never store plaintext. You won’t be able to “view” it later — only replace it."
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={!features.password}
                    value={newPassword}
                  />
                </div>
              )}

              {option.value === mode &&
                mode === 'PUBLIC' &&
                !!dbMode &&
                isRestricted(dbMode) && (
                  <p
                    role="status"
                    className="pl-7 text-sm text-amber-700 dark:text-amber-400"
                  >
                    This makes the whole site public.
                  </p>
                )}

              {option.value === mode && isMembersOnly(mode) && (
                <p className="pl-7 text-sm text-stone-500 dark:text-zinc-400">
                  Only the people above can open the site. Giscus comments are
                  off on a private site.
                </p>
              )}

              {option.value === mode &&
                isMembersOnly(mode) &&
                dbMode === 'PASSWORD' && (
                  <p
                    role="status"
                    className="pl-7 text-sm text-amber-700 dark:text-amber-400"
                  >
                    Everyone using the password will lose access. Invite the
                    people who should keep it.
                  </p>
                )}
            </div>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col items-center justify-center space-y-4 rounded-b-lg border-t border-stone-200 bg-stone-50 px-5 py-3 dark:border-zinc-700 dark:bg-zinc-950 sm:flex-row sm:justify-between sm:space-x-4 sm:space-y-0 sm:px-10">
        <a
          className="w-full text-sm text-stone-500 underline dark:text-zinc-400"
          href="https://flowershow.app/docs/reference/private-sites"
        >
          Learn more
          <ExternalLinkIcon className="inline h-4" />
        </a>

        <button
          type="submit"
          className={clsx(
            'flex h-8 w-32 shrink-0 items-center justify-center space-x-2 rounded-md border px-2 py-1 text-sm transition-all focus:outline-none sm:h-10',
            !canSave || pending
              ? 'cursor-not-allowed border-stone-200 bg-stone-100 text-stone-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-500'
              : 'border-black bg-black text-white hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200',
          )}
          disabled={!canSave || pending}
        >
          {pending ? <LoadingDots color="#808080" /> : <p>Save Changes</p>}
        </button>
      </div>
    </form>
  );
}
