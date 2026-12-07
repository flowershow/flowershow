import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { FORBIDDEN_OR_PREMIUM_REQUIRED } from './sites.js';
import {
  AnnotationSettingsSchema,
  AnnotationsBulkRequestSchema,
  AnnotationsBulkResponseSchema,
  CreateAnnotationReplyRequestSchema,
  CreateAnnotationReplyResponseSchema,
  CreateAnnotationRequestSchema,
  CreateAnnotationResponseSchema,
  ErrorSchema,
  ListAnnotationsResponseSchema,
  SetAnnotationStatusRequestSchema,
  SetAnnotationStatusResponseSchema,
  UpdateAnnotationSettingsRequestSchema,
} from '../schemas.js';

export function registerAnnotationsRoutes(registry: OpenAPIRegistry) {
  const reg = <T extends z.ZodTypeAny>(name: string, schema: T) => registry.register(name, schema.openapi(name));
  const ListAnnotationsResponse = reg('ListAnnotationsResponse', ListAnnotationsResponseSchema);
  const CreateAnnotationRequest = reg('CreateAnnotationRequest', CreateAnnotationRequestSchema);
  const CreateAnnotationResponse = reg('CreateAnnotationResponse', CreateAnnotationResponseSchema);
  const CreateAnnotationReplyRequest = reg('CreateAnnotationReplyRequest', CreateAnnotationReplyRequestSchema);
  const CreateAnnotationReplyResponse = reg('CreateAnnotationReplyResponse', CreateAnnotationReplyResponseSchema);
  const SetAnnotationStatusRequest = reg('SetAnnotationStatusRequest', SetAnnotationStatusRequestSchema);
  const SetAnnotationStatusResponse = reg('SetAnnotationStatusResponse', SetAnnotationStatusResponseSchema);
  const AnnotationsBulkRequest = reg('AnnotationsBulkRequest', AnnotationsBulkRequestSchema);
  const AnnotationsBulkResponse = reg('AnnotationsBulkResponse', AnnotationsBulkResponseSchema);
  const AnnotationSettings = reg('AnnotationSettings', AnnotationSettingsSchema);
  const UpdateAnnotationSettingsRequest = reg('UpdateAnnotationSettingsRequest', UpdateAnnotationSettingsRequestSchema);
  const ErrorResponse = reg('Error', ErrorSchema);
  const error = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponse } } });
  const ok = (description: string, schema: z.ZodTypeAny) => ({ description, content: { 'application/json': { schema } } });
  const siteParams = z.object({ siteId: z.string() });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/annotations',
    operationId: 'listAnnotations',
    summary: 'List annotations',
    description:
      "Without a token: one page's annotations (`path` required), only when annotations are on for that page and the caller passes the site's password gate. With the CLI/PAT token of the site owner, or of an editor on a Premium site: all of the site's annotations (optionally filtered by `path` and `status`), whatever the setting. `pageEdited` is true when the page was edited or removed after the note was left.",
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, {}],
    request: {
      params: siteParams,
      query: z.object({
        path: z.string().optional().openapi({ description: 'Blob path of the page, e.g. notes/draft.md' }),
        status: z.enum(['open', 'resolved']).optional(),
      }),
    },
    responses: {
      '200': ok('Annotations, ordered by path then position', ListAnnotationsResponse),
      '400': error('`path` missing on an unauthenticated request'),
      '401': error('Invalid token'),
      '403': error(FORBIDDEN_OR_PREMIUM_REQUIRED),
      '404': error('Site not found, or annotations not on for this page'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/annotations',
    operationId: 'createAnnotation',
    summary: 'Create an annotation',
    description:
      'Open to anyone who can view the page (no account). Accepted only when annotations are on for the page. On a members-only site, commenters and above (site cookie, same-origin requests only); the author name is the account\'s (its name, else its username; managers included), whatever `authorName` says. A reader who may not comment gets 403 `forbidden` (`Ask for commenter access`). Limits: note 2000, name 60, quote 1000 characters; body 16 KB; 500 annotations per page and 2000 per site.',
    tags: ['Annotations'],
    security: [{ siteOwnerCookie: [] }, {}],
    request: { params: siteParams, body: { content: { 'application/json': { schema: CreateAnnotationRequest } } } },
    responses: {
      '201': ok('Annotation created', CreateAnnotationResponse),
      '400': error('Invalid request body'),
      '403': error('Members-only site: the reader may not comment (`Ask for commenter access`), or a cross-origin request'),
      '404': error('Site not found, or annotations not on for this page'),
      '409': error('Annotation limit reached for this page or site (`limit_reached`)'),
      '413': error('Request body too large'),
      '415': error('Content-Type is not `application/json`'),
    },
  });

  const annotationParams = z.object({ siteId: z.string(), annotationId: z.string() });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/annotations/{annotationId}/replies',
    operationId: 'createAnnotationReply',
    summary: 'Reply to an annotation',
    description:
      'Open to anyone who can view the comment\'s page (annotations on, password gate passed), or the site owner or an editor on a Premium site (bearer token or owner cookie), whose reply is stored with `byOwner: true`. On a members-only site, commenters and above (site cookie, same-origin requests only); the author name is the account\'s (its name, else its username; managers included), whatever `authorName` says. A reader who may not comment gets 403 `forbidden` (`Ask for commenter access`). Limits: note 2000, name 60 characters; body 16 KB; 100 replies per annotation.',
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, { siteOwnerCookie: [] }, {}],
    request: { params: annotationParams, body: { content: { 'application/json': { schema: CreateAnnotationReplyRequest } } } },
    responses: {
      '201': ok('Reply created', CreateAnnotationReplyResponse),
      '400': error('Invalid request body'),
      '403': error('Members-only site: the reader may not comment (`Ask for commenter access`), or a cross-origin request'),
      '404': error('Annotation not found on this site, or annotations not on for its page'),
      '409': error('Reply limit reached for this annotation (`limit_reached`)'),
      '413': error('Request body too large'),
      '415': error('Content-Type is not `application/json`'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/annotations/{annotationId}/status',
    operationId: 'setAnnotationStatus',
    summary: 'Resolve or reopen an annotation',
    description:
      'Open to anyone who can view the comment\'s page, or the site owner or an editor on a Premium site. Resolving sets `resolvedAt` and `resolvedBy` (the given name or null); reopening clears both. On a members-only site, commenters and above (site cookie, same-origin requests only); `resolvedBy` is the account\'s (its name, else its username; managers included), whatever `authorName` says. A reader who may not comment gets 403 `forbidden` (`Ask for commenter access`). Deleting goes through the bulk route (owner or Premium editor).',
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, { siteOwnerCookie: [] }, {}],
    request: { params: annotationParams, body: { content: { 'application/json': { schema: SetAnnotationStatusRequest } } } },
    responses: {
      '200': ok('The annotation with its replies', SetAnnotationStatusResponse),
      '400': error('Invalid request body'),
      '403': error('Members-only site: the reader may not comment (`Ask for commenter access`), or a cross-origin request'),
      '404': error('Annotation not found on this site, or annotations not on for its page'),
      '413': error('Request body too large'),
      '415': error('Content-Type is not `application/json`'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/sites/id/{siteId}/annotations/bulk',
    operationId: 'bulkAnnotations',
    summary: 'Resolve, reopen or delete annotations',
    description: 'Site owner, or an editor on a Premium site: a bearer token, or the owner cookie on the site’s own host (same-origin requests only). Pass either `ids` or `all: true`; `path` narrows to one page.',
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, { siteOwnerCookie: [] }],
    request: { params: siteParams, body: { content: { 'application/json': { schema: AnnotationsBulkRequest } } } },
    responses: {
      '200': ok('Number of annotations changed', AnnotationsBulkResponse),
      '400': error('Invalid request body'),
      '401': error('Not authenticated'),
      '403': error(FORBIDDEN_OR_PREMIUM_REQUIRED),
      '404': error('Site not found'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/sites/id/{siteId}/annotations/settings',
    operationId: 'getAnnotationSettings',
    summary: 'Annotations setting and open count',
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, { siteOwnerCookie: [] }],
    request: { params: siteParams },
    responses: {
      '200': ok('Setting and open count', AnnotationSettings),
      '401': error('Not authenticated'),
      '403': error(FORBIDDEN_OR_PREMIUM_REQUIRED),
      '404': error('Site not found'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/sites/id/{siteId}/annotations/settings',
    operationId: 'updateAnnotationSettings',
    summary: 'Turn annotations on or off for a site',
    description:
      'Writes the dashboard config (used by `fl publish --annotations`). Only the site owner or an admin may change it. A `config.json` value still wins, which the returned `annotationsEnabled` reflects.',
    tags: ['Annotations'],
    security: [{ bearerToken: [] }, { siteOwnerCookie: [] }],
    request: { params: siteParams, body: { content: { 'application/json': { schema: UpdateAnnotationSettingsRequest } } } },
    responses: {
      '200': ok('Setting and open count after the change', AnnotationSettings),
      '400': error('Invalid body, or an unclaimed anonymous site'),
      '401': error('Not authenticated'),
      '403': error(
        "Forbidden unless the caller is the site owner or an admin, or `premium_required` when the caller is an admin and the site's Premium plan has lapsed",
      ),
      '404': error('Site not found'),
    },
  });
}
