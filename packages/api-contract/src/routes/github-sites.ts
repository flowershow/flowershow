import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  CreateSiteFromGitHubRequestSchema,
  CreateSiteFromGitHubResponseSchema,
  ErrorSchema,
  GitHubAccessErrorSchema,
  ListGitHubInstallationsResponseSchema,
} from '../schemas.js';
import { z } from 'zod';

/** Creating a site that syncs from a GitHub repository. */
export function registerGitHubSitesRoutes(registry: OpenAPIRegistry) {
  const Request = registry.register(
    'CreateSiteFromGitHubRequest',
    CreateSiteFromGitHubRequestSchema.openapi('CreateSiteFromGitHubRequest'),
  );
  const Response = registry.register(
    'CreateSiteFromGitHubResponse',
    CreateSiteFromGitHubResponseSchema.openapi('CreateSiteFromGitHubResponse'),
  );
  const AccessError = registry.register(
    'GitHubAccessError',
    GitHubAccessErrorSchema.openapi('GitHubAccessError'),
  );
  const Installations = registry.register(
    'ListGitHubInstallationsResponse',
    ListGitHubInstallationsResponseSchema.openapi(
      'ListGitHubInstallationsResponse',
    ),
  );
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );
  const error = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorResponse } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/github',
    operationId: 'createSiteFromGitHub',
    summary: 'Create a site from a GitHub repository',
    description:
      'Creates a site connected to a repository and starts its first sync; later pushes sync by themselves. The repository must be covered by a GitHub App installation linked to the caller. If it is not, the 409 carries `installUrl`: a person opens it once, then the same request works. Poll `GET /api/sites/id/{siteId}/status` for the sync. Sending the same request again returns the existing site and syncs it again; to wait for a sync, poll the status instead. It never connects an existing site to a repository.',
    tags: ['Sites'],
    security: [{ bearerToken: [] }],
    request: { body: { content: { 'application/json': { schema: Request } } } },
    responses: {
      '201': {
        description: 'Site created and first sync started',
        content: { 'application/json': { schema: Response } },
      },
      '200': {
        description:
          'The site already existed with these settings and is syncing again. A sync already in progress is left to finish',
        content: { 'application/json': { schema: Response } },
      },
      '400': error(
        '`invalid_request`, `invalid_repository`, `invalid_root_dir`, `invalid_project_name`, `branch_not_found` or `root_dir_not_found`',
      ),
      '401': error('Not authenticated'),
      '409': {
        description:
          '`github_app_not_installed` or `github_repo_not_granted` (both with `installUrl`), `repository_is_private` when `publishPrivate` is needed, or `site_exists` when the name is taken by a site with other settings',
        content: {
          'application/json': { schema: z.union([AccessError, ErrorResponse]) },
        },
      },
      '429': error('`rate_limited`: too many sites created, or syncs of this site started, in the last hour'),
      '500': error('Internal server error'),
      '502': error(
        '`github_unavailable` (nothing was created) or `sync_failed` (the site exists but its sync did not start). Send the request again.',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/user/github-installations',
    operationId: 'listGitHubInstallations',
    summary: 'List the GitHub repositories the caller can publish',
    description:
      "The caller's GitHub App installations with the repositories each one covers, and the link for adding more.",
    tags: ['User'],
    security: [{ bearerToken: [] }],
    responses: {
      '200': {
        description: 'Installations and repositories',
        content: { 'application/json': { schema: Installations } },
      },
      '401': error('Not authenticated'),
      '500': error('Internal server error'),
    },
  });
}
