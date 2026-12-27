/** Resolves when the site's latest publish has been processed; throws if it failed. */
export async function waitForPublish(
  siteId: string,
  { attempts = 60, intervalMs = 1000 } = {},
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await fetch(`/api/sites/id/${siteId}/status`);
    if (!response.ok) {
      throw new Error('Failed to check processing status');
    }
    const status = await response.json();
    if (status.status === 'complete') return;
    if (status.status === 'error') {
      throw new Error(status.errors?.[0]?.error || 'Processing failed');
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Processing timeout - please refresh to check your site');
}
