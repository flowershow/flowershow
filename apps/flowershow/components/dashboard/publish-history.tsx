'use client';

import {
  ChevronDownIcon,
  ChevronRightIcon,
  GitCommitHorizontalIcon,
  InfoIcon,
  LoaderCircleIcon,
} from 'lucide-react';
import { useState } from 'react';
import Skeleton from 'react-loading-skeleton';
import 'react-loading-skeleton/dist/skeleton.css';
import clsx from 'clsx';
import { api } from '@/trpc/react';

type PublishSource =
  | 'github_webhook'
  | 'cli'
  | 'obsidian_plugin'
  | 'dashboard_upload'
  | 'anonymous'
  | 'mcp';
type ChangeType = 'added' | 'updated' | 'deleted';
type FileStatus = 'uploading' | 'success' | 'error' | 'canceled' | 'expired';

interface PublishFile {
  id: string;
  path: string;
  changeType: ChangeType;
  status: FileStatus;
  error: string | null;
}

interface PublishEntry {
  id: string;
  startedAt: Date;
  source: PublishSource;
  gitCommitSha: string | null;
  gitCommitMessage: string | null;
  note: string | null;
  publishedBy?: string | null;
  isInProgress: boolean;
  legacy: boolean;
  counts: {
    added: number;
    updated: number;
    deleted: number;
    errors: number;
    canceled: number;
  };
  files: PublishFile[];
}

const SOURCE_LABELS: Record<PublishSource, string> = {
  github_webhook: 'GitHub',
  cli: 'CLI',
  obsidian_plugin: 'Obsidian',
  dashboard_upload: 'Dashboard',
  anonymous: 'Anonymous',
  mcp: 'AI assistant (MCP)',
};

function FileStatusDot({ status }: { status: FileStatus }) {
  return (
    <span
      className={clsx(
        'inline-block h-1.5 w-1.5 rounded-full',
        status === 'success' && 'bg-green-500',
        (status === 'error' || status === 'expired') && 'bg-red-500',
        status === 'uploading' && 'bg-yellow-400',
        status === 'canceled' && 'bg-stone-300',
      )}
    />
  );
}

function ChangeTypeBadge({ changeType }: { changeType: ChangeType }) {
  return (
    <span
      className={clsx(
        'rounded px-1 py-0.5 font-mono text-[10px] uppercase',
        changeType === 'added' &&
          'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400',
        changeType === 'updated' &&
          'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
        changeType === 'deleted' &&
          'bg-stone-100 text-stone-600 dark:bg-zinc-800 dark:text-zinc-300',
      )}
    >
      {changeType === 'added'
        ? 'add'
        : changeType === 'updated'
          ? 'upd'
          : 'del'}
    </span>
  );
}

function PublishRow({
  entry,
  ghRepository,
}: {
  entry: PublishEntry;
  ghRepository: string | null;
}) {
  const [expanded, setExpanded] = useState(false);

  const formattedDate = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(entry.startedAt));

  const shortSha = entry.gitCommitSha?.slice(0, 7);
  const commitUrl =
    ghRepository && entry.gitCommitSha
      ? `https://github.com/${ghRepository}/commit/${entry.gitCommitSha}`
      : null;

  const { added, updated, deleted, errors, canceled } = entry.counts;
  const hasFiles = entry.files.length > 0;

  return (
    <div className="border-b border-stone-100 last:border-0 dark:border-zinc-800">
      <button
        type="button"
        className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-stone-50 dark:hover:bg-zinc-800"
        onClick={() => hasFiles && setExpanded((v) => !v)}
        disabled={!hasFiles}
      >
        <div className="mt-0.5 shrink-0 text-stone-400 dark:text-zinc-500">
          {hasFiles ? (
            expanded ? (
              <ChevronDownIcon className="h-4 w-4" />
            ) : (
              <ChevronRightIcon className="h-4 w-4" />
            )
          ) : (
            <span className="inline-block h-4 w-4" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {entry.isInProgress && (
              <span className="inline-flex items-center gap-1 rounded-full bg-yellow-50 px-2 py-0.5 text-xs font-medium text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-400">
                <LoaderCircleIcon className="h-3 w-3 animate-spin" />
                In progress
              </span>
            )}
            {entry.legacy && (
              <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-500 dark:bg-zinc-800 dark:text-zinc-400">
                <InfoIcon className="h-3 w-3" />
                Published
              </span>
            )}
            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-600 dark:bg-zinc-800 dark:text-zinc-300">
              {SOURCE_LABELS[entry.source]}
            </span>
            <span className="text-xs text-stone-400 dark:text-zinc-500">
              {formattedDate}
            </span>
            {entry.publishedBy && (
              <span className="text-xs text-stone-400 dark:text-zinc-500">
                by {entry.publishedBy}
              </span>
            )}
          </div>

          {entry.gitCommitSha && (
            <div className="mt-1 flex items-center gap-1.5 text-xs text-stone-500 dark:text-zinc-400">
              <GitCommitHorizontalIcon className="h-3 w-3 shrink-0" />
              {commitUrl ? (
                <a
                  href={commitUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {shortSha}
                </a>
              ) : (
                <span className="font-mono">{shortSha}</span>
              )}
              {entry.gitCommitMessage && (
                <span className="min-w-0 truncate text-stone-400 dark:text-zinc-500">
                  {entry.gitCommitMessage}
                </span>
              )}
            </div>
          )}

          {entry.legacy && (
            <p className="mt-1 text-xs text-stone-400 dark:text-zinc-500">
              {entry.source === 'cli'
                ? 'Upgrade to CLI v2.1.0+ for detailed publish logs.'
                : entry.source === 'obsidian_plugin'
                  ? 'Upgrade to Obsidian plugin v4.1.0+ for detailed publish logs.'
                  : 'Upgrade your client for detailed publish logs.'}
            </p>
          )}

          {hasFiles && (
            <div className="mt-1.5 flex flex-wrap gap-2 text-xs text-stone-500 dark:text-zinc-400">
              {added > 0 && (
                <span className="text-green-600 dark:text-green-400">
                  +{added} added
                </span>
              )}
              {updated > 0 && (
                <span className="text-blue-600 dark:text-blue-400">
                  {updated} updated
                </span>
              )}
              {deleted > 0 && <span>{deleted} deleted</span>}
              {errors > 0 && (
                <span className="text-red-600 dark:text-red-400">
                  {errors} error{errors !== 1 ? 's' : ''}
                </span>
              )}
              {canceled > 0 && (
                <span className="text-stone-400 dark:text-zinc-500">
                  {canceled} canceled
                </span>
              )}
            </div>
          )}
        </div>
      </button>

      {entry.note && (
        <p
          className={clsx(
            'break-words px-4 pb-3 pl-11 text-xs',
            entry.note.includes('removed from your site')
              ? 'text-amber-700 dark:text-amber-400'
              : 'text-stone-500 dark:text-zinc-400',
          )}
        >
          {entry.note}{' '}
          <a
            href="https://flowershow.app/docs/reference/content-filtering#skipped-files"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            How to publish them
          </a>
        </p>
      )}

      {expanded && hasFiles && (
        <div className="max-h-64 overflow-y-auto border-t border-stone-100 bg-stone-50 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-950">
          <ul className="divide-y divide-stone-100 dark:divide-zinc-800">
            {entry.files.map((file) => (
              <li
                key={file.id}
                className="flex flex-wrap items-center gap-2 py-1.5"
              >
                <FileStatusDot status={file.status} />
                <ChangeTypeBadge changeType={file.changeType} />
                <span className="min-w-0 flex-1 break-all font-mono text-xs text-stone-600 dark:text-zinc-300">
                  {file.path}
                </span>
                {file.status === 'canceled' && (
                  <span className="ml-2 shrink-0 text-xs text-stone-400 dark:text-zinc-500">
                    canceled
                  </span>
                )}
                {(file.error || file.status === 'error') && (
                  <span className="min-w-0 basis-full break-words pl-3.5 text-xs text-red-600 dark:text-red-400">
                    {file.error ??
                      (file.changeType === 'deleted'
                        ? "This file couldn't be deleted. Publish again to retry."
                        : 'This file failed to publish.')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface PublishHistoryProps {
  siteId: string;
  ghRepository: string | null;
}

export default function PublishHistory({
  siteId,
  ghRepository,
}: PublishHistoryProps) {
  const { data: publishes, isLoading } = api.site.getPublishHistory.useQuery(
    { id: siteId },
    {
      refetchInterval: (data) =>
        data?.some((p) => p.isInProgress) ? 5000 : false,
    },
  );

  if (isLoading) {
    return (
      <div className="overflow-hidden rounded-md border border-stone-200 bg-white dark:border-zinc-700 dark:bg-zinc-950">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="border-b border-stone-100 px-4 py-3 last:border-0 dark:border-zinc-800"
          >
            <div className="flex items-center gap-2">
              <Skeleton width={70} height={18} borderRadius={999} />
              <Skeleton width={60} height={18} borderRadius={4} />
              <Skeleton width={100} height={14} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (!publishes || publishes.length === 0) {
    return (
      <p className="text-sm text-stone-400 dark:text-zinc-500">
        No publishes yet. Your publish history will appear here once you publish
        your site.
      </p>
    );
  }

  return (
    <div className="overflow-hidden rounded-md border border-stone-200 bg-white dark:border-zinc-700 dark:bg-zinc-950">
      {publishes.map((entry) => (
        <PublishRow key={entry.id} entry={entry} ghRepository={ghRepository} />
      ))}
    </div>
  );
}
