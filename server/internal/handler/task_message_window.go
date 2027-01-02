package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/dbreader"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	defaultTaskMessagesWindowLimit = 50
	maxTaskMessagesWindowLimit     = 100
	// HeaderTaskMessagesTruncated reports that a windowed transcript read
	// returned only one end of the run. The caller can fetch the complete
	// transcript from the same endpoint without limit or direction.
	HeaderTaskMessagesTruncated = "X-Task-Messages-Truncated"
)

// taskMessagesQuery describes how GET /tasks/{taskId}/messages reads rows.
// The zero value keeps the historical full chronological array.
type taskMessagesQuery struct {
	since  *int
	window *taskMessagesWindow
}

type taskMessagesWindow struct {
	limit       int
	newestFirst bool
}

// parseTaskMessagesQuery keeps the legacy no-parameter (and since) contract
// intact. Supplying limit and/or direction opts into a bounded read: the
// oldest rows for the default chronological direction, or the newest rows for
// direction=desc.
func parseTaskMessagesQuery(r *http.Request) (taskMessagesQuery, error) {
	query := r.URL.Query()
	// Keep the legacy parser byte-for-byte: an empty `since` means absent,
	// while whitespace is not trimmed and fails Atoi like it always did.
	rawSince := query.Get("since")
	if !query.Has("limit") && !query.Has("direction") {
		if rawSince == "" {
			return taskMessagesQuery{}, nil
		}
		since, err := strconv.Atoi(rawSince)
		if err != nil {
			return taskMessagesQuery{}, errors.New("invalid since parameter")
		}
		return taskMessagesQuery{since: &since}, nil
	}

	if rawSince != "" {
		return taskMessagesQuery{}, errors.New("cannot combine since with limit or direction")
	}
	window := taskMessagesWindow{limit: defaultTaskMessagesWindowLimit}
	if query.Has("limit") {
		rawLimit := strings.TrimSpace(query.Get("limit"))
		if rawLimit == "" {
			return taskMessagesQuery{}, errors.New("invalid limit parameter")
		}
		limit, err := strconv.Atoi(rawLimit)
		if err != nil || limit < 1 {
			return taskMessagesQuery{}, errors.New("invalid limit parameter")
		}
		window.limit = min(limit, maxTaskMessagesWindowLimit)
	}
	if query.Has("direction") {
		switch strings.TrimSpace(query.Get("direction")) {
		case "asc":
		case "desc":
			window.newestFirst = true
		default:
			return taskMessagesQuery{}, errors.New("invalid direction parameter")
		}
	}
	return taskMessagesQuery{window: &window}, nil
}

type taskMessagesRead struct {
	rows      []db.TaskMessage
	truncated bool
}

func (h *Handler) readTaskMessages(ctx context.Context, taskID pgtype.UUID, query taskMessagesQuery) (taskMessagesRead, error) {
	if query.since != nil {
		rows, err := h.Queries.ListTaskMessagesSince(ctx, db.ListTaskMessagesSinceParams{
			TaskID: taskID,
			Seq:    int32(*query.since),
		})
		return taskMessagesRead{rows: rows}, err
	}
	if query.window == nil {
		rows, err := h.listTaskMessages(ctx, taskID)
		return taskMessagesRead{rows: rows}, err
	}
	return dbreader.Read(ctx, h.ReadSelector, dbreader.BusinessTaskMessages, dbreader.EventualConsistency,
		func(ctx context.Context, queries *db.Queries) (taskMessagesRead, error) {
			return readTaskMessagesWindow(ctx, queries, taskID, *query.window)
		})
}

// readTaskMessagesWindow asks for limit+1 rows so it can report truncation
// without a second query. Rows are always returned in chronological order.
func readTaskMessagesWindow(ctx context.Context, queries *db.Queries, taskID pgtype.UUID, window taskMessagesWindow) (taskMessagesRead, error) {
	probe := int32(window.limit + 1)
	if window.newestFirst {
		rows, err := queries.ListTaskMessagesLast(ctx, db.ListTaskMessagesLastParams{
			TaskID: taskID,
			Limit:  probe,
		})
		if err != nil {
			return taskMessagesRead{}, err
		}
		truncated := len(rows) > window.limit
		if truncated {
			rows = rows[:window.limit]
		}
		for i, j := 0, len(rows)-1; i < j; i, j = i+1, j-1 {
			rows[i], rows[j] = rows[j], rows[i]
		}
		return taskMessagesRead{rows: rows, truncated: truncated}, nil
	}
	rows, err := queries.ListTaskMessagesFirst(ctx, db.ListTaskMessagesFirstParams{
		TaskID: taskID,
		Limit:  probe,
	})
	if err != nil {
		return taskMessagesRead{}, err
	}
	truncated := len(rows) > window.limit
	if truncated {
		rows = rows[:window.limit]
	}
	return taskMessagesRead{rows: rows, truncated: truncated}, nil
}
