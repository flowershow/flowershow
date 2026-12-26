import type { Prisma } from '@prisma/client';
import { SiteCreatedEmail } from '@/emails/site-created';
import { sendEmail } from '@/lib/email';
import { startedPublishing } from '@/lib/new-account';
import { SITE_CONFIG_DEFAULTS } from '@/lib/site-config';
import { siteCreateAllowed } from '@/lib/site-create-limit';
import { siteApiUrl } from '@/lib/site-host';
import { reconcileAfterSiteChange } from '@/lib/site-plans';
import { buildSubdomain, ensureUniqueSubdomain } from '@/lib/site-subdomain';
import { createSiteCollection } from '@/lib/typesense';
import prisma from '@/server/db';

type Owner = {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
};

/** Connect the new site to a GitHub repository from the start. */
type GitHubSource = Pick<
  Prisma.SiteUncheckedCreateInput,
  'ghRepository' | 'ghBranch' | 'rootDir' | 'installationRepositoryId'
>;

/** The steps after a site row exists. Safe to repeat. */
export async function finishSiteSetup(
  userId: string,
  siteId: string,
): Promise<void> {
  await createSiteCollection(siteId);
  await reconcileAfterSiteChange(userId, siteId);
  await startedPublishing(userId);
}

/**
 * Create a site for a signed-in user over the REST API: unique subdomain,
 * hourly limit, search collection, account plan and the "site is live" email.
 * `siteName` must be validated and free. Null when the user is over the limit.
 */
export async function createUserSite(
  owner: Owner,
  siteName: string,
  github: GitHubSource = {},
) {
  const subdomain = await ensureUniqueSubdomain(
    buildSubdomain(siteName, owner.username),
    (candidate) =>
      prisma.site
        .findFirst({ where: { subdomain: candidate }, select: { id: true } })
        .then(Boolean),
  );
  if (!(await siteCreateAllowed(owner.id))) return null;

  const site = await prisma.site.create({
    data: {
      projectName: siteName,
      subdomain,
      userId: owner.id,
      configJson: SITE_CONFIG_DEFAULTS,
      ...github,
    },
    select: {
      id: true,
      projectName: true,
      subdomain: true,
      customDomain: true,
      customDomainLiveAt: true,
      userId: true,
      createdAt: true,
    },
  });
  await finishSiteSetup(owner.id, site.id);

  if (owner.email) {
    await sendEmail({
      to: owner.email,
      subject: `Your site "${siteName}" is live!`,
      react: SiteCreatedEmail({
        userName: owner.name?.split(' ')[0] || 'there',
        siteUrl: siteApiUrl(site),
        projectName: siteName,
      }),
    });
  }
  return site;
}
