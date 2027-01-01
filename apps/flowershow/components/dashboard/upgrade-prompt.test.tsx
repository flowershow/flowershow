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
  vi.useFakeTimers();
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
  vi.useRealTimers();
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
  it('is shown once, when it stays on screen, and waits for PostHog', async () => {
    const wait = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await act(async () => render(link));
    await scroll(false);
    await wait(2000);
    await scroll(true);
    await wait(2000);
    expect(capture).not.toHaveBeenCalled();

    await act(async () => markPosthogReady());
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      'upgrade_prompt_shown',
      properties,
    );
    await scroll(true);
    await wait(2000);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('is not shown when the page only scrolls past it', async () => {
    render(link);
    await scroll(true);
    await act(() => vi.advanceTimersByTimeAsync(500));
    await scroll(false);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(capture).not.toHaveBeenCalled();
  });

  it('records a click, and that it was shown, however quick', async () => {
    render(link);
    await act(async () => {
      fireEvent.click(screen.getByRole('link'));
    });
    expect(capture.mock.calls).toEqual([
      ['upgrade_prompt_shown', properties],
      ['upgrade_prompt_clicked', properties],
    ]);
  });
});
