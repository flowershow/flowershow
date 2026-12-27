import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CreateSiteRequestSchema,
  CreateSiteResponseSchema,
  DeleteFilesRequestSchema,
  DeleteFilesResponseSchema,
  DeleteSiteResponseSchema,
  ErrorSchema,
  GetSiteResponseSchema,
  ListSitesQuerySchema,
  ListSitesResponseSchema,
  PublicStatusResponseSchema,
  PublishFilesRequestSchema,
  PublishFilesResponseSchema,
  SiteStatusQuerySchema,
  StatusResponseSchema,
  SyncRequestSchema,
  SyncResponseSchema,
  GITHUB_SYNC_CONFLICT,
  GITHUB_SYNC_OVERWRITE_HEADER,
  GitHubSyncConflictErrorSchema,
} from '../schemas.js';

/** Shared 403 description for routes an owner or a Premium editor may call. */
export const FORBIDDEN_OR_PREMIUM_REQUIRED =
  "Forbidden, or `premium_required` when the caller is an editor and the site's Premium plan has lapsed";

/** Optional header that lets a write go ahead on a site that syncs from GitHub. */
const githubSyncOverwriteHeaders = z.object({
  [GITHUB_SYNC_OVERWRITE_HEADER]: z
    .literal('true')
    .optional()
    .describe(
      'Send `true`, only after the user has confirmed, to publish to a site that syncs from GitHub. Without it such a site refuses the write with 409 `' +
        GITHUB_SYNC_CONFLICT +
        '`, because the next GitHub sync overwrites what is published.',
    ),
});

/** 409 for a direct publish to a site that syncs from GitHub. */
const GITHUB_SYNC_CONFLICT_DESCRIPTION =
  'Error `' +
  GITHUB_SYNC_CONFLICT +
  '`: the site syncs from a GitHub repository, so the next sync would overwrite this publish. `message` names the repository and says what to do. Retry with the `' +
  GITHUB_SYNC_OVERWRITE_HEADER +
  ': true` header once the user confirms.';

export function registerSitesRoutes(registry: OpenAPIRegistry) {
  const ListSitesResponse = registry.register(
    'ListSitesResponse',
    ListSitesResponseSchema.openapi('ListSitesResponse'),
  );
  const GetSiteResponse = registry.register(
    'GetSiteResponse',
    GetSiteResponseSchema.openapi('GetSiteResponse'),
  );
  const CreateSiteRequest = registry.register(
    'CreateSiteRequest',
    CreateSiteRequestSchema.openapi('CreateSiteRequest'),
  );
  const CreateSiteResponse = registry.register(
    'CreateSiteResponse',
    CreateSiteResponseSchema.openapi('CreateSiteResponse'),
  );
  const DeleteSiteResponse = registry.register(
    'DeleteSiteResponse',
    DeleteSiteResponseSchema.openapi('DeleteSiteResponse'),
  );
  const SyncRequest = registry.register(
    'SyncRequest',
    SyncRequestSchema.openapi('SyncRequest'),
  );
  const SyncResponse = registry.register(
    'SyncResponse',
    SyncResponseSchema.openapi('SyncResponse'),
  );
  const PublishFilesRequest = registry.register(
    'PublishFilesRequest',
    PublishFilesRequestSchema.openapi('PublishFilesRequest'),
  );
  const PublishFilesResponse = registry.register(
    'PublishFilesResponse',
    PublishFilesResponseSchema.openapi('PublishFilesResponse'),
  );
  const DeleteFilesRequest = registry.register(
    'DeleteFilesRequest',
    DeleteFilesRequestSchema.openapi('DeleteFilesRequest'),
  );
  const DeleteFilesResponse = registry.register(
    'DeleteFilesResponse',
    DeleteFilesResponseSchema.openapi('DeleteFilesResponse'),
  );
  const StatusResponse = registry.register(
    'StatusResponse',
    StatusResponseSchema.openapi('StatusResponse'),
  );
  const PublicStatusResponse = registry.register(
    'PublicStatusResponse',
    PublicStatusResponseSchema.openapi('PublicStatusResponse'),
  );
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );
  const GitHubSyncConflictErrorResponse = registry.register(
    'GitHubSyncConflictError',
    GitHubSyncConflictErrorSchema.openapi('GitHubSyncConflictError'),
  );

  registry.registerPath({
    method: 'post',
    path: '/api/sites',
    operationId: 'createSite',
    summary: 'Create a new site',
    description:
      'Creates a new site for direct publishing (CLI, Obsidian plugin). The project name is sanitized to lowercase alphanumeric, hyphens, and underscores.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      body: {
        content: {
          'application/json': {
            schema: CreateSiteRequest,
          },
        },
      },
    },
    responses: {
      '201': {
        description: 'Site created',
        content: { 'application/json': { schema: CreateSiteResponse } },
      },
      '200': {
        description: 'Site overwritten (when overwrite=true and site existed)',
        content: { 'application/json': { schema: CreateSiteResponse } },
      },
      '400': {
        description: 'Invalid project name or user has no username',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '409': {
        description:
          'Site already exists (and overwrite is false), or, with overwrite, ' +
          GITHUB_SYNC_CONFLICT_DESCRIPTION,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '429': {
        description:
          'Too many sites created in the last hour (`rate_limited`); try again later',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites',
    operationId: 'listSites',
    summary: "List user's sites",
    description:
      'Lists the sites the caller owns. With `includeShared=true` it also lists sites shared with them as an editor (Premium sites only; sites whose plan has lapsed are left out). Each site has a `role` (`owner` or `editor`) and an `owner.username`, in both modes.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: { query: ListSitesQuerySchema },
    responses: {
      '200': {
        description: 'List of sites',
        content: { 'application/json': { schema: ListSitesResponse } },
      },
      '400': {
        description: 'Invalid query parameter',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}',
    operationId: 'getSite',
    summary: 'Get site details',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      params: z.object({ siteId: z.string() }),
    },
    responses: {
      '200': {
        description: 'Site details',
        content: {
          'application/json': { schema: GetSiteResponse },
        },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: FORBIDDEN_OR_PREMIUM_REQUIRED,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Resource not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/sites/id/{siteId}',
    operationId: 'deleteSite',
    summary: 'Delete a site',
    description:
      'Deletes a site and all its content from R2 storage and the database.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      params: z.object({ siteId: z.string() }),
    },
    responses: {
      '200': {
        description: 'Site deleted',
        content: { 'application/json': { schema: DeleteSiteResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: 'Access denied',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Resource not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/sync',
    operationId: 'syncSite',
    summary: 'Sync files to a site',
    description:
      'Unified sync endpoint. Compares a local file manifest with the server state and returns presigned upload URLs for new/modified files. Accepts the site owner\'s CLI/PAT token, or a site-scoped claim token (`fs_claim_…`) for an anonymous site; claim-token publishes are limited to 200 files and 50 MB in total (in merge mode, counted over the whole site after the change).\n\n`mode` controls what happens to existing files that are not in `files`: `replace` (the default) deletes them, so `files` is the complete site; `merge` keeps them and deletes only the paths listed in `delete` (paths that do not exist are ignored). `delete` is only accepted with `mode: "merge"` and must not overlap `files`. Paths whose deletion failed are listed in `deleteFailed`. In merge mode, only earlier in-flight uploads of the paths sent or deleted are canceled.\n\nA site that syncs from GitHub refuses non-dry-run requests with 409 `github_sync_conflict` unless the `X-Flowershow-Allow-GitHub-Sync-Overwrite: true` header is sent (dry runs are always allowed).',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      params: z.object({ siteId: z.string() }),
      headers: githubSyncOverwriteHeaders,
      body: {
        content: {
          'application/json': {
            schema: SyncRequest,
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Sync result',
        content: { 'application/json': { schema: SyncResponse } },
      },
      '400': {
        description: 'Invalid request',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: FORBIDDEN_OR_PREMIUM_REQUIRED,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Resource not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '409': {
        description:
          'Anonymous site has been claimed into an account (claim-token requests only; error "claimed"), or, for a non-dry-run request, ' +
          GITHUB_SYNC_CONFLICT_DESCRIPTION,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '410': {
        description: 'Anonymous site has expired (claim-token requests only)',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '413': {
        description:
          'Payload too large: a file over 100 MB, or more than 1000 new/changed files or 500 MB of them in one non-dry-run request (unchanged files in the manifest do not count); claim-token publishes: max 200 files, 50 MB total',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/files',
    operationId: 'publishFiles',
    summary: 'Publish specific files',
    description:
      'Additive file publishing — returns presigned upload URLs for the given files without affecting other files on the site. A site that syncs from GitHub refuses it with 409 `github_sync_conflict` unless the `X-Flowershow-Allow-GitHub-Sync-Overwrite: true` header is sent.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      params: z.object({ siteId: z.string() }),
      headers: githubSyncOverwriteHeaders,
      body: {
        content: {
          'application/json': {
            schema: PublishFilesRequest,
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Upload URLs for each file',
        content: {
          'application/json': {
            schema: z.object({ files: PublishFilesResponse.shape.files }),
          },
        },
      },
      '400': {
        description: 'Invalid request',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: FORBIDDEN_OR_PREMIUM_REQUIRED,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Resource not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '409': {
        description: GITHUB_SYNC_CONFLICT_DESCRIPTION,
        content: {
          'application/json': { schema: GitHubSyncConflictErrorResponse },
        },
      },
      '413': {
        description: 'Payload too large',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/sites/id/{siteId}/files',
    operationId: 'deleteFiles',
    summary: 'Delete specific files',
    description:
      'Unpublish specific files from a site (removes from R2 storage and database). A site that syncs from GitHub refuses it with 409 `github_sync_conflict` unless the `X-Flowershow-Allow-GitHub-Sync-Overwrite: true` header is sent.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: {
      params: z.object({ siteId: z.string() }),
      headers: githubSyncOverwriteHeaders,
      body: {
        content: {
          'application/json': {
            schema: DeleteFilesRequest,
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Deletion result',
        content: { 'application/json': { schema: DeleteFilesResponse } },
      },
      '400': {
        description: 'Invalid request',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '401': {
        description: 'Not authenticated',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: FORBIDDEN_OR_PREMIUM_REQUIRED,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Resource not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '409': {
        description: GITHUB_SYNC_CONFLICT_DESCRIPTION,
        content: {
          'application/json': { schema: GitHubSyncConflictErrorResponse },
        },
      },
      '413': {
        description: 'Too many paths',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/status',
    operationId: 'getSiteStatus',
    summary: 'Get file processing status',
    description:
      "Polling endpoint for file processing status. Returns the detailed status to the site owner's CLI/PAT token or to a site-scoped claim token (`fs_claim_…`) for an anonymous site; unauthenticated callers get the public status. It reports the publish given in `publishId` (as returned by the publish endpoints; needs a token), or the site's newest publish without it. Files with status `expired` (never received in storage before the publish timed out) count as failed, like `error`.",
    tags: ['Sites'],
    security: [{ bearerToken: [] }, {}],
    request: {
      params: z.object({ siteId: z.string() }),
      query: SiteStatusQuerySchema,
    },
    responses: {
      '400': {
        description: 'Invalid query',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '200': {
        description: 'Processing status',
        content: {
          'application/json': {
            schema: z.union([StatusResponse, PublicStatusResponse]),
          },
        },
      },
      '401': {
        description: 'Invalid claim token, or `publishId` without a valid token',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '403': {
        description: FORBIDDEN_OR_PREMIUM_REQUIRED,
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '404': {
        description: 'Site not found, or it has no such publish',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '409': {
        description:
          'Anonymous site has been claimed into an account (claim-token requests only; error "claimed")',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '410': {
        description: 'Anonymous site has expired (claim-token requests only)',
        content: { 'application/json': { schema: ErrorResponse } },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });
}
