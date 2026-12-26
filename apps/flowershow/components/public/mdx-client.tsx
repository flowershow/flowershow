'use client';

import dynamic from 'next/dynamic';
import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type MDXClientRenderer from './mdx-client-renderer';

type Renderer = typeof MDXClientRenderer;
type Props = ComponentProps<Renderer> & {
  /** Shown until the renderer has loaded (lib/mdx-static.tsx). */
  fallback?: ReactNode;
};

/** Dispatched on `document` when the real content has replaced the fallback. */
export const CONTENT_SWAP_EVENT = 'flowershow:content-swap';

// prevent server-side pre-rendering of the MDX renderer
// as an extra safety measure against ACE
const MdxClient = dynamic(() => import('./mdx-client-renderer'), {
  ssr: false,
});

export default function MdxClientWithFallback({ fallback, ...props }: Props) {
  return fallback ? (
    <SwapIn fallback={fallback} {...props} />
  ) : (
    <MdxClient {...props} />
  );
}

/**
 * `next/dynamic` can't show a page's own content while it loads. Here the
 * renderer is imported in an effect, so it never runs on the server either.
 */
function SwapIn({ fallback, ...props }: Props) {
  const [Loaded, setLoaded] = useState<Renderer | null>(null);
  const swapped = useRef(false);

  useEffect(() => {
    let left = false;
    import('./mdx-client-renderer').then(
      (module) => {
        if (!left) setLoaded(() => module.default);
      },
      // The static version stays.
      (error) => console.error('Could not load the MDX renderer', error),
    );
    return () => {
      left = true;
    };
  }, []);

  useLayoutEffect(() => {
    if (!Loaded || swapped.current) return;
    swapped.current = true;
    document.dispatchEvent(new Event(CONTENT_SWAP_EVENT));
  }, [Loaded]);

  // Its own boundary: if the browser corrected the HTML after all, React
  // redraws only this part.
  return Loaded ? <Loaded {...props} /> : <Suspense>{fallback}</Suspense>;
}
