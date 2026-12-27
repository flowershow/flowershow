import type { LastUpdated } from '@/lib/last-updated';
import { formatLongDate } from '@/lib/listing/dates';

/** "Updated 30 November 2026" in the page or post header. */
export function UpdatedDate({
  updated,
  locale,
}: {
  updated: LastUpdated;
  locale: string;
}) {
  return (
    <span className="page-header-updated">
      Updated{' '}
      {'iso' in updated ? (
        <time dateTime={updated.iso}>
          {formatLongDate(updated.iso, locale)}
        </time>
      ) : (
        <span>{updated.text}</span>
      )}
    </span>
  );
}
