import { unstable_noStore as noStore } from 'next/cache';
import { getSiteUrl } from '@/lib/get-site-url';
import prisma from '@/server/db';

async function Sitemap() {
  noStore();

  // Only the URL fields: this reads every site on each /sitemap.xml hit.
  const sites = await prisma.site.findMany({
    // Pull request previews are unlisted: their addresses must not appear here.
    where: { privacyMode: 'PUBLIC', previewPrNumber: null },
    select: {
      customDomain: true,
      subdomain: true,
      projectName: true,
      updatedAt: true,
      user: { select: { username: true } },
    },
  });

  const sitemapUrls: Array<{ url: string; lastModified: Date }> = [];
  sites.forEach((site) => {
    if (site.customDomain) return;

    const siteUrl = getSiteUrl(site);

    sitemapUrls.push({
      url: `${siteUrl}/sitemap.xml`,
      lastModified: site.updatedAt,
    });
  });

  return sitemapUrls;
}

export default Sitemap;
