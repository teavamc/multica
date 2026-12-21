package service

import (
	"context"
	"testing"
	"time"
)

func TestChatWakeupBlockedFailure(t *testing.T) {
	for _, action := range []string{"commit", "rollback", "double edit", "restore original time", "two failures"} {
		t.Run(action, func(t *testing.T) {
			f := newChatWakeupFixture(t)
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			w := f.create(t, ChatWakeupInput{AfterSeconds: 600})
			target := f.clock.Truncate(time.Second).Add(time.Hour)
			if action == "double edit" || action == "restore original time" {
				first := target.Add(time.Hour)
				if _, err := f.svc.Reschedule(ctx, w.ChatSessionID, w.ID, ChatWakeupTiming{At: &first}); err != nil {
					t.Fatal(err)
				}
				if action == "restore original time" {
					target = w.FireAt.Time
				}
				if _, err := f.svc.Reschedule(ctx, w.ChatSessionID, w.ID, ChatWakeupTiming{At: &target}); err != nil {
					t.Fatal(err)
				}
			}
			before := len(f.events)
			tx, err := f.fx.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(context.Background())
			if action == "commit" || action == "rollback" {
				_, err = tx.Exec(ctx, "UPDATE chat_wakeup SET next_eval_at=$1,fire_at=$1,expires_at=$1,updated_at=now() WHERE id=$2", target, w.ID)
			} else {
				_, err = tx.Exec(ctx, "SELECT 1 FROM chat_wakeup WHERE id=$1 FOR UPDATE", w.ID)
			}
			if err != nil {
				t.Fatal(err)
			}
			n := 1
			if action == "two failures" {
				n = 2
			}
			done := make(chan error, n)
			for i := 0; i < n; i++ {
				go func() { done <- f.svc.fail(ctx, w, "dispatch_failed", errChatWakeupNoAgent) }()
			}
			for action != "double edit" && action != "restore original time" {
				var waiters int
				err = tx.QueryRow(ctx, "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FailChatWakeup%'").Scan(&waiters)
				if err != nil {
					t.Fatal(err)
				}
				if waiters >= n {
					break
				}
				if _, err = tx.Exec(ctx, "SELECT pg_stat_clear_snapshot()"); err != nil {
					t.Fatal(err)
				}
				time.Sleep(time.Millisecond)
			}
			if action == "rollback" {
				err = tx.Rollback(ctx)
			} else {
				err = tx.Commit(ctx)
			}
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < n; i++ {
				if err := <-done; err != nil {
					t.Fatal(err)
				}
			}
			got, err := f.q.GetChatWakeup(ctx, w.ID)
			if err != nil {
				t.Fatal(err)
			}
			if action == "rollback" || action == "two failures" {
				if got.Status != "failed" || !got.LastError.Valid || len(f.events) != before+1 {
					t.Fatalf("current failure: %s, %d events", got.Status, len(f.events)-before)
				}
			} else if got.Status != "active" || got.LastError.Valid || !got.NextEvalAt.Time.Equal(target) || len(f.events) != before {
				t.Fatalf("edit lost: %s, %d events", got.Status, len(f.events)-before)
			}
		})
	}
}
