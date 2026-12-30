export function generateId() {
  const timestamp = Date.now().toString(36);
  const random = crypto.randomUUID().replace(/-/g, '').substring(0, 16);
  return `c${timestamp}${random}`;
}

// A one-letter file name would match inside ordinary words of the message.
function maskValue(message, value, placeholder) {
  if (typeof value !== 'string' || value.length < 3) return message;
  return message.replaceAll(value, placeholder);
}

/**
 * The error message with the parts that differ per site, file, repository,
 * branch or record replaced by placeholders, so the same failure always reads
 * the same.
 */
export function maskErrorMessage(message, { siteId, path, repository } = {}) {
  // The path goes first: it may itself contain the site id or an id-like name.
  let masked = maskValue(message, path, '<path>');
  masked = maskValue(masked, siteId, '<site>');
  // API URLs before the bare name: this rule expects `owner/repo` and would
  // take the next URL segment along with a `<repo>` that is already there.
  masked = masked.replace(/\/repos\/[^/\s]+\/[^/\s?#]+/g, '/repos/<repo>');
  masked = maskValue(masked, repository, '<repo>');
  masked = masked
    .replace(/\/git\/trees\/[^?\s]+/g, '/git/trees/<branch>')
    // UUIDs on their own: their middle groups are too short for the next rule.
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')
    .replace(/[0-9a-z]{8,}/gi, (run) => (/\d/.test(run) ? '<id>' : run))
    // Sizes and other numbers. Same placeholder as above, so a number reads
    // the same whatever its length. HTTP status codes have 3 digits and stay.
    .replace(/\d{4,}/g, '<id>');
  // `u`: count whole characters, so the cut never leaves half an emoji.
  return masked.match(/^.{0,200}/su)[0];
}

/**
 * PostHog drops a `$exception` event without `$exception_list`, and by default
 * groups by type and message, which would open one issue per site or file.
 */
function exceptionProperties(properties, level) {
  const source = properties.source || 'worker';
  const type = properties.error_name || 'Error';
  const value = String(properties.error_message ?? '');
  return {
    ...properties,
    $exception_list: [
      { type, value, mechanism: { handled: true, synthetic: false } },
    ],
    $exception_level: level,
    $exception_fingerprint: `${source}:${type}:${maskErrorMessage(value, properties)}`,
    $issue_name: `${source}: ${type}`,
  };
}

/** `level: 'warning'` for a report of something that did not fail. */
export async function captureError(env, properties, { level = 'error' } = {}) {
  if (!env.POSTHOG_KEY) return;
  try {
    const host = env.POSTHOG_HOST || 'https://eu.i.posthog.com';
    await fetch(`${host}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: env.POSTHOG_KEY,
        event: '$exception',
        distinct_id: 'system',
        properties: exceptionProperties(properties, level),
      }),
      // Called on the ack path: a slow PostHog must not hold up the batch
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Never let PostHog errors affect the worker
  }
}
