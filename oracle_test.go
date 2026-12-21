package service

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestMinuteOracle(t *testing.T) {
	cases, bad := 0, 0
	for _, row := range []struct{ zone, date string }{
		{"Australia/Lord_Howe", "2026-04-05"}, {"Australia/Lord_Howe", "2026-10-04"},
		{"Pacific/Chatham", "2026-04-05"}, {"Pacific/Chatham", "2026-09-27"},
		{"America/New_York", "2026-03-08"}, {"America/New_York", "2026-11-01"},
		{"Asia/Kathmandu", "2026-04-05"}, {"UTC", "2026-04-05"},
	} {
		loc, err := time.LoadLocation(row.zone)
		if err != nil {
			t.Fatal(err)
		}
		start, err := time.ParseInLocation("2006-01-02", row.date, loc)
		if err != nil {
			t.Fatal(err)
		}
		end := start.AddDate(0, 0, 1)
		misses := 0
		for h := 0; h < 24; h++ {
			for _, step := range []int{1, 5, 10, 15, 20, 30} {
				expr := fmt.Sprintf("*/%d %d * * *", step, h)
				var want []time.Time
				for u := start.UTC(); u.Before(end); u = u.Add(time.Minute) {
					local := u.In(loc)
					if local.Hour() == h && local.Minute()%step == 0 {
						want = append(want, u)
					}
				}
				got, err := NextOccurrencesUTC(expr, row.zone, start.Add(-time.Nanosecond), end.Add(-time.Nanosecond))
				if err != nil {
					t.Fatal(err)
				}
				cases++
				if !slices.Equal(got, want) {
					misses++
				}
			}
		}
		t.Logf("%s %s mismatched series %d/144", row.zone, row.date, misses)
		bad += misses
	}
	t.Logf("mismatched series %d/%d", bad, cases)
	if bad > 0 {
		t.Fail()
	}
}
