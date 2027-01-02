package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/dbreader"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func seedTaskMessageWindow(t *testing.T, taskID string) {
	t.Helper()
	rows := []testutil.Cols{
		{"id": "00000000-0000-0000-0000-000000000001", "seq": 1, "type": "text", "content": "m1"},
		{"id": "00000000-0000-0000-0000-000000000002", "seq": 2, "type": "tool_use", "tool": "Bash", "content": "m2a", "input": testutil.Raw(`'{"command":"echo hi"}'::jsonb`)},
		{"id": "00000000-0000-0000-0000-000000000003", "seq": 2, "type": "tool_result", "tool": "Bash", "output": "m2b"},
		{"id": "00000000-0000-0000-0000-000000000004", "seq": 3, "type": "text", "content": "m3"},
		{"id": "00000000-0000-0000-0000-000000000005", "seq": 4, "type": "text", "content": "m4"},
		{"id": "00000000-0000-0000-0000-000000000006", "seq": 5, "type": "text", "content": "m5"},
	}
	for _, row := range rows {
		row["task_id"] = taskID
		dbfx.Insert(t, "task_message", row)
	}
}

func taskMessagesWindowRequest(t *testing.T, taskID, query string) *http.Request {
	t.Helper()
	req := withURLParam(newRequest(http.MethodGet, "/api/tasks/"+taskID+"/messages"+query, nil), "taskId", taskID)
	return req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, db.Member{}))
}

func fetchTaskMessagesWindow(t *testing.T, taskID, query string) ([]protocol.TaskMessagePayload, *testutil.Response) {
	t.Helper()
	var messages []protocol.TaskMessagePayload
	resp := testutil.Call(t, testHandler.ListTaskMessagesByUser, taskMessagesWindowRequest(t, taskID, query)).Want(http.StatusOK)
	resp.JSON(&messages)
	return messages, resp
}

func messageSeqs(messages []protocol.TaskMessagePayload) []int {
	out := make([]int, len(messages))
	for i, m := range messages {
		out[i] = m.Seq
	}
	return out
}

func reflectIntsEqual(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestParseTaskMessagesQuery(t *testing.T) {
	for _, tc := range []struct {
		name    string
		query   string
		wantErr bool
		since   int
		window  bool
		limit   int
		newest  bool
	}{
		{name: "legacy full read"},
		{name: "legacy since", query: "?since=5", since: 5},
		{name: "legacy empty since is absent", query: "?since="},
		{name: "oldest window", query: "?limit=10&direction=asc", window: true, limit: 10},
		{name: "newest window", query: "?limit=10&direction=desc", window: true, limit: 10, newest: true},
		{name: "direction only defaults limit", query: "?direction=desc", window: true, limit: 50, newest: true},
		{name: "limit only defaults ascending", query: "?limit=7", window: true, limit: 7},
		{name: "clamps limit to max", query: "?limit=999", window: true, limit: maxTaskMessagesWindowLimit},
		{name: "rejects since with limit", query: "?since=1&limit=5", wantErr: true},
		{name: "rejects since with direction", query: "?since=1&direction=asc", wantErr: true},
		{name: "rejects invalid since", query: "?since=abc", wantErr: true},
		{name: "rejects whitespace since", query: "?since=%20", wantErr: true},
		{name: "rejects whitespace since with limit", query: "?since=%20&limit=5", wantErr: true},
		{name: "rejects zero limit", query: "?limit=0", wantErr: true},
		{name: "rejects negative limit", query: "?limit=-1", wantErr: true},
		{name: "rejects non-numeric limit", query: "?limit=abc", wantErr: true},
		{name: "rejects empty limit", query: "?limit=", wantErr: true},
		{name: "rejects unknown direction", query: "?direction=up", wantErr: true},
		{name: "rejects empty direction", query: "?direction=", wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := newRequest(http.MethodGet, "/api/tasks/task-1/messages"+tc.query, nil)
			got, err := parseTaskMessagesQuery(req)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("parseTaskMessagesQuery(%q) = %+v, want error", tc.query, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("parseTaskMessagesQuery(%q) error: %v", tc.query, err)
			}
			if tc.since > 0 && (got.since == nil || *got.since != tc.since) {
				t.Fatalf("since = %v, want %d", got.since, tc.since)
			}
			if tc.since == 0 && got.since != nil {
				t.Fatalf("unexpected since = %d", *got.since)
			}
			if tc.window {
				if got.window == nil {
					t.Fatalf("window = nil, want limit %d", tc.limit)
				}
				if got.window.limit != tc.limit || got.window.newestFirst != tc.newest {
					t.Fatalf("window = %+v, want limit %d newest=%v", *got.window, tc.limit, tc.newest)
				}
			} else if got.window != nil {
				t.Fatalf("unexpected window = %+v", *got.window)
			}
		})
	}
}

func TestTaskMessagesWindowDirectionsAndBoundaries(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	taskID := seedBatchTask(t, "task-message-window")
	seedTaskMessageWindow(t, taskID)

	// Ascending returns the oldest rows in chronological order and slices the
	// boundary row that was only fetched as the limit+1 probe.
	oldest, resp := fetchTaskMessagesWindow(t, taskID, "?limit=2&direction=asc")
	if got, want := messageSeqs(oldest), []int{1, 2}; !reflectIntsEqual(got, want) {
		t.Fatalf("asc window seqs = %v, want %v", got, want)
	}
	if len(oldest) != 2 || oldest[0].Content != "m1" || oldest[1].Content != "m2a" {
		t.Fatalf("asc window messages = %+v", oldest)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "true" {
		t.Fatalf("asc truncated header = %q, want true", got)
	}

	// Descending selects the newest rows but still returns them chronologically.
	newest, resp := fetchTaskMessagesWindow(t, taskID, "?limit=2&direction=desc")
	if got, want := messageSeqs(newest), []int{4, 5}; !reflectIntsEqual(got, want) {
		t.Fatalf("desc window seqs = %v, want %v", got, want)
	}
	if newest[0].Content != "m4" || newest[1].Content != "m5" {
		t.Fatalf("desc window messages = %+v", newest)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "true" {
		t.Fatalf("desc truncated header = %q, want true", got)
	}

	// The id tie-breaker orders equal seq rows deterministically on both ends:
	// ascending includes the lower-id seq 2 row first; descending includes the
	// higher-id seq 2 row at the start of the newest window.
	ascTie, _ := fetchTaskMessagesWindow(t, taskID, "?limit=3&direction=asc")
	if got, want := messageSeqs(ascTie), []int{1, 2, 2}; !reflectIntsEqual(got, want) {
		t.Fatalf("asc tie seqs = %v, want %v", got, want)
	}
	if ascTie[1].Content != "m2a" || ascTie[2].Output != "m2b" {
		t.Fatalf("asc tie rows = %+v", ascTie)
	}
	descTie, _ := fetchTaskMessagesWindow(t, taskID, "?limit=4&direction=desc")
	if got, want := messageSeqs(descTie), []int{2, 3, 4, 5}; !reflectIntsEqual(got, want) {
		t.Fatalf("desc tie seqs = %v, want %v", got, want)
	}
	if descTie[0].Output != "m2b" {
		t.Fatalf("desc tie first = %+v, want higher-id seq 2 row", descTie[0])
	}

	// A window that covers the whole run is complete and sends no header.
	for _, query := range []string{"?limit=6", "?limit=6&direction=desc", "?limit=50"} {
		all, resp := fetchTaskMessagesWindow(t, taskID, query)
		if got, want := messageSeqs(all), []int{1, 2, 2, 3, 4, 5}; !reflectIntsEqual(got, want) {
			t.Fatalf("%s seqs = %v, want %v", query, got, want)
		}
		if all[0].Content != "m1" || all[2].Output != "m2b" || all[5].Content != "m5" {
			t.Fatalf("%s rows out of chronological order: %+v", query, all)
		}
		if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "" {
			t.Fatalf("%s truncated header = %q, want absent", query, got)
		}
	}

	// Limits above the cap clamp instead of rejecting; the fixture is smaller
	// than the cap, so the read is complete.
	capped, resp := fetchTaskMessagesWindow(t, taskID, "?limit=999&direction=asc")
	if len(capped) != 6 {
		t.Fatalf("clamped limit rows = %d, want 6", len(capped))
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "" {
		t.Fatalf("clamped truncated header = %q, want absent", got)
	}
}

func TestTaskMessagesWindowDefaultLimit(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	seedRows := func(taskID string, count int) {
		t.Helper()
		if _, err := testPool.Exec(context.Background(), `
			INSERT INTO task_message (task_id, seq, type, content)
			SELECT $1, g, 'text', 'm' || g
			FROM generate_series(1, $2) g
		`, taskID, count); err != nil {
			t.Fatalf("seed %d task messages: %v", count, err)
		}
	}

	// Exactly the default limit is a complete window and sends no header.
	exactID := seedBatchTask(t, "task-message-window-exact-limit")
	seedRows(exactID, defaultTaskMessagesWindowLimit)
	for _, direction := range []string{"asc", "desc"} {
		rows, resp := fetchTaskMessagesWindow(t, exactID, "?direction="+direction)
		if len(rows) != defaultTaskMessagesWindowLimit || rows[0].Seq != 1 || rows[len(rows)-1].Seq != defaultTaskMessagesWindowLimit {
			t.Fatalf("exact %s window = %d rows, seqs %d..%d", direction, len(rows), rows[0].Seq, rows[len(rows)-1].Seq)
		}
		if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "" {
			t.Fatalf("exact %s truncated header = %q, want absent", direction, got)
		}
	}

	// One row over the default limit selects the starting-end 50 and announces
	// that the full transcript still needs a second request.
	taskID := seedBatchTask(t, "task-message-window-default-limit")
	seedRows(taskID, defaultTaskMessagesWindowLimit+1)

	asc, resp := fetchTaskMessagesWindow(t, taskID, "?direction=asc")
	if len(asc) != 50 || asc[0].Seq != 1 || asc[49].Seq != 50 {
		t.Fatalf("default asc window = %d rows, seqs %d..%d", len(asc), asc[0].Seq, asc[len(asc)-1].Seq)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "true" {
		t.Fatalf("default asc truncated header = %q, want true", got)
	}

	desc, resp := fetchTaskMessagesWindow(t, taskID, "?direction=desc")
	if len(desc) != 50 || desc[0].Seq != 2 || desc[49].Seq != 51 {
		t.Fatalf("default desc window = %d rows, seqs %d..%d", len(desc), desc[0].Seq, desc[len(desc)-1].Seq)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "true" {
		t.Fatalf("default desc truncated header = %q, want true", got)
	}
}

func TestTaskMessagesWindowValidationKeepsLegacyRoutes(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	taskID := seedBatchTask(t, "task-message-window-validation")
	seedTaskMessageWindow(t, taskID)

	for _, query := range []string{
		"?limit=0", "?limit=-1", "?limit=abc", "?limit=",
		"?direction=up", "?direction=",
		"?since=1&limit=5", "?since=1&direction=desc",
		"?since=abc", "?since=%20",
	} {
		testutil.Call(t, testHandler.ListTaskMessagesByUser, taskMessagesWindowRequest(t, taskID, query)).Want(http.StatusBadRequest)
	}

	// No query parameters keeps the legacy full chronological array, including
	// `since`, and never announces truncation.
	legacy, resp := fetchTaskMessagesWindow(t, taskID, "")
	if got, want := messageSeqs(legacy), []int{1, 2, 2, 3, 4, 5}; !reflectIntsEqual(got, want) {
		t.Fatalf("legacy seqs = %v, want %v", got, want)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "" {
		t.Fatalf("legacy truncated header = %q, want absent", got)
	}
	since, resp := fetchTaskMessagesWindow(t, taskID, "?since=2")
	if got, want := messageSeqs(since), []int{3, 4, 5}; !reflectIntsEqual(got, want) {
		t.Fatalf("since seqs = %v, want %v", got, want)
	}
	if got := resp.Header().Get(HeaderTaskMessagesTruncated); got != "" {
		t.Fatalf("since truncated header = %q, want absent", got)
	}

	// Neither window nor legacy rows carry the removed cursor/clipping fields.
	_, windowResp := fetchTaskMessagesWindow(t, taskID, "?limit=2&direction=desc")
	for _, body := range []string{resp.Text(), windowResp.Text()} {
		if strings.Contains(body, `"payload_truncated"`) || strings.Contains(body, `"id":`) {
			t.Fatalf("transcript payload leaked removed fields: %s", body)
		}
	}
}

func TestTaskMessagesWindowToolDetailsAudienceAndDaemonRoute(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	taskID, _ := restrictedTranscript(t, "task-message-window-audience")
	plainMember := createTestUserAndMember(t, "member")

	req := taskMessagesWindowRequest(t, taskID, "?limit=50&direction=asc")
	req.Header.Set("X-User-ID", plainMember)
	var restricted []protocol.TaskMessagePayload
	testutil.Call(t, testHandler.ListTaskMessagesByUser, req).Want(http.StatusOK).JSON(&restricted)
	if len(restricted) != 3 || !restricted[1].DetailsHidden || restricted[1].Input != nil || restricted[1].Output != "" {
		t.Fatalf("restricted window = %+v", restricted)
	}

	// Daemon auth sees the same chronological shape for a newest window.
	daemonReq := newOwnerDaemonRequest(http.MethodGet, "/api/tasks/"+taskID+"/messages?limit=2&direction=desc", nil)
	daemonReq = withURLParam(daemonReq, "taskId", taskID)
	var daemonMessages []protocol.TaskMessagePayload
	daemonResp := testutil.Call(t, testHandler.ListTaskMessages, daemonReq).Want(http.StatusOK)
	daemonResp.JSON(&daemonMessages)
	if got, want := messageSeqs(daemonMessages), []int{2, 3}; !reflectIntsEqual(got, want) {
		t.Fatalf("daemon window seqs = %v, want %v", got, want)
	}
	if got := daemonResp.Header().Get(HeaderTaskMessagesTruncated); got != "true" {
		t.Fatalf("daemon truncated header = %q, want true", got)
	}
}

func TestTaskMessagesWindowReadsFromReplica(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	taskID := seedBatchTask(t, "task-message-window-replica")
	seedTaskMessageWindow(t, taskID)
	recording := &queryRecordingReplica{Pool: testPool}

	for _, tc := range []struct {
		query string
		want  string
	}{
		{query: "?limit=2&direction=asc", want: "ListTaskMessagesFirst"},
		{query: "?limit=2&direction=desc", want: "ListTaskMessagesLast"},
	} {
		t.Run(tc.want, func(t *testing.T) {
			h := *testHandler
			routes := &readRouteRecorder{}
			h.ReadSelector = dbreader.New(h.Queries, recording, routes)
			var messages []protocol.TaskMessagePayload
			testutil.Call(t, h.ListTaskMessagesByUser, taskMessagesWindowRequest(t, taskID, tc.query)).
				Want(http.StatusOK).JSON(&messages)
			if len(messages) != 2 {
				t.Fatalf("window rows = %d, want 2", len(messages))
			}
			if len(routes.routes) != 1 || routes.routes[0] != "task_messages/replica" {
				t.Fatalf("routes = %v, want [task_messages/replica]", routes.routes)
			}
			found := false
			for _, name := range recording.ran() {
				if name == tc.want {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("replica queries = %v, want %s", recording.ran(), tc.want)
			}
		})
	}
}
