import type { UpgradeTarget } from '@/lib/upgrade-events';
import { UpgradeLink } from './upgrade-prompt';

/**
 * The label on a setting the site can't use yet. With `upgrade` (the site's
 * Billing section) it is a link; only the owner has that section, so callers
 * leave `upgrade` out for everyone else.
 */
export default function PlanBadge({
  label,
  upgrade,
  setting,
}: {
  label?: string;
  upgrade?: UpgradeTarget;
  setting?: string;
}) {
  const className =
    'flex shrink-0 flex-col justify-center rounded-full border px-3 text-xs font-medium text-stone-600 dark:text-zinc-300';

  if (!upgrade) {
    return (
      <div className={`${className} py-0.5`}>
        <span className="whitespace-nowrap">
          {label ?? 'Available on premium plan'}
        </span>
      </div>
    );
  }
  return (
    <UpgradeLink
      href={upgrade.href}
      prompt={{
        source: 'locked_setting',
        plan: 'PREMIUM',
        siteCount: upgrade.siteCount,
        setting,
      }}
      className={`${className} py-1 underline underline-offset-2 hover:border-stone-400 hover:text-stone-900 dark:hover:border-zinc-500 dark:hover:text-zinc-100`}
    >
      <span className="whitespace-nowrap">
        {label ?? 'Get this with Premium'}
      </span>
    </UpgradeLink>
  );
}
