/**
 * True when a site is not public (PASSWORD today, MEMBERS later). Unknown or
 * missing modes count as restricted (fail closed). Use this for every "is this
 * site not public?" check instead of comparing to 'PASSWORD'; the stray-literal
 * test in privacy-mode.test.ts enforces it. Edge-safe: no imports.
 */
export function isRestricted(privacyMode: string | null | undefined): boolean {
  return privacyMode !== 'PUBLIC';
}
