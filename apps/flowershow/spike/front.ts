// Spike (flwrprd-8ks): gives the test app a second hostname (the dashboard).
export default {
  fetch: (req: Request, env: { APP: Fetcher }) => env.APP.fetch(req),
};
