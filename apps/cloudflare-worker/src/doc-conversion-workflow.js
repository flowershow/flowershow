import { WorkflowEntrypoint } from 'cloudflare:workers';
import {
  getPostgresClient,
  getStorageClient,
  getTypesenseClient,
} from './clients.js';
import {
  convertDocument,
  indexConvertedDocument,
  recordConversionFailure,
  settleSupersededConversion,
} from './converted-document.js';
import { DocxRejectedError } from './docx/convert.js';
import { indexPdfText } from './pdf-text.js';
import { captureError } from './utils.js';

const RETRY = {
  retries: { limit: 2, delay: '5 seconds', backoff: 'exponential' },
};

/**
 * Converts one uploaded Word document (one version: `sha`) to a page. Started
 * by the queue consumer with id hash(siteId, path, sha, publishId), so each
 * upload is converted once, in its own invocation, away from the shared queue
 * batch.
 *
 * payload: { siteId, path, sha, size, publishId, kind? }. With `kind:
 * 'pdf-text'` it instead extracts a PDF page's text for search and its
 * description (the page already exists; see pdf-text.js).
 */
export class DocConversionWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const { siteId, path, sha, size, publishId } = event.payload;
    const env = this.env;
    const storage = getStorageClient(env);
    const sql = getPostgresClient(env);
    const typesense = getTypesenseClient(env);

    if (event.payload.kind === 'pdf-text') {
      try {
        await step.do('pdf-text', RETRY, () =>
          indexPdfText({ storage, sql, typesense, env, siteId, path, sha }),
        );
      } catch (err) {
        // Retries are used up. The page stays as it is, just without text.
        await captureError(env, {
          siteId,
          path,
          size,
          error_message: err?.message,
          error_name: err?.name,
          source: 'worker_pdf_text',
        });
      }
      return;
    }

    const fail = (name, error) =>
      step.do(name, () =>
        recordConversionFailure({
          storage,
          sql,
          typesense,
          env,
          siteId,
          path,
          sha,
          size,
          publishId,
          error,
        }),
      );

    let result;
    try {
      result = await step.do('convert', RETRY, async () => {
        try {
          return await convertDocument({ storage, siteId, path, sha });
        } catch (err) {
          // A document we cannot convert will not convert on retry either.
          if (err instanceof DocxRejectedError)
            return { rejected: err.message };
          throw err;
        }
      });

      if (result.superseded) {
        await step.do('settle-superseded', () =>
          settleSupersededConversion({ sql, env, siteId, path, publishId }),
        );
        return;
      }
      if (result.rejected) {
        await fail('record-rejected', result.rejected);
        return;
      }

      await step.do('index', RETRY, () =>
        indexConvertedDocument({
          storage,
          sql,
          typesense,
          env,
          siteId,
          path,
          sha,
          size,
          publishId,
          warnings: result.warnings,
        }),
      );
    } catch (err) {
      // Retries are used up: report it, and keep the file downloadable.
      await fail('record-failure', err);
    }
  }
}
