/**
 * Sandbox CSP for restricted-site files streamed from `/api/raw`: user
 * content must not run scripts or reach the app origin's capabilities.
 */
export const RESTRICTED_SANDBOX_CSP =
  "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'";

/**
 * Response headers for a file streamed from a restricted (gated) site:
 * browser-private caching, no MIME sniffing, and a sandbox CSP (skipped for
 * PDFs, which a sandbox would stop the browser viewer from rendering).
 */
export function restrictedFileHeaders(
  contentType: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  };
  const isPdf = contentType?.toLowerCase().startsWith('application/pdf');
  if (!isPdf) headers['Content-Security-Policy'] = RESTRICTED_SANDBOX_CSP;
  return headers;
}
