import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();
const useQueryMock = vi.fn();

vi.mock('next/dynamic', () => ({
  default: () => {
    return function MockForceGraph2D(props: {
      width?: number;
      height?: number;
    }) {
      return (
        <div
          data-testid="force-graph"
          data-width={String(props.width)}
          data-height={String(props.height)}
        />
      );
    };
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('@/trpc/react', () => ({
  api: {
    site: {
      getGraphData: {
        useQuery: (...args: unknown[]) => useQueryMock(...args),
      },
    },
  },
}));

import GraphMiniPanel, { GraphInline, GraphSidePanel } from './graph-view';

const SAMPLE_GRAPH = {
  nodes: [
    { id: 'blob-1', appPath: '/note-a', title: 'Note A' },
    { id: 'blob-2', appPath: '/note-b', title: 'Note B' },
  ],
  links: [{ source: 'blob-1', target: 'blob-2' }],
};

describe('GraphInline and GraphMiniPanel', () => {
  beforeEach(() => {
    pushMock.mockReset();
    useQueryMock.mockReset();
    useQueryMock.mockReturnValue({
      data: SAMPLE_GRAPH,
      isLoading: false,
      error: null,
    });
    HTMLDialogElement.prototype.showModal ??= function showModal() {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function close() {
      this.open = false;
    };
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('starts collapsed and mounts the mini graph once expanded', () => {
    const { container } = render(
      <GraphInline siteId="site-1" currentBlobId="blob-1" />,
    );

    const details = container.querySelector(
      'details.graph-inline',
    ) as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe(
      'Knowledge graph',
    );
    expect(container.querySelector('.graph-mini-panel')).toBeNull();
    expect(useQueryMock).not.toHaveBeenCalled();

    details.open = true;
    fireEvent(details, new Event('toggle'));

    expect(container.querySelector('.graph-mini-panel')).not.toBeNull();
    expect(screen.getByTestId('force-graph')).toBeInTheDocument();
    expect(useQueryMock).toHaveBeenCalledWith({
      siteId: 'site-1',
      blobId: 'blob-1',
    });
  });

  it('fits mini panel width to its container and clamps modal dimensions on narrow viewports', () => {
    let resizeCallback: ResizeObserverCallback | undefined;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      disconnect() {}
    }

    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);

    const { container } = render(
      <GraphMiniPanel siteId="site-1" currentBlobId="blob-1" />,
    );

    const panel = container.querySelector('.graph-mini-panel') as HTMLElement;
    Object.defineProperty(panel, 'clientWidth', {
      configurable: true,
      value: 326,
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
      fireEvent(window, new Event('resize'));
    });

    const miniGraph = screen.getByTestId('force-graph');
    expect(miniGraph.getAttribute('data-width')).toBe('326');
    expect(miniGraph.getAttribute('data-height')).toBe('180');

    fireEvent.click(screen.getByRole('button', { name: 'Expand local graph' }));

    const graphs = screen.getAllByTestId('force-graph');
    expect(graphs).toHaveLength(2);
    expect(graphs[1]?.getAttribute('data-width')).toBe('351');
    expect(graphs[1]?.getAttribute('data-height')).toBe('669');
  });

  it.each([
    { wide: false, graphs: 0 },
    { wide: true, graphs: 1 },
  ])(
    'loads the right column graph only when that column shows (wide: $wide)',
    ({ wide, graphs }) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: wide,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));

      render(<GraphSidePanel siteId="site-1" currentBlobId="blob-1" />);

      expect(screen.queryAllByTestId('force-graph')).toHaveLength(graphs);
      expect(useQueryMock.mock.calls.length > 0).toBe(wide);
    },
  );

  it('shows the loading skeleton while expanded graph data loads', () => {
    useQueryMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    });

    const { container } = render(
      <GraphInline siteId="site-1" currentBlobId="blob-1" />,
    );

    const details = container.querySelector(
      'details.graph-inline',
    ) as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));

    expect(
      container.querySelector('.graph-mini-panel.graph-mini-panel--loading'),
    ).not.toBeNull();
  });
});
