# Wildcard cron across daylight saving changes

These are deterministic calendar and database cases, not estimates of production impact. Tested with Go 1.27.5, PostgreSQL 17.12 and the Multica server module on Linux amd64.

## Reproduce

Save this directory outside a disposable Multica worktree. Set EVIDENCE to the absolute path of the directory. Use a migrated disposable test database, set DATABASE_URL and follow the server test prerequisites. The replay requires Python 3, Git, patch and Go. It creates temporary files and uses Go overlays. The integration suite writes fixtures to the test database.

~~~sh
git fetch https://github.com/multica-ai/multica.git main refs/pull/13020/head refs/pull/13287/head
git fetch https://github.com/teavamc/multica.git fix/scheduler-offset-window
git switch --detach 78b27d78fe11afcb0cc9368ea0e542fb430a5e2a
cd server
python3 "$EVIDENCE/replay.py"
~~~

The script expects the failing controls and checks the number of successes. It uses the exact revisions below. If an upstream branch advances, fetch the pinned commit before running.

- Base is Multica 78b27d78fe11afcb0cc9368ea0e542fb430a5e2a.
- The wildcard fix is 02b270efcdd718fe9e095dc2c1511a18ba1b5424.
- The fixed-time evaluator comes from PR 13287 at 3f4be72bb0f44de3303da332b14ba4d2f8eb799d.
- The dispatch recheck is the production diff in PR 13020 at 73eaeacfcd54bd5f4d9ec2738ab4cfcc1d76f3cd applied to the base scheduler.

## What each check measures

The calendar oracle walks a UTC minute at a time over each local date, converts to local time and filters by local hour and minute. It compares the complete ordered UTC list with NextOccurrencesUTC. Each of eight zone/date pairs has 24 hour fields times six minute steps. One differing list counts as one mismatch regardless of how many timestamps differ. The set deliberately emphasizes clock changes. It covers daily wildcard minute steps, not all cron syntax.

The separate database check exercises scope discovery, the five-minute planner window and dispatch. Each of four transition slots and one UTC control runs three times per configuration. A planned slot goes through the handler twice with attempt numbers 1 and 2. The assertion counts persisted autopilot_run rows for that trigger. A planning miss fails before dispatch. This is an idempotency check, not a process crash or a test of downstream delivery.

The paired evaluator is an explicit source composition. Both changes touch the beginning of Next. Keep the fixed-time implementation from 13287 and route its wildcard branch through nextWildcard. The code in replay.py shows the exact combination. The dispatch recheck is varied separately. No changes to either upstream PR are required for replay.

## Results

Names in results use base for main, 287 for the fixed-time evaluator, fix for the wildcard fix alone and combined for both evaluators. The suffix jobs means the original dispatch code and recheck means the change from 13020. Logs preserve test outcomes and plan assertions, omitting generated fixture IDs.

The two evaluators without the wildcard fix each disagreed on 278 of 1,152 series. Lord Howe accounted for 263 and Chatham for 15. New York, Kathmandu and UTC contributed zero. Both configurations with the wildcard fix had zero mismatches.

For the checked-in regression tests alone, use the following command on the fix branch from server.

~~~sh
go test -race -count=25 internal/service/cron.go internal/service/cron_test.go
~~~

## Interpreting the plan results

In each baseline configuration (basejobs, baserecheck, 287jobs and 287recheck) all four transition cases returned no plan in each of three rounds. The UTC control passed all three times. In each fixed configuration all five cases passed three times, including the persisted run count after replay. These are deliberately selected counterexamples. The assertions in the calendar tests also cover both copies of a repeated minute, a spring gap with no catch-up, timezone prefix precedence and a leap-year boundary.

A notable case is Pacific/Chatham on 5 April 2026. Starting at 14:10 UTC, the old preview returns 13:15 UTC for the next match of `*/15 3 * * *`. Repeated enumeration reaches the 1,024 item cap. The expected next instant is 14:15 UTC, the second local 03:00. This is a backward cursor in the evaluator. The database test observes a missing plan. It does not establish duplicate execution.

The scheduler package passed 38 top-level tests and the service filter `Cron|NextOccurrence` passed 11 with the race detector on the standalone fix. The result files containing only top-level outcomes are schedlog.txt and svclog.txt.
