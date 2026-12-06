'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';

// Self-hosted worker (pdfjs-dist is pinned to the version react-pdf uses).
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

// Default height/width ratio (A4) until the first page's real ratio is known.
const DEFAULT_ASPECT_RATIO = 1.414;

type LoadedPdf = Parameters<
  NonNullable<React.ComponentProps<typeof Document>['onLoadSuccess']>
>[0];

function LazyPage({
  pageNumber,
  width,
  aspectRatio,
}: {
  pageNumber: number;
  width: number;
  aspectRatio: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: '800px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [seen]);

  return (
    <div
      ref={ref}
      className="pdf-page"
      style={{ minHeight: width > 0 ? width * aspectRatio : undefined }}
    >
      {seen && width > 0 && (
        <Page
          pageNumber={pageNumber}
          width={width}
          renderAnnotationLayer={false}
          renderTextLayer
        />
      )}
    </div>
  );
}

export function PdfViewer({
  src,
  showHeader = true,
  fill = false,
  onNumPages,
}: {
  src: string;
  showHeader?: boolean;
  /** Let pages flow with the page scroll instead of a fixed-height box. */
  fill?: boolean;
  onNumPages?: (n: number) => void;
}) {
  const [numPages, setNumPages] = useState<number>(0);
  const [aspectRatio, setAspectRatio] = useState(DEFAULT_ASPECT_RATIO);
  const [width, setWidth] = useState(0);
  const [scrollArea, setScrollArea] = useState<HTMLDivElement | null>(null);

  // Memoised so react-pdf does not reload the document on every render.
  const options = useMemo(() => ({ isEvalSupported: false }), []);

  useEffect(() => {
    if (!scrollArea) return;
    const observer = new ResizeObserver(([entry]) => {
      // contentRect excludes the scroll area's padding and scrollbar.
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(scrollArea);
    return () => observer.disconnect();
  }, [scrollArea]);

  const onLoadSuccess = useCallback(
    async (pdf: LoadedPdf) => {
      setNumPages(pdf.numPages);
      onNumPages?.(pdf.numPages);
      try {
        const viewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
        if (viewport.width > 0) {
          setAspectRatio(viewport.height / viewport.width);
        }
      } catch {
        // keep the default ratio
      }
    },
    [onNumPages],
  );

  return (
    <div className="pdf-viewer">
      {showHeader && (
        <div className="pdf-header">
          <div className="pdf-page-count">
            {numPages > 0 ? `${numPages} pages` : 'Loading…'}
          </div>
          <div className="pdf-filename">
            {src.split('/').pop()?.split('#')[0]}
          </div>
        </div>
      )}

      <div
        className={
          fill ? 'pdf-scroll-area pdf-scroll-area-fill' : 'pdf-scroll-area'
        }
        ref={setScrollArea}
      >
        <Document
          file={src}
          options={options}
          onLoadSuccess={onLoadSuccess}
          loading={<div className="pdf-loading">Loading PDF…</div>}
          error={
            <div className="pdf-error">
              Failed to load PDF. (Is the path correct / public?)
            </div>
          }
        >
          {Array.from({ length: numPages }, (_, i) => (
            <LazyPage
              key={i}
              pageNumber={i + 1}
              width={width}
              aspectRatio={aspectRatio}
            />
          ))}
        </Document>
      </div>
    </div>
  );
}
