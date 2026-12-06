import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SiteProvider } from './site-context';
import SiteImage from './site-image';

afterEach(cleanup);

const ctx = (unoptimizedImages: boolean) => ({
  user: 'u',
  project: 'p',
  prefix: '',
  unoptimizedImages,
});

const image = () => (
  <SiteImage src="/assets/a.png" alt="" width={10} height={10} />
);

describe('SiteImage', () => {
  it('skips the optimizer when the site is restricted', () => {
    const { container } = render(
      <SiteProvider value={ctx(true)}>{image()}</SiteProvider>,
    );
    expect(container.querySelector('img')?.getAttribute('src')).not.toContain(
      '/_next/image',
    );
  });

  it('uses the optimizer on unrestricted sites', () => {
    const { container } = render(
      <SiteProvider value={ctx(false)}>{image()}</SiteProvider>,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toContain(
      '/_next/image',
    );
  });

  it('stays optimized with no provider', () => {
    const { container } = render(image());
    expect(container.querySelector('img')?.getAttribute('src')).toContain(
      '/_next/image',
    );
  });
});
