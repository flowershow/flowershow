import { MAX_OPEN_PREVIEWS } from './settings';

/** Pages named in the comment before "and N more". */
const MAX_PAGES = 10;

export type PreviewFailure = 'failed' | 'too_large' | 'bad_config';

/** A file name as inline code. File names are untrusted: no backticks or line breaks. */
const code = (name: string) => `\`${name.replace(/[`\r\n]/g, '')}\``;

/** `appPath` is a URL path with `+` for spaces; encode what could end the link. */
const pageUrl = (siteUrl: string, appPath: string) =>
  `${siteUrl}${encodeURI(appPath)
    .replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
    .replace(/[?#]/g, encodeURIComponent)}`;

const more = (total: number) =>
  total > MAX_PAGES ? [`- and ${total - MAX_PAGES} more`] : [];

export function readyComment(preview: {
  siteUrl: string;
  headSha: string;
  pages: Array<{ path: string; appPath: string }>;
  failedPaths: string[];
}): string {
  const { siteUrl, headSha, pages, failedPaths } = preview;
  const failed = failedPaths.length;
  return [
    failed
      ? `**Flowershow preview is ready, but ${failed} ${failed === 1 ? 'file' : 'files'} could not be published**`
      : '**Flowershow preview is ready**',
    '',
    `**[Open the preview](${siteUrl})** · built from \`${headSha.slice(0, 7)}\``,
    ...(pages.length
      ? [
          '',
          'Pages changed in this pull request:',
          ...pages
            .slice(0, MAX_PAGES)
            .map((p) => `- [${code(p.path)}](${pageUrl(siteUrl, p.appPath)})`),
          ...more(pages.length),
        ]
      : []),
    ...(failed
      ? [
          '',
          'Not published:',
          ...failedPaths.slice(0, MAX_PAGES).map((p) => `- ${code(p)}`),
          ...more(failed),
        ]
      : []),
    '',
    'Anyone with this link can read the preview. It updates when you push, and goes away when this pull request closes or after 30 days without a push.',
  ].join('\n');
}

const FAILURE_REASONS: Record<PreviewFailure, string> = {
  failed: 'Something went wrong. Push again to retry.',
  too_large: 'The site is too large to preview (over 5,000 files or 1 GB).',
  bad_config: '`config.json` could not be read. Check that it is valid JSON.',
};

export function failedComment(preview: {
  siteUrl: string | null;
  headSha: string;
  failure: PreviewFailure;
}): string {
  return [
    `**Flowershow could not build the preview of \`${preview.headSha.slice(0, 7)}\`**`,
    '',
    FAILURE_REASONS[preview.failure],
    ...(preview.siteUrl
      ? ['', `[The preview](${preview.siteUrl}) may show an earlier commit.`]
      : []),
  ].join('\n');
}

export const LIMIT_COMMENT = `**No Flowershow preview:** this site already has ${MAX_OPEN_PREVIEWS} open previews. Close a pull request, then push again.`;

export const REMOVED_COMMENT =
  '**Flowershow preview removed.** Reopen this pull request to build it again.';
