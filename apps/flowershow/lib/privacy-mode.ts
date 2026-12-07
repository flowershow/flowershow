/**
 * True when a site is not public (PASSWORD today, MEMBERS later). Unknown or
 * missing modes count as restricted (fail closed). Use this for every "is this
 * site not public?" check instead of comparing to 'PASSWORD'; the stray-literal
 * test in privacy-mode.test.ts enforces it. Edge-safe: no imports.
 */
export function isRestricted(privacyMode: string | null | undefined): boolean {
  return privacyMode !== 'PUBLIC';
}

/**
 * True when only invited people can read the site (the MEMBERS mode). The one
 * place the mode name is compared; the stray-literal test enforces it.
 */
export function isMembersOnly(privacyMode: string | null | undefined): boolean {
  return privacyMode === 'MEMBERS';
}
