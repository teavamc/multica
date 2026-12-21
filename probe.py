"""Run in server/ on the fix branch against an isolated migrated test database."""
import json
import subprocess
import tempfile
from pathlib import Path

source = Path("internal/scheduler/rollup_batch_test.go").resolve()
code = source.read_text()
start = code.index("func TestRollupTaskUsageHourlyBoundsQueuedBacklog")
end = code.index("// TestRollupTaskUsageHourlyQueuesWindowOverflow")
fixture = code[start:end].replace('[]string{"1 hour", "8 days"}','[]string{"1 hour", "6 days 23 hours", "7 days 1 hour", "8 days", "mixed", "rollback"}')
fixture = fixture.replace('now() - $2::interval', """now() - CASE
    WHEN $2::text = 'mixed' THEN CASE WHEN model < 'batch-model-10' THEN interval '8 days' ELSE interval '1 hour' END
    WHEN $2::text = 'rollback' THEN interval '8 days'
    ELSE $2::text::interval END""")
fixture = fixture[:fixture.index("// One tick:")] + """
    if age == "rollback" {
        tx, err := pool.Begin(ctx)
        if err != nil {t.Fatal(err)}
        defer tx.Rollback(ctx)
        if _,err := tx.Exec(ctx, "SELECT rollup_task_usage_hourly()");err!=nil {t.Fatal(err)}
        if err:=tx.Rollback(ctx);err!=nil {t.Fatal(err)}
        before:=readRollupBatchState(t,pool,ws)
        if before.queuedHours!=20 || before.hoursPerRuntime[rt1]!=20 || before.tokens!=total {t.Fatal("rollback changed state")}
    }
    tickRollup(t,pool)
    first:=readRollupBatchState(t,pool,ws)
    drainRollupFixture(t,pool,ws)
    drainRollupFixture(t,pool,ws)
    last:=readRollupBatchState(t,pool,ws)
    var stale int64
    if err:=pool.QueryRow(ctx,"SELECT coalesce(sum(input_tokens),0)::bigint FROM task_usage_hourly WHERE workspace_id=$1 AND runtime_id=$2",ws,rt1).Scan(&stale);err!=nil{t.Fatal(err)}
    t.Logf("first_moved=%d pending=%d final_old=%d final_new=%d stale_tokens=%d total=%d",first.hoursPerRuntime[rt2],first.queuedHours,last.hoursPerRuntime[rt1],last.hoursPerRuntime[rt2],stale,last.tokens)
    if first.queuedHours!=14 || last.queuedHours!=0 || stale!=0 || last.hoursPerRuntime[rt2]!=20 || last.tokens!=total {t.Fail()}
}
"""
with tempfile.TemporaryDirectory() as tmp:
    test = Path(tmp)/source.name
    test.write_text(code[:start]+fixture+code[end:])
    overlay = Path(tmp)/'overlay.json'
    overlay.write_text(json.dumps({"Replace":{str(source):str(test)}}))
    raise SystemExit(subprocess.call(["go","test","-race","-v","-count=3","-overlay="+str(overlay),"-run","^TestRollupTaskUsageHourlyBoundsQueuedBacklog$","./internal/scheduler"]))
