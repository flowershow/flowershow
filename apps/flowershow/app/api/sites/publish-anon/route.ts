import {
  AnonPublishRequestSchema,
  type AnonPublishResponse,
} from '@flowershow/api-contract';
import { isFilePagePath, onlyFilePageSlug } from '@flowershow/core';
import { NextRequest, NextResponse } from 'next/server';
import { hashIp } from '@/lib/anon-rate-limit';
import { createAnonSite } from '@/lib/anon-site';
import {
  ANONYMOUS_TOKEN_KEY,
  generateOwnershipToken,
  resolveAnonymousOwner,
} from '@/lib/anonymous-user';
import { startPublishFinalizerWorkflow } from '@/lib/cloudflare-worker';
import {
  generatePresignedUploadUrl,
  getContentType,
} from '@/lib/content-store';
import { getClientIp } from '@/lib/rate-limit';
import PostHogClient from '@/lib/server-posthog';
import prisma from '@/server/db';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const MAX_FILES = 5;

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
 * No authentication required (limited per network, see createAnonSite).
 *
 * Request body: {
 *   files: Array<{ fileName: string, fileSize: number, sha: string }>
 * }
 * The browser's ownership token is read from its cookie, if it has one.
 *
 * Response: {
 *   siteId: string,
 *   projectName: string,
 *   publishId: string,
 *   files: Array<{ fileName: string, uploadUrl: string }>,
 *   liveUrl: string,  // Absolute URL to the published site (or to the PDF's page when it is the only page)
 *   ownershipToken: string,  // For claiming the site later
 *   anonymousUserId: string  // The browser ID the token is for
 * }
 *
 * Limitations:
 * - Max 5 files per site
 * - At least one page file (.md, .mdx, .docx or .pdf) required
 * - Sites expire in 7 days if not claimed
 */
export async function POST(request: NextRequest) {
  try {
    // Parse request
    const parsedBody = AnonPublishRequestSchema.safeParse(await request.json());
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: 'At least one file is required' },
        { status: 400 },
      );
    }

    const { files } = parsedBody.data;

    // One token covers all sites published from the same browser.
    const owner = resolveAnonymousOwner(
      request.cookies.get(ANONYMOUS_TOKEN_KEY)?.value,
    );
    const { anonymousUserId } = owner;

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

    // Same per-network limit and off switch as the CLI. The browser's own ID
    // owns the site, so its ownership token (below) can claim it.
    const created = await createAnonSite({
      bucket: hashIp(getClientIp(request.headers)),
      rateLimitedMessage:
        'Too many sites published from this network in the last hour. Try again later, or sign in to publish from your account.',
      anonymousUserId,
    });
    if (!created.ok) {
      return NextResponse.json(
        { error: created.message },
        { status: created.status },
      );
    }
    const { siteId, projectName, liveUrl: siteUrl } = created.site;

    // Create Publish record for lifecycle tracking (fixes missing history for anon publishes)
    const publish = await prisma.publish.create({
      data: {
        siteId,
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
      const s3Key = `${siteId}/main/raw/${file.fileName}`;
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
      await startPublishFinalizerWorkflow(publish.id, siteId);
    } catch (lifecycleErr) {
      console.error(
        'Failed to start lifecycle workflow for anon publish:',
        lifecycleErr,
      );
    }

    // Construct live URL. A PDF never becomes the home page, so with no other
    // page the link goes to the PDF's own page.
    const filePageSlug = onlyFilePageSlug(files.map((f) => f.fileName));
    const liveUrl = `${siteUrl}${filePageSlug}`;

    // Track analytics
    const posthog = PostHogClient();
    posthog.capture({
      distinctId: siteId,
      event: 'content_published',
      properties: {
        publish_method: 'drag_drop_anon',
        site_id: siteId,
      },
    });
    await posthog.shutdown();

    // Generate ownership token for claiming later
    // Token is reusable across all sites for this browser
    const ownershipToken = generateOwnershipToken(owner);

    const response: AnonPublishResponse = {
      siteId,
      projectName,
      publishId: publish.id,
      files: fileUploads,
      liveUrl,
      ownershipToken,
      anonymousUserId,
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
