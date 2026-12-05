'use client';

import { DownloadIcon } from 'lucide-react';
import { useState } from 'react';
import { formatFileSize } from '@/lib/format-file-size';
import { PdfViewer } from './mdx/mdx-client-components';

/**
 * The meta line of a file page, under the page title:
 * `PDF · 14 pages · 2.3 MB` and a Download link to the file itself.
 */
export function FilePageHeader({
  title,
  kind,
  size,
  detail,
  downloadHref,
}: {
  title: string;
  kind: 'PDF' | 'CSV' | 'TSV';
  /** Bytes. */
  size: number;
  /** E.g. `14 pages`, once known. */
  detail?: string;
  downloadHref: string;
}) {
  const meta = [kind, detail, formatFileSize(size)].filter(Boolean).join(' · ');
  return (
    <div className="file-page-header">
      <span className="file-page-meta">{meta}</span>
      <a
        href={downloadHref}
        download
        className="file-page-download"
        aria-label={title ? `Download ${title}` : 'Download'}
      >
        <DownloadIcon width={16} aria-hidden="true" /> Download
      </a>
    </div>
  );
}

/** A PDF's page body: the meta line and the PDF itself, pages fitting the width. */
export function PdfFilePage({
  title,
  size,
  src,
}: {
  title: string;
  size: number;
  /** The file's URL, as `![[x.pdf]]` embeds use it. */
  src: string;
}) {
  const [numPages, setNumPages] = useState(0);
  return (
    <div className="file-page">
      <FilePageHeader
        title={title}
        kind="PDF"
        size={size}
        detail={
          numPages > 0
            ? `${numPages} ${numPages === 1 ? 'page' : 'pages'}`
            : undefined
        }
        downloadHref={src}
      />
      <PdfViewer src={src} showHeader={false} fill onNumPages={setNumPages} />
    </div>
  );
}
