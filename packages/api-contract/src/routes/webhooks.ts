import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  DomainVerificationSchema,
  ErrorSchema,
  LlmsTxtParamsSchema,
  OgImagePageParamsSchema,
  OgImageSiteParamsSchema,
  RobotsParamsSchema,
  SitemapParamsSchema,
  StripeWebhookReceivedResponseSchema,
  SuccessResponseSchema,
} from '../schemas.js';

export function registerWebhooksRoutes(registry: OpenAPIRegistry) {
  const SuccessResponse = registry.register(
    'SuccessResponse',
    SuccessResponseSchema.openapi('SuccessResponse'),
  );
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );
  const DomainVerification = registry.register(
    'DomainVerification',
    DomainVerificationSchema.openapi('DomainVerification'),
  );
  const StripeWebhookReceivedResponse = registry.register(
    'StripeWebhookReceivedResponse',
    StripeWebhookReceivedResponseSchema.openapi(
      'StripeWebhookReceivedResponse',
    ),
  );

  registry.registerPath({
    method: 'post',
    path: '/api/webhooks/github-app',
    operationId: 'githubAppWebhook',
    summary: 'GitHub App webhook',
    description:
      'Receives webhook events from the Flowershow GitHub App. Handles installation lifecycle events, push events and pull request events (previews).',
    tags: ['Webhooks'],
    security: [{ githubWebhookSignature: [] }],
    request: {
      headers: z.object({
        'x-github-event': z.enum([
          'installation',
          'installation_repositories',
          'push',
          'pull_request',
          'ping',
        ]),
      }),
      body: {
        content: {
          'application/json': {
            schema: z.object({
              action: z.string(),
              installation: z
                .object({
                  id: z.number(),
                  account: z
                    .object({
                      id: z.number(),
                      login: z.string(),
                      type: z.enum(['User', 'Organization']),
                    })
                    .optional(),
                  suspended_at: z.string().nullable().optional(),
                  suspended_by: z
                    .object({ login: z.string() })
                    .nullable()
                    .optional(),
                })
                .optional(),
              pull_request: z.object({ number: z.number() }).optional(),
              repositories: z
                .array(
                  z.object({
                    id: z.number(),
                    name: z.string(),
                    full_name: z.string(),
                    private: z.boolean(),
                  }),
                )
                .optional(),
            }),
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Webhook processed',
        content: { 'application/json': { schema: SuccessResponse } },
      },
      '401': {
        description: 'Missing or invalid signature',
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
    path: '/api/stripe/webhook',
    operationId: 'stripeWebhook',
    summary: 'Stripe webhook',
    description:
      'Receives Stripe webhook events for subscription lifecycle management.',
    tags: ['Webhooks'],
    security: [{ stripeWebhookSignature: [] }],
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({}).passthrough(),
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Event received',
        content: {
          'application/json': {
            schema: StripeWebhookReceivedResponse,
          },
        },
      },
      '400': {
        description: 'Signature verification failed',
        content: {
          'application/json': { schema: z.object({ message: z.string() }) },
        },
      },
      '500': {
        description: 'Internal server error',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/domain/{domain}/verify',
    operationId: 'verifyDomain',
    summary: 'Verify custom domain DNS configuration',
    description: 'Checks the DNS configuration status of a custom domain.',
    tags: ['Domain'],
    security: [],
    request: {
      params: z.object({ domain: z.string() }),
    },
    responses: {
      '200': {
        description: 'Domain verification status',
        headers: {
          'Cache-Control': {
            schema: { type: 'string', example: 'no-store, max-age=0' },
          },
        },
        content: { 'application/json': { schema: DomainVerification } },
      },
      '404': {
        description: 'Domain not found',
        content: { 'application/json': { schema: ErrorResponse } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sitemap/{user}/{project}',
    operationId: 'getSitemap',
    summary: 'Generate XML sitemap',
    description:
      'Generates an XML sitemap for a site. Includes only successfully synced markdown files.',
    tags: ['SEO'],
    security: [],
    request: {
      params: SitemapParamsSchema,
    },
    responses: {
      '200': {
        description: 'XML sitemap',
        content: { 'application/xml': { schema: z.string() } },
      },
      '404': {
        description: 'Site not found',
        content: { 'text/plain': { schema: z.string() } },
      },
    },
  });

  const ogImageDescription =
    'Renders the 1200x630 PNG social preview card for a site or page. Public and unauthenticated: password-protected sites and unknown or unpublished pages get the site-level card, never page content. The `v` query parameter is a version hash; a matching `v` is cached immutably, anything else gets a short cache. Reached as `/_og/{slug}` on site hosts.';
  const ogImageResponses = {
    '200': {
      description: 'PNG card image',
      content: {
        'image/png': { schema: z.string().openapi({ format: 'binary' }) },
      },
    },
    '302': {
      description: 'Redirect to the static thumbnail when rendering fails',
    },
    '404': {
      description: 'Site not found or social cards disabled',
      content: { 'text/plain': { schema: z.string() } },
    },
  };

  registry.registerPath({
    method: 'get',
    path: '/api/og/{user}/{project}',
    operationId: 'getSiteSocialCardImage',
    summary: 'Social preview card image (site)',
    description: ogImageDescription,
    tags: ['SEO'],
    security: [],
    request: {
      params: OgImageSiteParamsSchema,
      query: z.object({ v: z.string().optional() }),
    },
    responses: ogImageResponses,
  });

  registry.registerPath({
    method: 'get',
    path: '/api/og/{user}/{project}/{slug}',
    operationId: 'getSocialCardImage',
    summary: 'Social preview card image (page)',
    description: ogImageDescription,
    tags: ['SEO'],
    security: [],
    request: {
      params: OgImagePageParamsSchema,
      query: z.object({ v: z.string().optional() }),
    },
    responses: ogImageResponses,
  });

  registry.registerPath({
    method: 'get',
    path: '/api/robots/{hostname}',
    operationId: 'getRobotsTxt',
    summary: 'Generate robots.txt',
    description: 'Generates a robots.txt file for a site with a custom domain.',
    tags: ['SEO'],
    security: [],
    request: {
      params: RobotsParamsSchema,
    },
    responses: {
      '200': {
        description: 'robots.txt content',
        content: { 'text/plain': { schema: z.string() } },
      },
      '404': {
        description: 'Site not found',
        content: { 'text/plain': { schema: z.string() } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/llms/{user}/{project}',
    operationId: 'getLlmsTxt',
    summary: 'Generate llms.txt',
    description:
      "Serves a site's llms.txt (https://llmstxt.org), reached as `/llms.txt` on site hosts. A published `llms.txt` file is served as-is. Otherwise, when `enableLlmsTxt` is on, lists the site's published Markdown pages with links to their `.md` source. Never generated for anonymous or password-protected sites.",
    tags: ['SEO'],
    security: [],
    request: {
      params: LlmsTxtParamsSchema,
    },
    responses: {
      '200': {
        description: 'llms.txt content',
        content: { 'text/plain': { schema: z.string() } },
      },
      '302': {
        description: "Redirect to the same file on the site's own host",
      },
      '404': {
        description: 'Site not found, or llms.txt not enabled',
        content: { 'text/plain': { schema: z.string() } },
      },
    },
  });
}
