'use client';

import { isSkippedAgentPath } from '@flowershow/core';
import { CheckCircleIcon, FileIcon, ImageIcon, UploadIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import Modal from '@/providers/modal';
import { api } from '@/trpc/react';
import { readApiError } from '@/lib/api-error';

const MAX_FILES = 1000;

type State =
  | 'selecting'
  | 'ready'
  | 'uploading'
  | 'processing'
  | 'success'
  | 'error';

interface ImportFilesOnboardingModalProps {
  siteId: string;
  siteUrl: string;
  showModal: boolean;
  setShowModal: (show: boolean) => void;
}

export default function ImportFilesOnboardingModal({
  siteId,
  siteUrl,
  showModal,
  setShowModal,
}: ImportFilesOnboardingModalProps) {
  const router = useRouter();
  const [state, setState] = useState<State>('selecting');
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [skippedCount, setSkippedCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isContentFile = (file: File): boolean => {
    return (
      file.name.endsWith('.md') ||
      file.name.endsWith('.mdx') ||
      file.name.endsWith('.html') ||
      /\.(docx|pdf)$/i.test(file.name)
    );
  };

  const validateFiles = (
    files: File[],
  ): { valid: boolean; error: string | null } => {
    if (files.length === 0) return { valid: false, error: null };
    if (files.length > MAX_FILES)
      return { valid: false, error: `Maximum ${MAX_FILES} files allowed` };
    if (!files.some(isContentFile))
      return {
        valid: false,
        error:
          'At least one content file (.md, .mdx, .html, .docx or .pdf) is required',
      };
    return { valid: true, error: null };
  };

  const calculateSHA256 = async (file: File): Promise<string> => {
    const buffer = await file.arrayBuffer();
    if (typeof crypto.subtle?.digest === 'function') {
      const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const bytes = new Uint8Array(buffer);
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      hash ^= bytes[i]!;
      hash = (hash * 0x01000193) >>> 0;
    }
    return (
      hash.toString(16).padStart(8, '0') +
      file.size.toString(16).padStart(16, '0')
    );
  };

  const readEntryAsFile = (fileEntry: FileSystemFileEntry): Promise<File> => {
    return new Promise((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
  };

  const readDirectoryEntries = (
    dirReader: FileSystemDirectoryReader,
  ): Promise<FileSystemEntry[]> => {
    return new Promise((resolve, reject) => {
      dirReader.readEntries(resolve, reject);
    });
  };

  const readAllEntries = async (
    entry: FileSystemEntry,
    basePath: string,
  ): Promise<File[]> => {
    if (entry.isFile) {
      const file = await readEntryAsFile(entry as FileSystemFileEntry);
      const relativePath = basePath ? `${basePath}/${file.name}` : file.name;
      // Create a new File with the relative path as its name
      return [new File([file], relativePath, { type: file.type })];
    }
    if (entry.isDirectory) {
      const dirReader = (entry as FileSystemDirectoryEntry).createReader();
      const files: File[] = [];
      const dirPath = basePath ? `${basePath}/${entry.name}` : entry.name;
      // readEntries may return results in batches
      let batch: FileSystemEntry[];
      do {
        batch = await readDirectoryEntries(dirReader);
        for (const child of batch) {
          files.push(...(await readAllEntries(child, dirPath)));
        }
      } while (batch.length > 0);
      return files;
    }
    return [];
  };

  const handleItemsDrop = async (dataTransfer: DataTransfer) => {
    const items = Array.from(dataTransfer.items);
    const entries = items
      .map((item) => item.webkitGetAsEntry?.())
      .filter((e): e is FileSystemEntry => e != null);

    if (entries.length === 0) {
      // Fallback for browsers without webkitGetAsEntry
      handleFilesSelected(Array.from(dataTransfer.files));
      return;
    }

    const allFiles: File[] = [];
    for (const entry of entries) {
      allFiles.push(...(await readAllEntries(entry, '')));
    }
    handleFilesSelected(allFiles);
  };

  const handleFilesSelected = (files: File[] | FileList | null) => {
    if (!files || files.length === 0) return;
    // Browsed files keep their folders in webkitRelativePath, dropped ones in name.
    const allFiles = Array.from(files).filter(
      (file) => !isSkippedAgentPath(file.webkitRelativePath || file.name),
    );
    setSkippedCount(files.length - allFiles.length);
    if (allFiles.length === 0) {
      setError("AI agent files (such as .claude) aren't published.");
      return;
    }
    const { valid, error: validationError } = validateFiles(allFiles);
    if (validationError) {
      setError(
        allFiles.length < files.length
          ? `${validationError}. AI agent files (such as .claude) were skipped.`
          : validationError,
      );
      return;
    }
    if (valid) {
      setSelectedFiles(allFiles);
      setState('ready');
      setError(null);
    }
  };

  // Poll publish state while files are being processed
  const { data: publishState } = api.site.getLatestPublishState.useQuery(
    { id: siteId },
    {
      enabled: state === 'processing',
      refetchInterval: 3000,
    },
  );

  useEffect(() => {
    if (state === 'processing' && publishState && !publishState.isInProgress) {
      setState('success');
    }
  }, [publishState, state]);

  const handleStartImport = async () => {
    setState('uploading');
    setError(null);

    try {
      const filesInfo = await Promise.all(
        selectedFiles.map(async (file) => ({
          path: file.name,
          size: file.size,
          sha: await calculateSHA256(file),
        })),
      );

      const res = await fetch(`/api/sites/id/${siteId}/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: filesInfo }),
      });
      if (!res.ok)
        throw new Error(await readApiError(res, 'Failed to get upload URLs'));
      const { files: uploadTargets, publishId } = await res.json();

      await Promise.all(
        uploadTargets.map(
          async (target: { path: string; uploadUrl: string }) => {
            const file = selectedFiles.find((f) => f.name === target.path);
            if (!file) throw new Error(`File not found: ${target.path}`);
            const uploadResponse = await fetch(target.uploadUrl, {
              method: 'PUT',
              body: file,
              headers: { 'x-amz-meta-publish-id': publishId },
            });
            if (!uploadResponse.ok)
              throw new Error(`Failed to upload: ${target.path}`);
          },
        ),
      );

      setState('processing');
    } catch (err) {
      console.error('Import error:', err);
      setError(err instanceof Error ? err.message : 'Failed to upload files');
      setState('error');
    }
  };

  const handleClose = () => {
    if (state === 'uploading' || state === 'processing') return;
    if (state === 'success') {
      router.push(`/site/${siteId}/settings`);
      router.refresh();
    }
    setShowModal(false);
    setTimeout(() => {
      setState('selecting');
      setSelectedFiles([]);
      setError(null);
    }, 200);
  };

  const removeFile = (index: number) => {
    const newFiles = selectedFiles.filter((_, i) => i !== index);
    if (newFiles.length === 0) {
      setState('selecting');
      setSelectedFiles([]);
    } else {
      const { error: validationError } = validateFiles(newFiles);
      setError(validationError);
      setSelectedFiles(newFiles);
    }
  };

  return (
    <Modal
      showModal={showModal}
      setShowModal={handleClose}
      closeOnClickOutside={state !== 'uploading' && state !== 'processing'}
    >
      <div className="w-full md:max-w-lg bg-white rounded-md md:border md:border-stone-200 md:shadow overflow-hidden dark:bg-zinc-950 dark:md:border-zinc-700">
        <div className="relative flex flex-col space-y-2 p-5 md:p-10 md:pb-0">
          <h2 className="font-dashboard-heading text-2xl">Import Files</h2>
          <p className="text-sm text-stone-500 dark:text-zinc-400">
            Drop your Markdown, HTML, and media files to publish them.
          </p>
        </div>

        <div className="p-5 md:px-10 md:py-6">
          {state === 'selecting' && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleItemsDrop(e.dataTransfer);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border border-dashed rounded-md p-8 text-center cursor-pointer transition-colors
                ${isDragging ? 'border-black bg-stone-100 dark:border-white dark:bg-zinc-800' : 'border-stone-300 hover:border-stone-400 dark:border-zinc-700 dark:hover:border-zinc-600'}`}
            >
              <input
                type="file"
                ref={fileInputRef}
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
                {...({
                  webkitdirectory: '',
                  directory: '',
                } as React.InputHTMLAttributes<HTMLInputElement>)}
                multiple
              />
              <UploadIcon className="mx-auto" />
              <p className="mt-2 text-sm text-stone-600 dark:text-zinc-300">
                Drop your Markdown, HTML, and media files or browse
              </p>
            </div>
          )}

          {(state === 'ready' || state === 'error') && (
            <div>
              <div className="max-h-64 overflow-y-auto border border-stone-200 rounded-md divide-y divide-stone-100 dark:border-zinc-700 dark:divide-zinc-800">
                {selectedFiles.map((file, index) => (
                  <div
                    key={file.name + file.size}
                    className="flex items-center justify-between px-3 py-2 hover:bg-stone-50 dark:hover:bg-zinc-800"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isContentFile(file) ? (
                        <FileIcon className="size-4 text-stone-600 dark:text-zinc-300" />
                      ) : (
                        <ImageIcon className="size-4 text-stone-600 dark:text-zinc-300" />
                      )}
                      <span className="text-sm text-stone-600 truncate dark:text-zinc-300">
                        {file.name}
                      </span>
                    </div>
                    <button
                      onClick={() => removeFile(index)}
                      className="text-stone-400 hover:text-red-500 p-1 flex-shrink-0 ml-2 dark:text-zinc-500 dark:hover:text-red-400"
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-stone-500 dark:text-zinc-400">
                {selectedFiles.length} file
                {selectedFiles.length !== 1 && 's'} selected
                {skippedCount > 0 &&
                  `, ${skippedCount} skipped (AI agent files such as .claude)`}
              </p>
            </div>
          )}

          {(state === 'uploading' || state === 'processing') && (
            <div className="py-8 text-center">
              <svg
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
                {state === 'uploading'
                  ? 'Uploading files...'
                  : 'Processing files...'}
              </p>
            </div>
          )}

          {state === 'success' && (
            <div className="py-8 text-center">
              <CheckCircleIcon className="mx-auto h-10 w-10 text-green-500" />
              <p className="mt-3 text-sm font-medium text-stone-900 dark:text-zinc-100">
                Files uploaded successfully!
              </p>
              <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
                Your site is ready to go.
              </p>
            </div>
          )}

          {error && (
            <p className="mt-3 text-sm text-red-600 text-center dark:text-red-400">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end rounded-b-lg border-t border-stone-200 bg-stone-50 p-3 dark:border-zinc-700 dark:bg-zinc-950 md:px-10 gap-3">
          {state === 'selecting' && (
            <button
              onClick={handleClose}
              className="px-4 py-2 text-sm font-medium text-stone-600 hover:text-stone-900 dark:text-zinc-300 dark:hover:text-zinc-100"
            >
              Cancel
            </button>
          )}

          {(state === 'ready' || state === 'error') && (
            <>
              <button
                onClick={handleClose}
                className="px-4 py-2 text-sm font-medium text-stone-600 hover:text-stone-900 dark:text-zinc-300 dark:hover:text-zinc-100"
              >
                Cancel
              </button>
              <button
                onClick={handleStartImport}
                disabled={!!error}
                className="flex h-10 items-center justify-center rounded-md border border-black bg-black px-4 text-sm text-white transition-all hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
              >
                Start import
              </button>
            </>
          )}

          {(state === 'uploading' || state === 'processing') && (
            <button
              disabled
              className="px-4 py-2 text-sm font-medium text-stone-400 cursor-not-allowed dark:text-zinc-500"
            >
              {state === 'uploading' ? 'Uploading...' : 'Processing...'}
            </button>
          )}

          {state === 'success' && (
            <>
              <a
                href={siteUrl}
                target="_blank"
                rel="noreferrer"
                className="flex h-10 flex-1 items-center justify-center rounded-md border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 transition-all hover:bg-stone-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                View site
              </a>
              <button
                type="button"
                onClick={handleClose}
                className="flex h-10 flex-1 items-center justify-center rounded-md border border-black bg-black px-4 text-sm text-white transition-all hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200"
              >
                Go to site settings
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
