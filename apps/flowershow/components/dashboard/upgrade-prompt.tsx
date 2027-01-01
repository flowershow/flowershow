'use client';

import Link from 'next/link';
import posthog from 'posthog-js';
import { type ReactNode, useCallback, useRef } from 'react';

import { posthogReady } from '@/lib/posthog-ready';
import type { PaidPlan, UpgradeSource } from '@/lib/upgrade-events';

type Prompt = {
  source: UpgradeSource;
  /** The plan it suggests. */
  plan: PaidPlan;
  siteCount?: number;
  /** The locked setting it is on. */
  setting?: string;
};

const properties = ({ source, plan, siteCount, setting }: Prompt) => ({
  source,
  plan,
  site_count: siteCount,
  ...(setting && { setting }),
});

// A jump to #billing scrolls past the other prompts; those weren't seen.
const SEEN_AFTER_MS = 1000;

/**
 * A ref for an upgrade prompt: records it once, when it has stayed on screen.
 * Most sit far down the settings page, so rendering it is not showing it.
 */
export function usePromptShown(prompt: Prompt) {
  const latest = useRef(prompt);
  latest.current = prompt;
  const seen = useRef(false);

  return useCallback((element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        clearTimeout(timer);
        if (seen.current || !entries.at(-1)?.isIntersecting) return;
        timer = setTimeout(() => {
          seen.current = true;
          observer.disconnect();
          posthogReady.then(() =>
            posthog.capture('upgrade_prompt_shown', properties(latest.current)),
          );
        }, SEEN_AFTER_MS);
      },
      { threshold: 0.25 },
    );
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);
}

/** A link from an upgrade prompt to where the plans are sold. */
export function UpgradeLink({
  href,
  prompt,
  className,
  children,
}: {
  href: string;
  prompt: Prompt;
  className?: string;
  children: ReactNode;
}) {
  const ref = usePromptShown(prompt);
  const props = {
    ref,
    href,
    className,
    onClick: () => {
      posthogReady.then(() =>
        posthog.capture('upgrade_prompt_clicked', properties(prompt)),
      );
    },
    children,
  };
  // A section of a settings page: the browser does the jump.
  return href.includes('#') ? <a {...props} /> : <Link {...props} />;
}
