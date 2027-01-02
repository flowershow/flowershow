import { SiteAccessSchema } from '@flowershow/api-contract';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { SCOPE_SITES_WRITE } from '@/lib/oauth/config';
import {
  ApiError,
  MAX_DELETE,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  type PublishDeps,
  PublishError,
  publish,
} from './publish';

export type McpMode =
  | {
      kind: 'anon';
      /**
       * `WWW-Authenticate` challenge for the account tools (lazy sign-in on
       * /api/mcp). Without it the account tools are not offered.
       */
      signInChallenge?: string;
    }
  | {
      kind: 'user';
      userId: string;
      /** How the caller authenticated: a PAT/CLI token, or an OAuth access token. */
      via: 'pat' | 'oauth';
      scopes: string[];
    };

export type SiteSummary = {
  siteId: string;
  name: string;
  url: string;
  lastPublishedAt: string | null;
  /** `editor` for a site shared with the caller; `owner` for their own. */
  role: 'owner' | 'editor';
  /** The caller's full role on the site. */
  access: 'owner' | 'admin' | 'editor' | 'commenter' | 'viewer';
  /** Username of the site's owner. */
  owner: string;
};

export type ClaimedSite = { siteId: string; name: string; url: string };

export type SiteFile = { path: string; size: number; updatedAt: string };

/** A site `delete-site` was asked to delete, and whether it did. */
export type DeleteSiteResult = {
  siteId: string;
  name: string;
  url: string;
  fileCount: number;
  deleted: boolean;
  /** When not deleted: what the next call must send to delete the site. */
  confirmToken?: string;
};

/** Most paths `list-files` returns in one call (use `folder` to narrow). */
export const LIST_FILES_MAX = 1000;
/** Largest file `read-file` returns. */
export const READ_FILE_MAX_BYTES = 256 * 1024;

export interface McpDeps extends PublishDeps {
  listSites(userId: string): Promise<SiteSummary[]>;
  /**
   * Files currently on a site the user may manage, sorted by path. Throws
   * ApiError 404 (same message whether the site is missing or not theirs).
   */
  listFiles(userId: string, siteId: string): Promise<SiteFile[]>;
  /**
   * Text content of one file on a site the user may manage. Throws ApiError
   * with a message for the model when the site or file isn't there, or the
   * file is not text or is over READ_FILE_MAX_BYTES.
   */
  readFile(userId: string, siteId: string, path: string): Promise<string>;
  /** Move an anonymous site into the user's account (see lib/claim-anon-site.ts). */
  claimSite(
    userId: string,
    siteId: string,
    claimToken: string,
  ): Promise<ClaimedSite>;
  /**
   * Delete a site the user owns, but only with the `confirmToken` an earlier
   * call returned for this user and site; without it (or with a wrong or
   * expired one) nothing is deleted and a token is returned. Throws ApiError
   * with a message for the model when the site isn't the user's own, or has
   * to be deleted in the dashboard instead.
   */
  deleteSite(
    userId: string,
    siteId: string,
    confirmToken: string | undefined,
  ): Promise<DeleteSiteResult>;
}

/** Tools that act on the user's account: anonymous callers must sign in. */
export const ACCOUNT_TOOLS: Readonly<Record<string, true>> = {
  'list-sites': true,
  'list-files': true,
  'read-file': true,
  'claim-site': true,
  'delete-site': true,
};

/** Refusal for an anonymous call to an account tool (no quotes: it goes into a header). */
export const SIGN_IN_REQUIRED =
  'Sign in to Flowershow to use this tool (a free account).';

// OpenAI Apps SDK per-tool auth policy (`_meta.securitySchemes`).
const PUBLIC_OR_SIGNED_IN = {
  securitySchemes: [
    { type: 'noauth' },
    { type: 'oauth2', scopes: [SCOPE_SITES_WRITE] },
  ],
};
const SIGNED_IN_ONLY = {
  securitySchemes: [{ type: 'oauth2', scopes: [SCOPE_SITES_WRITE] }],
};

// Status line ChatGPT shows while each tool runs and after it finishes
// (Apps SDK `_meta["openai/toolInvocation/*"]`, at most 64 characters each).
function toolStatus(invoking: string, invoked: string) {
  return {
    'openai/toolInvocation/invoking': invoking,
    'openai/toolInvocation/invoked': invoked,
  };
}

// How updates work, shared by both publish descriptions.
const UPDATE_RULES =
  'To remove pages or files, list their paths in delete (files can then be empty). Only when the user explicitly asks to start the site over, set replaceWholeSite to true: the files you send become the whole site and every other file is removed. If that would remove existing files, the call is refused and tells you how many and which; ask the user, then call again with confirmDeleteCount set to that number.';

// Lightweight publish check, shared by both publish descriptions (same policy
// as the Flowershow skill): show what goes out, stop only when it matters.
const CHECK_RULES =
  "Anyone with the link can see what you publish. When you publish, tell the user every path you are sending (and any paths in delete) and which site they go to: a new site, or the one being updated. Stop and ask before calling publish only when it matters: a file looks private or sensitive (drafts, personal notes, keys or passwords, data with people's names or emails), the call removes files (with delete or replaceWholeSite) the user didn't ask to remove, it would create a new site when the user meant to update one, or the set of files differs from what the user asked to publish. If the user already named the files, asked for the removal or said to go ahead, that is their yes.";

// What the model sees: phrased around what users actually ask for.
const PUBLISH_DESCRIPTION = `Publish files to Flowershow as a web page or small site and get a link to share. Use when the user says "publish this", "put this online", "make this a website", "share this as a page" or "host this".

Accepts Markdown (.md, rendered as a styled page with navigation), HTML (.html, served as-is), Word documents (.docx as contentBase64, converted to a page), PDFs (.pdf as contentBase64, shown as a page) and supporting files such as CSS, JS, JSON and images: one page or a small site, up to ${MAX_FILES} files and ${MAX_TOTAL_BYTES / 1024 / 1024} MB per call. Name the home page index.md or index.html.

${CHECK_RULES}

When the user is not signed in to Flowershow, the result is a temporary unlisted share link to what was just made, not a public listing: a random address that search engines are told not to index, deleted after 7 days. The call also returns a claim link, which the user opens to sign in to Flowershow and keep the site in their account. Always show the user the share link and the claim link exactly as returned. To update that site later in the conversation, call publish again with its siteId and claimToken and only the files you changed or added: files you don't send are kept as they are. ${UPDATE_RULES}`;

// Appended for anonymous callers who can sign in when an account tool is called.
const LAZY_SIGN_IN = `

To keep a site in the user's Flowershow account, call claim-site; to work with sites already in their account, use list-sites, list-files and read-file; to delete a whole site of theirs, use delete-site. Those tools ask the user to sign in to Flowershow first; after that, publish goes into their account.`;

// Appended to the account tools' descriptions for anonymous callers.
const SIGN_IN_NOTE =
  ' If the user is not signed in yet, calling it asks them to sign in to Flowershow first.';

const ACCOUNT_PUBLISH_DESCRIPTION = `Publish files as a live website in the user's Flowershow account and get a shareable URL. Use when the user says "publish this", "put this online", "make this a website", "share this as a page", "host this" or "update my site".

Accepts Markdown (.md, rendered as a styled page with navigation), HTML (.html, served as-is), Word documents (.docx as contentBase64, converted to a page), PDFs (.pdf as contentBase64, shown as a page) and supporting files such as CSS, JS, JSON and images: one page or a small site, up to ${MAX_FILES} files and ${MAX_TOTAL_BYTES / 1024 / 1024} MB per call. Name the home page index.md or index.html.

${CHECK_RULES}

Without siteId this creates a new site in the account (optionally give it a name; otherwise it is named after the home page's first heading). With siteId it updates that site: send only the files you changed or added, since files you don't send are kept as they are. ${UPDATE_RULES} To delete a whole site rather than files on it, use delete-site. Use list-sites to find a site to update and list-files to see which files it already has. Before changing an existing file (for example adding a link to the home page), get its current text with read-file and send it back with your change, so nothing already on the page is lost. To keep an anonymous site published earlier in the conversation (one with a claimToken), call claim-site first. A site that syncs from a GitHub repository is overwritten by the next push to it, so publishing to it is refused and the refusal says why: tell the user, ask whether to publish anyway, and only if they confirm call again with overwriteGithubSync set to true.`;

const fileShape = z.object({
  path: z
    .string()
    .describe('Relative path, e.g. "index.html" or "img/logo.png"'),
  content: z.string().optional().describe('Text content (UTF-8)'),
  contentBase64: z
    .string()
    .optional()
    .describe('Binary content, base64-encoded (images, .docx, .pdf etc.)'),
});

const publishOutput = {
  liveUrl: z.string(),
  siteId: z.string(),
  claimUrl: z.string().optional(),
  claimToken: z.string().optional(),
  expiresAt: z.string().optional(),
  message: z.string(),
};

function toolError(err: unknown, doing = 'publishing') {
  const text =
    err instanceof PublishError
      ? err.message
      : `Something went wrong while ${doing}. Please try again in a moment.`;
  if (!(err instanceof PublishError)) console.error(`MCP ${doing} error:`, err);
  return { isError: true, content: [{ type: 'text' as const, text }] };
}

/** An ApiError from a deps call carries a message meant for the model. */
function readError(err: unknown, doing: string) {
  return toolError(
    err instanceof ApiError ? new PublishError(err.message) : err,
    doing,
  );
}

/**
 * An anonymous call to an account tool. ChatGPT starts sign-in from
 * `_meta["mcp/www_authenticate"]`; other clients never get here, since
 * lib/mcp/http.ts answers them with a 401 before the SDK runs.
 */
function signInRequired(mode: Extract<McpMode, { kind: 'anon' }>) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `${SIGN_IN_REQUIRED} Without signing in, publish still works: it returns a temporary unlisted link and a claim link the user can open to keep the site.`,
      },
    ],
    ...(mode.signInChallenge && {
      _meta: { 'mcp/www_authenticate': [mode.signInChallenge] },
    }),
  };
}

/**
 * A Flowershow MCP server for one request (stateless). Signed-in callers
 * (PAT, CLI or OAuth token) get `publish` into their account, `list-sites`,
 * `list-files`, `read-file`, `claim-site` and `delete-site`. Anonymous callers get `publish`
 * (new or claim-token sites), plus the account tools when they can sign in
 * (`signInChallenge`), which then refuse with a sign-in request.
 */
export function createFlowershowMcpServer(
  mode: McpMode,
  deps: McpDeps,
): McpServer {
  const server = new McpServer({ name: 'flowershow', version: '1.0.0' });
  const signedIn = mode.kind === 'user';
  // Anonymous callers who can sign in see the account tools too (lazy sign-in).
  const offerAccountTools = signedIn || mode.signInChallenge !== undefined;
  const signInNote = signedIn ? '' : SIGN_IN_NOTE;

  server.registerTool(
    'publish',
    {
      title: 'Publish to Flowershow',
      description: signedIn
        ? ACCOUNT_PUBLISH_DESCRIPTION
        : `${PUBLISH_DESCRIPTION}${offerAccountTools ? LAZY_SIGN_IN : ''}`,
      inputSchema: {
        files: z
          .array(fileShape)
          .describe(
            'Files to add or update. When updating a site, send only the files that changed; other files are kept. Can be empty when only deleting.',
          ),
        siteId: z
          .string()
          .optional()
          .describe('Update this existing site instead of creating a new one'),
        claimToken: z
          .string()
          .optional()
          .describe(
            'The claimToken returned when the anonymous site was created (needed with siteId when not signed in)',
          ),
        delete: z
          .array(z.string())
          .max(MAX_DELETE)
          .optional()
          .describe(
            'Paths of existing files to remove from the site (with siteId), e.g. ["old-page.md"]',
          ),
        replaceWholeSite: z
          .boolean()
          .optional()
          .describe(
            'Set true only when the user asks to start the site over: the files sent become the whole site and all other files are permanently removed. Never use it to update a few pages. Default false.',
          ),
        confirmDeleteCount: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe(
            'With replaceWholeSite: the number of existing files the replace will remove, as reported by the refused first call. Set it only after the user has confirmed.',
          ),
        ...(signedIn && {
          name: z
            .string()
            .max(100)
            .optional()
            .describe('Name for a new site (only used without siteId)'),
          overwriteGithubSync: z
            .boolean()
            .optional()
            .describe(
              'Set true only after the user has confirmed, when a first call was refused because the site syncs from GitHub: publishes anyway, knowing the next GitHub sync will overwrite it. Never set it without asking. Default false.',
            ),
        }),
      },
      outputSchema: publishOutput,
      _meta: {
        ...PUBLIC_OR_SIGNED_IN,
        ...toolStatus('Publishing to Flowershow…', 'Published to Flowershow'),
      },
      annotations: {
        title: 'Publish to Flowershow',
        readOnlyHint: false,
        // Updates keep files not sent, but delete and replaceWholeSite remove files.
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await publish(
          args,
          mode.kind === 'user'
            ? { kind: 'user', userId: mode.userId }
            : { kind: 'anon' },
          deps,
        );
        return {
          content: [{ type: 'text' as const, text: result.message }],
          structuredContent: result,
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  if (offerAccountTools) {
    server.registerTool(
      'list-sites',
      {
        title: 'List my Flowershow sites',
        description: `List the sites in the signed-in Flowershow account and sites shared with it (access admin or editor), with their siteId (use it with list-files to see what a site has, and with publish to update it), URL and when each was last published.${signInNote}`,
        outputSchema: {
          sites: z.array(
            z.object({
              siteId: z.string(),
              name: z.string(),
              url: z.string(),
              lastPublishedAt: z.string().nullable(),
              role: z.enum(['owner', 'editor']),
              access: z.enum(SiteAccessSchema.options),
              owner: z.string(),
            }),
          ),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
        _meta: {
          ...SIGNED_IN_ONLY,
          ...toolStatus('Listing your sites…', 'Listed your sites'),
        },
      },
      async () => {
        if (mode.kind !== 'user') return signInRequired(mode);
        const sites = await deps.listSites(mode.userId);
        return {
          content: [
            {
              type: 'text' as const,
              text: sites.length
                ? sites
                    .map(
                      (s) =>
                        `${s.access === 'owner' ? '' : `${s.owner}/`}${s.name} (${s.siteId}): ${s.url}${s.access === 'owner' ? '' : ` (${s.access})`}${s.lastPublishedAt ? ` — last published ${s.lastPublishedAt}` : ''}`,
                    )
                    .join('\n')
                : 'No sites yet.',
            },
          ],
          structuredContent: { sites },
        };
      },
    );

    server.registerTool(
      'list-files',
      {
        title: 'List the files on a Flowershow site',
        description: `List the files currently on one of the signed-in user's Flowershow sites: each path, its size in bytes and when it last changed. Use it before updating a site in a new conversation, to see which pages exist, pick the right paths to update or delete, and avoid duplicating a page under a new name. Get siteId from list-sites. Returns up to ${LIST_FILES_MAX} paths; for bigger sites, pass folder to list one folder at a time.${signInNote}`,
        inputSchema: {
          siteId: z.string().describe('siteId of the site, from list-sites'),
          folder: z
            .string()
            .optional()
            .describe(
              'Only list files in this folder (and its subfolders), e.g. "blog"',
            ),
        },
        outputSchema: {
          siteId: z.string(),
          files: z.array(
            z.object({
              path: z.string(),
              size: z.number(),
              updatedAt: z.string(),
            }),
          ),
          total: z.number(),
          truncated: z.boolean(),
        },
        annotations: {
          title: 'List the files on a Flowershow site',
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
        _meta: {
          ...SIGNED_IN_ONLY,
          ...toolStatus("Listing the site's files…", "Listed the site's files"),
        },
      },
      async ({ siteId, folder }) => {
        if (mode.kind !== 'user') return signInRequired(mode);
        try {
          const all = await deps.listFiles(mode.userId, siteId);
          const dir = (folder ?? '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '');
          const matching = dir
            ? all.filter((f) => f.path.startsWith(`${dir}/`))
            : all;
          const files = matching.slice(0, LIST_FILES_MAX);
          const truncated = matching.length > files.length;
          const where = dir ? ` in ${dir}/` : '';
          const text = files.length
            ? [
                `${matching.length} file(s)${where} on site ${siteId}${truncated ? ` (showing the first ${files.length}; pass folder to see the rest)` : ''}:`,
                ...files.map((f) => `${f.path} (${f.size} bytes)`),
              ].join('\n')
            : `No files${where} on site ${siteId}.`;
          return {
            content: [{ type: 'text' as const, text }],
            structuredContent: {
              siteId,
              files,
              total: matching.length,
              truncated,
            },
          };
        } catch (err) {
          return readError(err, 'listing files');
        }
      },
    );

    server.registerTool(
      'read-file',
      {
        title: 'Read a file on a Flowershow site',
        description: `Get the current text of one file on one of the signed-in user's Flowershow sites, e.g. index.md. Use it before changing a page that is already on the site, then publish the whole updated file, so the parts you didn't mean to change stay as they are. Text files only (Markdown, HTML, CSS, JS, JSON, ...), up to ${READ_FILE_MAX_BYTES / 1024} KB. Get siteId from list-sites and paths from list-files.${signInNote}`,
        inputSchema: {
          siteId: z.string().describe('siteId of the site, from list-sites'),
          path: z
            .string()
            .describe('Path of the file, as returned by list-files'),
        },
        outputSchema: {
          siteId: z.string(),
          path: z.string(),
          content: z.string(),
        },
        annotations: {
          title: 'Read a file on a Flowershow site',
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
        _meta: {
          ...SIGNED_IN_ONLY,
          ...toolStatus('Reading the page…', 'Read the page'),
        },
      },
      async ({ siteId, path }) => {
        if (mode.kind !== 'user') return signInRequired(mode);
        const normalised = path.replace(/\\/g, '/').replace(/^\/+/, '');
        try {
          const content = await deps.readFile(mode.userId, siteId, normalised);
          return {
            content: [{ type: 'text' as const, text: content }],
            structuredContent: { siteId, path: normalised, content },
          };
        } catch (err) {
          return readError(err, 'reading the file');
        }
      },
    );

    server.registerTool(
      'claim-site',
      {
        title: 'Keep an anonymous site',
        description: `Move an anonymous site published earlier in this conversation into the signed-in user's Flowershow account, so it no longer expires and can be updated with publish using siteId alone. Use when the user wants to keep a site that was published without an account. Needs the siteId and claimToken returned by that earlier publish.${signInNote}`,
        inputSchema: {
          siteId: z.string().describe('siteId of the anonymous site'),
          claimToken: z
            .string()
            .describe(
              'claimToken returned when the anonymous site was created',
            ),
        },
        outputSchema: {
          siteId: z.string(),
          name: z.string(),
          liveUrl: z.string(),
          message: z.string(),
        },
        annotations: {
          title: 'Keep an anonymous site',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        _meta: {
          ...SIGNED_IN_ONLY,
          ...toolStatus(
            'Saving the site to your account…',
            'Site saved to your account',
          ),
        },
      },
      async ({ siteId, claimToken }) => {
        if (mode.kind !== 'user') return signInRequired(mode);
        try {
          const site = await deps.claimSite(mode.userId, siteId, claimToken);
          const message = `The site is now in the user's Flowershow account and will not expire: ${site.url}\n\nTo change it, call publish with siteId "${site.siteId}" (no claimToken needed).`;
          return {
            content: [{ type: 'text' as const, text: message }],
            structuredContent: {
              siteId: site.siteId,
              name: site.name,
              liveUrl: site.url,
              message,
            },
          };
        } catch (err) {
          return readError(err, 'claiming the site');
        }
      },
    );

    server.registerTool(
      'delete-site',
      {
        title: 'Delete a Flowershow site',
        description: `Permanently delete one of the signed-in user's own Flowershow sites: the site, every file on it and its address. Use only when the user asks to delete or remove a whole site; to remove pages or files and keep the site, use publish with delete. It takes two calls. First call it with siteId only: nothing is deleted, and the reply names the site, says how many files it has and returns a confirmToken. Show the user which site would be deleted and ask them to confirm. Only if they say yes, call it again with the same siteId and that confirmToken. Only a site's owner can delete it, and a site with a custom domain, a paid subscription or people invited to it has to be deleted in the Flowershow dashboard: the reply gives the link. Get siteId from list-sites.${signInNote}`,
        inputSchema: {
          siteId: z.string().describe('siteId of the site, from list-sites'),
          confirmToken: z
            .string()
            .optional()
            .describe(
              'The confirmToken returned by the first call for this site. Send it only after the user has confirmed the deletion.',
            ),
        },
        outputSchema: {
          siteId: z.string(),
          name: z.string(),
          url: z.string(),
          fileCount: z.number(),
          deleted: z.boolean(),
          confirmToken: z.string().optional(),
          message: z.string(),
        },
        annotations: {
          title: 'Delete a Flowershow site',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          // Takes a public address offline, as publish puts one up.
          openWorldHint: true,
        },
        _meta: {
          ...SIGNED_IN_ONLY,
          // Neutral: the first call deletes nothing.
          ...toolStatus('Checking the site…', 'Done'),
        },
      },
      async ({ siteId, confirmToken }) => {
        if (mode.kind !== 'user') return signInRequired(mode);
        try {
          const result = await deps.deleteSite(
            mode.userId,
            siteId,
            confirmToken,
          );
          // The name is the user's own text: quoted, so it reads as data.
          const site = `${JSON.stringify(result.name)} (${result.url}) and its ${result.fileCount} file(s)`;
          const message = result.deleted
            ? `Deleted the site ${site}. Its address no longer works.`
            : `${confirmToken ? 'That confirmToken is not valid for this site, or it has expired. ' : ''}Nothing has been deleted. Deleting would permanently remove the site ${site}; its address would stop working, and this cannot be undone. Tell the user exactly that and ask them to confirm. Only if they say yes, call delete-site again with siteId "${result.siteId}" and confirmToken "${result.confirmToken}".`;
          return {
            content: [{ type: 'text' as const, text: message }],
            structuredContent: { ...result, message },
          };
        } catch (err) {
          return readError(err, 'deleting the site');
        }
      },
    );
  }

  return server;
}
