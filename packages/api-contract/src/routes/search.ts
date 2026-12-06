import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ErrorSchema,
  SearchProxyBodySchema,
  SearchProxyParamsSchema,
} from '../schemas.js';

export function registerSearchRoutes(registry: OpenAPIRegistry) {
  const ErrorResponse = registry.register('Error', ErrorSchema.openapi('Error'));
  const error = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorResponse } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/search/{user}/{project}/multi_search',
    operationId: 'searchSite',
    summary: 'Search a site',
    description:
      "Full-text search over one site, proxied to Typesense. Access is by the site's visitor-password cookie; non-protected sites are open. On a site host this route is reached as `POST /_search/multi_search`. `user` is `_domain` and `project` the hostname for custom domains. Only `q`, `page` and `per_page` of each search are used; the collection, fields and filters are fixed server-side.",
    tags: ['Site Access'],
    security: [{ siteOwnerCookie: [] }, {}],
    request: {
      params: SearchProxyParamsSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: SearchProxyBodySchema } },
      },
    },
    responses: {
      '200': {
        description: 'The Typesense multi_search response, passed through',
        content: { 'application/json': { schema: z.unknown() } },
      },
      '400': error('Body is not JSON or has no usable searches'),
      '401': error('The site is password-protected and the caller has no access'),
      '404': error('Site not found, or unsupported search path'),
      '502': error('Typesense failed or was unreachable (`upstream_error`)'),
    },
  });
}
