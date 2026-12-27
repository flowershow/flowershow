import { isFrontmatterDate, safeDate } from '@/lib/utils';

/** Frontmatter keys that state when a page was last updated, best first. */
const UPDATED_KEYS = ['updated', 'lastUpdated', 'modified', 'lastmod'];

/** `iso` is a calendar day; `text` is frontmatter that is not a date. */
export type LastUpdated = { iso: string } | { text: string };

/** The calendar day a frontmatter or database value names, as written. */
function calendarDay(value: unknown): string | null {
  if (typeof value === 'number') return null;
  const written =
    typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] : null;
  if (written) return safeDate(written) ? written : null;
  const date = safeDate(value);
  if (!date) return null;
  if (value instanceof Date) return date.toISOString().slice(0, 10);
  // "30 Nov 2026" parses as local midnight: read the local day back
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The "Updated" date for a page header, or undefined to show none. Opt-in
 * (`showLastUpdated`, page over site). Frontmatter states it; otherwise it is
 * the day we saw the file's content change (`Blob.contentUpdatedAt`), hidden
 * unless that is after the page's own `date`.
 */
export function resolveLastUpdated({
  metadata,
  siteConfig,
  contentUpdatedAt,
}: {
  metadata: Record<string, unknown> | null | undefined;
  siteConfig: { showLastUpdated?: boolean } | null | undefined;
  /** A Date, or a string once it has been through `unstable_cache`. */
  contentUpdatedAt: Date | string | null | undefined;
}): LastUpdated | undefined {
  const enabled = metadata?.showLastUpdated ?? siteConfig?.showLastUpdated;
  if (enabled !== true) return undefined;

  for (const key of UPDATED_KEYS) {
    const value = metadata?.[key];
    if (!isFrontmatterDate(value)) continue;
    const iso = calendarDay(value);
    return iso ? { iso } : { text: String(value) };
  }

  const iso = calendarDay(safeDate(contentUpdatedAt));
  if (!iso) return undefined;
  const published = isFrontmatterDate(metadata?.date)
    ? calendarDay(metadata.date)
    : null;
  return published && iso <= published ? undefined : { iso };
}
