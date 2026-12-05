'use client';

import Image, { type ImageProps } from 'next/image';
import { forwardRef } from 'react';
import { useSite } from '@/components/public/site-context';

/**
 * `next/image` that skips the optimizer on restricted sites: the optimizer
 * fetches server-side with no cookie, so the browser must load the image
 * directly from the gated raw route.
 */
const SiteImage = forwardRef<HTMLImageElement, ImageProps>(
  function SiteImage(props, ref) {
    const site = useSite();
    return (
      <Image
        {...props}
        ref={ref}
        unoptimized={props.unoptimized || !!site?.unoptimizedImages}
      />
    );
  },
);

export default SiteImage;
