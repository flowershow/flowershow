/** Tell the app about a build (or ask for the nightly check). Throws on failure. */
export async function reportToApp(env, body) {
  if (!env.NEXTJS_APP_URL || !env.INTERNAL_API_SECRET) return;
  const response = await fetch(`${env.NEXTJS_APP_URL}/api/internal/previews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-secret': env.INTERNAL_API_SECRET,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Preview report failed: ${response.status}`);
  }
}
