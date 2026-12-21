# Aged dirty hours after a runtime move

The original task carries 20 historical hours of raw usage, with 1,000 to 1,019 input tokens per hour, for 20,190 in total. The fixture first rolls those hours up, then changes the runtime through agent_task_queue. The real trigger queues keys for both runtimes. Only the queue timestamps are backdated. This models old pending work and does not simulate eight days of wall time.

On PostgreSQL 17.12, Go 1.27.5, Linux amd64, we used base 2427217c5fe02554171251125fadd7f0f2f32ed7 and patch 7fb48a4618fcf0df1bfb41773cfc31a4e6043568. The SQL tick changed. The scheduler binary uses the same production Go code in both runs.

## What to look for

At eight days old, the baseline tick recomputed 6 hours and left 0 queued. Even after the handler ran twice, the old runtime retained 14 hours and 14,091 input tokens. In the mixed fixture, the oldest ten hours have eight-day-old queue entries and the other ten have one-hour-old entries. Four hours remained queued after the baseline tick and ten were lost to automatic pruning. The old runtime retained 10,045 input tokens after processing the remaining queue. The workspace total was correct throughout. A total-only assertion would have passed.

With the patch, all six scenarios leave 14 hours pending after one tick. Both handler passes together leave all 20 hours on the new runtime and zero tokens on the old runtime. The second pass also checks replay. The rollback case executes the first tick in a transaction, rolls it back, checks the fixture state and then runs normally. These are controlled state checks, not an estimate of how often long pauses occur.

## Reproduction

Save probe.py outside the source checkout. Use a disposable database dedicated to these tests. The tests update the global rollup watermark. In a fresh worktree on the fix commit, from server with DATABASE_URL set, run the following. The down SQL temporarily restores the old function in the test database without changing the migration ledger. Reapply the up file before finishing.

~~~sh
go run ./cmd/migrate up
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/956_preserve_pending_usage_hours.down.sql
go test -race -v -count=5 -run '^TestRollupTaskUsageHourlyBoundsQueuedBacklog$' ./internal/scheduler
python3 "$EVIDENCE/probe.py"
# The preceding two commands are expected to fail on the old function.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/956_preserve_pending_usage_hours.up.sql
go test -race -v -count=10 -run '^TestRollupTaskUsageHourlyBoundsQueuedBacklog$' ./internal/scheduler
python3 "$EVIDENCE/probe.py"
go test -race -count=1 ./internal/scheduler
go test -p 1 -count=1 ./internal/migrations ./cmd/migrate
~~~

The probe uses an overlay to let the existing fixture continue past the first failed assertion, inspect final attribution, and cover queue ages on either side of the old cutoff. It leaves the checkout unchanged. The primary baseline measurements preceded migration 956. The down file restored the original function definition and reproduced the failure. Reapplying the up file restored the fixed definition.

## Files

- base.log, green.log and down.log contain the focused test runs before migration, after migration and after rollback.
- basetest.log and aftertest.log contain the six-case probe, three rounds per revision.
- suite.log and migration.log list top-level test results. Fixture identifiers and unrelated diagnostics are omitted.

## Operational scope

This removes automatic time-based deletion from the scheduled tick. A stalled or persistently overloaded worker can retain pending keys for longer than a week. The six-hour recompute cap, advisory lock, drain budget and explicit prune function stay unchanged. A manual prune can still discard pending work. Existing incorrect historical aggregates need separate reconciliation if the affected keys were already deleted.
