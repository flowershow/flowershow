import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ErrorSchema,
  SiteOwnerStatusSchema,
  SuccessResponseSchema,
} from '../schemas.js';

/**
 * Sign-in on site pages (redirect handshake), for every role. On a site host
 * the browser uses `/_flowershow/site/{signin,callback,me,signout}` (the older
 * `/_flowershow/owner/*` paths route identically), which the middleware maps
 * to these routes with the host's own site id. The site cookie only identifies
 * the account; what it may do is decided on each request from its current role.
 */
export function registerSiteOwnerRoutes(registry: OpenAPIRegistry) {
  const SiteOwnerStatus = registry.register(
    'SiteOwnerStatus',
    SiteOwnerStatusSchema.openapi('SiteOwnerStatus'),
  );
  const SuccessResponse = registry.register(
    'SuccessResponse',
    SuccessResponseSchema.openapi('SuccessResponse'),
  );
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );
  const siteParams = z.object({ siteId: z.string() });
  const returnQuery = z.object({
    return: z
      .string()
      .optional()
      .describe('Relative path on the site to come back to'),
  });
  const state = z
    .string()
    .regex(/^[A-Za-z0-9_-]{16,64}$/)
    .describe(
      'One-time value from `/_flowershow/site/signin`, also held in the host-only `__Host-fs_site_state` cookie (10 minutes) on the host where sign-in started',
    );

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/owner/authorize',
    operationId: 'authorizeSiteOwner',
    summary: 'Start sign-in on a site (cloud host)',
    description:
      'Checks the account session, then redirects to `<host>/_flowershow/site/callback` with a one-time code (single use, 60 seconds, redeemable only on `<host>`) and the `state`. The resulting site cookie identifies the account, and access is decided per request from its role. `<host>` is the `host` parameter when it is the site’s subdomain host or its live custom domain, else the site’s own origin. The code goes out silently only when `<host>` is the site’s subdomain and the account owns the site or has a member row (any role); otherwise the answer is a confirm page (“Continue to `<host>`?”) whose form POSTs the same fields here. A pending invite does not count: it is accepted only on the confirm POST. Without a valid `state`, redirects to `<site origin>/_flowershow/site/signin` to start properly. Not signed in: redirects to login and back. `return` is reduced to a relative path.',
    tags: ['Site Access'],
    security: [{ sessionCookie: [] }],
    request: {
      params: siteParams,
      query: returnQuery.extend({
        state: state.optional(),
        host: z
          .string()
          .optional()
          .describe(
            'The site host where sign-in started; used only when it is one of the site’s own hosts',
          ),
      }),
    },
    responses: {
      '200': {
        description:
          'Confirm page: the code would go to a custom domain, or the account is not a member. Never cached, not frameable.',
        content: { 'text/html': { schema: z.string() } },
      },
      '302': {
        description:
          'Redirect to the site callback, to the site signin (no valid state), or to login',
      },
      '403': { description: 'Signed in, but the site does not exist' },
      '404': { description: 'The site has no address to sign in to' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/owner/authorize',
    operationId: 'confirmSiteOwnerAuthorize',
    summary: 'Confirm sign-in to a site (cloud host)',
    description:
      'The confirm page’s **Continue**. Only from a page on the cloud host (`Origin` must match). Runs the same checks as the GET, accepts a pending viewer or commenter invite for the account’s email, then issues the one-time code for `<host>` and redirects to `<host>/_flowershow/site/callback`. Not signed in: redirects to login and back to the GET. Without a valid `state`, redirects to the site’s own signin.',
    tags: ['Site Access'],
    security: [{ sessionCookie: [] }],
    request: {
      params: siteParams,
      body: {
        content: {
          'application/x-www-form-urlencoded': {
            schema: returnQuery.extend({
              state,
              host: z
                .string()
                .optional()
                .describe('The site host where sign-in started'),
            }),
          },
        },
      },
    },
    responses: {
      '303': { description: 'Code issued; redirect to the site callback' },
      '302': {
        description:
          'Redirect to login, or to the site signin (no valid state)',
      },
      '403': {
        description:
          'Not from a page on the cloud host, or the site does not exist',
      },
      '404': { description: 'The site has no address to sign in to' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/owner/callback',
    operationId: 'siteOwnerCallback',
    summary: 'Finish sign-in (site host)',
    description:
      'Requires `state` to match the state cookie set by `/_flowershow/site/signin` on this host, redeems the one-time code, sets the host-only, HttpOnly `__Host-fs_site_owner` cookie (7 days; identity only), clears the state cookie, then redirects to `return`. If the state or the code does not check out (a link opened late or in another browser), it sets no site cookie and restarts sign-in on this host once (`/_flowershow/site/signin?retry=1`); a second failure answers 400. Only on the site’s own host.',
    tags: ['Site Access'],
    security: [],
    request: {
      params: siteParams,
      query: returnQuery.extend({ code: z.string(), state }),
    },
    responses: {
      '303': {
        description:
          'Signed in, redirect to the return path; or not signed in, redirect to start sign-in again',
      },
      '400': {
        description:
          'Wrong host, or the restarted sign-in failed too (state missing or mismatched; code expired, used or for another site)',
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/owner/me',
    operationId: 'getSiteOwnerStatus',
    summary: 'The viewer’s role on this site',
    description:
      'Reads the site cookie and derives the role now. `role` is null for anonymous visitors, non-members and lapsed members; `isOwner` means the viewer can moderate (owner, admin or editor); `canComment` means commenter and up. Never cached (`Cache-Control: private, no-store`).',
    tags: ['Site Access'],
    security: [{ siteOwnerCookie: [] }, {}],
    request: { params: siteParams },
    responses: {
      '200': {
        description: 'Viewer status',
        content: { 'application/json': { schema: SiteOwnerStatus } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/owner/signout',
    operationId: 'siteOwnerSignout',
    summary: 'Sign out of the site (site host)',
    description:
      'Clears the site cookie on this host. The account session on the cloud host is untouched. Only accepted from a page on the same origin (`Origin` must match `Host`).',
    tags: ['Site Access'],
    security: [],
    request: { params: siteParams },
    responses: {
      '200': {
        description: 'Cookie cleared',
        content: { 'application/json': { schema: SuccessResponse } },
      },
      '403': {
        description: 'Not from a same-origin page',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });
}
