import { defineCloudflareConfig } from '@opennextjs/cloudflare';

// No incremental cache, tag cache or queue: site data is cached by content
// version (lib/cf/versioned-cache.ts), so nothing is ever revalidated.
export default {
  ...defineCloudflareConfig({}),
  buildCommand: 'npx next build',
};
