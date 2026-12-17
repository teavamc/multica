# Multica regression notes

The three fixes were tested independently against [07ef625](https://github.com/multica-ai/multica/commit/07ef625a5793eca7d01ed69aac411224e82986c4). All inputs are synthetic. The samples below demonstrate behavior under controlled conditions. They cannot estimate how often users encounter these cases.

## Scheduler

[Patch b85d557](https://github.com/teavamc/multica/commit/b85d557a8ed8e3601d783b9d1bfa42b7fbcc7225) · [54 observations](scheduler.csv)

A failing handler runs through Manager.RunOnce with a fresh job name. After the tick, the test reads the execution by job name. On main the nine split-character cases (three widths × three runs) stayed RUNNING without a finish time or retry. The six cases with an embedded NUL or malformed input did too. PostgreSQL rejected the writes with SQLSTATE 22021. On the patch all 27 attempts recorded FAILED with both timestamps and the expected message. The full scheduler package passed three runs of 33 top-level tests.

## Account cleanup

[Patch 235204c](https://github.com/teavamc/multica/commit/235204c5ecceecc407fd4af990fb4676b56d5ce2) · [54 observations](handler.csv)

The test inserts a disposable cleanup row, claims it by ID and calls retryAccountDeletion with a synthetic report showing seven objects deleted. No user account or storage objects are deleted. The interval is next_attempt_at minus updated_at in PostgreSQL, not a stopwatch. All nine split-character cases retained the 900-second lease on main, as did the six NUL and malformed-input cases. After the fix all 27 rows recorded seven objects, the expected step error and a 120-second interval. The error length includes the 12-byte workspaces prefix and separator.

All 25 TestAccountDeletion tests passed three times. The handler package passed 3,668 top-level tests. Of the 55 skipped, 54 passed when rerun with Redis. The opt-in live skills.sh GitHub test was left off.

## Reproducing the Go results

Go 1.27.5, PostgreSQL 17.12, UTF-8, isolated database migrated through 847. For each patch, run the following from server/ with DATABASE_URL set to a disposable local test database. To repeat on main, copy just the new test file from that patch onto 07ef625. The new tests intentionally fail on main. Each verbose result line corresponds to one CSV row.

```sh
go run ./cmd/migrate up
# Scheduler checkout
go test -v -count=3 -run '^TestSchedulerFailureText$' ./internal/scheduler
# Account cleanup checkout
go test -v -count=3 -run '^TestAccountDeletionRetryText$' ./internal/handler
```

Each cell below has three runs per revision. The byte budget N is 4,000 for scheduler and 2,000 for cleanup. Input lengths refer to the message before adding the cleanup step prefix.

| Input | Construction | Main writes | Fixed writes |
|---|---|---:|---:|
| short | failed | 3/3 | 3/3 |
| ascii | N + 1 ASCII bytes | 3/3 | 3/3 |
| exact | N − 4 ASCII bytes + 😀 | 3/3 | 3/3 |
| aligned | exact + ! | 3/3 | 3/3 |
| two | N − 1 ASCII bytes + é | 0/3 | 3/3 |
| three | N − 1 ASCII bytes + 中 | 0/3 | 3/3 |
| four | N − 1 ASCII bytes + 😀 | 0/3 | 3/3 |
| nul | bad + NUL + data | 0/3 | 3/3 |
| invalid | bad + byte 0xff + data | 0/3 | 3/3 |

## Gantt

[Patch 3cf2b38](https://github.com/teavamc/multica/commit/3cf2b38ede3e125030fcc6656438a153bd966a15) · [576 paired samples](gantt.csv) · [Browser coordinates](browser.csv) · [Component harness](calendar-matrix.test.tsx.txt)

The component harness mounts both versions for each half-hour on January 15 and July 15, 2026 UTC. It checks the header and grid against a bar starting March 2. Both markers agreed in every sample. A negative error means the marker is behind local today. These are fresh mounts. The midnight test below keeps the page open.

| Time zone | Main mismatches / 96 | Fixed / 96 |
|---|---:|---:|
| Asia/Shanghai | 32 | 0 |
| Asia/Tokyo | 36 | 0 |
| America/Los_Angeles | 30 | 0 |
| Europe/Berlin | 6 | 0 |
| Asia/Kolkata | 22 | 0 |
| UTC | 0 | 0 |
| **Total / 576** | **126** | **0** |

To repeat in a scratch checkout of 3cf2b38, install workspace dependencies, then run the following from packages/views. Save the linked harness locally and set HARNESS to its absolute path.

```sh
git show 07ef625a5793eca7d01ed69aac411224e82986c4:packages/views/issues/components/gantt-view.tsx > issues/components/gantt-base.tsx
cp "$HARNESS" issues/components/calendar-matrix.test.tsx
for zone in Asia/Shanghai Asia/Tokyo America/Los_Angeles Europe/Berlin Asia/Kolkata UTC
do
  TZ="$zone" pnpm exec vitest run issues/components/calendar-matrix.test.tsx issues/components/gantt-view.test.tsx --reporter=verbose
done
```

ESLint on both changed files and the views typecheck passed. The final component tests also ran in Los Angeles and Shanghai with simulated sleep and local midnights across March 8 and November 1, 2026 (23 and 25 hours in Los Angeles).

## Browser captures

Running local Multica web app and Go API, Chromium 156, 1440 × 820 CSS pixels, light theme, English, Asia/Shanghai. Playwright controlled the browser clock. All captures use a test workspace. The Next.js dev indicator was hidden.

1. Open a project's Issues tab, choose Display → Gantt → Day. Give Review launch notes a March 15–16 range, Publish changelog March 16–18, and Collect feedback March 19–23.
2. Check the initial position. The sticky column ends at x=656. On main the marker is hidden at x=576. After the fix it opens at x=884.
3. Set the Gantt scroller's scrollLeft to 684 in both builds for a matching view. Pause on March 15 at 23:59:59 local time and advance the clock by two seconds without reloading. Compare the blue line with the start of Publish changelog. The day scale is 36 px per column.

| Local time | Main 07ef625 | Fix 3cf2b38 |
|---|---|---|
| Initial position | ![Main on open](beforeinitial.png) | ![Fixed on open](afterinitial.png) |
| March 15, 23:59:59 | ![Main before midnight](before235959.png) | ![Fixed before midnight](after235959.png) |
| March 16, 00:00:01 | ![Main after midnight](before000001.png) | ![Fixed after midnight](after000001.png) |

The two lines stayed at x=872 on main. The fixed header and grid moved from x=872 to x=908 together. All three bars stayed at x=872, 908 and 1016 respectively.
