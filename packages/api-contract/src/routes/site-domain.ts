import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ErrorSchema,
  SetSiteDomainRequestSchema,
  SiteDomainSchema,
  UpgradeRequiredErrorSchema,
} from '../schemas.js';

const PATH = '/api/sites/id/{siteId}/domain';

/** A site's custom domain: read its status and DNS records, set it, remove it. */
export function registerSiteDomainRoutes(registry: OpenAPIRegistry) {
  const SiteDomain = registry.register(
    'SiteDomain',
    SiteDomainSchema.openapi('SiteDomain'),
  );
  const SetSiteDomainRequest = registry.register(
    'SetSiteDomainRequest',
    SetSiteDomainRequestSchema.openapi('SetSiteDomainRequest'),
  );
  const UpgradeRequiredError = registry.register(
    'UpgradeRequiredError',
    UpgradeRequiredErrorSchema.openapi('UpgradeRequiredError'),
  );
  const ErrorResponse = registry.register(
    'Error',
    ErrorSchema.openapi('Error'),
  );

  const params = z.object({ siteId: z.string() });
  const error = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorResponse } },
  });
  const status = (description: string) => ({
    description,
    content: { 'application/json': { schema: SiteDomain } },
  });
  const common = {
    '401': error('Not authenticated'),
    '404': error('Site not found'),
    '500': error('Internal server error'),
  };

  registry.registerPath({
    method: 'get',
    path: PATH,
    operationId: 'getSiteDomain',
    summary: "Get a site's custom domain, its status and DNS records",
    description:
      "Checks the site's custom domain now and returns the exact DNS records it needs. Poll it after adding the records until `status` is `active`. `status` is `none` when the site has no custom domain. Anyone who may publish to the site can read it.",
    tags: ['Domain'],
    security: [{ bearerToken: [] }],
    request: { params },
    responses: {
      '200': status('Custom domain status'),
      '403': error(
        "Forbidden, or `premium_required` when the caller is a member and the site's Premium plan has lapsed",
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: 'put',
    path: PATH,
    operationId: 'setSiteDomain',
    summary: "Set a site's custom domain",
    description:
      'Sets or replaces the custom domain and returns its status with the DNS records to add. Setting the same domain again is safe. Only the site owner can do this, and the site must be on Premium.',
    tags: ['Domain'],
    security: [{ bearerToken: [] }],
    request: {
      params,
      body: { content: { 'application/json': { schema: SetSiteDomainRequest } } },
    },
    responses: {
      '200': status('Domain saved'),
      '400': error(
        '`invalid_request` for a malformed body, `invalid_domain` for a domain that is not valid or is one of ours',
      ),
      '403': {
        description:
          '`premium_required` (with `upgradeUrl`) when the site is not on Premium, or `forbidden` when the caller is not the owner',
        content: {
          'application/json': {
            schema: z.union([UpgradeRequiredError, ErrorResponse]),
          },
        },
      },
      '409': error(
        '`domain_in_use`: another Flowershow site uses this domain, or its www or bare twin. `domain_busy`: it is being changed right now, so try again',
      ),
      '502': error(
        '`domain_refused`: our hosting provider would not add the domain. The site keeps the domain it had.',
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: PATH,
    operationId: 'removeSiteDomain',
    summary: "Remove a site's custom domain",
    description:
      'Removes the custom domain; the site stays at its Flowershow address. Succeeds when there is none. Only the site owner can do this, on any plan.',
    tags: ['Domain'],
    security: [{ bearerToken: [] }],
    request: { params },
    responses: {
      '200': status('Domain removed (`status` is `none`)'),
      '403': error('The caller is not the owner'),
      ...common,
    },
  });
}
