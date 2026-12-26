'use client';

import { toast } from 'sonner';
import { api } from '@/trpc/react';

/** "Preview pull requests", under the GitHub connection. Owner only. */
export default function PrPreviewsSwitch({ siteId }: { siteId: string }) {
  const utils = api.useUtils();
  const { data } = api.site.getPrPreviews.useQuery({ siteId });
  const setPrPreviews = api.site.setPrPreviews.useMutation({
    onSuccess: ({ enabled }) => {
      toast.success(
        enabled
          ? 'Pull request previews are on'
          : 'Pull request previews are off',
      );
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => utils.site.getPrPreviews.invalidate({ siteId }),
  });

  const enabled = data?.enabled ?? false;
  // Always possible to turn off, even when it could not be turned on again.
  const disabled =
    !data || setPrPreviews.isPending || (!enabled && data.blocked !== null);

  return (
    <div className="flex flex-col space-y-2">
      <label className="flex items-center gap-2 text-sm font-medium text-stone-500 dark:text-zinc-400">
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(e) =>
            setPrPreviews.mutate({ siteId, enabled: e.target.checked })
          }
          className="rounded border-stone-300 text-black focus:ring-black disabled:opacity-50 dark:border-zinc-700"
        />
        Preview pull requests
      </label>
      <span className="text-xs text-stone-500 dark:text-zinc-400">
        Publishes each pull request to its own address and posts the link on it.
        Anyone with the link can read the preview, even if your repository is
        private, and anyone who can push a branch can publish one. To turn it
        on, you need push access to the repository.{' '}
        <a
          href="https://flowershow.app/docs/reference/pull-request-previews"
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          Learn more
        </a>
      </span>
      {data?.blocked && (
        <span className="text-xs text-stone-500 dark:text-zinc-400">
          {data.blocked}.
        </span>
      )}
      {enabled && data?.approveUrl && (
        <span className="text-xs text-amber-700 dark:text-amber-300">
          GitHub still has to let Flowershow read and comment on pull requests.{' '}
          <a
            href={data.approveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Approve it on GitHub
          </a>
          . In an organization, an owner has to do this.
        </span>
      )}
    </div>
  );
}
