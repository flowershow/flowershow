import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  CreateCheckoutRequestSchema,
  CreateCheckoutResponseSchema,
  ErrorSchema,
  ManageBillingErrorSchema,
} from '../schemas.js';
import { z } from 'zod';

/** Payment links for paid plans. There is no endpoint that charges. */
export function registerBillingRoutes(registry: OpenAPIRegistry) {
  const Request = registry.register(
    'CreateCheckoutRequest',
    CreateCheckoutRequestSchema.openapi('CreateCheckoutRequest'),
  );
  const Response = registry.register(
    'CreateCheckoutResponse',
    CreateCheckoutResponseSchema.openapi('CreateCheckoutResponse'),
  );
  const ManageBilling = registry.register(
    'ManageBillingError',
    ManageBillingErrorSchema.openapi('ManageBillingError'),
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
    path: '/api/billing/checkout',
    operationId: 'createCheckout',
    summary: 'Get a payment link for a paid plan',
    description:
      "Returns a link to Stripe's payment page. This never charges anyone: a person opens the link, sees the price and confirms. Repeat the request to see whether it is paid: `alreadyPremium` is then true. Until it is paid or expires, repeating it returns the same link. Asking for another plan or interval closes the earlier link.",
    tags: ['Billing'],
    security: [{ bearerToken: [] }],
    request: { body: { content: { 'application/json': { schema: Request } } } },
    responses: {
      '200': {
        description: 'A payment link, or `alreadyPremium`',
        content: { 'application/json': { schema: Response } },
      },
      '400': error('`invalid_request`'),
      '401': error('Not authenticated'),
      '403': error('Only the owner of the site can upgrade it'),
      '404': error('Site not found'),
      '409': {
        description:
          '`subscription_exists`: another plan, or one with a payment problem, has to be changed at `billingUrl`. `payment_received`: paid, and being switched on. `checkout_busy`: another link is being made, so try again',
        content: {
          'application/json': {
            schema: z.union([ManageBilling, ErrorResponse]),
          },
        },
      },
      '500': error('Internal server error'),
      '502': error(
        '`payment_unavailable`: Stripe could not be reached, or the plan is not on sale',
      ),
    },
  });
}
