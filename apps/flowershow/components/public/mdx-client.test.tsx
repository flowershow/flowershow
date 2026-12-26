import { act, cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { CONTENT_SWAP_EVENT } from './content-swap-event';
import MdxClient from './mdx-client';

vi.mock('./mdx-client-renderer', () => ({
  default: () => <p>real content</p>,
}));

const props = { mdxSource: {}, blob: {}, site: {} } as any;
afterEach(cleanup);

it('has the static version on the server, then swaps once', async () => {
  const element = <MdxClient {...props} fallback={<p>static content</p>} />;
  expect(renderToString(element)).toContain('static content');
  expect(renderToString(element)).not.toContain('real content');

  const onSwap = vi.fn();
  document.addEventListener(CONTENT_SWAP_EVENT, onSwap);
  const { rerender } = render(element);
  expect(await screen.findByText('real content')).toBeInTheDocument();
  expect(screen.queryByText('static content')).toBeNull();
  await act(async () => rerender(element));
  expect(onSwap).toHaveBeenCalledTimes(1);
  document.removeEventListener(CONTENT_SWAP_EVENT, onSwap);
});

it('is unchanged without a static version: nothing on the server, no event', async () => {
  const element = <MdxClient {...props} />;
  expect(renderToString(element)).not.toContain('content</p>');

  const onSwap = vi.fn();
  document.addEventListener(CONTENT_SWAP_EVENT, onSwap);
  render(element);
  expect(await screen.findByText('real content')).toBeInTheDocument();
  expect(onSwap).not.toHaveBeenCalled();
  document.removeEventListener(CONTENT_SWAP_EVENT, onSwap);
});
