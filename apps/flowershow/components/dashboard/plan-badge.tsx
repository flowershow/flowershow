/**
 * The label on a setting the site can't use yet. With `href` (the site's
 * Billing section) it is a link; only the owner has that section, so callers
 * leave `href` out for everyone else.
 */
export default function PlanBadge({
  label = 'Available on premium plan',
  href,
}: {
  label?: string;
  href?: string;
}) {
  const className =
    'flex shrink-0 flex-col justify-center rounded-full border px-3 text-xs font-medium text-stone-600 dark:text-zinc-300';
  const text = <span className="whitespace-nowrap">{label}</span>;

  if (!href) return <div className={`${className} py-0.5`}>{text}</div>;
  return (
    <a
      href={href}
      className={`${className} py-1 underline underline-offset-2 hover:border-stone-400 hover:text-stone-900 dark:hover:border-zinc-500 dark:hover:text-zinc-100`}
    >
      {text}
    </a>
  );
}
