import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  derivedAssetKey,
  derivedMarkdownKey,
  encodeSlug,
  extractInlineTags,
  frontmatterTags,
  getContentType,
  isConvertiblePath,
  isFilePagePath,
  mergePageTags,
  pageSlugFromPath,
  tagIdentity,
} from '@flowershow/core';
import {
  LinkType,
  Plan,
  PrismaClient,
  SiteMemberRole,
  TokenType,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import { filePathToSlug } from './file-path-to-slug';
import { extractImageDimensions, parseMarkdown } from './processing-utils';

// --- Config ---

const TEST_SITE_DIR = path.resolve(__dirname, '../fixtures/test-site');
const LISTINGS_SITE_DIR = path.resolve(__dirname, '../fixtures/listings-demo');
const STATIC_MDX_SITE_DIR = path.resolve(__dirname, '../fixtures/static-mdx');
// Pre-converted output for convertible files (e.g. .docx), generated once with
// the worker's converter. Mirrors the site layout: derived/<path>/index.md plus
// images. Lives outside test-site so it is not seeded as site content.
const DERIVED_DIR = path.resolve(__dirname, '../fixtures/derived');

export const TEST_USER = {
  id: 'e2e-test-user-id',
  username: 'test-user',
  email: 'e2e-test@flowershow.app',
  name: 'E2E Test User',
};

export const FREE_SITE = {
  id: 'e2e-test-site-id',
  projectName: 'e2e-test-site',
};

/** @deprecated use FREE_SITE_BASE_URL instead */
export const FREE_SITE_BASE_PATH = '';
export const FREE_SITE_SUBDOMAIN = `${FREE_SITE.projectName}-${TEST_USER.username}`;
export const FREE_SITE_BASE_URL = `http://${FREE_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

export const PREMIUM_SITE_CUSTOM_DOMAIN =
  process.env.E2E_CUSTOM_DOMAIN || 'e2e-premium.flowershow.local:3000';

export const PREMIUM_SITE = {
  id: 'e2e-premium-site-id',
  projectName: 'e2e-premium-site',
  customDomain: PREMIUM_SITE_CUSTOM_DOMAIN,
};

export const PASSWORD_SITE = {
  id: 'e2e-password-site-id',
  projectName: 'e2e-password-site',
};
export const PASSWORD_SITE_PASSWORD = 'test-password-123';
export const PASSWORD_SITE_SUBDOMAIN = `${PASSWORD_SITE.projectName}-${TEST_USER.username}`;
export const PASSWORD_SITE_BASE_URL = `http://${PASSWORD_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

// A password-protected site that *also* has a custom domain. This combination
// regressed into a redirect loop (ERR_TOO_MANY_REDIRECTS) when the canonical
// host used for the login redirect disagreed about whether the custom domain or
// the subdomain was canonical — see commit 04b2128c. Must resolve locally like
// PREMIUM_SITE_CUSTOM_DOMAIN (own /etc/hosts entry, not a subdomain of
// NEXT_PUBLIC_SITE_DOMAIN). Override with E2E_PASSWORD_CUSTOM_DOMAIN if needed.
export const PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN =
  process.env.E2E_PASSWORD_CUSTOM_DOMAIN ||
  'e2e-password-premium.flowershow.local:3000';

export const PASSWORD_CUSTOM_DOMAIN_SITE = {
  id: 'e2e-password-premium-site-id',
  projectName: 'e2e-password-premium-site',
  customDomain: PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
};
export const PASSWORD_CUSTOM_DOMAIN_SITE_PASSWORD = 'test-password-123';
export const PASSWORD_CUSTOM_DOMAIN_SITE_SUBDOMAIN = `${PASSWORD_CUSTOM_DOMAIN_SITE.projectName}-${TEST_USER.username}`;
export const PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL = `http://${PASSWORD_CUSTOM_DOMAIN_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

// List blocks and layout: list (e2e/specs/listings*.spec.ts): its own site, so
// its blog/, posts/ and projects/ folders do not change the other specs' pages.
export const LISTINGS_SITE = {
  id: 'e2e-listings-site-id',
  projectName: 'e2e-listings',
};
export const LISTINGS_SITE_SUBDOMAIN = `${LISTINGS_SITE.projectName}-${TEST_USER.username}`;
export const LISTINGS_SITE_BASE_URL = `http://${LISTINGS_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

// The only seeded site on the list in lib/mdx-static-sites.ts, so every other
// spec tests what sites off the list get.
export const STATIC_MDX_SITE = {
  id: 'e2e-static-mdx-site-id',
  projectName: 'e2e-static-mdx',
};
export const STATIC_MDX_SITE_SUBDOMAIN = `${STATIC_MDX_SITE.projectName}-${TEST_USER.username}`;
export const STATIC_MDX_SITE_BASE_URL = `http://${STATIC_MDX_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

// Site roles (e2e/specs/site-roles.spec.ts): a Premium site owned by TEST_USER
// with two admins and an editor. No content is uploaded; only the dashboard
// and the members/settings APIs are exercised.
export const ROLES_SITE = {
  id: 'e2e-roles-site-id',
  projectName: 'e2e-roles-site',
};

export const ROLES_ADMIN = {
  id: 'e2e-roles-admin-id',
  username: 'e2e-roles-admin',
  email: 'e2e-roles-admin@flowershow.app',
  name: 'E2E Roles Admin',
};

export const ROLES_ADMIN_2 = {
  id: 'e2e-roles-admin-2-id',
  username: 'e2e-roles-admin-2',
  email: 'e2e-roles-admin-2@flowershow.app',
  name: 'E2E Roles Admin 2',
};

export const ROLES_EDITOR = {
  id: 'e2e-roles-editor-id',
  username: 'e2e-roles-editor',
  email: 'e2e-roles-editor@flowershow.app',
  name: 'E2E Roles Editor',
};

const ROLES_MEMBERS: ReadonlyArray<{
  user: typeof ROLES_ADMIN;
  role: SiteMemberRole;
}> = [
  { user: ROLES_ADMIN, role: SiteMemberRole.ADMIN },
  { user: ROLES_ADMIN_2, role: SiteMemberRole.ADMIN },
  { user: ROLES_EDITOR, role: SiteMemberRole.EDITOR },
];

// Members of the two password sites (password-protection*.spec.ts): the roles
// editor on both, so a signed-in member reads without the password. Both
// sites are Premium, so the role is not lapsed. ROLES_ADMIN_2 is a member of
// ROLES_SITE only: the "signed in, not a member" account.
const PASSWORD_SITE_MEMBERS: ReadonlyArray<{
  siteId: string;
  user: typeof ROLES_ADMIN;
  role: SiteMemberRole;
}> = [
  { siteId: PASSWORD_SITE.id, user: ROLES_EDITOR, role: SiteMemberRole.EDITOR },
  {
    siteId: PASSWORD_CUSTOM_DOMAIN_SITE.id,
    user: ROLES_EDITOR,
    role: SiteMemberRole.EDITOR,
  },
];

// Members-only sites (members-site*.spec.ts): Premium, `privacyMode:
// 'MEMBERS'`, owned by TEST_USER, with a viewer and a commenter as members of
// both. ROLES_EDITOR is the signed-in account that is not a member. One site
// is reached on its subdomain, the other on a custom domain seeded live (the
// not-live case is the password custom-domain site's).
export const MEMBERS_SITE = {
  id: 'e2e-members-site-id',
  projectName: 'e2e-members-site',
};
export const MEMBERS_SITE_SUBDOMAIN = `${MEMBERS_SITE.projectName}-${TEST_USER.username}`;
export const MEMBERS_SITE_BASE_URL = `http://${MEMBERS_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

// Its own /etc/hosts entry, like PREMIUM_SITE_CUSTOM_DOMAIN.
export const MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN =
  process.env.E2E_MEMBERS_CUSTOM_DOMAIN || 'e2e-members.flowershow.local:3000';
export const MEMBERS_CUSTOM_DOMAIN_SITE = {
  id: 'e2e-members-premium-site-id',
  projectName: 'e2e-members-premium-site',
  customDomain: MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
};
export const MEMBERS_CUSTOM_DOMAIN_SITE_SUBDOMAIN = `${MEMBERS_CUSTOM_DOMAIN_SITE.projectName}-${TEST_USER.username}`;
export const MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL = `http://${MEMBERS_CUSTOM_DOMAIN_SITE_SUBDOMAIN}.${process.env.NEXT_PUBLIC_SITE_DOMAIN || 'localhost:3000'}`;

export const MEMBERS_VIEWER = {
  id: 'e2e-members-viewer-id',
  username: 'e2e-members-viewer',
  email: 'e2e-members-viewer@flowershow.app',
  name: 'E2E Members Viewer',
};

export const MEMBERS_COMMENTER = {
  id: 'e2e-members-commenter-id',
  username: 'e2e-members-commenter',
  email: 'e2e-members-commenter@flowershow.app',
  name: 'E2E Members Commenter',
};

const MEMBERS_SITE_USERS: ReadonlyArray<{
  user: typeof ROLES_ADMIN;
  role: SiteMemberRole;
}> = [
  { user: MEMBERS_VIEWER, role: SiteMemberRole.VIEWER },
  { user: MEMBERS_COMMENTER, role: SiteMemberRole.COMMENTER },
];

/**
 * Put a members-only site back as seeded: the viewer and the commenter as
 * members, members-only reading. Defaults to both sites; each spec passes its
 * own so a reset in one never undoes another spec's removal mid-test. Clears
 * the site's cached data when it had to change who can read.
 */
export async function resetMembersSiteMembers(
  siteIds: string[] = [MEMBERS_SITE.id, MEMBERS_CUSTOM_DOMAIN_SITE.id],
): Promise<void> {
  const db = getPrisma();
  const changed: string[] = [];
  for (const siteId of siteIds) {
    for (const { user, role } of MEMBERS_SITE_USERS) {
      await db.siteMember.upsert({
        where: { siteId_userId: { siteId, userId: user.id } },
        create: { siteId, userId: user.id, role },
        update: { role },
      });
    }
    const { count } = await db.site.updateMany({
      where: { id: siteId, privacyMode: { not: 'MEMBERS' } },
      data: { privacyMode: 'MEMBERS' },
    });
    if (count > 0) changed.push(siteId);
  }
  if (changed.length > 0) await revalidateCache(changed);
}

// Personal access tokens (plaintext; only the SHA-256 hash is stored, as
// lib/cli-auth.ts hashToken does) for REST calls as the roles site's editor and
// first admin. Annotation settings over REST accept a bearer token or the
// site-scoped owner cookie, never the dashboard session. Test database only.
export const ROLES_EDITOR_PAT = 'fs_pat_e2e_roles_editor_token';
export const ROLES_ADMIN_PAT = 'fs_pat_e2e_roles_admin_token';

const ROLES_PATS = [
  {
    id: 'e2e-roles-editor-pat-id',
    userId: ROLES_EDITOR.id,
    token: ROLES_EDITOR_PAT,
  },
  {
    id: 'e2e-roles-admin-pat-id',
    userId: ROLES_ADMIN.id,
    token: ROLES_ADMIN_PAT,
  },
];

/**
 * Put the roles site back as seeded: the three members with their roles, no
 * pending invites, no custom domain, annotations on. Run before each
 * site-roles test.
 */
export async function resetRolesSiteMembers(): Promise<void> {
  const db = getPrisma();
  for (const { user, role } of ROLES_MEMBERS) {
    await db.siteMember.upsert({
      where: { siteId_userId: { siteId: ROLES_SITE.id, userId: user.id } },
      create: { siteId: ROLES_SITE.id, userId: user.id, role },
      update: { role },
    });
  }
  await db.siteInvite.deleteMany({ where: { siteId: ROLES_SITE.id } });
  await db.site.update({
    where: { id: ROLES_SITE.id },
    data: { customDomain: null, configJson: { annotations: true } },
  });
  await resetPasswordSiteMembers();
}

/**
 * Put back the password sites' members (the roles editor on both). Run before
 * each signed-in password-site test; touches nothing on the roles site, so it
 * can run alongside the site-roles spec.
 */
export async function resetPasswordSiteMembers(): Promise<void> {
  const db = getPrisma();
  for (const { siteId, user, role } of PASSWORD_SITE_MEMBERS) {
    await db.siteMember.upsert({
      where: { siteId_userId: { siteId, userId: user.id } },
      create: { siteId, userId: user.id, role },
      update: { role },
    });
  }
}

// --- Prisma ---

let prisma: PrismaClient;

export function getPrisma(): PrismaClient {
  if (!prisma) {
    prisma = new PrismaClient();
  }
  return prisma;
}

// --- S3 / MinIO ---

function getS3Client(): S3Client {
  return new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID || 'minioadmin',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || 'minioadmin',
    },
    forcePathStyle: true,
  });
}

const BUCKET = process.env.S3_BUCKET_NAME || 'flowershow';

// --- Helpers ---

/** Recursively list all files in a directory */
function listFiles(dir: string, base = ''): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...listFiles(path.join(dir, entry.name), rel));
    } else {
      files.push(rel);
    }
  }
  return files;
}

/** Git blob SHA-1 (what the worker stores as Blob.sha and keys derived files by). */
function gitBlobSha(content: Buffer): string {
  return crypto
    .createHash('sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}

/**
 * Upload the pre-converted Markdown and images for a convertible file (as the
 * worker would) and return the parsed metadata. Fails loudly if the fixture's
 * image URLs reference a different sha than the docx being seeded.
 */
async function uploadDerivedFixture(
  siteId: string,
  filePath: string,
  sha: string,
  s3: S3Client,
): Promise<Awaited<ReturnType<typeof parseMarkdown>>> {
  const derivedDir = path.join(DERIVED_DIR, filePath);
  if (!fs.existsSync(path.join(derivedDir, 'index.md'))) {
    throw new Error(`Missing derived fixture for ${filePath} in ${derivedDir}`);
  }
  const markdown = fs.readFileSync(path.join(derivedDir, 'index.md'), 'utf8');
  for (const m of markdown.matchAll(
    /\/_derived\/[^)\s]*?\/([0-9a-f]{40})\//g,
  )) {
    if (m[1] !== sha) {
      throw new Error(
        `Derived fixture for ${filePath} references sha ${m[1]} but the seeded ` +
          `docx has sha ${sha}. Regenerate ${derivedDir} with the converter.`,
      );
    }
  }

  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: derivedMarkdownKey(siteId, filePath, sha),
      Body: markdown,
      ContentType: getContentType('md'),
    }),
  );
  for (const name of fs.readdirSync(derivedDir)) {
    if (name === 'index.md') continue;
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: derivedAssetKey(siteId, filePath, sha, name),
        Body: fs.readFileSync(path.join(derivedDir, name)),
        ContentType: getContentType(path.extname(name).slice(1)),
      }),
    );
  }
  return parseMarkdown({ markdown, path: filePath });
}

// --- Preflight checks ---

async function checkPostgres(db: PrismaClient): Promise<void> {
  try {
    await db.$queryRaw`SELECT 1`;
  } catch (err) {
    const pgUrl = process.env.POSTGRES_PRISMA_URL ?? '(not set in environment)';
    throw new Error(
      `PostgreSQL is not reachable.\n` +
        `  POSTGRES_PRISMA_URL: ${pgUrl}\n` +
        `  Make sure the database is running (e.g. "brew services start postgresql").\n` +
        `  Original error: ${err instanceof Error ? err.message : err}`,
    );
  }
}

async function checkMinIO(s3: S3Client): Promise<void> {
  const endpoint = process.env.S3_ENDPOINT || 'http://localhost:9000';
  try {
    await s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
  } catch (err: any) {
    // HeadBucket can throw for missing bucket vs unreachable service.
    // A "NotFound" or "403" means the service IS reachable (bucket issue).
    // A network-level error means the service is down.
    const code = err?.name ?? err?.Code ?? '';
    if (['NotFound', 'NoSuchBucket'].includes(code)) {
      throw new Error(
        `MinIO is running but bucket "${BUCKET}" does not exist.\n` +
          `  Create it with: mc mb local/${BUCKET}\n` +
          `  Original error: ${err.message}`,
      );
    }
    // 403 / AccessDenied means the service is up (auth issue or bucket exists)
    if (code === 'AccessDenied' || err?.$metadata?.httpStatusCode === 403) {
      return; // service is reachable, bucket likely exists
    }
    throw new Error(
      `MinIO / S3 is not reachable at ${endpoint}.\n` +
        `  Make sure MinIO is running (e.g. "minio server ~/data").\n` +
        `  Original error: ${err instanceof Error ? err.message : err}`,
    );
  }
}

// --- Upload fixtures ---

async function uploadFixturesForSite(
  siteId: string,
  db: PrismaClient,
  s3: S3Client,
  opts: { dir?: string; encodeAppPath?: boolean } = {},
): Promise<void> {
  const dir = opts.dir ?? TEST_SITE_DIR;
  const files = listFiles(dir);

  for (const filePath of files) {
    const fullPath = path.join(dir, filePath);
    const content = fs.readFileSync(fullPath);
    const ext = path.extname(filePath).slice(1);
    const s3Key = `${siteId}/main/raw/${filePath}`;

    // encodeAppPath matches the worker (computeAppPath in
    // apps/cloudflare-worker/src/queue-consumer.js); only the listings site uses
    // it, so the other sites' specs (e.g. `docs/some graph.canvas`) are untouched.
    const slug = filePathToSlug(filePath);
    const convertible = isConvertiblePath(filePath);
    // PDF (and other file) pages: the worker sets title/description metadata;
    // e2e does not run the worker, so seed them here.
    const filePage = isFilePagePath(filePath);
    const appPath =
      convertible || filePage
        ? pageSlugFromPath(filePath)
        : ['md', 'mdx', 'canvas'].includes(ext)
          ? opts.encodeAppPath
            ? encodeSlug(slug)
            : slug
          : null;
    let metadata: Record<string, unknown> = filePage
      ? {
          title: path.basename(filePath, path.extname(filePath)),
          description: `A sample ${ext.toUpperCase()} file used by the e2e tests.`,
        }
      : {};
    let permalink: string | null = null;
    let shouldPublish = true;
    let body = '';

    if (['md', 'mdx'].includes(ext)) {
      const parsed = await parseMarkdown({
        markdown: content.toString(),
        path: filePath,
      });

      metadata = parsed.metadata;
      permalink = parsed.permalink;
      shouldPublish = parsed.shouldPublish;
      body = parsed.body;
    }

    if (!shouldPublish) {
      continue;
    }

    const sha = convertible
      ? gitBlobSha(content)
      : crypto.createHash('sha1').update(content).digest('hex');

    if (convertible) {
      const parsed = await uploadDerivedFixture(siteId, filePath, sha, s3);
      metadata = parsed.metadata;
      permalink = parsed.permalink;
      body = parsed.body;
    }

    // Upload to S3/MinIO
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: s3Key,
        Body: content,
        ContentType: getContentType(ext),
      }),
    );

    // Create Blob record
    const dimensions = extractImageDimensions(filePath, content);

    const blob = await db.blob.upsert({
      where: {
        siteId_path: {
          siteId,
          path: filePath,
        },
      },
      create: {
        siteId,
        path: filePath,
        appPath,
        permalink,
        size: content.length,
        sha,
        metadata: metadata as any,
        extension: ext || null,
        width: dimensions.width,
        height: dimensions.height,
      },
      update: {
        appPath,
        permalink,
        size: content.length,
        sha,
        metadata: metadata as any,
        extension: ext || null,
        width: dimensions.width,
        height: dimensions.height,
      },
    });

    // Seed Tag rows faithfully — the union of frontmatter + inline body #tags,
    // exactly as the Cloudflare worker's syncTags does at publish time. This
    // powers /tags navigation and the unified Bases tag reads.
    if (['md', 'mdx'].includes(ext) || convertible) {
      const tags = mergePageTags(
        frontmatterTags(metadata),
        extractInlineTags(body),
      );
      await db.tag.deleteMany({ where: { blobId: blob.id } });
      if (tags.length > 0) {
        await db.tag.createMany({
          data: tags.map((t) => ({
            siteId,
            blobId: blob.id,
            tag: t.tag,
            identity: tagIdentity(t.tag),
            source: t.source,
          })),
        });
      }
    }
  }

  console.log(`Seeded ${files.length} files for site ${siteId}`);
}

// --- Backlink seeding ---

async function seedBacklinksForSite(
  siteId: string,
  db: PrismaClient,
): Promise<void> {
  const [targetBlob, source1Blob, source2Blob, source3Blob] = await Promise.all(
    [
      db.blob.findUnique({
        where: { siteId_path: { siteId, path: 'backlinks-target.md' } },
      }),
      db.blob.findUnique({
        where: { siteId_path: { siteId, path: 'backlinks-source-1.md' } },
      }),
      db.blob.findUnique({
        where: { siteId_path: { siteId, path: 'backlinks-source-2.md' } },
      }),
      db.blob.findUnique({
        where: { siteId_path: { siteId, path: 'backlinks-source-3.md' } },
      }),
    ],
  );

  if (!targetBlob || !source1Blob || !source2Blob || !source3Blob) {
    console.warn(
      `⚠️  seedBacklinksForSite(${siteId}): one or more blobs not found — skipping link creation`,
    );
    return;
  }

  // Delete any stale links for these (sourceBlobId, targetPath) pairs before
  // re-inserting with the correct targetBlobId. Using skipDuplicates would
  // silently keep old null-targetBlobId records when blobs are upserted with
  // the same IDs across seed runs.
  await db.link.deleteMany({
    where: {
      sourceBlobId: { in: [source1Blob.id, source2Blob.id, source3Blob.id] },
      targetPath: {
        in: ['backlinks-target', 'subfolder/../backlinks-target'],
      },
    },
  });

  await db.link.createMany({
    data: [
      {
        siteId,
        sourceBlobId: source1Blob.id,
        targetPath: 'backlinks-target',
        targetBlobId: targetBlob.id,
        linkType: LinkType.wikilink,
      },
      {
        siteId,
        sourceBlobId: source2Blob.id,
        targetPath: 'backlinks-target',
        targetBlobId: targetBlob.id,
        linkType: LinkType.wikilink,
      },
      // Two links from source3 to the same target via different paths —
      // reproduces the "doubled backlinks" bug (issue #1290).
      {
        siteId,
        sourceBlobId: source3Blob.id,
        targetPath: 'backlinks-target',
        targetBlobId: targetBlob.id,
        linkType: LinkType.wikilink,
      },
      {
        siteId,
        sourceBlobId: source3Blob.id,
        targetPath: 'subfolder/../backlinks-target',
        targetBlobId: targetBlob.id,
        linkType: LinkType.wikilink,
      },
    ],
  });
  console.log(`Seeded backlinks for site ${siteId}`);
}

// --- Cache invalidation ---

const ROOT_DOMAIN = process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'cloud.local:3000';

async function revalidateCache(
  tags: string[] = [
    FREE_SITE.id,
    PREMIUM_SITE.id,
    PASSWORD_SITE.id,
    PASSWORD_CUSTOM_DOMAIN_SITE.id,
    LISTINGS_SITE.id,
    STATIC_MDX_SITE.id,
    MEMBERS_SITE.id,
    MEMBERS_CUSTOM_DOMAIN_SITE.id,
  ],
): Promise<void> {
  const url = `http://${ROOT_DOMAIN}/api/internal/revalidate`;
  const secret = process.env.INTERNAL_API_SECRET;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { 'x-internal-secret': secret } : {}),
    },
    body: JSON.stringify({ tags }),
  });
  if (!res.ok) {
    console.warn(`⚠️  Cache revalidation failed (${res.status}), continuing…`);
  }
}

export async function seed(): Promise<void> {
  const db = getPrisma();
  const s3 = getS3Client();

  await checkPostgres(db);
  await checkMinIO(s3);

  // 1. Clean up any existing user with the same username (in case of leftover data from previous runs)
  await db.user
    .deleteMany({
      where: {
        OR: [{ id: TEST_USER.id }, { username: TEST_USER.username }],
      },
    })
    .catch(() => {});

  // 2. Create User
  await db.user.create({
    data: {
      id: TEST_USER.id,
      username: TEST_USER.username,
      email: TEST_USER.email,
      name: TEST_USER.name,
    },
  });

  // 2. Upsert Free Site
  await db.site.upsert({
    where: { id: FREE_SITE.id },
    create: {
      id: FREE_SITE.id,
      projectName: FREE_SITE.projectName,
      subdomain: `${FREE_SITE.projectName}-${TEST_USER.username}`,
      userId: TEST_USER.id,
      enableRss: true,
      configJson: { annotations: true },
    },
    update: {
      projectName: FREE_SITE.projectName,
      subdomain: `${FREE_SITE.projectName}-${TEST_USER.username}`,
      enableRss: true,
      configJson: { annotations: true },
    },
  });

  // 3. Upsert Premium Site (custom domain)
  await db.site.upsert({
    where: { id: PREMIUM_SITE.id },
    create: {
      id: PREMIUM_SITE.id,
      projectName: PREMIUM_SITE.projectName,
      subdomain: `${PREMIUM_SITE.projectName}-${TEST_USER.username}`,
      userId: TEST_USER.id,
      customDomain: PREMIUM_SITE.customDomain,
      // Live: the domain already reaches us.
      customDomainLiveAt: new Date(),
      plan: Plan.PREMIUM,
      enableRss: true,
      configJson: { annotations: true },
    },
    update: {
      projectName: PREMIUM_SITE.projectName,
      subdomain: `${PREMIUM_SITE.projectName}-${TEST_USER.username}`,
      customDomain: PREMIUM_SITE.customDomain,
      customDomainLiveAt: new Date(),
      plan: Plan.PREMIUM,
      enableRss: true,
      configJson: { annotations: true },
    },
  });

  // 4. Upsert Password Site (Premium, so its members are not lapsed)
  const accessPasswordHash = await bcrypt.hash(PASSWORD_SITE_PASSWORD, 10);
  await db.site.upsert({
    where: { id: PASSWORD_SITE.id },
    create: {
      id: PASSWORD_SITE.id,
      projectName: PASSWORD_SITE.projectName,
      subdomain: PASSWORD_SITE_SUBDOMAIN,
      userId: TEST_USER.id,
      plan: Plan.PREMIUM,
      privacyMode: 'PASSWORD',
      accessPasswordHash,
      tokenVersion: 1,
      configJson: { annotations: true },
    },
    update: {
      projectName: PASSWORD_SITE.projectName,
      subdomain: PASSWORD_SITE_SUBDOMAIN,
      plan: Plan.PREMIUM,
      privacyMode: 'PASSWORD',
      accessPasswordHash,
      tokenVersion: 1,
      configJson: { annotations: true },
    },
  });

  // 5. Upsert Password + Custom Domain Site (regression fixture for the
  //    redirect loop fixed in 04b2128c: PASSWORD + PREMIUM + customDomain).
  //    The domain is not live (added while the site was restricted): the
  //    first request through it, `/_login`, marks it live.
  await db.site.upsert({
    where: { id: PASSWORD_CUSTOM_DOMAIN_SITE.id },
    create: {
      id: PASSWORD_CUSTOM_DOMAIN_SITE.id,
      projectName: PASSWORD_CUSTOM_DOMAIN_SITE.projectName,
      subdomain: PASSWORD_CUSTOM_DOMAIN_SITE_SUBDOMAIN,
      userId: TEST_USER.id,
      customDomain: PASSWORD_CUSTOM_DOMAIN_SITE.customDomain,
      customDomainLiveAt: null,
      plan: Plan.PREMIUM,
      privacyMode: 'PASSWORD',
      accessPasswordHash,
      tokenVersion: 1,
    },
    update: {
      projectName: PASSWORD_CUSTOM_DOMAIN_SITE.projectName,
      subdomain: PASSWORD_CUSTOM_DOMAIN_SITE_SUBDOMAIN,
      customDomain: PASSWORD_CUSTOM_DOMAIN_SITE.customDomain,
      customDomainLiveAt: null,
      plan: Plan.PREMIUM,
      privacyMode: 'PASSWORD',
      accessPasswordHash,
      tokenVersion: 1,
    },
  });

  // 5b. Upsert the listings demo site (e2e/fixtures/listings-demo)
  await db.site.upsert({
    where: { id: LISTINGS_SITE.id },
    create: {
      id: LISTINGS_SITE.id,
      projectName: LISTINGS_SITE.projectName,
      subdomain: LISTINGS_SITE_SUBDOMAIN,
      userId: TEST_USER.id,
      enableRss: true,
    },
    update: {
      projectName: LISTINGS_SITE.projectName,
      subdomain: LISTINGS_SITE_SUBDOMAIN,
      enableRss: true,
    },
  });

  await db.site.upsert({
    where: { id: STATIC_MDX_SITE.id },
    create: {
      id: STATIC_MDX_SITE.id,
      projectName: STATIC_MDX_SITE.projectName,
      subdomain: STATIC_MDX_SITE_SUBDOMAIN,
      userId: TEST_USER.id,
    },
    update: {
      projectName: STATIC_MDX_SITE.projectName,
      subdomain: STATIC_MDX_SITE_SUBDOMAIN,
    },
  });

  // 5c. Roles site: owner TEST_USER, two admins and an editor (no content)
  for (const { user } of ROLES_MEMBERS) {
    await db.user
      .deleteMany({
        where: { OR: [{ id: user.id }, { username: user.username }] },
      })
      .catch(() => {});
    await db.user.create({
      data: {
        id: user.id,
        username: user.username,
        email: user.email,
        name: user.name,
      },
    });
  }
  await db.site.upsert({
    where: { id: ROLES_SITE.id },
    create: {
      id: ROLES_SITE.id,
      projectName: ROLES_SITE.projectName,
      subdomain: `${ROLES_SITE.projectName}-${TEST_USER.username}`,
      userId: TEST_USER.id,
      plan: Plan.PREMIUM,
      configJson: { annotations: true },
    },
    update: {
      projectName: ROLES_SITE.projectName,
      subdomain: `${ROLES_SITE.projectName}-${TEST_USER.username}`,
      plan: Plan.PREMIUM,
      customDomain: null,
      configJson: { annotations: true },
    },
  });
  for (const { id, userId, token } of ROLES_PATS) {
    await db.accessToken.deleteMany({ where: { id } });
    await db.accessToken.create({
      data: {
        id,
        userId,
        type: TokenType.PAT,
        name: 'e2e site roles',
        token: crypto.createHash('sha256').update(token).digest('hex'),
      },
    });
  }
  await resetRolesSiteMembers();

  // 5d. Members-only sites: a viewer and a commenter on both
  for (const { user } of MEMBERS_SITE_USERS) {
    await db.user
      .deleteMany({
        where: { OR: [{ id: user.id }, { username: user.username }] },
      })
      .catch(() => {});
    await db.user.create({
      data: {
        id: user.id,
        username: user.username,
        email: user.email,
        name: user.name,
      },
    });
  }
  for (const { site, subdomain, customDomain } of [
    {
      site: MEMBERS_SITE,
      subdomain: MEMBERS_SITE_SUBDOMAIN,
      customDomain: null,
    },
    {
      site: MEMBERS_CUSTOM_DOMAIN_SITE,
      subdomain: MEMBERS_CUSTOM_DOMAIN_SITE_SUBDOMAIN,
      customDomain: MEMBERS_CUSTOM_DOMAIN_SITE.customDomain,
    },
  ]) {
    const data = {
      projectName: site.projectName,
      subdomain,
      customDomain,
      // Live: the domain already reaches us.
      customDomainLiveAt: customDomain ? new Date() : null,
      plan: Plan.PREMIUM,
      privacyMode: 'MEMBERS' as const,
      accessPasswordHash: null,
      tokenVersion: 1,
      configJson: { annotations: true },
    };
    await db.site.upsert({
      where: { id: site.id },
      create: { id: site.id, userId: TEST_USER.id, ...data },
      update: data,
    });
  }
  await resetMembersSiteMembers();

  // 6. Upload fixtures to MinIO and create Blob records for all sites
  await uploadFixturesForSite(FREE_SITE.id, db, s3);
  await uploadFixturesForSite(PREMIUM_SITE.id, db, s3);
  await uploadFixturesForSite(PASSWORD_SITE.id, db, s3);
  await uploadFixturesForSite(PASSWORD_CUSTOM_DOMAIN_SITE.id, db, s3);
  await uploadFixturesForSite(MEMBERS_SITE.id, db, s3);
  await uploadFixturesForSite(MEMBERS_CUSTOM_DOMAIN_SITE.id, db, s3);
  await uploadFixturesForSite(LISTINGS_SITE.id, db, s3, {
    dir: LISTINGS_SITE_DIR,
    encodeAppPath: true,
  });
  await uploadFixturesForSite(STATIC_MDX_SITE.id, db, s3, {
    dir: STATIC_MDX_SITE_DIR,
  });

  // 7. Seed backlink Link records for backlinks e2e tests
  await seedBacklinksForSite(FREE_SITE.id, db);
  await seedBacklinksForSite(PREMIUM_SITE.id, db);

  // 8. Invalidate Next.js Data Cache after all data (including links) is in place
  await revalidateCache();
}

// --- Teardown ---

export async function teardown(): Promise<void> {
  const db = getPrisma();
  // Deleting the user cascades to sites and blobs
  await db.user.delete({ where: { id: TEST_USER.id } }).catch(() => {});
  await db.accessToken
    .deleteMany({ where: { id: { in: ROLES_PATS.map((t) => t.id) } } })
    .catch(() => {});
  for (const { user } of [...ROLES_MEMBERS, ...MEMBERS_SITE_USERS]) {
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
  await db.$disconnect();
}

// Allow running standalone: npx tsx e2e/helpers/seed.ts [teardown]
if (process.argv[1]?.endsWith('seed.ts')) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

  const fn = process.argv[2] === 'teardown' ? teardown : seed;
  fn()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
