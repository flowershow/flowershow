import {
  AnonPublishRequestSchema,
  type AnonPublishResponse,
} from '@flowershow/api-contract';
import { isFilePagePath, pageSlugFromPath } from '@flowershow/core';
import { NextRequest, NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import {
  ANONYMOUS_USER_ID,
  generateOwnershipToken,
  isValidAnonymousUserId,
} from '@/lib/anonymous-user';
import { startPublishFinalizerWorkflow } from '@/lib/cloudflare-worker';
import {
  generatePresignedUploadUrl,
  getContentType,
} from '@/lib/content-store';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import PostHogClient from '@/lib/server-posthog';
import { SITE_CONFIG_DEFAULTS } from '@/lib/site-config';
import { buildSubdomain } from '@/lib/site-subdomain';
import { createSiteCollection } from '@/lib/typesense';
import prisma from '@/server/db';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const MAX_FILES = 5;

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const protocol = isSecure ? 'https' : 'http';

interface FileUploadInfo {
  fileName: string;
  uploadUrl: string;
}

/**
 * POST /api/sites/publish-anon
 *
 * Create an anonymous site without authentication.
 * Returns presigned upload URLs for the client to upload files directly to R2.
 *
 * No authentication required (rate-limited by IP).
 *
 * Request body: {
 *   files: Array<{ fileName: string, fileSize: number, sha: string }>,
 *   anonymousUserId: string  // Client-generated persistent browser ID
 * }
 *
 * Response: {
 *   siteId: string,
 *   projectName: string,
 *   publishId: string,
 *   files: Array<{ fileName: string, uploadUrl: string }>,
 *   liveUrl: string,  // Absolute URL to the published site (or to the PDF's page when it is the only page)
 *   ownershipToken: string  // For claiming the site later
 * }
 *
 * Limitations:
 * - Max 5 files per site
 * - At least one page file (.md, .mdx, .docx or .pdf) required
 * - Sites expire in 7 days if not claimed
 */
export async function POST(request: NextRequest) {
  try {
    // Rate limiting
    const clientIp = getClientIp(request.headers);
    if (!checkRateLimit(clientIp, 10, 3600000)) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please try again later.' },
        { status: 429 },
      );
    }

    // Parse request
    const parsedBody = AnonPublishRequestSchema.safeParse(await request.json());
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: 'At least one file is required' },
        { status: 400 },
      );
    }

    const { files, anonymousUserId } = parsedBody.data;

    // Validate anonymousUserId
    if (!anonymousUserId || !isValidAnonymousUserId(anonymousUserId)) {
      return NextResponse.json(
        { error: 'Valid anonymousUserId is required' },
        { status: 400 },
      );
    }

    // Validate files array
    if (files.length > MAX_FILES) {
      return NextResponse.json(
        {
          error: `Maximum ${MAX_FILES} files allowed. Sign in to publish more.`,
        },
        { status: 400 },
      );
    }

    // Validate each file
    // Pages: Markdown, or Word documents (converted to a page on upload).
    // A PDF on its own is a page too (a file page), just never the home page.
    const markdownExtensions = ['md', 'mdx', 'docx'];
    let hasMarkdownFile = false;
    let firstFilePage: string | undefined;

    for (const file of files) {
      if (!file.fileName || typeof file.fileName !== 'string') {
        return NextResponse.json(
          { error: 'fileName is required for each file' },
          { status: 400 },
        );
      }

      const extension = file.fileName.split('.').pop()?.toLowerCase();
      if (!extension) {
        return NextResponse.json(
          { error: 'File must have an extension' },
          { status: 400 },
        );
      }

      if (markdownExtensions.includes(extension)) {
        hasMarkdownFile = true;
      } else if (!firstFilePage && isFilePagePath(file.fileName)) {
        firstFilePage = file.fileName;
      }

      if (
        !file.fileSize ||
        typeof file.fileSize !== 'number' ||
        file.fileSize <= 0
      ) {
        return NextResponse.json(
          { error: 'Invalid file size' },
          { status: 400 },
        );
      }

      if (file.fileSize > MAX_FILE_SIZE) {
        return NextResponse.json(
          {
            error: `File too large. Maximum size is ${
              MAX_FILE_SIZE / 1024 / 1024
            }MB`,
          },
          { status: 400 },
        );
      }

      if (!file.sha || typeof file.sha !== 'string') {
        return NextResponse.json(
          { error: 'sha is required for each file' },
          { status: 400 },
        );
      }
    }

    // Require at least one page file
    if (!hasMarkdownFile && !firstFilePage) {
      return NextResponse.json(
        {
          error:
            'At least one page file (.md, .mdx, .docx or .pdf) is required',
        },
        { status: 400 },
      );
    }

    // Generate unique project name
    const randomPart = Math.random().toString(36).substring(2, 10);
    const projectName = randomPart;

    // Create anonymous site with client's persistent anonymous user ID
    // Temporary sites expire in 7 days if not claimed
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const site = await prisma.site.create({
      data: {
        projectName,
        subdomain: buildSubdomain(projectName, 'anon'),
        userId: ANONYMOUS_USER_ID,
        anonymousOwnerId: anonymousUserId,
        isTemporary: true,
        expiresAt,
        configJson: SITE_CONFIG_DEFAULTS,
      },
    });

    await createSiteCollection(site.id);

    // Create Publish record for lifecycle tracking (fixes missing history for anon publishes)
    const publish = await prisma.publish.create({
      data: {
        siteId: site.id,
        source: 'anonymous',
      },
    });

    const presignedUrlExpiresAt = new Date(Date.now() + 3600 * 1000);

    // Create blob records and generate upload URLs for all files
    const fileUploads: FileUploadInfo[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i]!;
      const extension = file.fileName.split('.').pop()?.toLowerCase()!;

      await prisma.publishFile.create({
        data: {
          publishId: publish.id,
          path: file.fileName,
          changeType: 'added',
          status: 'uploading',
          presignedUrlExpiresAt,
        },
      });

      // Generate presigned upload URL — embed publishId so the queue consumer
      // can credit this publish when the file is processed
      const s3Key = `${site.id}/main/raw/${file.fileName}`;
      const contentType = getContentType(extension);
      const uploadUrl = await generatePresignedUploadUrl(
        s3Key,
        3600, // 1 hour expiry
        contentType,
        { 'publish-id': publish.id },
        new Set(['x-amz-meta-publish-id']),
      );

      fileUploads.push({
        fileName: file.fileName,
        uploadUrl,
      });
    }

    try {
      await startPublishFinalizerWorkflow(publish.id, site.id);
    } catch (lifecycleErr) {
      console.error(
        'Failed to start lifecycle workflow for anon publish:',
        lifecycleErr,
      );
    }

    // Construct live URL. A PDF never becomes the home page, so with no other
    // page the link goes to the PDF's own page.
    const filePageSlug =
      !hasMarkdownFile && firstFilePage
        ? (pageSlugFromPath(firstFilePage) ?? '')
        : '';
    const liveUrl = `${protocol}://${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}${filePageSlug}`;

    // Track analytics
    const posthog = PostHogClient();
    posthog.capture({
      distinctId: site.id,
      event: 'content_published',
      properties: {
        publish_method: 'drag_drop_anon',
        site_id: site.id,
      },
    });
    await posthog.shutdown();

    // Generate ownership token for claiming later
    // Token is reusable across all sites for this browser
    const ownershipToken = generateOwnershipToken(anonymousUserId);

    const response: AnonPublishResponse = {
      siteId: site.id,
      projectName,
      publishId: publish.id,
      files: fileUploads,
      liveUrl,
      ownershipToken,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Publish error:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'POST /api/sites/publish-anon',
    });
    await posthog.shutdown();

    return NextResponse.json(
      { error: 'Failed to create site. Please try again.' },
      { status: 500 },
    );
  }
}
