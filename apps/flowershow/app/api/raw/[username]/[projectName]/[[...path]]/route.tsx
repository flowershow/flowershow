import { isRestricted } from '@/lib/privacy-mode';
import { encodeSlug, getContentType, isSiteChromeFile } from '@flowershow/core';
import { type NextRequest, NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import {
  injectAnonBanner,
  isAnonymousSite,
  rawHtmlSafetyHeaders,
} from '@/lib/anon-site-safety';
import { ANONYMOUS_USER_ID } from '@/lib/anonymous-user';
import {
  RAW_STREAM_MAX_BYTES,
  fetchFile,
  fetchFileStream,
  generatePresignedGetUrl,
} from '@/lib/content-store';
import {
  DERIVED_IMAGE_EXTENSIONS,
  derivedAssetR2Key,
  isDerivedRequestPath,
} from '@/lib/derived-asset';
import {
  CUSTOM_CSS_PATH,
  customCssCacheControl,
  customCssCdnCacheControl,
  customCssVersion,
  etagMatches,
} from '@/lib/custom-css';
import { fetchPageLikeFile } from '@/lib/page-like-file';
import { restrictedFileHeaders } from '@/lib/raw-response-headers';
import { hasSiteAccess, siteAccessSelect } from '@/lib/site-access';
import { isSiteOwnHost, redirectToSiteOwnHost } from '@/lib/site-host';
import { isPrPreview } from '@/lib/pr-previews/is-preview';
import prisma from '@/server/db';

const rawSiteSelect = {
  ...siteAccessSelect,
  isTemporary: true,
  anonymousOwnerId: true,
  expiresAt: true,
  subdomain: true,
  customDomain: true,
  customDomainLiveAt: true,
} as const;

export async function GET(
  req: NextRequest,
  props: {
    params: Promise<{
      username: string;
      projectName: string;
      path?: string[];
    }>;
  },
) {
  const params = await props.params;
  const { username, projectName, path } = params;

  if (!path || path.length === 0) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }

  // Reserved site-chrome files (root `_footer.html`, `_navbar.html`) are rendered into the
  // site layout and never served at their own URL.
  if (isSiteChromeFile(path.join('/'))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const site =
    username === '_domain'
      ? await prisma.site.findFirst({
          where: { customDomain: projectName },
          select: rawSiteSelect,
        })
      : await prisma.site.findFirst({
          where: { projectName, user: { username } },
          select: rawSiteSelect,
        });

  if (!site) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Expired anonymous sites stop being served before the cleanup cron runs.
  if (site.isTemporary && site.expiresAt && site.expiresAt <= new Date()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Temporary sites (anonymous, pull request previews) are never indexed. A
  // preview's address is unlisted, so its links don't send it on either.
  const robotsHeaders: Record<string, string> = {
    ...(site.isTemporary || site.userId === ANONYMOUS_USER_ID
      ? { 'X-Robots-Tag': 'noindex' }
      : {}),
    ...(isPrPreview(site) ? { 'Referrer-Policy': 'same-origin' } : {}),
  };

  // Images extracted from converted Word documents: `/_derived/...` maps to
  // `{siteId}/main/derived/...` (a reserved folder, never a raw file).
  if (isDerivedRequestPath(path)) {
    return serveDerivedAsset({ req, site, path, headers: robotsHeaders });
  }

  const rawPath = path.join('/');
  const r2Key = `${site.id}/main/raw/${rawPath}`;

  const ext = rawPath.slice(rawPath.lastIndexOf('.') + 1).toLowerCase();
  const restricted = isRestricted(site.privacyMode);
  const isHtml = getContentType(ext) === 'text/html'; // .html and .htm

  const encodedPath = path
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  // Proxied HTML is served as an active document, so only serve it on the
  // site's own host(s) (subdomain or custom domain). /api/* is not host-routed
  // by middleware, so this handler enforces it. Only the Host header is
  // trusted; forwarded-host headers are ignored. Other hosts get a redirect to
  // the same file on the site's own host.
  if (isHtml && !isSiteOwnHost(req.headers.get('host'), site)) {
    return redirectToSiteOwnHost(site, `/${encodedPath}${req.nextUrl.search}`);
  }

  // Every file on a restricted site (images included) requires a valid access
  // cookie. Pages on restricted sites render images unoptimized, so the
  // browser (which has the cookie) fetches them directly.
  if (restricted) {
    const allowed = await hasSiteAccess(site, site.id, {
      session: null,
      headers: req.headers,
    });
    if (!allowed) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  // No such file: the address may be a page's (`Node.js.md` -> `/Node.js`).
  // Only called once access is checked and the file is known to be missing.
  const pageInstead = async (): Promise<Response | null> => {
    const host = req.headers.get('host');
    if (!isSiteOwnHost(host, site)) return null;
    // A prefetch or in-app navigation can't use HTML; a click then loads the
    // page in full.
    if (req.headers.has('rsc')) return null;
    const slug = `/${encodeSlug(rawPath)}`;
    const page = await prisma.blob.findFirst({
      where: { siteId: site.id, OR: [{ permalink: slug }, { appPath: slug }] },
      select: { id: true },
    });
    if (!page) return null;
    return fetchPageLikeFile(
      `${req.nextUrl.protocol}//${host}/${encodedPath}${req.nextUrl.search}`,
      req.headers,
    );
  };

  // HTML files: proxy content so the browser renders rather than downloads.
  if (isHtml) {
    try {
      const content = await fetchFile({
        projectId: site.id,
        path: rawPath,
      });
      if (!content) {
        return (
          (await pageInstead()) ??
          NextResponse.json({ error: 'Not found' }, { status: 404 })
        );
      }
      // Anonymous (unclaimed) sites: sandboxed (no forms, opaque origin) and
      // labelled with a report-abuse notice (flowershow-ctv). Claimed: as-is.
      const body = isAnonymousSite(site)
        ? injectAnonBanner(
            content,
            `${req.nextUrl.protocol}//${req.headers.get('host')}/${encodedPath}`,
          )
        : content;
      return new NextResponse(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          ...(restricted ? { 'Cache-Control': 'private, max-age=300' } : {}),
          ...robotsHeaders,
          ...rawHtmlSafetyHeaders(site),
        },
      });
    } catch {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
  }

  // The site's root custom.css, requested on the site's own host (the layout
  // links it as a root-relative `/custom.css?v=<hash>`): proxy it with a 200
  // rather than redirecting to storage, because `url()` in a stylesheet
  // resolves against the sheet's final URL, so a redirect would break
  // root-relative and relative font/image paths. Exact path match only; other
  // .css files keep the storage redirect. On any other host (dashboard, app
  // domains, another site) fall through to the storage redirect as before, so
  // user CSS is never served same-origin with Flowershow's own pages.
  if (
    rawPath === CUSTOM_CSS_PATH &&
    isSiteOwnHost(req.headers.get('host'), site)
  ) {
    return serveCustomCss({
      req,
      site,
      headers: robotsHeaders,
    });
  }

  // Restricted sites: the cookie was verified above, so stream the file with
  // private caching (a presigned redirect would hand out a shareable URL and
  // a cross-origin fetch). Files over the size cap keep a short-lived
  // presigned redirect instead, as do video and audio.
  if (restricted) {
    // Video and audio need byte ranges (Safari will not play without them),
    // which streaming here does not support: use the presigned redirect.
    const mime = getContentType(ext);
    if (mime.startsWith('video/') || mime.startsWith('audio/')) {
      const signedRes = NextResponse.redirect(
        await generatePresignedGetUrl(r2Key, 300),
        302,
      );
      for (const [k, v] of Object.entries(robotsHeaders)) {
        signedRes.headers.set(k, v);
      }
      return signedRes;
    }
    const obj = await fetchFileStream(r2Key);
    if (!obj) {
      return (
        (await pageInstead()) ??
        NextResponse.json(
          { error: 'Not found' },
          { status: 404, headers: robotsHeaders },
        )
      );
    }
    if (
      obj.contentLength !== null &&
      obj.contentLength > RAW_STREAM_MAX_BYTES
    ) {
      void obj.body.cancel().catch(() => {});
      const signedUrl = await generatePresignedGetUrl(r2Key, 300); // 5 minutes
      const signedRes = NextResponse.redirect(signedUrl, 302);
      for (const [k, v] of Object.entries(robotsHeaders)) {
        signedRes.headers.set(k, v);
      }
      return signedRes;
    }
    // From the shared map, never the uploader-set object type.
    const contentType = getContentType(ext);
    return new NextResponse(obj.body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        ...(obj.etag ? { ETag: obj.etag } : {}),
        ...(obj.contentLength !== null
          ? { 'Content-Length': String(obj.contentLength) }
          : {}),
        ...restrictedFileHeaders(contentType),
        ...robotsHeaders,
      },
    });
  }

  // Public sites: redirect to the R2 public domain (CDN-cached at edge).

  const isSecure =
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  const protocol = isSecure ? 'https' : 'http';
  // Version the CDN URL by content sha. Objects uploaded via presigned PUT
  // (CLI, dashboard, anonymous publish) carry no Cache-Control, so the storage
  // CDN caches them with its default TTL; without a version the old bytes (or
  // a deleted file) keep being served after a republish. Blob.sha is written
  // by the worker from the bytes already in storage, so a `?v=` key never
  // points at content that isn't there yet. No blob row → unversioned URL.
  const blob = await prisma.blob.findUnique({
    where: { siteId_path: { siteId: site.id, path: rawPath } },
    select: { sha: true },
  });
  if (!blob) {
    const page = await pageInstead();
    if (page) return page;
  }
  const version = blob?.sha ? `?v=${encodeURIComponent(blob.sha)}` : '';
  const publicUrl = `${protocol}://${env.NEXT_PUBLIC_S3_BUCKET_DOMAIN}/${site.id}/main/raw/${encodedPath}${version}`;

  const res = NextResponse.redirect(publicUrl, 302);
  // The redirect must never be cached, or the version key above goes stale.
  res.headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  for (const [k, v] of Object.entries(robotsHeaders)) res.headers.set(k, v);
  return res;
}

/**
 * A `/_derived/{path}/{sha}/imageN.ext` request. Only extracted image types
 * are served. Restricted sites require the access cookie and stream the image
 * (like any raw file). The key is built from the site this route resolved, never
 * from anything else in the request. The URL is keyed by the Word file's sha,
 * so its content never changes: no Blob `?v=` lookup, and the public redirect
 * is cached as immutable (not for expiring anonymous sites).
 */
async function serveDerivedAsset({
  req,
  site,
  path,
  headers: extraHeaders,
}: {
  req: NextRequest;
  site: Parameters<typeof hasSiteAccess>[0] & {
    id: string;
    userId: string;
    privacyMode: string;
    isTemporary: boolean;
  };
  path: string[];
  headers: Record<string, string>;
}) {
  const notFound = () =>
    NextResponse.json(
      { error: 'Not found' },
      { status: 404, headers: extraHeaders },
    );
  const name = path[path.length - 1] ?? '';
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const key = derivedAssetR2Key(site.id, path);
  if (!key || !name.includes('.') || !DERIVED_IMAGE_EXTENSIONS.has(ext)) {
    return notFound();
  }

  let res: NextResponse;
  if (isRestricted(site.privacyMode)) {
    const allowed = await hasSiteAccess(site, site.id, {
      session: null,
      headers: req.headers,
    });
    if (!allowed) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: extraHeaders },
      );
    }
    const obj = await fetchFileStream(key);
    if (!obj) return notFound();
    if (
      obj.contentLength !== null &&
      obj.contentLength > RAW_STREAM_MAX_BYTES
    ) {
      void obj.body.cancel().catch(() => {});
      res = NextResponse.redirect(await generatePresignedGetUrl(key, 300), 302);
    } else {
      const contentType = getContentType(ext);
      res = new NextResponse(obj.body, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          ...(obj.etag ? { ETag: obj.etag } : {}),
          ...(obj.contentLength !== null
            ? { 'Content-Length': String(obj.contentLength) }
            : {}),
          ...restrictedFileHeaders(contentType),
        },
      });
    }
  } else {
    const isSecure =
      env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
      env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
    const encodedKey = key
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    res = NextResponse.redirect(
      `${isSecure ? 'https' : 'http'}://${env.NEXT_PUBLIC_S3_BUCKET_DOMAIN}/${encodedKey}`,
      302,
    );
    const expiring = site.isTemporary || site.userId === ANONYMOUS_USER_ID;
    res.headers.set(
      'Cache-Control',
      expiring
        ? 'public, max-age=0, must-revalidate'
        : 'public, max-age=31536000, immutable',
    );
  }
  for (const [k, v] of Object.entries(extraHeaders)) res.headers.set(k, v);
  return res;
}

async function serveCustomCss({
  req,
  site,
  headers: extraHeaders,
}: {
  req: NextRequest;
  site: {
    id: string;
    userId: string;
    privacyMode: string;
    isTemporary: boolean;
    expiresAt: Date | null;
  };
  headers: Record<string, string>;
}) {
  // Neither error response may be cached: a missing file can be published
  // later, and a storage error is transient (503, not "file deleted").
  const noStore = { 'Cache-Control': 'no-store' };
  let content: string | null;
  try {
    content = await fetchFile({ projectId: site.id, path: CUSTOM_CSS_PATH });
  } catch (err) {
    console.error('Failed to fetch custom.css', { siteId: site.id, err });
    return NextResponse.json(
      { error: 'Storage unavailable' },
      { status: 503, headers: { ...noStore, ...extraHeaders } },
    );
  }
  if (!content) {
    return NextResponse.json(
      { error: 'Not found' },
      { status: 404, headers: { ...noStore, ...extraHeaders } },
    );
  }

  // The ETag and the immutable decision both come from the bytes served, never
  // from the requested `v`, so content is never cached under a key that does
  // not describe it (e.g. a request racing a republish).
  const version = customCssVersion(content);
  const versionMatches = req.nextUrl.searchParams.get('v') === version;
  // Password sites: browser cache only, never a shared cache.
  const isPrivate = isRestricted(site.privacyMode);
  const headers: Record<string, string> = {
    'Cache-Control': customCssCacheControl({
      versionMatches,
      isPrivate,
      // Anonymous sites: never cached past their expiry.
      expiresAt: site.isTemporary ? site.expiresAt : null,
    }),
    ETag: `"${version}"`,
    ...extraHeaders,
  };

  if (etagMatches(req.headers.get('if-none-match'), version)) {
    return new NextResponse(null, { status: 304, headers });
  }

  // Edge caching only on the 200 (a 304 is per-client and never edge-cached).
  const cdnCacheControl = customCssCdnCacheControl({
    versionMatches,
    isPrivate,
    // Anonymous (temporary) sites expire: never edge-cached.
    isTemporary: site.isTemporary || site.userId === ANONYMOUS_USER_ID,
  });

  return new NextResponse(content, {
    status: 200,
    headers: {
      ...headers,
      ...(cdnCacheControl ? { 'CDN-Cache-Control': cdnCacheControl } : {}),
      'Content-Type': 'text/css; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
