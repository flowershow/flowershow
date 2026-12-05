import { cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real viewer loads pdf.js; this one reports a page count like it does.
vi.mock('./mdx/mdx-client-components', () => ({
  PdfViewer: ({
    src,
    onNumPages,
  }: {
    src: string;
    onNumPages?: (n: number) => void;
  }) => {
    useEffect(() => onNumPages?.(14), [onNumPages]);
    return <div data-testid="viewer" data-src={src} />;
  },
}));

import { FilePageHeader, PdfFilePage } from './file-page';

afterEach(cleanup);

describe('FilePageHeader', () => {
  it('shows kind, size and a download link', () => {
    render(
      <FilePageHeader
        title="Q3 report"
        kind="PDF"
        size={2.3 * 1024 * 1024}
        downloadHref="https://site.test/Q3%20report.pdf"
      />,
    );
    expect(screen.getByText('PDF · 2.3 MB')).toBeTruthy();
    const link = screen.getByRole('link', { name: /download/i });
    expect(link.getAttribute('href')).toBe('https://site.test/Q3%20report.pdf');
    expect(link.hasAttribute('download')).toBe(true);
  });

  it('puts the detail between kind and size', () => {
    render(
      <FilePageHeader
        title="t"
        kind="PDF"
        size={500}
        detail="3 pages"
        downloadHref="/t.pdf"
      />,
    );
    expect(screen.getByText('PDF · 3 pages · 500 B')).toBeTruthy();
  });
});

describe('PdfFilePage', () => {
  it('passes the file URL to the viewer and shows its page count', async () => {
    render(
      <PdfFilePage
        title="Q3 report"
        size={18_842}
        src="https://site.test/report.pdf"
      />,
    );
    expect(screen.getByTestId('viewer').getAttribute('data-src')).toBe(
      'https://site.test/report.pdf',
    );
    expect(await screen.findByText('PDF · 14 pages · 18.4 KB')).toBeTruthy();
  });
});
