let markReady = () => {};

/**
 * Settles once the browser's PostHog has started. It starts after a request
 * for the visitor's location, and drops anything captured before that.
 */
export const posthogReady = new Promise<void>((resolve) => {
  markReady = resolve;
});

export const markPosthogReady = () => markReady();
