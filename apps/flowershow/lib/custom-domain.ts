import type { SiteDomain, SiteDomainRecord } from '@flowershow/api-contract';
import type { Plan, Prisma, PrismaClient } from '@prisma/client';
import { env } from '@/env.mjs';
import {
  addDomainToVercel,
  checkDomain,
  getConfigResponse,
  getDomainResponse,
  getDomainVariant,
  getSubdomain,
  isReservedDomain,
  removeDomainAndVariantFromVercelProject,
  setDomainRedirect,
  validDomainRegex,
} from '@/lib/domains';
import { Feature, getEntitlements } from '@/lib/entitlements';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { normalizeHost, siteApiUrl } from '@/lib/site-host';
import type { DomainConfigResponse } from '@/lib/types';
import prisma from '@/server/db';

/**
 * Setting, removing and describing a site's custom domain, shared by the
 * dashboard (tRPC `site.update`) and `/api/sites/id/:siteId/domain`. Callers
 * check that the user owns the site.
 *
 * A domain always travels with its twin (`www.example.com` and `example.com`):
 * Vercel serves one and redirects the other to it. So a pair belongs to one
 * site at a time, and every claim or removal of a pair holds the same lock,
 * including while it talks to Vercel.
 */

type Db = Pick<PrismaClient, '$transaction' | 'site'>;

type DomainSite = {
  id: string;
  plan: Plan | null;
  customDomain: string | null;
  customDomainLiveAt: Date | null;
};

export type SetDomainErrorCode =
  | 'invalid_domain'
  | 'premium_required'
  | 'domain_in_use'
  | 'domain_busy'
  | 'domain_refused';

export type SetDomainResult =
  | { ok: true; domain: string; previousDomain: string | null }
  | { ok: false; code: SetDomainErrorCode; message: string };

const onVercel = () => env.NEXT_PUBLIC_VERCEL_ENV === 'production';

const fail = (code: SetDomainErrorCode, message: string): SetDomainResult => ({
  ok: false,
  code,
  message,
});

const PREMIUM_REQUIRED = fail(
  'premium_required',
  'Custom domains require a Premium plan',
);

const canHaveDomain = (site: { plan: Plan | null }) =>
  getEntitlements(site).features.has(Feature.CustomDomain);

function isValidDomain(domain: string): boolean {
  if (validDomainRegex.test(domain)) return true;
  // Local development serves custom domains from *.localhost:3000.
  return !onVercel() && /^[a-z0-9.-]+\.localhost(:\d+)?$/.test(domain);
}

/** Any site other than `exceptSiteId` holding `domain` or its twin, whatever case it was saved in. */
function pairHeldWhere(domain: string, exceptSiteId?: string) {
  return {
    ...(exceptSiteId && { id: { not: exceptSiteId } }),
    OR: [domain, getDomainVariant(domain)].map((host) => ({
      customDomain: { equals: host, mode: 'insensitive' as const },
    })),
  };
}

/** Transaction-scoped lock on the pair `domain` belongs to. */
const lockKey = (domain: string) =>
  `custom-domain:${domain.startsWith('www.') ? domain.slice(4) : domain}`;

/** Take the pair's lock, or say that someone else has it. */
async function tryLockPair(
  tx: Prisma.TransactionClient,
  domain: string,
): Promise<boolean> {
  const [row] = await tx.$queryRaw<
    { locked: boolean }[]
  >`SELECT pg_try_advisory_xact_lock(hashtext(${lockKey(domain)})) AS locked`;
  return row?.locked === true;
}

export async function setCustomDomain(
  site: DomainSite,
  rawDomain: string,
  { db = prisma, resetLive = false }: { db?: Db; resetLive?: boolean } = {},
): Promise<SetDomainResult> {
  const domain = normalizeHost(rawDomain);

  if (!canHaveDomain(site)) return PREMIUM_REQUIRED;
  if (!isValidDomain(domain)) {
    return fail(
      'invalid_domain',
      'That is not a valid domain. Enter just the name, such as docs.example.com, without https:// or a path.',
    );
  }
  // Users get an auto-assigned subdomain on our site domain; they must not be
  // able to claim one of our own domains as a "custom domain".
  if (isReservedDomain(domain)) {
    return fail(
      'invalid_domain',
      'This domain is not available. Please enter a domain you own.',
    );
  }

  let result: SetDomainResult;
  try {
    result = await db.$transaction(
      async (tx): Promise<SetDomainResult> => {
        // One change per site and per pair at a time. Don't queue: this
        // holds a database connection while it talks to Vercel. NO KEY keeps
        // publishes unblocked.
        const rows =
          await tx.$executeRaw`SELECT 1 FROM "Site" WHERE id = ${site.id} FOR NO KEY UPDATE SKIP LOCKED`;
        if (rows === 0 || !(await tryLockPair(tx, domain))) {
          return fail(
            'domain_busy',
            'This domain is being changed right now. Try again in a minute.',
          );
        }
        // Work from what is saved now: the caller's copy may be stale.
        const current = await tx.site.findUnique({
          where: { id: site.id },
          select: {
            id: true,
            plan: true,
            customDomain: true,
            customDomainLiveAt: true,
          },
        });
        if (!current || !canHaveDomain(current)) return PREMIUM_REQUIRED;

        const holder = await tx.site.findFirst({
          where: pairHeldWhere(domain, site.id),
          select: { id: true },
        });
        if (holder) {
          return fail(
            'domain_in_use',
            `${domain} (with or without www) is already used by another Flowershow site. Remove it there first. If you own the domain and that site isn't yours, contact support@flowershow.app.`,
          );
        }

        // Vercel first, database second. The site keeps its old domain until
        // the new one is in place, so a refusal needs nothing undone. When
        // switching between www and bare, both names serve until the commit.
        if (onVercel() && !(await ensureOnVercel(domain, null))) {
          return fail(
            'domain_refused',
            `Our hosting provider would not add ${domain}, so nothing was changed. Try again in a few minutes. If it keeps failing, contact support@flowershow.app.`,
          );
        }

        const previousDomain = current.customDomain;
        const unchanged =
          previousDomain !== null && normalizeHost(previousDomain) === domain;
        await tx.site.update({
          where: { id: site.id },
          data: {
            customDomain: domain,
            // Visitors are redirected to the domain only once a page has been
            // opened through it, so a new domain starts as not live.
            customDomainLiveAt:
              unchanged && !resetLive ? current.customDomainLiveAt : null,
          },
        });
        return { ok: true, domain, previousDomain };
      },
      // Up to three Vercel calls of at most 5 s each.
      { maxWait: 5_000, timeout: 20_000 },
    );
  } catch (error) {
    // P2028: the transaction could not start, or ran out of time.
    if ((error as { code?: string } | null)?.code !== 'P2028') throw error;
    log('Setting a custom domain timed out', SeverityNumber.ERROR, {
      siteId: site.id,
      domain,
    });
    return fail(
      'domain_refused',
      `Setting ${domain} took too long. The site keeps the domain it had. Try again in a minute.`,
    );
  }

  // Release checks for holders itself, so a www/bare switch keeps both names.
  if (result.ok && onVercel()) {
    await redirectTwin(site.id, domain);
    if (
      result.previousDomain &&
      normalizeHost(result.previousDomain) !== domain
    ) {
      await releaseCustomDomain(result.previousDomain);
    }
  }
  return result;
}

/** Remove the site's custom domain. Fine when it has none. */
export async function removeCustomDomain(
  site: Pick<DomainSite, 'id'>,
  { db = prisma }: { db?: Db } = {},
): Promise<void> {
  const domain = await db.$transaction(
    async (tx) => {
      // Waits for a change in progress, so the domain that one saves is the
      // one that goes.
      await tx.$executeRaw`SELECT 1 FROM "Site" WHERE id = ${site.id} FOR NO KEY UPDATE`;
      const current = await tx.site.findUnique({
        where: { id: site.id },
        select: { customDomain: true },
      });
      await tx.site.update({
        where: { id: site.id },
        data: { customDomain: null, customDomainLiveAt: null },
      });
      return current?.customDomain;
    },
    { timeout: 25_000 },
  );
  if (domain && onVercel()) await releaseCustomDomain(domain);
}

/**
 * Take a domain a site has given up, and its twin, off the Vercel project,
 * unless a site holds either of them now. Call it after the database write
 * that gave the domain up, and only in production.
 */
export async function releaseCustomDomainOrThrow(
  rawDomain: string,
): Promise<void> {
  const domain = normalizeHost(rawDomain);
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(domain)}))`;
      const holder = await tx.site.findFirst({
        where: pairHeldWhere(domain),
        select: { id: true },
      });
      if (holder) return;
      const results = await removeDomainAndVariantFromVercelProject(domain);
      for (const { error } of results) {
        if (error && error.code !== 'not_found') {
          log(
            'Vercel refused to remove a custom domain',
            SeverityNumber.ERROR,
            {
              domain,
              code: String(error.code),
              error: String(error.message),
            },
          );
        }
      }
    },
    // Up to 20 s for a change that holds the lock, then up to three Vercel calls
    // of 5 s.
    { timeout: 37_000 },
  );
}

/**
 * Same, but only log a failure: the database is already right, and a leftover
 * on Vercel is harmless.
 */
export async function releaseCustomDomain(domain: string): Promise<void> {
  try {
    await releaseCustomDomainOrThrow(domain);
  } catch (error) {
    log('Vercel domain removal failed', SeverityNumber.ERROR, {
      domain,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Point the twin at the domain, once the site has it. A courtesy: the site
 * works without it. Skipped when the site gave the domain up meanwhile.
 */
async function redirectTwin(siteId: string, domain: string): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        if (!(await tryLockPair(tx, domain))) return;
        const holds = await tx.site.findFirst({
          where: { id: siteId, customDomain: domain },
          select: { id: true },
        });
        if (holds) await ensureOnVercel(getDomainVariant(domain), domain);
      },
      { timeout: 20_000 },
    );
  } catch (error) {
    log('Redirecting the www or bare twin failed', SeverityNumber.ERROR, {
      domain,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Make Vercel serve `domain` (`redirect` null) or redirect it. It may already
 * be there in the other role, after a site switched between www and bare.
 */
async function ensureOnVercel(
  domain: string,
  redirect: string | null,
): Promise<boolean> {
  try {
    let result: { error?: { code: string; message: string } } =
      await addDomainToVercel(domain, redirect ?? undefined);
    if (!result?.error) return true;
    const existing = await getDomainResponse(domain);
    if (!existing.error) {
      if ((existing.redirect ?? null) === redirect) return true;
      // Change it in place. Deleting and adding it again would take a working
      // domain offline if the second step failed.
      result = await setDomainRedirect(domain, redirect);
      if (!result?.error) return true;
    }
    log('Vercel refused a custom domain', SeverityNumber.ERROR, {
      domain,
      code: String(result.error?.code),
      error: String(result.error?.message),
    });
  } catch (error) {
    log('Adding a custom domain to Vercel failed', SeverityNumber.ERROR, {
      domain,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return false;
}

// ── Status ────────────────────────────────────────────────────────

type DescribedSite = Pick<
  DomainSite,
  'id' | 'customDomain' | 'customDomainLiveAt'
> & { subdomain: string };

/**
 * The site's custom domain as it is right now, with every DNS record it
 * needs. Asks Vercel, and has it re-check ownership if that is pending.
 */
export async function describeSiteDomain(
  site: DescribedSite,
): Promise<SiteDomain> {
  const domain = site.customDomain && normalizeHost(site.customDomain);
  const live = Boolean(domain && site.customDomainLiveAt);
  const base = {
    siteId: site.id,
    domain: domain || null,
    live,
    url: siteApiUrl(site),
    verified: false,
    dnsConfigured: false,
    records: [],
  };
  if (!domain) {
    return {
      ...base,
      status: 'none',
      message: 'This site has no custom domain.',
    };
  }

  const twin = getDomainVariant(domain);
  let check: Awaited<ReturnType<typeof checkDomain>>;
  let twinConfig: DomainConfigResponse | null;
  try {
    [check, twinConfig] = await Promise.all([
      checkDomain(domain),
      getConfigResponse(twin).catch(() => null),
    ]);
  } catch (error) {
    log('Custom domain check failed', SeverityNumber.ERROR, {
      siteId: site.id,
      domain,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ...base,
      status: 'error',
      message: "We couldn't check this domain just now. Try again in a minute.",
    };
  }

  const { domainJson, configJson, verified } = check;
  if (domainJson.error || configJson.error) {
    return {
      ...base,
      status: 'error',
      message:
        domainJson.error?.code === 'not_found'
          ? 'This domain is saved but not connected to our hosting. Set it again to fix this.'
          : "We couldn't check this domain just now. Try again in a minute.",
    };
  }

  const apex = domainJson.apexName;
  const dnsConfigured = configJson.misconfigured === false;
  const records: SiteDomainRecord[] = [];
  if (!verified) {
    for (const v of domainJson.verification ?? []) {
      if (v.type !== 'TXT') continue;
      records.push({
        type: 'TXT',
        name: getSubdomain(v.domain, apex) ?? '@',
        host: v.domain,
        value: v.value,
        purpose: 'ownership',
        required: true,
      });
    }
  }
  records.push(routingRecord(domain, apex, configJson, true));
  // Only example.com and www.example.com are worth pairing in DNS.
  if (twinConfig && !twinConfig.error && (domain === apex || twin === apex)) {
    records.push(routingRecord(twin, apex, twinConfig, false));
  }
  const described = { ...base, verified, dnsConfigured, records };

  if (!verified) {
    return {
      ...described,
      status: 'pending_verification',
      message: `Add the DNS records below, including the TXT record that proves you own ${domain}, then check again. If the domain serves another site now, these records move it here.`,
    };
  }
  if (dnsConfigured) {
    return {
      ...described,
      status: 'active',
      message: live
        ? 'The domain is working.'
        : `The domain is set up. Open https://${domain} once: after that, the site's Flowershow address redirects to it. The certificate can take a few minutes.`,
    };
  }
  // A proxy such as Cloudflare hides our servers, so Vercel calls a working
  // domain misconfigured. A page opened through it proves otherwise.
  const resolves = Boolean(
    configJson.aValues?.length || configJson.cnames?.length,
  );
  if (live && resolves) {
    return {
      ...described,
      status: 'active',
      message:
        'The site has been opened through this domain, but its DNS doesn\'t point straight at Flowershow. That is normal behind a proxy such as Cloudflare. If the domain doesn\'t load, set the records below with the proxy off ("DNS only").',
    };
  }
  return {
    ...described,
    status: 'pending_dns',
    message: `Add the DNS records below, removing any other A, AAAA or CNAME record with the same name, then check again. Changes can take from minutes to a day.${
      resolves
        ? ` If you added them behind a proxy such as Cloudflare, turn the proxy off ("DNS only"), or open https://${domain} once and check again.`
        : ''
    }`,
  };
}

function routingRecord(
  host: string,
  apex: string,
  config: DomainConfigResponse | null,
  required: boolean,
): SiteDomainRecord {
  const name = getSubdomain(host, apex);
  const best = <T>(list?: { rank: number; value: T }[]) =>
    list?.find((r) => r.rank === 1)?.value;
  // Same values, and the same fallbacks, as the dashboard shows.
  return name
    ? {
        type: 'CNAME',
        name,
        host,
        value:
          best(config?.recommendedCNAME) ??
          `cname.${env.NEXT_PUBLIC_DNS_DOMAIN}.`,
        purpose: 'routing',
        required,
      }
    : {
        type: 'A',
        name: '@',
        host,
        value: best(config?.recommendedIPv4)?.[0] ?? '76.76.21.21',
        purpose: 'routing',
        required,
      };
}
