import { z } from 'zod';

// ---------------------------------------------------------------------------
// SiteSummary / ListSitesResponse
// GET /api/sites
// ---------------------------------------------------------------------------
export const SiteAccessSchema = z.enum([
  'owner',
  'admin',
  'editor',
  'commenter',
  'viewer',
]);
export type SiteAccess = z.infer<typeof SiteAccessSchema>;

export const SiteSummarySchema = z.object({
  id: z.string(),
  projectName: z.string(),
  subdomain: z.string(),
  url: z.string(),
  fileCount: z.number(),
  updatedAt: z.string(),
  createdAt: z.string(),
  role: z.enum(['owner', 'editor']),
  access: SiteAccessSchema.describe(
    'Your full role on this site. role stays owner|editor for older clients.',
  ),
  owner: z.object({ username: z.string() }),
});
export type SiteSummary = z.infer<typeof SiteSummarySchema>;

export const ListSitesQuerySchema = z.object({
  includeShared: z.enum(['true', 'false']).optional(),
});
export type ListSitesQuery = z.infer<typeof ListSitesQuerySchema>;

export const ListSitesResponseSchema = z.object({
  sites: z.array(SiteSummarySchema),
  total: z.number(),
});
export type ListSitesResponse = z.infer<typeof ListSitesResponseSchema>;

// ---------------------------------------------------------------------------
// SiteDetail / GetSiteResponse
// GET /api/sites/id/:siteId
// ---------------------------------------------------------------------------
export const SiteDetailSchema = z.object({
  id: z.string(),
  projectName: z.string(),
  ghRepository: z.string().nullable(),
  ghBranch: z.string().nullable(),
  customDomain: z.string().nullable(),
  subdomain: z.string(),
  rootDir: z.string().nullable(),
  plan: z.enum(['FREE', 'PREMIUM']),
  privacyMode: z.enum(['PUBLIC', 'PASSWORD', 'MEMBERS']),
  showComments: z.boolean(),
  enableSearch: z.boolean(),
  showSidebar: z.boolean(),
  syntaxMode: z.string(),
  annotationsEnabled: z.boolean(),
  openAnnotations: z.number(),
  url: z.string(),
  fileCount: z.number(),
  totalSize: z.number(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type SiteDetail = z.infer<typeof SiteDetailSchema>;

export const GetSiteResponseSchema = z.object({
  site: SiteDetailSchema,
});
export type GetSiteResponse = z.infer<typeof GetSiteResponseSchema>;

// ---------------------------------------------------------------------------
// SiteLookupResponse
// GET /api/sites/:username/:projectname (extended form, for owners and editors)
// ---------------------------------------------------------------------------
export const SiteLookupResponseSchema = z.object({
  site: z.object({
    id: z.string(),
    projectName: z.string(),
    ghRepository: z.string().nullable(),
    ghBranch: z.string().nullable(),
    customDomain: z.string().nullable(),
    subdomain: z.string(),
    rootDir: z.string().nullable(),
    plan: z.enum(['FREE', 'PREMIUM']),
    url: z.string(),
    fileCount: z.number(),
    totalSize: z.number(),
    updatedAt: z.string(),
    createdAt: z.string(),
    role: z.enum(['owner', 'editor']),
    access: SiteAccessSchema.describe(
      'Your full role on this site. role stays owner|editor for older clients.',
    ),
    owner: z.object({ username: z.string() }),
  }),
});
export type SiteLookupResponse = z.infer<typeof SiteLookupResponseSchema>;

// GET /api/sites/:username/:projectname (public form, for everyone else).
// The middleware resolves site hosts through it. `viewerRole` is the role of
// the reader behind a forwarded site-session cookie on a restricted site;
// omitted for bearer-token callers.
export const SiteLookupPublicResponseSchema = z.object({
  id: z.string(),
  subdomain: z.string(),
  customDomain: z.string().nullable(),
  projectName: z.string(),
  privacyMode: z.string(),
  tokenVersion: z.number(),
  user: z.object({ username: z.string() }),
  anonymous: z.boolean(),
  viewerRole: z
    .enum([...SiteAccessSchema.options, 'lapsed'])
    .nullable()
    .optional(),
});
export type SiteLookupPublicResponse = z.infer<
  typeof SiteLookupPublicResponseSchema
>;

// ---------------------------------------------------------------------------
// User
// GET /api/user
// ---------------------------------------------------------------------------
export const UserSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  username: z.string(),
  email: z.string().nullable(),
  image: z.string().nullable(),
  role: z.enum(['USER', 'ADMIN']),
});
export type User = z.infer<typeof UserSchema>;

// ---------------------------------------------------------------------------
// FileMetadata
// per-file metadata in sync/publish request bodies
// ---------------------------------------------------------------------------
export const FileMetadataSchema = z.object({
  path: z.string(),
  size: z.number(),
  sha: z.string(),
});
export type FileMetadata = z.infer<typeof FileMetadataSchema>;

// ---------------------------------------------------------------------------
// PresignedUrl
// presigned upload URL in sync/publish responses
// ---------------------------------------------------------------------------
export const PresignedUrlSchema = z.object({
  path: z.string(),
  uploadUrl: z.string(),
  contentType: z.string(),
});
export type PresignedUrl = z.infer<typeof PresignedUrlSchema>;

// ---------------------------------------------------------------------------
// PublishFilesResponse
// POST /api/sites/id/:siteId/files
// ---------------------------------------------------------------------------
export const PublishFilesResponseSchema = z.object({
  files: z.array(PresignedUrlSchema),
  publishId: z.string().optional(),
  /** Files left out by the site's Content Include / Content Exclude settings. */
  excluded: z.array(z.string()).optional(),
});
export type PublishFilesResponse = z.infer<typeof PublishFilesResponseSchema>;

// ---------------------------------------------------------------------------
// PublishFileStatus / StatusResponse / PublicStatusResponse
// GET /api/sites/id/:siteId/status
// ---------------------------------------------------------------------------
export const SiteStatusQuerySchema = z.object({
  publishId: z.string().min(1).optional(),
});
export type SiteStatusQuery = z.infer<typeof SiteStatusQuerySchema>;

export const PublishFileStatusSchema = z.object({
  id: z.string(),
  path: z.string(),
  status: z.enum(['uploading', 'success', 'error', 'canceled', 'expired']),
  error: z.string().nullable(),
  extension: z.string().nullable(),
});
export type PublishFileStatus = z.infer<typeof PublishFileStatusSchema>;

export const StatusResponseSchema = z.object({
  siteId: z.string(),
  status: z.enum(['pending', 'complete', 'error']),
  files: z.object({
    total: z.number(),
    pending: z.number(),
    success: z.number(),
    failed: z.number(),
  }),
  blobs: z.array(PublishFileStatusSchema).optional(),
});
export type StatusResponse = z.infer<typeof StatusResponseSchema>;

export const PublicStatusResponseSchema = z.object({
  status: z.enum(['pending', 'complete', 'error']),
  errors: z
    .array(
      z.object({
        path: z.string(),
        error: z.string(),
      }),
    )
    .optional(),
});
export type PublicStatusResponse = z.infer<typeof PublicStatusResponseSchema>;

// ---------------------------------------------------------------------------
// ErrorSchema
// generic error shape returned by most routes on 4xx/5xx
// ---------------------------------------------------------------------------
export const ErrorSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
  message: z.string().optional(),
});
export type Error = z.infer<typeof ErrorSchema>;

// ---------------------------------------------------------------------------
// Publishing to a site that syncs from GitHub
// POST /api/sites/id/{siteId}/sync (not dry runs), POST and DELETE /api/sites/id/{siteId}/files
// ---------------------------------------------------------------------------

/**
 * Request header a client sends, after the user confirms, to publish directly
 * to a site that syncs from GitHub (the next GitHub sync overwrites it).
 */
export const GITHUB_SYNC_OVERWRITE_HEADER =
  'X-Flowershow-Allow-GitHub-Sync-Overwrite';

/**
 * `error` of the 409 returned for a direct publish to a site that syncs from
 * GitHub, sent without GITHUB_SYNC_OVERWRITE_HEADER: true. `message` explains
 * it to the user.
 */
export const GITHUB_SYNC_CONFLICT = 'github_sync_conflict';

/** Body of the 409 `github_sync_conflict` response. */
export const GitHubSyncConflictErrorSchema = ErrorSchema.extend({
  error: z.literal(GITHUB_SYNC_CONFLICT),
  message: z.string(),
  /** The repository the site syncs from, "owner/repo". */
  repository: z.string(),
});
export type GitHubSyncConflictError = z.infer<
  typeof GitHubSyncConflictErrorSchema
>;

// ---------------------------------------------------------------------------
// CLI Auth Schemas
// POST /api/cli/device/authorize
// POST /api/cli/device/token
// POST /api/cli/authorize
// ---------------------------------------------------------------------------
export const DeviceAuthorizeResponseSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  verification_uri_complete: z.string(),
  expires_in: z.number(),
  interval: z.number(),
});
export type DeviceAuthorizeResponse = z.infer<
  typeof DeviceAuthorizeResponseSchema
>;

export const DeviceTokenRequestSchema = z.object({
  device_code: z.string(),
  grant_type: z.string(),
});
export type DeviceTokenRequest = z.infer<typeof DeviceTokenRequestSchema>;

export const DeviceTokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.null(),
});
export type DeviceTokenResponse = z.infer<typeof DeviceTokenResponseSchema>;

export const AuthorizeDeviceRequestSchema = z.object({
  user_code: z.string(),
});
export type AuthorizeDeviceRequest = z.infer<
  typeof AuthorizeDeviceRequestSchema
>;

// ---------------------------------------------------------------------------
// SuccessResponse / RevokeTokenRequest
// POST /api/cli/authorize
// POST /api/tokens/revoke
// ---------------------------------------------------------------------------
export const SuccessResponseSchema = z.object({
  success: z.literal(true),
});
export type SuccessResponse = z.infer<typeof SuccessResponseSchema>;

export const RevokeTokenRequestSchema = z.object({
  token_id: z.string(),
});
export type RevokeTokenRequest = z.infer<typeof RevokeTokenRequestSchema>;

// ---------------------------------------------------------------------------
// Sites Schemas
// POST /api/sites
// DELETE /api/sites/id/:siteId
// POST /api/sites/id/:siteId/sync
// POST /api/sites/id/:siteId/files
// DELETE /api/sites/id/:siteId/files
// ---------------------------------------------------------------------------
export const CreateSiteRequestSchema = z.object({
  projectName: z.string(),
  overwrite: z.boolean().optional(),
});
export type CreateSiteRequest = z.infer<typeof CreateSiteRequestSchema>;

export const CreateSiteResponseSchema = z.object({
  site: z.object({
    id: z.string(),
    projectName: z.string(),
    url: z.string(),
    userId: z.string(),
    createdAt: z.string(),
  }),
});
export type CreateSiteResponse = z.infer<typeof CreateSiteResponseSchema>;

export const DeleteSiteResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  deletedFiles: z.number(),
});
export type DeleteSiteResponse = z.infer<typeof DeleteSiteResponseSchema>;

/**
 * `mode` (default "replace"): "replace" makes `files` the site's complete
 * content, so existing files left out are deleted (what the CLI does).
 * "merge" only adds or updates the files sent, keeps everything else, and
 * deletes just the paths listed in `delete`.
 */
export const SyncModeSchema = z.enum(['replace', 'merge']);
export type SyncMode = z.infer<typeof SyncModeSchema>;

export const SyncRequestSchema = z.object({
  files: z.array(FileMetadataSchema),
  mode: SyncModeSchema.optional(),
  delete: z.array(z.string()).max(1000).optional(),
});
export type SyncRequest = z.infer<typeof SyncRequestSchema>;

export const SyncResponseSchema = z.object({
  toUpload: z.array(PresignedUrlSchema),
  toUpdate: z.array(PresignedUrlSchema),
  deleted: z.array(z.string()),
  /** Paths that should have been deleted but whose deletion failed (retry). */
  deleteFailed: z.array(z.string()).optional(),
  unchanged: z.array(z.string()),
  /** Files left out by the site's Content Include / Content Exclude settings. */
  excluded: z.array(z.string()).optional(),
  summary: z.object({
    toUpload: z.number(),
    toUpdate: z.number(),
    deleted: z.number(),
    unchanged: z.number(),
  }),
  dryRun: z.boolean().optional(),
  publishId: z.string().optional(),
});
export type SyncResponse = z.infer<typeof SyncResponseSchema>;

export const PublishFilesRequestSchema = z.object({
  files: z.array(FileMetadataSchema).min(1),
});
export type PublishFilesRequest = z.infer<typeof PublishFilesRequestSchema>;

export const DeleteFilesRequestSchema = z.object({
  paths: z.array(z.string()).min(1),
});
export type DeleteFilesRequest = z.infer<typeof DeleteFilesRequestSchema>;

export const DeleteFilesResponseSchema = z.object({
  deleted: z.array(z.string()),
  notFound: z.array(z.string()),
});
export type DeleteFilesResponse = z.infer<typeof DeleteFilesResponseSchema>;

// ---------------------------------------------------------------------------
// Anonymous Publishing Schemas
// POST /api/sites/publish-anon
// POST /api/sites/claim
// ---------------------------------------------------------------------------
export const AnonPublishFileSchema = z.object({
  fileName: z.string(),
  fileSize: z.number(),
  sha: z.string(),
});
export type AnonPublishFile = z.infer<typeof AnonPublishFileSchema>;

export const AnonPublishRequestSchema = z.object({
  files: z.array(AnonPublishFileSchema).min(1).max(5),
  /** @deprecated Ignored: the server assigns the browser ID. */
  anonymousUserId: z.string().optional(),
});
export type AnonPublishRequest = z.infer<typeof AnonPublishRequestSchema>;

// POST /api/sites/anon — create an empty anonymous site for agent/CLI publishing
export const AnonCreateSiteResponseSchema = z.object({
  siteId: z.string(),
  projectName: z.string(),
  liveUrl: z.string(),
  claimToken: z.string(),
  claimUrl: z.string(),
  expiresAt: z.string(),
});
export type AnonCreateSiteResponse = z.infer<
  typeof AnonCreateSiteResponseSchema
>;

export const AnonPublishResponseSchema = z.object({
  siteId: z.string(),
  projectName: z.string(),
  publishId: z.string(),
  files: z.array(
    z.object({
      fileName: z.string(),
      uploadUrl: z.string(),
    }),
  ),
  liveUrl: z
    .string()
    .describe(
      'URL of the published site, or of the PDF page when a PDF is the only page.',
    ),
  ownershipToken: z.string(),
  anonymousUserId: z
    .string()
    .describe('ID of the browser that the ownership token is for.'),
});
export type AnonPublishResponse = z.infer<typeof AnonPublishResponseSchema>;

export const ClaimSiteRequestSchema = z
  .object({
    siteId: z.string(),
    ownershipToken: z.string().optional(),
    claimToken: z.string().optional(),
  })
  .refine((v) => !!v.ownershipToken || !!v.claimToken, {
    message: 'ownershipToken or claimToken is required',
  });
export type ClaimSiteRequest = z.infer<typeof ClaimSiteRequestSchema>;

export const ClaimSiteResponseSchema = z.object({
  success: z.literal(true),
  site: z.object({
    id: z.string(),
    projectName: z.string(),
    userId: z.string(),
  }),
});
export type ClaimSiteResponse = z.infer<typeof ClaimSiteResponseSchema>;

// POST /api/sites/id/:siteId/claim (CLI/PAT bearer token + claim token)
export const ClaimSiteWithTokenRequestSchema = z.object({
  claimToken: z.string().min(1),
});
export type ClaimSiteWithTokenRequest = z.infer<
  typeof ClaimSiteWithTokenRequestSchema
>;

export const ClaimSiteWithTokenResponseSchema = z.object({
  site: z.object({
    id: z.string(),
    projectName: z.string(),
    url: z.string(),
  }),
  /** True if the site was already in the caller's account (nothing changed). */
  alreadyClaimed: z.boolean(),
});
export type ClaimSiteWithTokenResponse = z.infer<
  typeof ClaimSiteWithTokenResponseSchema
>;

// POST /api/sites/claim/preview (claim page: what the link would claim)
export const ClaimPreviewRequestSchema = z.object({
  siteId: z.string().min(1),
  claimToken: z.string().min(1),
});
export type ClaimPreviewRequest = z.infer<typeof ClaimPreviewRequestSchema>;

export const ClaimPreviewResponseSchema = z.object({
  siteId: z.string(),
  projectName: z.string(),
  liveUrl: z.string(),
  expiresAt: z.string().nullable(),
});
export type ClaimPreviewResponse = z.infer<typeof ClaimPreviewResponseSchema>;

// ---------------------------------------------------------------------------
// GitHub App Schemas
// GET /api/github-app/callback
// GET /api/github-app/callback-success
// ---------------------------------------------------------------------------
// GitHub sends setup_action=request (with no installation_id) when an org
// member who is not an owner asks for the app to be installed. installation_id
// and state are required for install/update; the route enforces that.
export const GitHubAppSetupActionSchema = z.enum([
  'install',
  'update',
  'request',
]);
export type GitHubAppSetupAction = z.infer<typeof GitHubAppSetupActionSchema>;

// `code` is sent when the app has "Request user authorization (OAuth) during
// installation" on; the route exchanges it to check the user can access the
// installation before linking it.
export const GitHubAppCallbackQuerySchema = z.object({
  installation_id: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  state: z.string().optional(),
  setup_action: GitHubAppSetupActionSchema.optional(),
  code: z.string().optional(),
});
export type GitHubAppCallbackQuery = z.infer<
  typeof GitHubAppCallbackQuerySchema
>;

// GET /api/github-app/install
export const GitHubAppInstallQuerySchema = z.object({
  suggested_target_id: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
});
export type GitHubAppInstallQuery = z.infer<typeof GitHubAppInstallQuerySchema>;

// Why the callback refused to link an installation.
export const GitHubAppCallbackErrorSchema = z.enum([
  'unverified_installation',
  'session_mismatch',
  'state_expired',
]);
export type GitHubAppCallbackError = z.infer<
  typeof GitHubAppCallbackErrorSchema
>;

export const GitHubAppCallbackSuccessQuerySchema = z.object({
  setup_action: GitHubAppSetupActionSchema.optional(),
  error: GitHubAppCallbackErrorSchema.optional(),
});
export type GitHubAppCallbackSuccessQuery = z.infer<
  typeof GitHubAppCallbackSuccessQuerySchema
>;

// ---------------------------------------------------------------------------
// Domain Schemas
// GET /api/domain/:domain/verify
// ---------------------------------------------------------------------------
export const DomainVerificationSchema = z.object({
  status: z.enum([
    'Valid Configuration',
    'Invalid Configuration',
    'Pending Verification',
    'Domain Not Found',
    'Unknown Error',
  ]),
  domainJson: z.object({
    name: z.string(),
    apexName: z.string(),
    projectId: z.string(),
    redirect: z.string().nullable().optional(),
    redirectStatusCode: z
      .union([
        z.literal(301),
        z.literal(302),
        z.literal(307),
        z.literal(308),
        z.null(),
      ])
      .optional(),
    gitBranch: z.string().nullable().optional(),
    updatedAt: z.number().optional(),
    createdAt: z.number().optional(),
    verified: z.boolean(),
    verification: z.array(
      z.object({
        type: z.string(),
        domain: z.string(),
        value: z.string(),
        reason: z.string(),
      }),
    ),
    error: z
      .object({
        code: z.string().optional(),
        message: z.string().optional(),
      })
      .optional(),
  }),
  configJson: z
    .object({
      configuredBy: z.union([
        z.literal('A'),
        z.literal('CNAME'),
        z.literal('http'),
        z.literal('dns-01'),
        z.null(),
      ]),
      acceptedChallenges: z.array(z.enum(['dns-01', 'http-01'])),
      misconfigured: z.boolean(),
      recommendedCNAME: z.array(
        z.object({ rank: z.number(), value: z.string() }),
      ),
      recommendedIPv4: z.array(
        z.object({ rank: z.number(), value: z.array(z.string()) }),
      ),
    })
    .optional(),
});
export type DomainVerification = z.infer<typeof DomainVerificationSchema>;

// ---------------------------------------------------------------------------
// Billing
// POST /api/billing/checkout
// ---------------------------------------------------------------------------
export const CreateCheckoutRequestSchema = z
  .object({
    plan: z
      .enum(['premium', 'unlimited', 'ultra'])
      .describe(
        '`premium` covers one site (`siteId`); `unlimited` and `ultra` cover every site in the account',
      ),
    interval: z.enum(['month', 'year']),
    siteId: z.string().min(1).optional().describe('Required for `premium`'),
  })
  .refine((v) => (v.plan === 'premium') === (v.siteId !== undefined), {
    message: 'siteId is required for premium, and only for premium',
    path: ['siteId'],
  });
export type CreateCheckoutRequest = z.infer<typeof CreateCheckoutRequestSchema>;

export const CreateCheckoutResponseSchema = z.object({
  plan: z.enum(['premium', 'unlimited', 'ultra']),
  interval: z.enum(['month', 'year']),
  siteId: z.string().nullable(),
  /** True when the site or account already has this. Then there is no link. */
  alreadyPremium: z.boolean(),
  /** Stripe's page, where a person sees the price and confirms the payment. */
  checkoutUrl: z.string().nullable(),
  /** List price per interval, before tax. Stripe's page may show it in the buyer's own currency. Null if it couldn't be read. */
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  /** When the link stops working. */
  expiresAt: z.string().nullable(),
  /** When a plan that is already on ends, if it was cancelled. */
  endsAt: z.string().nullable(),
});
export type CreateCheckoutResponse = z.infer<
  typeof CreateCheckoutResponseSchema
>;

/** Body of the 409 when a subscription exists that has to be changed or fixed in Billing. */
export const ManageBillingErrorSchema = ErrorSchema.extend({
  error: z.literal('subscription_exists'),
  message: z.string(),
  billingUrl: z.string(),
});
export type ManageBillingError = z.infer<typeof ManageBillingErrorSchema>;

// ---------------------------------------------------------------------------
// Sites from GitHub repositories
// POST /api/sites/github
// GET /api/user/github-installations
// ---------------------------------------------------------------------------
export const CreateSiteFromGitHubRequestSchema = z.object({
  repository: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe('`owner/repo`, as on GitHub'),
  branch: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe("Branch to publish. Defaults to the repository's default branch"),
  rootDir: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe(
      'Folder to publish, e.g. `docs`. Defaults to the whole repository',
    ),
  name: z
    .string()
    .optional()
    .describe('Site name. Defaults to the repository name'),
  publishPrivate: z
    .boolean()
    .optional()
    .describe(
      'Set to true to confirm that the files of a private repository may go on a public site',
    ),
});
export type CreateSiteFromGitHubRequest = z.infer<
  typeof CreateSiteFromGitHubRequestSchema
>;

export const CreateSiteFromGitHubResponseSchema = z.object({
  site: z.object({
    id: z.string(),
    projectName: z.string(),
    url: z.string(),
    plan: z.enum(['FREE', 'PREMIUM']),
    repository: z.string(),
    branch: z.string(),
    rootDir: z.string().nullable(),
  }),
  /** False when the site already existed with these settings; it is syncing again. */
  created: z.boolean(),
});
export type CreateSiteFromGitHubResponse = z.infer<
  typeof CreateSiteFromGitHubResponseSchema
>;

/** Body of the 409 returned when the GitHub App can't read the repository for this account. */
export const GitHubAccessErrorSchema = ErrorSchema.extend({
  error: z.enum(['github_app_not_installed', 'github_repo_not_granted']),
  message: z.string(),
  /** The page where a person installs the app or grants it the repository. */
  installUrl: z.string(),
});
export type GitHubAccessError = z.infer<typeof GitHubAccessErrorSchema>;

export const ListGitHubInstallationsResponseSchema = z.object({
  installations: z.array(
    z.object({
      /** GitHub user or organization the app is installed on. */
      account: z.string(),
      accountType: z.string(),
      suspended: z.boolean(),
      repositories: z.array(
        z.object({ fullName: z.string(), isPrivate: z.boolean() }),
      ),
    }),
  ),
  /** The page where a person installs the app, or grants it more repositories. */
  installUrl: z.string(),
});
export type ListGitHubInstallationsResponse = z.infer<
  typeof ListGitHubInstallationsResponseSchema
>;

// ---------------------------------------------------------------------------
// Site custom domain
// GET, PUT, DELETE /api/sites/id/:siteId/domain
// ---------------------------------------------------------------------------
export const SetSiteDomainRequestSchema = z.object({
  domain: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .describe('A domain you own, without https://, e.g. `docs.example.com`'),
});
export type SetSiteDomainRequest = z.infer<typeof SetSiteDomainRequestSchema>;

export const SITE_DOMAIN_STATUSES = [
  'none',
  'pending_verification',
  'pending_dns',
  'active',
  'error',
] as const;

export const SiteDomainRecordSchema = z.object({
  type: z.enum(['A', 'CNAME', 'TXT']),
  /** Name to type at a DNS provider, relative to the registered domain; "@" for the domain itself. */
  name: z.string(),
  /** The same name in full, e.g. "docs.example.com". */
  host: z.string(),
  value: z.string(),
  /** `ownership` proves the domain is yours; `routing` points it at Flowershow. */
  purpose: z.enum(['ownership', 'routing']),
  /** `false` for the optional record that makes the www (or bare) twin redirect. */
  required: z.boolean(),
});
export type SiteDomainRecord = z.infer<typeof SiteDomainRecordSchema>;

export const SiteDomainSchema = z.object({
  siteId: z.string(),
  /** The site's custom domain, or null when it has none. */
  domain: z.string().nullable(),
  status: z.enum(SITE_DOMAIN_STATUSES),
  /** What the status means and what to do next. */
  message: z.string(),
  /** Ownership is proven (or no proof was asked for). */
  verified: z.boolean(),
  /** DNS points straight at Flowershow. Stays false behind a proxy such as Cloudflare. */
  dnsConfigured: z.boolean(),
  /** A visit has reached the site through the domain since it was last saved. */
  live: z.boolean(),
  /** The site's address now. */
  url: z.string(),
  records: z.array(SiteDomainRecordSchema),
});
export type SiteDomain = z.infer<typeof SiteDomainSchema>;

/** Body of the 403 `premium_required` returned when the site's plan has no custom domain. */
export const UpgradeRequiredErrorSchema = ErrorSchema.extend({
  error: z.literal('premium_required'),
  message: z.string(),
  /** Where the owner can upgrade. */
  upgradeUrl: z.string(),
});
export type UpgradeRequiredError = z.infer<typeof UpgradeRequiredErrorSchema>;

// ---------------------------------------------------------------------------
// StripeWebhookReceivedResponse
// POST /api/stripe/webhook
// ---------------------------------------------------------------------------
export const StripeWebhookReceivedResponseSchema = z.object({
  received: z.literal(true),
});
export type StripeWebhookReceivedResponse = z.infer<
  typeof StripeWebhookReceivedResponseSchema
>;

// ---------------------------------------------------------------------------
// SitemapParams / RssParams / RobotsParams
// GET /api/sitemap/:user/:project
// GET /api/rss/:user/:project
// GET /api/robots/:hostname
// ---------------------------------------------------------------------------
export const SitemapParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
});
export type SitemapParams = z.infer<typeof SitemapParamsSchema>;

export const RssParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
});
export type RssParams = z.infer<typeof RssParamsSchema>;

// GET /api/llms/:user/:project (served at /llms.txt on site hosts)
export const LlmsTxtParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
});
export type LlmsTxtParams = z.infer<typeof LlmsTxtParamsSchema>;

// GET /api/og/:user/:project/:slug*
export const OgImageParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
  slug: z.array(z.string()).optional(),
});
export type OgImageParams = z.infer<typeof OgImageParamsSchema>;

// OpenAPI path params for the two documented forms of the route (an optional
// array path param is not valid OpenAPI). The route validates with
// OgImageParamsSchema, the Next.js catch-all shape.
export const OgImageSiteParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
});
export const OgImagePageParamsSchema = OgImageSiteParamsSchema.extend({
  slug: z
    .string()
    .describe(
      'Page path, slash-separated (e.g. `blog/my-post`); may contain `/`.',
    ),
});

export const RobotsParamsSchema = z.object({
  hostname: z.string(),
});
export type RobotsParams = z.infer<typeof RobotsParamsSchema>;

// ---------------------------------------------------------------------------
// UpgradeRequiredResponse
// returned by version-check middleware when CLI is outdated
// ---------------------------------------------------------------------------
export const UpgradeRequiredResponseSchema = z.object({
  error: z.literal('client_outdated'),
  message: z.string(),
  currentVersion: z.string(),
  minimumVersion: z.string(),
});
export type UpgradeRequiredResponse = z.infer<
  typeof UpgradeRequiredResponseSchema
>;

// ---------------------------------------------------------------------------
// Annotations
// GET/POST  /api/sites/id/:siteId/annotations
// POST      /api/sites/id/:siteId/annotations/bulk
// GET/PATCH /api/sites/id/:siteId/annotations/settings
// ---------------------------------------------------------------------------
export const ANNOTATION_LIMITS = {
  quote: 1000,
  note: 2000,
  name: 60,
  context: 64,
  perPage: 500,
  perSite: 2000,
  bodyBytes: 16384,
  repliesPerAnnotation: 100,
} as const;

export const AnnotationSelectorSchema = z.object({
  exact: z.string().min(1).max(ANNOTATION_LIMITS.quote),
  prefix: z.string().max(ANNOTATION_LIMITS.context),
  suffix: z.string().max(ANNOTATION_LIMITS.context),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
export type AnnotationSelector = z.infer<typeof AnnotationSelectorSchema>;

export const AnnotationStatusSchema = z.enum(['open', 'resolved']);
export type AnnotationStatus = z.infer<typeof AnnotationStatusSchema>;

export const AnnotationReplySchema = z.object({
  id: z.string(),
  note: z.string(),
  authorName: z.string().nullable(),
  /** Posted with owner auth (CLI token or owner cookie); shows an Author badge. */
  byOwner: z.boolean(),
  createdAt: z.string(),
});
export type AnnotationReply = z.infer<typeof AnnotationReplySchema>;

export const AnnotationSchema = z.object({
  id: z.string(),
  siteId: z.string(),
  path: z.string(),
  /** Public URL of the page, or null if the page no longer exists. */
  pageUrl: z.string().nullable(),
  selector: AnnotationSelectorSchema,
  note: z.string(),
  authorName: z.string().nullable(),
  status: AnnotationStatusSchema,
  /** Name given when resolving (unverified), or null. */
  resolvedBy: z.string().nullable(),
  /** Flat replies, oldest first. */
  replies: z.array(AnnotationReplySchema),
  /** The page was edited or removed after the note was left. */
  pageEdited: z.boolean(),
  createdAt: z.string(),
});
export type Annotation = z.infer<typeof AnnotationSchema>;

export const ListAnnotationsResponseSchema = z.object({
  annotations: z.array(AnnotationSchema),
});
export type ListAnnotationsResponse = z.infer<
  typeof ListAnnotationsResponseSchema
>;

export const CreateAnnotationRequestSchema = z.object({
  path: z.string().min(1).max(1024),
  selector: AnnotationSelectorSchema,
  note: z.string().trim().min(1).max(ANNOTATION_LIMITS.note),
  authorName: z.string().trim().max(ANNOTATION_LIMITS.name).optional(),
});
export type CreateAnnotationRequest = z.infer<
  typeof CreateAnnotationRequestSchema
>;

export const CreateAnnotationResponseSchema = z.object({
  annotation: AnnotationSchema,
});
export type CreateAnnotationResponse = z.infer<
  typeof CreateAnnotationResponseSchema
>;

export const CreateAnnotationReplyRequestSchema = z.object({
  note: z.string().trim().min(1).max(ANNOTATION_LIMITS.note),
  authorName: z.string().trim().max(ANNOTATION_LIMITS.name).optional(),
});
export type CreateAnnotationReplyRequest = z.infer<
  typeof CreateAnnotationReplyRequestSchema
>;

export const CreateAnnotationReplyResponseSchema = z.object({
  reply: AnnotationReplySchema,
});
export type CreateAnnotationReplyResponse = z.infer<
  typeof CreateAnnotationReplyResponseSchema
>;

export const SetAnnotationStatusRequestSchema = z.object({
  status: AnnotationStatusSchema,
  authorName: z.string().trim().max(ANNOTATION_LIMITS.name).optional(),
});
export type SetAnnotationStatusRequest = z.infer<
  typeof SetAnnotationStatusRequestSchema
>;

export const SetAnnotationStatusResponseSchema = z.object({
  annotation: AnnotationSchema,
});
export type SetAnnotationStatusResponse = z.infer<
  typeof SetAnnotationStatusResponseSchema
>;

export const AnnotationsBulkRequestSchema = z.object({
  action: z.enum(['resolve', 'reopen', 'delete']),
  ids: z
    .array(z.string().min(1))
    .min(1)
    .max(ANNOTATION_LIMITS.perSite)
    .optional(),
  all: z.literal(true).optional(),
  path: z.string().min(1).max(1024).optional(),
});
export type AnnotationsBulkRequest = z.infer<
  typeof AnnotationsBulkRequestSchema
>;

export const AnnotationsBulkResponseSchema = z.object({ count: z.number() });
export type AnnotationsBulkResponse = z.infer<
  typeof AnnotationsBulkResponseSchema
>;

export const AnnotationSettingsSchema = z.object({
  /** Site-level setting (dashboard config merged with config.json). */
  annotationsEnabled: z.boolean(),
  /** Number of open (unresolved) annotations on the site. */
  openAnnotations: z.number(),
  /** Who can open the site. On a MEMBERS site only commenters and above can annotate. */
  privacyMode: z.enum(['PUBLIC', 'PASSWORD', 'MEMBERS']),
});
export type AnnotationSettings = z.infer<typeof AnnotationSettingsSchema>;

export const UpdateAnnotationSettingsRequestSchema = z.object({
  annotations: z.boolean(),
});
export type UpdateAnnotationSettingsRequest = z.infer<
  typeof UpdateAnnotationSettingsRequestSchema
>;

// Site sign-in (site-scoped session cookie, flowershow-1pr.15; every role since PR 2)

export const SiteOwnerStatusSchema = z.object({
  /** True when the viewer's site session belongs to someone who can moderate the site right now (owner, admin or editor on a paid site). */
  isOwner: z.boolean(),
  /** The viewer's role on the site right now; null for anonymous visitors, accounts that are not members, and members of a site whose Premium has lapsed. */
  role: SiteAccessSchema.nullable(),
  /** True when the viewer may comment (commenter and up). */
  canComment: z.boolean(),
});
export type SiteOwnerStatus = z.infer<typeof SiteOwnerStatusSchema>;

// POST /api/search/:user/:project/multi_search (same-origin proxy, `/_search/multi_search` on site hosts)
export const SearchProxyParamsSchema = z.object({
  user: z.string(),
  project: z.string(),
});
export const SearchProxyBodySchema = z.object({
  searches: z
    .array(
      z
        .object({
          q: z.string(),
          page: z.number().optional(),
          per_page: z.number().optional(),
        })
        .passthrough(),
    )
    .min(1),
});
export type SearchProxyBody = z.infer<typeof SearchProxyBodySchema>;
