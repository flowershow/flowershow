'use client';

import { pageSlugFromPath } from '@flowershow/core';
import { CheckCircleIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { readApiError } from '@/lib/api-error';
import { sha256Hex } from '@/lib/client-sha256';
import {
  HOME_PAGE_FILE,
  hasPermalink,
  pageSlugFromName,
  pastedFile,
  suggestPageName,
  unpublishableReason,
} from '@/lib/pasted-page';
import { waitForPublish } from '@/lib/wait-for-publish';
import Modal from '@/providers/modal';
import { api } from '@/trpc/react';

type State = 'idle' | 'publishing' | 'processing' | 'success' | 'error';

interface PasteMarkdownModalProps {
  siteId: string;
  siteUrl: string;
  showModal: boolean;
  setShowModal: (show: boolean) => void;
  /**
   * `home` (a new site): the text becomes the home page. `page` (a site with
   * content): it becomes a new page with a name.
   */
  target?: 'home' | 'page';
}

export default function PasteMarkdownModal({
  siteId,
  siteUrl,
  showModal,
  setShowModal,
  target = 'home',
}: PasteMarkdownModalProps) {
  const router = useRouter();
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState('');
  // null until typed in: the name then follows the text's first heading.
  const [typedName, setTypedName] = useState<string | null>(null);
  // Uploaded from this dialog: fixing and publishing it again may replace it.
  const uploadedPath = useRef<string | null>(null);
  const utils = api.useUtils();

  const isPage = target === 'page';
  const name = typedName ?? suggestPageName(markdown);
  const slug = isPage ? pageSlugFromName(name) : null;
  const path = isPage ? slug && `${slug}.md` : HOME_PAGE_FILE;
  // The address the file will get, as the publish pipeline computes it.
  const address = path && pageSlugFromPath(path);
  const pageUrl = isPage ? `${siteUrl.replace(/\/$/, '')}${address}` : siteUrl;

  /** Whether the site already serves something at `address`. */
  const isTaken = async (address: string): Promise<boolean> => {
    try {
      await utils.site.getBlob.fetch(
        { siteId, slug: address },
        { staleTime: 0 },
      );
      return true;
    } catch (err) {
      const code = (err as { data?: { code?: string } | null }).data?.code;
      if (code === 'NOT_FOUND') return false;
      // Never publish on a failed check: it could replace a page.
      throw new Error('Could not check that address. Please try again.');
    }
  };

  const handlePublish = async () => {
    if (!markdown.trim() || !path || !address) return;

    const reason =
      unpublishableReason(markdown) ??
      (hasPermalink(markdown)
        ? 'This text sets its own address with "permalink" at the top. Remove that line and publish again.'
        : null);
    if (reason) {
      setError(reason);
      return;
    }

    setState('publishing');
    setError(null);

    try {
      if (path !== uploadedPath.current && (await isTaken(address))) {
        throw new Error(
          isPage
            ? `Your site already has a page at ${address}. Choose another name.`
            : 'Your site already has a home page. To add a page, use "Paste a page" on the site dashboard.',
        );
      }
      const file = pastedFile(markdown, path);

      const res = await fetch(`/api/sites/id/${siteId}/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: [{ path, size: file.size, sha: await sha256Hex(file) }],
        }),
      });
      if (!res.ok)
        throw new Error(await readApiError(res, 'Failed to get upload URLs'));
      const { files: uploadTargets, publishId } = await res.json();

      await Promise.all(
        uploadTargets.map(
          async (target: { path: string; uploadUrl: string }) => {
            const uploadResponse = await fetch(target.uploadUrl, {
              method: 'PUT',
              body: file,
              headers: { 'x-amz-meta-publish-id': publishId },
            });
            if (!uploadResponse.ok) throw new Error('Failed to upload content');
          },
        ),
      );

      uploadedPath.current = path;
      setState('processing');
      await waitForPublish(siteId);
      void utils.site.getLatestPublishState.invalidate({ id: siteId });
      setState('success');
    } catch (err) {
      console.error('Publish error:', err);
      setError(
        err instanceof Error ? err.message : 'Failed to publish content',
      );
      setState('error');
    }
  };

  const handleClose = () => {
    if (state === 'publishing' || state === 'processing') return;
    if (state === 'success') {
      if (!isPage) router.push(`/site/${siteId}/settings`);
      router.refresh();
    }
    setShowModal(false);
    setTimeout(() => {
      setState('idle');
      setMarkdown('');
      setTypedName(null);
      uploadedPath.current = null;
      setError(null);
    }, 200);
  };

  return (
    <Modal
      showModal={showModal}
      setShowModal={handleClose}
      closeOnClickOutside={state !== 'publishing' && state !== 'processing'}
    >
      <div className="w-full md:max-w-lg overflow-hidden rounded-md bg-white md:border md:border-stone-200 md:shadow dark:bg-zinc-950 dark:md:border-zinc-700">
        <div className="relative flex flex-col space-y-2 p-5 md:p-10 md:pb-0">
          <div className="flex items-center gap-3">
            <h2 className="font-dashboard-heading text-2xl">
              {isPage ? 'Paste a page' : 'Paste Markdown'}
            </h2>
          </div>
          <p className="text-left text-sm text-stone-500 dark:text-zinc-400">
            {isPage
              ? 'Paste Markdown or plain text to publish it as a new page.'
              : 'Paste Markdown or plain text to publish it as your home page.'}
          </p>
        </div>

        <div className="space-y-4 p-5 md:px-10 md:py-6">
          {(state === 'idle' || state === 'error') && (
            <div>
              <label
                htmlFor="paste-markdown-textarea"
                className="mb-1 block text-left text-xs font-medium text-stone-700 dark:text-zinc-200"
              >
                Markdown content
              </label>
              <textarea
                id="paste-markdown-textarea"
                value={markdown}
                onChange={(e) => setMarkdown(e.target.value)}
                placeholder={'# My Page\n\nPaste your markdown here...'}
                rows={12}
                className="w-full resize-none rounded-md border border-stone-200 px-3 py-2 font-mono text-sm text-stone-900 placeholder-stone-400 focus:border-stone-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-500"
              />
              {isPage && (
                <div className="mt-4 text-left">
                  <label
                    htmlFor="paste-page-name"
                    className="mb-1 block text-xs font-medium text-stone-700 dark:text-zinc-200"
                  >
                    Page name
                  </label>
                  <input
                    id="paste-page-name"
                    type="text"
                    value={name}
                    onChange={(e) => setTypedName(e.target.value)}
                    placeholder="My page"
                    className="w-full rounded-md border border-stone-200 px-3 py-2 text-sm text-stone-900 placeholder-stone-400 focus:border-stone-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-500"
                  />
                  <p className="mt-1 break-all text-xs text-stone-500 dark:text-zinc-400">
                    {address
                      ? `Address: ${decodeURI(address)}`
                      : name.trim()
                        ? 'That name can’t be used as a page address. Choose another.'
                        : 'The name sets the page’s address.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {(state === 'publishing' || state === 'processing') && (
            <div className="py-8 text-center">
              <svg
                aria-label={
                  state === 'publishing' ? 'Publishing...' : 'Processing...'
                }
                className="mx-auto h-10 w-10 animate-spin text-stone-600 dark:text-zinc-300"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              <p className="mt-3 text-sm text-stone-600 dark:text-zinc-300">
                {state === 'publishing' ? 'Publishing...' : 'Processing...'}
              </p>
            </div>
          )}

          {state === 'success' && (
            <div className="py-8 text-center">
              <CheckCircleIcon className="mx-auto h-10 w-10 text-green-500" />
              <p className="mt-3 text-sm font-medium text-stone-900 dark:text-zinc-100">
                Published successfully!
              </p>
              <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
                Your page is ready to go.
              </p>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="text-center text-sm text-red-600 dark:text-red-400"
            >
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 rounded-b-lg border-t border-stone-200 bg-stone-50 p-3 dark:border-zinc-700 dark:bg-zinc-950 md:px-10">
          {(state === 'idle' || state === 'error') && (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 text-sm font-medium text-stone-600 hover:text-stone-900 dark:text-zinc-300 dark:hover:text-zinc-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePublish}
                disabled={!markdown.trim() || !path}
                className="flex h-10 items-center justify-center rounded-md border border-black bg-black px-4 text-sm text-white transition-all hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
              >
                Publish
              </button>
            </>
          )}

          {(state === 'publishing' || state === 'processing') && (
            <button
              type="button"
              disabled
              className="cursor-not-allowed px-4 py-2 text-sm font-medium text-stone-400 dark:text-zinc-500"
            >
              Publishing...
            </button>
          )}

          {state === 'success' && (
            <>
              <a
                href={pageUrl}
                target="_blank"
                rel="noreferrer"
                className="flex h-10 flex-1 items-center justify-center rounded-md border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 transition-all hover:bg-stone-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {isPage ? 'View page' : 'View site'}
              </a>
              <button
                type="button"
                onClick={handleClose}
                className="flex h-10 flex-1 items-center justify-center rounded-md border border-black bg-black px-4 text-sm text-white transition-all hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200"
              >
                {isPage ? 'Done' : 'Go to site settings'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
