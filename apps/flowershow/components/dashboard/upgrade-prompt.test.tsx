import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { capture } }));

import { markPosthogReady } from '@/lib/posthog-ready';
import { UpgradeLink } from './upgrade-prompt';

let scroll: (isIntersecting: boolean) => Promise<void>;

beforeEach(() => {
  capture.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        scroll = (isIntersecting) =>
          act(async () => callback([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const link = (
  <UpgradeLink
    href="#billing"
    prompt={{
      source: 'locked_setting',
      plan: 'PREMIUM',
      siteCount: 2,
      setting: 'customDomain',
    }}
  >
    Get this with Premium
  </UpgradeLink>
);
const properties = {
  source: 'locked_setting',
  plan: 'PREMIUM',
  site_count: 2,
  setting: 'customDomain',
};

describe('UpgradeLink', () => {
  it('is shown once, when on screen, and waits for PostHog to start', async () => {
    render(link);
    await scroll(false);
    await scroll(true);
    expect(capture).not.toHaveBeenCalled();

    await act(async () => markPosthogReady());
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      'upgrade_prompt_shown',
      properties,
    );
    await scroll(true);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('records a click', () => {
    render(link);
    fireEvent.click(screen.getByRole('link'));
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      'upgrade_prompt_clicked',
      properties,
    );
  });
});
