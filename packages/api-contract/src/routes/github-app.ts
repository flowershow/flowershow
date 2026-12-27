import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ErrorSchema,
  GitHubAppCallbackQuerySchema,
  GitHubAppCallbackSuccessQuerySchema,
  GitHubAppInstallQuerySchema,
} from '../schemas.js';

export function registerGitHubAppRoutes(registry: OpenAPIRegistry) {
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/github-app/install',
    operationId: 'githubAppInstall',
    summary: 'Start a GitHub App installation',
    description:
      'Mints a signed, single-use state for the signed-in user, stores its nonce in a host-only cookie and redirects to the GitHub App installation page. Redirects to /login, and back here after signing in, when signed out.',
    tags: ['GitHub App'],
    security: [{ sessionCookie: [] }],
    request: {
      query: GitHubAppInstallQuerySchema,
    },
    responses: {
      '307': {
        description: 'Redirect to GitHub (or to /login when signed out)',
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/github-app/callback',
    operationId: 'githubAppCallback',
    summary: 'GitHub App OAuth callback',
    description:
      'Handles the redirect after a user installs or updates the GitHub App. When an org member who is not an owner requests an install, GitHub sends setup_action=request with no installation_id; the user is sent to a "request sent" page and nothing is stored. The signed state is single-use, must come back to the browser that started the flow (nonce cookie) and must belong to the signed-in user. An installation is linked only when the user is shown to have access to it: because it is their own personal-account install, because they are already linked to it, or via the OAuth `code` (the installation must be listed by GET /user/installations and the user must be able to read every repository in it). Otherwise the user is sent to the callback-success page with an `error`.',
    tags: ['GitHub App'],
    security: [],
    request: {
      query: GitHubAppCallbackQuerySchema,
    },
    responses: {
      '200': {
        description: 'Redirect completed',
      },
      '302': {
        description: 'Redirect to success page or error page',
      },
      '400': {
        description:
          'Missing installation_id or state parameter (install/update only)',
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/github-app/callback-success',
    operationId: 'githubAppCallbackSuccess',
    summary: 'GitHub App installation success page',
    description:
      'Returns an HTML page that communicates the installation result back to the opener window.',
    tags: ['GitHub App'],
    security: [],
    request: {
      query: GitHubAppCallbackSuccessQuerySchema,
    },
    responses: {
      '200': {
        description: 'HTML success page',
        content: { 'text/html': { schema: z.string() } },
      },
      '400': {
        description: 'Bad request',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });
}
