package main

import (
	"github.com/multica-ai/multica/server/internal/scheduler"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"testing"
	"time"
)

func TestWildcardDispatchWindow(t *testing.T) {
	for _, tc := range []struct{ name, zone, expr, slot string }{
		{"advance", "Australia/Lord_Howe", "*/15 3 * * *", "2026-10-03T16:00Z"},
		{"rollback", "Australia/Lord_Howe", "*/15 2 * * *", "2026-04-04T15:30Z"},
		{"gap edge", "Pacific/Chatham", "*/15 3 * * *", "2026-09-26T14:00Z"},
		{"repeat", "Pacific/Chatham", "*/15 3 * * *", "2026-04-04T14:15Z"},
		{"ordinary", "UTC", "*/15 3 * * *", "2026-10-03T03:00Z"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			tr, _, svc := setupAutopilotScheduleJob(t, tc.expr)
			slot, err := time.Parse("2006-01-02T15:04Z", tc.slot)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = testPool.Exec(ctx, "UPDATE autopilot_trigger SET timezone=$1,created_at=$2,schedule_changed_at=$2 WHERE id=$3", tc.zone, slot.Add(-time.Hour), tr.ID); err != nil {
				t.Fatal(err)
			}
			job := scheduler.AutopilotScheduleDispatchJob(testPool, db.New(testPool), svc, 0)
			scopes, err := job.Scopes(ctx, slot)
			if err != nil {
				t.Fatal(err)
			}
			for _, s := range scopes {
				if s.ID != util.UUIDToString(tr.ID) {
					continue
				}
				plans, err := job.PlansForScope(ctx, s, slot, scheduler.LatestPlanInfo{})
				if err != nil || len(plans) != 1 || !plans[0].Equal(slot) {
					t.Fatalf("plans %v want %v err %v", plans, slot, err)
				}
				for i := 1; i <= 2; i++ {
					_, err = job.Handler(ctx, scheduler.HandlerInput{Scope: s, PlanTime: slot, Attempt: i})
					if err != nil {
						t.Fatal(err)
					}
				}
				var count int
				if err = testPool.QueryRow(ctx, "SELECT count(*) FROM autopilot_run WHERE trigger_id=$1", tr.ID).Scan(&count); err != nil || count != 1 {
					t.Fatalf("runs %d err %v", count, err)
				}
				return
			}
			t.Fatal("trigger absent")
		})
	}
}
