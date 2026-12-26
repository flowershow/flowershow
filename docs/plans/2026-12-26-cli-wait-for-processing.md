# fl: don't report success before every file is processed

Bead: flowershow-uh6q. Code: `apps/cli`.

## Problem

After uploading, `fl` polls the site's status for 30 seconds. If files are still being processed it prints a warning and exits 0. The worker now retries a failed file after 5, 30 and 120 seconds, so a file that fails for good is marked about 2.5 minutes after upload. A script or agent sees success for a page that never appears. The same happens when the status can't be read at all, and errors already known at the timeout aren't shown.

## Change

- **Wait while there is progress.** Keep polling until no file is pending. Give up only when no file has finished for 4 minutes (the longest gap between retries is 2 minutes, all retries take about 2.5). Large sites keep going as long as files keep finishing; a normal publish still returns within seconds.
- **Say so after 30 seconds:** one line that files are still being processed, the site's address, that `fl` is waiting, and that stopping it doesn't stop the publish. From then on, poll every 2 seconds instead of twice a second.
- **Giving up is a failure:** list the files that failed and those still pending, and exit 1 with "not confirmed as published … if a page is still missing in a few minutes, publish again". Pending files are re-sent by the next publish. The summary no longer says "Publish complete!" then.
- A status that can't be read follows the same rule, except that a refusal (401, 403, 404, 410) ends the wait at once. A status without any files doesn't count as done. Read requests get a one-minute timeout.
- A file the server couldn't delete is listed as still on the site, and the publish fails (added after the code review).
- `--json`: `ok: false` and `error`, with `url`, `siteId` and the claim link as today. No new fields or flags.

## Not doing

- No `--wait` or `--timeout` option.
- No server change in this PR. The plan review found two older gaps that need one, each with its own bead: a page that failed for good can count as unchanged in the next publish (flowershow-5cr.4), and `fl` watches the site's newest publish, not its own (flowershow-5cr.5).

## Files

`internal/ui/ui.go` (`WaitForSync`), `internal/api/client.go`, `cmd/publish.go` and `cmd/sync.go` (pass its result on), tests, README, CHANGELOG, `docs/reference/cli.md`. #1641, #1643 and #1654 change only the README and CHANGELOG of these; #1649 changes nearby lines in `publish.go` and `sync.go`.

## Tests

Still pending past the limit: exit 1, names the file. Fails after the 30-second notice: exit 1 with its error. Slow but progressing past the limit: success. Status unreadable: exit 1. `--json`: `ok: false` with the URL and claim link. Times are variables so tests run in milliseconds.
