import { WorkflowEntrypoint } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import {
  isNotFoundPageFile,
  isPathVisible,
  isSiteChromeFile,
  pageSlugFromPath,
  SKIPPED_BY_DEFAULT,
  skippedByDefault,
} from '@flowershow/core';
import { getPostgresClient, getStorageClient } from './clients.js';
import {
  fetchGitHubConfig,
  fetchGitHubFileStream,
  fetchGitHubRepoTree,
  GitHubRateLimitError,
  getGitHubInstallationToken,
  InvalidSiteConfigError,
} from './github.js';
import {
  assertCurrentPreview,
  assertPreviewSize,
  assertSyncMatchesSite,
  getSyncSite,
  isSupersededPreview,
  openLiveCopy,
  settleFailedPreview,
} from './pr-preview.js';
import {
  deleteFile,
  deleteStoragePrefix,
  readFileBytes,
  uploadFile,
} from './storage.js';
import { captureError, generateId } from './utils.js';

const BATCH_SIZE = 20;
// Same per-file cap as the publish API (MAX_FILE_SIZE in
// apps/flowershow/lib/publish-limits.ts).
const MAX_FILE_BYTES = 100 * 1024 * 1024;
// Storage key segment for site content: `{siteId}/main/raw/{path}`. It is NOT
// the git branch: the app reads every site from `main` regardless of ghBranch.
const STORAGE_BRANCH = 'main';
// The sync plan (files to upsert and delete) lives in storage, not in step
// outputs: a step output is capped at 1 MiB, about 5k files. Its keys are
// `{siteId}/_github-sync/raw/{publishId}/…`, a non-main prefix that the queue
// consumer ignores and site deletion removes.
const PLAN_BRANCH = '_github-sync';
// Batches per stored plan page: 1000 files, about 200 KB of JSON.
const PLAN_PAGE_BATCHES = 50;
// GitHub gives an installation about 5,000 API requests per hour, and the sync
// uses one per file. A batch whose files GitHub refuses for the rate limit
// waits for the reset and tries those files again, at most this many times.
const MAX_RATE_LIMIT_WAITS = 3;

export class GitHubSyncWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const {
      publishId,
      siteId,
      ghRepository,
      ghBranch,
      rootDir,
      githubInstallationId,
      gitCommitSha = null,
      gitCommitMessage = null,
      previewPublishId = null, // pull request previews only
    } = event.payload;

    const storage = getStorageClient(this.env);
    const plan = createPlanStore(storage, siteId, publishId);

    try {
      // Generate a fresh token on every run (outside any step so retries don't reuse
      // a cached expired value — GitHub App installation tokens expire in 1h).
      let accessToken = await getGitHubInstallationToken(
        githubInstallationId,
        this.env,
      );

      const sql = getPostgresClient(this.env);

      // Verify site exists, and is of the kind this sync is for
      const site = await step.do('fetch-site', async () => {
        const row = await getSyncSite(sql, siteId);
        if (!row) throw new Error(`Site ${siteId} not found.`);
        assertSyncMatchesSite(row, previewPublishId);
        return row;
      });

      // Create the Publish record
      await step.do('create-publish-record', async () => {
        await sql`
        INSERT INTO "Publish" (id, site_id, source, started_at, git_commit_sha, git_commit_message)
        VALUES (${publishId}, ${siteId}, 'github_webhook', NOW(), ${gitCommitSha}, ${gitCommitMessage})
      `;
      });

      const normalizedRoot = normalizeRootDir(rootDir);

      // Work out which files to upsert and delete (config.json can include and
      // exclude paths), store the batches, and return only their counts.
      const counts = await step.do('plan-sync', async () => {
        const gitHubTree = await fetchGitHubRepoTree(
          ghRepository,
          ghBranch,
          accessToken,
        );
        // GitHub cuts the list at 100,000 entries or 7 MB. Every file missing
        // from a cut list would be deleted from the site.
        if (gitHubTree.truncated) {
          throw new NonRetryableError(
            `GitHub returned only part of the file list of ${ghRepository} (over 100,000 entries or 7 MB). Sync stopped so that no files are deleted from the site.`,
          );
        }
        let config;
        try {
          config = await fetchGitHubConfig(
            ghRepository,
            gitHubTree,
            `${normalizedRoot}config.json`,
            accessToken,
          );
        } catch (err) {
          // Retrying can't fix the file; any other error retries this step.
          if (err instanceof InvalidSiteConfigError) {
            return { configError: err.message };
          }
          throw err;
        }
        // Content Include / Content Exclude in the site settings apply unless
        // config.json sets the same key. Direct publishes: the app's
        // lib/content-settings.ts.
        const [site] = await sql`
          SELECT config_json FROM "Site" WHERE id = ${siteId}
        `;
        const settings = site?.config_json ?? {};
        const includes =
          config.contentInclude ?? cleanRules(settings.contentInclude);
        const excludes =
          config.contentExclude ?? cleanRules(settings.contentExclude);
        // Never empty a site over a setting that matches nothing (or
        // everything). The same rules in config.json are taken as meant.
        const leavesFiles = (inc, exc) =>
          gitHubTree.tree.some(({ path, type }) => {
            if (type === 'tree' || !path.startsWith(normalizedRoot)) {
              return false;
            }
            const sitePath = path.replace(normalizedRoot, '');
            return (
              sitePath !== 'config.json' &&
              sitePath !== 'custom.css' &&
              isPublished(sitePath, inc, exc)
            );
          });
        if (
          !leavesFiles(includes, excludes) &&
          leavesFiles(config.contentInclude ?? [], config.contentExclude ?? [])
        ) {
          return {
            configError:
              'Content Include and Content Exclude in the site settings leave out every file, so nothing was published. Change them under Settings → Content and push again.',
            configErrorPath: 'Site settings',
          };
        }
        const existingBlobs = await sql`
          SELECT path, sha FROM "Blob" WHERE site_id = ${siteId}
        `;
        let liveShas = new Map();
        if (previewPublishId) {
          await assertCurrentPreview(sql, siteId, previewPublishId);
          const allFiles = computeFilesToUpsert(
            [],
            gitHubTree,
            normalizedRoot,
            includes,
            excludes,
          );
          assertPreviewSize(allFiles.map(({ ghTreeItem }) => ghTreeItem));
          const liveBlobs = await sql`
            SELECT path, sha FROM "Blob" WHERE site_id = ${site.preview_of_id}
          `;
          liveShas = new Map(liveBlobs.map((b) => [b.path, b.sha]));
        }
        const toUpsert = computeFilesToUpsert(
          existingBlobs,
          gitHubTree,
          normalizedRoot,
          includes,
          excludes,
        ).map(({ ghTreeItem, filePath, changeType }) => ({
          ghSha: ghTreeItem.sha,
          size: ghTreeItem.size,
          filePath,
          changeType,
          ...(liveShas.get(filePath) === ghTreeItem.sha && { onLive: true }),
        }));
        const toDelete = computeFilesToDelete(
          existingBlobs,
          gitHubTree,
          normalizedRoot,
          includes,
          excludes,
        ).map((blob) => blob.path);

        // The default list must never take the last page off a site. An owner
        // who removes their own last page means it.
        const pages = gitHubTree.tree
          .filter(
            ({ path, type }) =>
              type !== 'tree' && path.startsWith(normalizedRoot),
          )
          .map(({ path }) => path.replace(normalizedRoot, ''))
          .filter(
            (path) => isPage(path) && isPathVisible(path, includes, excludes),
          );
        const isSkipped = (path) => skippedByDefault(path, includes) !== null;
        const pagesToDelete = toDelete.filter(isPage);
        if (
          pagesToDelete.length > 0 &&
          pagesToDelete.every(isSkipped) &&
          pages.length > 0 &&
          pages.every(isSkipped)
        ) {
          return {
            configError:
              'The only pages left are in files or folders that are skipped by default, such as .claude, so nothing was changed. To publish them, name them in contentInclude in config.json. To take them off the site, name them in contentExclude. See https://flowershow.app/docs/reference/content-filtering#publish-a-skipped-file',
          };
        }

        const skipped = computeSkipped(
          gitHubTree,
          normalizedRoot,
          includes,
          excludes,
        );
        if (skipped.length > 0) {
          // Shown in the publish history. Fixed ids: this step can run again.
          await sql`
            INSERT INTO "PublishFile" (id, publish_id, path, change_type, status, error)
            SELECT ${publishId} || '-skipped-' || n, ${publishId}, path, 'added', 'canceled', ${SKIPPED_BY_DEFAULT}
            FROM jsonb_array_elements_text(${JSON.stringify(skipped)}::text::jsonb) WITH ORDINALITY AS t(path, n)
            ON CONFLICT (id) DO NOTHING
          `;
        }

        const upsertBatches = createBatches(toUpsert, BATCH_SIZE);
        const deleteBatches = createBatches(toDelete, BATCH_SIZE);
        await plan.write('upsert', upsertBatches);
        await plan.write('delete', deleteBatches);
        return {
          upsertBatches: upsertBatches.length,
          deleteBatches: deleteBatches.length,
        };
      });

      // Show the owner what is wrong in the publish history, then stop before
      // any file changes. Not done in the catch block, which also runs when the
      // runtime resets the instance.
      if (counts.configError) {
        await step.do('record-config-error', async () => {
          await sql`
            INSERT INTO "PublishFile" (id, publish_id, path, change_type, status, error)
            VALUES (${`${publishId}-config`}, ${publishId}, ${counts.configErrorPath ?? 'config.json'}, 'updated', 'error', ${counts.configError})
            ON CONFLICT (id) DO NOTHING
          `;
          await sql`
            UPDATE "Publish" SET completed_at = NOW()
            WHERE id = ${publishId} AND completed_at IS NULL
          `;
        });
        throw new NonRetryableError(counts.configError);
      }

      // Create PublishFile rows for all files to upsert, one step per plan page
      const upsertPages = Math.ceil(counts.upsertBatches / PLAN_PAGE_BATCHES);
      for (let page = 0; page < upsertPages; page++) {
        await step.do(`create-publish-files-${page}`, async () => {
          const batches = await plan.readPage('upsert', page);
          for (const { filePath, changeType } of batches.flat()) {
            await sql`
            INSERT INTO "PublishFile" (id, publish_id, path, change_type, status)
            VALUES (${generateId()}, ${publishId}, ${filePath}, ${changeType}, 'uploading')
          `;
          }
        });
      }

      // Delete file batches from R2; create terminal PublishFile rows for each deletion.
      // Worker handles Blob/Typesense cleanup via DeleteObject events.
      await Promise.all(
        Array.from({ length: counts.deleteBatches }, (_, index) =>
          step.do(`delete-files-batch-${index}`, async () => {
            const batch = await plan.readBatch('delete', index);
            const deletedPaths = [];

            await Promise.all(
              batch.map(async (path) => {
                try {
                  await deleteFile(storage, siteId, STORAGE_BRANCH, path);
                  deletedPaths.push(path);
                } catch (err) {
                  console.error(
                    `Storage deletion failed ${siteId}/${path}: ${err.message}`,
                  );
                }
              }),
            );

            const deletedSet = new Set(deletedPaths);
            for (const path of batch) {
              await sql`
              INSERT INTO "PublishFile" (id, publish_id, path, change_type, status)
              VALUES (
                ${generateId()},
                ${publishId},
                ${path},
                'deleted',
                ${deletedSet.has(path) ? 'success' : 'error'}
              )
            `;
            }

            return deletedPaths;
          }),
        ),
      );

      // Start the finalizer after all PublishFile rows exist. It waits while
      // this sync is still running (rate-limit waits can take hours), then
      // polls until all uploading rows reach a terminal state and finalizes
      // the Publish record. It also handles the zero-files and delete-only cases.
      await step.do('start-publish-finalizer', async () => {
        try {
          await this.env.PUBLISH_FINALIZER_WORKFLOW.create({
            id: publishId,
            params: {
              publishId,
              siteId,
              syncInstanceId: event.instanceId,
              ...(previewPublishId && { previewPublishId }),
            },
          });
        } catch (err) {
          // A reset after create() but before this step's result was stored
          // runs the step again; the instance then exists already.
          await this.env.PUBLISH_FINALIZER_WORKFLOW.get(publishId).catch(() => {
            throw err;
          });
        }
      });

      // Stream each file from GitHub into R2, so no file is held whole in
      // memory. Batches run one after another, files within a batch in parallel.
      for (let index = 0; index < counts.upsertBatches; index++) {
        // Paths to try again after a rate-limit wait; null means the whole batch.
        let retryPaths = null;
        for (let attempt = 0; ; attempt++) {
          const stepName = `process-files-to-upsert-batch-${index}${attempt ? `-retry-${attempt}` : ''}`;
          const refused = await step.do(stepName, async () => {
            if (previewPublishId) {
              await assertCurrentPreview(sql, siteId, previewPublishId);
            }
            const batch = await plan.readBatch('upsert', index);
            const files = retryPaths
              ? batch.filter(({ filePath }) => retryPaths.includes(filePath))
              : batch;
            const refusedPaths = [];
            let resetAt = 0;
            await Promise.all(
              files.map(async ({ ghSha, size, filePath, onLive }) => {
                try {
                  if (size > MAX_FILE_BYTES) {
                    throw new Error(
                      `File ${filePath} exceeds maximum size of ${MAX_FILE_BYTES / 1024 / 1024}MB`,
                    );
                  }
                  const stream =
                    (onLive &&
                      (await openLiveCopy(storage, site.preview_of_id, {
                        filePath,
                        ghSha,
                        size,
                      }))) ||
                    (await fetchGitHubFileStream(
                      ghRepository,
                      ghSha,
                      accessToken,
                    ));
                  await uploadFile(
                    storage,
                    siteId,
                    STORAGE_BRANCH,
                    filePath,
                    stream,
                    size,
                    filePath.split('.').pop() || '',
                    publishId,
                  );
                } catch (error) {
                  if (
                    error instanceof GitHubRateLimitError &&
                    attempt < MAX_RATE_LIMIT_WAITS
                  ) {
                    refusedPaths.push(filePath);
                    resetAt = Math.max(resetAt, error.resetAt);
                    return;
                  }
                  console.error(
                    `Sync file error ${siteId}/${filePath}: ${error.message}`,
                  );
                  // Mark the row terminal so the failure surfaces in the publish
                  // status. Otherwise the upload never produces an R2 event, the
                  // PublishFile row stays 'uploading', and the finalizer polls it
                  // for a full hour before expiring it — a silent failure that
                  // still reports the publish as completed.
                  await sql`
                    UPDATE "PublishFile"
                    SET status = 'error', error = ${error.message}
                    WHERE publish_id = ${publishId} AND path = ${filePath}
                  `;
                }
              }),
            );
            // The wait is worked out inside the step so that a replay sleeps
            // for the same duration: a sleep's identity includes it. One
            // extra second covers clock skew with GitHub.
            return {
              paths: refusedPaths,
              waitMs: Math.max(0, resetAt - Date.now()) + 1000,
            };
          });
          if (refused.paths.length === 0) break;
          console.log(
            `Sync ${siteId}: GitHub rate limit, ${refused.paths.length} files wait ${Math.round(refused.waitMs / 1000)}s`,
          );
          await step.sleep(
            `rate-limit-wait-${index}-${attempt + 1}`,
            refused.waitMs,
          );
          // The first token can expire during a long sync.
          accessToken = await getGitHubInstallationToken(
            githubInstallationId,
            this.env,
          );
          retryPaths = refused.paths;
        }
      }

      await step
        .do('delete-sync-plan', () => plan.delete())
        .catch((err) => {
          // A preview goes away with its whole folder; its build is done.
          if (!previewPublishId) throw err;
        });
    } catch (err) {
      if (previewPublishId) {
        await settleFailedPreview({
          sql: getPostgresClient(this.env),
          env: this.env,
          siteId,
          publishId,
          error: err,
        });
        if (isSupersededPreview(err)) return;
      }
      await captureError(this.env, {
        source: 'workflow_github_sync',
        siteId,
        repository: ghRepository,
        publishId,
        error_message: err?.message,
        error_name: err?.name,
        error_stack: err?.stack,
      });
      throw err;
    }
  }
}

function normalizeRootDir(rootDir) {
  return rootDir ? `${rootDir.replace(/^(.?\/)+|\/+$/g, '')}/` : '';
}

/** Rules saved in the site settings; malformed or blank ones count as not set. */
function cleanRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules
    .filter((rule) => typeof rule === 'string')
    .map((rule) => rule.trim())
    .filter(Boolean);
}

function createBatches(items, batchSize) {
  const batches = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}

/** Sync plan batches, stored as pages of PLAN_PAGE_BATCHES batches. */
function createPlanStore(storage, siteId, publishId) {
  const pagePath = (kind, page) => `${publishId}/${kind}-${page}.json`;
  const readPage = async (kind, page) => {
    const bytes = await readFileBytes(
      storage,
      `${siteId}/${PLAN_BRANCH}/raw/${pagePath(kind, page)}`,
    );
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  return {
    async write(kind, batches) {
      for (let page = 0; page * PLAN_PAGE_BATCHES < batches.length; page++) {
        const start = page * PLAN_PAGE_BATCHES;
        const bytes = new TextEncoder().encode(
          JSON.stringify(batches.slice(start, start + PLAN_PAGE_BATCHES)),
        );
        await uploadFile(
          storage,
          siteId,
          PLAN_BRANCH,
          pagePath(kind, page),
          new Blob([bytes]).stream(),
          bytes.length,
          'json',
        );
      }
    },
    readPage,
    async readBatch(kind, index) {
      const page = await readPage(kind, Math.floor(index / PLAN_PAGE_BATCHES));
      return page[index % PLAN_PAGE_BATCHES];
    },
    delete: () =>
      deleteStoragePrefix(
        storage,
        `${siteId}/${PLAN_BRANCH}/raw/${publishId}/`,
      ),
  };
}

/**
 * Computes which files from the GitHub tree need to be upserted.
 * Returns items with { ghTreeItem, filePath, changeType }.
 */
export function computeFilesToUpsert(
  existingBlobs,
  gitHubTree,
  normalizedRootDir,
  includes,
  excludes,
) {
  const blobShaMap = new Map(existingBlobs.map((b) => [b.path, b.sha]));

  return gitHubTree.tree
    .filter(
      (item) =>
        item.type !== 'tree' &&
        item.path.startsWith(normalizedRootDir) &&
        // Match include/exclude patterns against the site-relative path (rootDir
        // stripped) — users write patterns relative to their site root ("/notes"),
        // not the repo root ("<rootDir>/notes").
        isPublished(
          item.path.replace(normalizedRootDir, ''),
          includes,
          excludes,
        ),
    )
    .map((item) => {
      const filePath = item.path.replace(normalizedRootDir, '');
      return {
        ghTreeItem: item,
        filePath,
        changeType: blobShaMap.has(filePath) ? 'updated' : 'added',
      };
    })
    .filter(
      ({ ghTreeItem, filePath }) =>
        !blobShaMap.has(filePath) ||
        blobShaMap.get(filePath) !== ghTreeItem.sha,
    );
}

/**
 * Computes which existing blobs are no longer in the GitHub tree and should be deleted.
 * Returns an array of blob objects from existingBlobs.
 */
export function computeFilesToDelete(
  existingBlobs,
  gitHubTree,
  normalizedRootDir,
  includes,
  excludes,
) {
  const visiblePaths = new Set(
    gitHubTree.tree
      .filter(
        (item) =>
          item.type !== 'tree' &&
          item.path.startsWith(normalizedRootDir) &&
          // See computeFilesToUpsert: match patterns against the site-relative path.
          isPublished(
            item.path.replace(normalizedRootDir, ''),
            includes,
            excludes,
          ),
      )
      .map((item) => item.path.replace(normalizedRootDir, '')),
  );

  return existingBlobs.filter((b) => !visiblePaths.has(b.path));
}

// Never pages, and in most repositories: not worth a mention.
const UNMENTIONED = /(^|\/)(\.gitignore|\.flowershow|\.DS_Store|Thumbs\.db)$/;

/** What only the default list leaves out. A folder counts once (`a/node_modules/`). */
function computeSkipped(gitHubTree, normalizedRootDir, includes, excludes) {
  const skipped = new Set();
  for (const { path, type } of gitHubTree.tree) {
    if (type === 'tree' || !path.startsWith(normalizedRootDir)) continue;
    const sitePath = path.replace(normalizedRootDir, '');
    const name = skippedByDefault(sitePath, includes);
    if (
      name &&
      !UNMENTIONED.test(name) &&
      isPathVisible(sitePath, includes, excludes)
    ) {
      skipped.add(name);
    }
  }
  return [...skipped];
}

function isPage(p) {
  if (isSiteChromeFile(p) || isNotFoundPageFile(p)) return false;
  return /\.html$/i.test(p) || pageSlugFromPath(p) !== null;
}

/** Whether the rules let `p` through and the default list doesn't skip it. */
function isPublished(p, includes, excludes) {
  return (
    isPathVisible(p, includes, excludes) &&
    skippedByDefault(p, includes) === null
  );
}
