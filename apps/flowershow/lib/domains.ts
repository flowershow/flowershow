import { env } from '@/env.mjs';
import {
  DomainConfigResponse,
  DomainResponse,
  DomainVerificationResponse,
  DomainVerificationStatusProps,
} from '@/lib/types';

const assertValidDomain = (domain: string) => {
  if (!validDomainRegex.test(domain)) {
    throw new Error(`Invalid domain: ${domain}`);
  }
};

// Calls run inside a lock (lib/custom-domain.ts), so one must not hang: a call
// that outlives the lock could land after another site claimed the domain.
const VERCEL_TIMEOUT_MS = 5_000;

const vercelFetch = (url: string, init: RequestInit) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(VERCEL_TIMEOUT_MS) });

export const addDomainToVercel = async (domain: string, redirect?: string) => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v10/projects/${env.PROJECT_ID_VERCEL}/domains${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: domain,
        ...(redirect && { redirect, redirectStatusCode: 301 }),
      }),
    },
  ).then((res) => res.json());
};

/**
 * Make a domain that is already on the project redirect to `redirect`, or
 * serve the site itself (null). Never takes the domain offline.
 */
export const setDomainRedirect = async (
  domain: string,
  redirect: string | null,
): Promise<DomainResponse & { error?: { code: string; message: string } }> => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v9/projects/${
      env.PROJECT_ID_VERCEL
    }/domains/${domain}${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        redirect,
        redirectStatusCode: redirect ? 301 : null,
      }),
    },
  ).then((res) => res.json());
};

// www.example.com ↔ example.com
export const getDomainVariant = (domain: string) =>
  domain.startsWith('www.') ? domain.slice(4) : `www.${domain}`;

/**
 * Remove a domain and its www/bare twin. Vercel keeps a domain that another one
 * redirects to, and normally the twin redirects, so it goes first. Should it be
 * the other way round, the twin gets a second try. One at a time, and both even
 * if one fails: callers hold a lock on the pair, and a removal still running
 * after it is released could hit the next holder.
 */
export const removeDomainAndVariantFromVercelProject = async (
  domain: string,
) => {
  const twin = getDomainVariant(domain);
  const results = new Map<
    string,
    { error?: { code: string; message: string } }
  >();
  const failures: unknown[] = [];
  const remove = async (name: string) => {
    try {
      results.set(name, await removeDomainFromVercelProject(name));
    } catch (error) {
      failures.push(error);
    }
  };
  await remove(twin);
  await remove(domain);
  const refused = results.get(twin)?.error;
  if (refused && refused.code !== 'not_found') await remove(twin);
  if (failures.length > 0) throw failures[0];
  return [...results.values()];
};

export const removeDomainFromVercelProject = async (domain: string) => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v9/projects/${
      env.PROJECT_ID_VERCEL
    }/domains/${domain}${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
      },
      method: 'DELETE',
    },
  ).then((res) => res.json());
};

export const removeDomainFromVercelTeam = async (domain: string) => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v6/domains/${domain}${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
      },
      method: 'DELETE',
    },
  ).then((res) => res.json());
};

export const getDomainResponse = async (
  domain: string,
): Promise<DomainResponse & { error: { code: string; message: string } }> => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v9/projects/${
      env.PROJECT_ID_VERCEL
    }/domains/${domain}${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
      },
    },
  ).then((res) => {
    return res.json();
  });
};

export const getConfigResponse = async (
  domain: string,
): Promise<DomainConfigResponse> => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v6/domains/${domain}/config${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }${env.PROJECT_ID_VERCEL ? `&projectId=${env.PROJECT_ID_VERCEL}` : ''}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
      },
    },
  ).then((res) => res.json());
};

export const verifyDomain = async (
  domain: string,
): Promise<DomainVerificationResponse> => {
  assertValidDomain(domain);
  return await vercelFetch(
    `https://api.vercel.com/v9/projects/${
      env.PROJECT_ID_VERCEL
    }/domains/${domain}/verify${
      env.TEAM_ID_VERCEL ? `?teamId=${env.TEAM_ID_VERCEL}` : ''
    }`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.AUTH_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
      },
    },
  ).then((res) => res.json());
};

/**
 * Ask Vercel how a domain is doing now. Tries to verify it first when its
 * ownership is still unproven, so calling this again is how a new TXT record
 * gets picked up.
 */
export const checkDomain = async (domain: string) => {
  const [domainJson, configJson] = await Promise.all([
    getDomainResponse(domain),
    getConfigResponse(domain),
  ]);

  let status: DomainVerificationStatusProps;
  let verified = false;
  if (domainJson?.error?.code === 'not_found') {
    // domain not found on Vercel project
    status = 'Domain Not Found';
  } else if (domainJson.error) {
    status = 'Unknown Error';
  } else if (!domainJson.verified) {
    // if domain is not verified, we try to verify now
    const verificationJson = await verifyDomain(domain);
    verified = Boolean(verificationJson?.verified);
    status = verified ? 'Valid Configuration' : 'Pending Verification';
  } else {
    verified = true;
    status = configJson.misconfigured
      ? 'Invalid Configuration'
      : 'Valid Configuration';
  }
  return { status, verified, domainJson, configJson };
};

export const getSubdomain = (name: string, apexName: string) => {
  if (name === apexName) return null;
  return name.slice(0, name.length - apexName.length - 1);
};

export const getApexDomain = (url: string) => {
  let domain;
  try {
    domain = new URL(url).hostname;
  } catch (e) {
    return '';
  }
  const parts = domain.split('.');
  if (parts.length > 2) {
    // if it's a subdomain (e.g. dub.vercel.app), return the last 2 parts
    return parts.slice(-2).join('.');
  }
  // if it's a normal domain (e.g. dub.sh), we return the domain
  return domain;
};

// courtesy of ChatGPT: https://sharegpt.com/c/pUYXtRs
export const validDomainRegex = new RegExp(
  /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/,
);

const normalizeHost = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/\.$/, '') // trailing dot (FQDN form)
    .replace(/:\d+$/, ''); // port (dev domains carry one, e.g. localhost:3000)

// Domains we own and operate: the base domain for auto-assigned user subdomains
// (SITE_DOMAIN, e.g. a `<site>-<user>` subdomain) and the marketing/docs domain
// (HOME_DOMAIN). Derived from config so nothing is hardcoded.
const reservedBaseDomains = () =>
  [env.NEXT_PUBLIC_SITE_DOMAIN, env.NEXT_PUBLIC_HOME_DOMAIN]
    .map(normalizeHost)
    .filter(Boolean);

// A custom domain must not point at one of our own domains — that would let a
// user squat on our namespace (e.g. tom.<SITE_DOMAIN>). Matches each base apex
// and any subdomain of it, but leaves unrelated domains (flowershow.org, a
// user's own domain) untouched.
export const isReservedDomain = (domain: string) => {
  const host = normalizeHost(domain);
  if (!host) return false;
  return reservedBaseDomains().some(
    (base) => host === base || host.endsWith(`.${base}`),
  );
};
