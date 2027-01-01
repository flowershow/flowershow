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

/**
 * A ref for an upgrade prompt: records it once, when it is first on screen.
 * Most sit far down the settings page, so rendering it is not showing it.
 */
export function usePromptShown(prompt: Prompt) {
  const latest = useRef(prompt);
  latest.current = prompt;
  const seen = useRef(false);

  return useCallback((element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (seen.current || !entries.some((e) => e.isIntersecting)) return;
        seen.current = true;
        observer.disconnect();
        const shown = properties(latest.current);
        posthogReady.then(() => posthog.capture('upgrade_prompt_shown', shown));
      },
      { threshold: 0.25 },
    );
    observer.observe(element);
    return () => observer.disconnect();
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
      posthog.capture('upgrade_prompt_clicked', properties(prompt));
    },
    children,
  };
  // A section of a settings page: the browser does the jump.
  return href.includes('#') ? <a {...props} /> : <Link {...props} />;
}
