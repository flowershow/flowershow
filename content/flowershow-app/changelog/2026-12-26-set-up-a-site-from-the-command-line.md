---
title: Connect a custom domain from the command line
date: 2026-12-26
description: Set a custom domain with fl or the API, get the exact DNS records to add, and check when it works.
authors:
  - rufuspollock
showToc: false
---

You, or an AI agent working for you, can now connect a domain to a Premium site without opening the dashboard:

```bash
fl domain set docs.example.com --name my-site
```

- `fl domain set` saves the domain and prints the exact DNS records to add.
- `fl domain status` checks it on the spot and tells you what is still missing.
- `fl domain remove` takes it off again.
- Add `--json` for scripts and agents, or call the API directly.

You need `fl` 2.13.0 or later. More: [[custom-domain|Custom domain]].

**Fixes**

- Switching between `www.example.com` and `example.com` no longer takes the site down.
- A domain that another site already uses now gets a clear message, and its `www` version counts as in use too.
- Domains typed with capital letters now work.
- `fl` waits until your files are really published. If a file fails, can't be deleted or isn't confirmed in time, it says which and exits with an error, instead of reporting success.
