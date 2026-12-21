# Which day owns a UTC hour?

Compared 41556154 with 076097e1 on PostgreSQL 17.12. Run in server/ on the latter commit with the base commit available locally. Export DATABASE_URL pointing at a disposable test database and EVIDENCE pointing at this directory. Use UTC for the database session.

```sh
go run ./cmd/migrate up
go test -race -count=1 -v -run 'Dashboard|RuntimeUsage|UsageAcrossFractionalMidnight|TestRollupTaskUsage' ./internal/handler
go test -race -count=5 -run '^TestUsageAcrossFractionalMidnight$' ./internal/handler
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f "$EVIDENCE/seed.sql"
python3 "$EVIDENCE/verify.py"
```

The handler regression uses Kathmandu. One minute before midnight is outside the window. At local minutes 0, 45, 1439 and 1440 the fixture records 1, 2, 4 and 8 input tokens respectively. With the base generated queries substituted via go test -overlay, the first token disappears and the last eight move to day one. The dashboard and runtime each report one date with 14 tokens. Agent and squad totals are both 14. Expected daily counts are 7 and 8, with 15 in each breakdown. The test also checks cost ticks, unpriced input and task counts.

## Reading results.txt

The seed writes 44,640 tasks over 31 complete UTC days, each with 100 input tokens, alternating priced and unpriced. It runs the production hourly rollup. The window begins at the first following local midnight. The script extracts the actual SQL from both revisions. Each ws (dashboard) or rt (runtime) line gives mismatching dates, expected input, measured input and dates compared. The oracle groups source timestamps directly and compares input, cost ticks and unpriced input per date. Dates and totals vary with DST.

Uniform traffic can mask misattribution between adjacent days. The cutoff probe inserts a distinct model per minute from -60 through +59 and rolls back after each measurement. The three values are returned models, input tokens and models leaking in from before midnight. Expect 60|6000|0. The uneven Go fixture separately checks the next midnight.

Execution times are PostgreSQL EXPLAIN ANALYZE with timing off, dropping two warmups and reporting all seven remaining samples in milliseconds. They exclude network and handler time. Fractional offsets require reading source rows for each split hour. This assumes those rows are retained, and their freshness can differ from the hourly snapshot. The synthetic single-workspace timings do not predict production latency.

## Repeating the red test

Run this before seeding in the proposed server/ tree. The generated query files in the original red run were byte-identical to those from 41556154. The schema can keep the new functions since the old queries do not reference them.

```sh
tmp=$(mktemp -d)
python3 - "$tmp" <<'PY'
import json, pathlib, subprocess, sys
folder = pathlib.Path(sys.argv[1])
replace = {}
for name in ("runtime_usage", "task_usage"):
    path = pathlib.Path("pkg/db/generated") / (name + ".sql.go")
    old = folder / path.name
    old.write_bytes(subprocess.check_output(["git", "show", "41556154:server/" + str(path)]))
    replace[str(path.resolve())] = str(old)
(folder / "overlay.json").write_text(json.dumps({"Replace": replace}))
PY
go test -overlay "$tmp/overlay.json" -count=1 -run '^TestUsageAcrossFractionalMidnight$' ./internal/handler
```

The benchmark used a separate database with the same usage functions. Run migration tests separately from the benchmark. An overlapping rollup transaction blocked the concurrent index build in migration 832 on the first attempt.
The isolated rerun of `go test -p 1 -count=1 -v ./internal/migrations ./cmd/migrate` passed both packages, with three pg_bigm skips. See migrations.txt for top-level results.
