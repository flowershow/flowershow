'use client';

import { UploadIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const MAX_FILES = 5;
const PAGE_FILE = /(\.(md|mdx|markdown)|\.(docx|pdf))$/i;

interface PublishBoxProps {
  text: string;
  onTextChange: (text: string) => void;
  onPublishText: () => void;
  onPublishFiles: (files: File[]) => void;
  /** Fill the empty box with an example page. */
  onExample: () => void;
}

/** Why these files can't be published, or null if they can. */
function filesProblem(files: File[]): string | null {
  if (files.length > MAX_FILES) {
    return `Maximum ${MAX_FILES} files allowed. Sign in to publish more.`;
  }
  if (!files.some((f) => PAGE_FILE.test(f.name))) {
    return 'At least one page file (.md, .mdx, .docx or .pdf) is required';
  }
  return null;
}

/** Paste text to publish it, or drop files anywhere on the box. */
export function PublishBox({
  text,
  onTextChange,
  onPublishText,
  onPublishFiles,
  onExample,
}: PublishBoxProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // The box is server-rendered, so text can be pasted before React hydrates.
  // React keeps that text in the box but fires no change event: pick it up.
  useEffect(() => {
    const entered = textRef.current?.value;
    if (!text && entered) onTextChange(entered);
  }, [text, onTextChange]);

  const publishFiles = (files: File[]) => {
    if (files.length === 0) return;
    const problem = filesProblem(files);
    setError(problem);
    if (!problem) onPublishFiles(files);
  };

  // Only files: text dragged into the box keeps the browser's own behaviour.
  const hasFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes('Files');

  return (
    <div
      data-testid="publish-box"
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setIsDragging(false);
        publishFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="overflow-hidden rounded-2xl border-2 border-[#C5DDB8] bg-white text-left shadow-sm transition-colors focus-within:border-[#7EB75B] dark:border-zinc-700 dark:bg-zinc-900">
        <label htmlFor="publish-text" className="sr-only">
          Text to publish
        </label>
        <textarea
          id="publish-text"
          ref={textRef}
          value={text}
          onChange={(e) => onTextChange(e.target.value)}
          placeholder={'# My page\n\nPaste or type your Markdown here…'}
          rows={11}
          className="block w-full resize-y border-0 bg-transparent px-5 py-4 font-mono text-base text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-0 dark:text-zinc-100 dark:placeholder-zinc-500 sm:text-sm"
        />
        <div className="flex items-center justify-between gap-4 border-t border-gray-100 px-5 py-3 dark:border-zinc-800">
          <button
            type="button"
            onClick={onExample}
            // Never replaces text; hidden but keeps its space.
            disabled={!!text}
            className="disabled:invisible text-sm text-gray-500 underline hover:text-gray-700 dark:text-zinc-400 dark:hover:text-zinc-200"
          >
            Try an example
          </button>
          <button
            type="button"
            onClick={onPublishText}
            disabled={!text.trim()}
            className="rounded-lg bg-[#043406] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#0a5a0d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#043406] disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
          >
            Publish
          </button>
        </div>
      </div>

      <input
        type="file"
        ref={fileInputRef}
        aria-label="Files to publish"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // Reset so the same files can be selected again
          e.target.value = '';
          publishFiles(files);
        }}
        multiple
        className="hidden"
      />
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className={`mt-3 flex w-full items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-5 py-4 text-left text-sm transition-colors ${
          isDragging
            ? 'border-[#7EB75B] bg-[#EBF5E7] dark:bg-zinc-800'
            : 'border-[#C5DDB8] hover:border-[#7EB75B] hover:bg-[#EBF5E7] dark:border-zinc-700 dark:hover:bg-zinc-800'
        }`}
      >
        <UploadIcon
          className="h-5 w-5 shrink-0 text-[#7EB75B]"
          aria-hidden="true"
        />
        <span className="text-gray-600 dark:text-zinc-300">
          <span className="font-medium text-gray-900 dark:text-zinc-100">
            Or drop files here
          </span>{' '}
          — Markdown, Word or PDF, with images. Up to {MAX_FILES} files.
        </span>
      </button>
      {error && (
        <p
          role="alert"
          className="mt-2 text-center text-sm text-red-600 dark:text-red-400"
        >
          {error}
        </p>
      )}
    </div>
  );
}
