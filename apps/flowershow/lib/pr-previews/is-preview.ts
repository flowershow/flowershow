/**
 * True for a pull request preview: a temporary site owned by the live site's
 * owner. Anonymous sites, the other temporary sites, have an `anonymousOwnerId`,
 * so callers must select both fields.
 */
export function isPrPreview(site: {
  isTemporary?: boolean | null;
  anonymousOwnerId?: string | null;
}): boolean {
  return !!site.isTemporary && !site.anonymousOwnerId;
}
