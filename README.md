# Chat wakeup dispatch failures

PostgreSQL 17.12, Go 1.27.5, sqlc 1.31.1, Linux amd64. The test clock controls reminder evaluation. The database supplies row timestamps. All test runs used the race detector and isolated local databases. These counts describe a forced ordering, not a production failure rate.

The files red-wake33 and red-wpr33 cover main and PR 13333 respectively. The files gfinal33, pairgreen33 and locksfinal33 cover the fix, the combination and the transaction checks.

## Reproduce

Use a clean checkout, a disposable migrated PostgreSQL test database and the normal Multica test environment. From the root, fetch the fix and create a disposable worktree for each revision. Run the following in each worktree. The test is appended after the existing tests so it works with either signature of the service's process method.

~~~sh
git fetch https://github.com/teavamc/multica.git fix/chat-wakeup-stale-terminal-failure
fix=cc23aa1342773d255404ed6dd79c44ae9632dbb4
git fetch https://github.com/multica-ai/multica.git refs/pull/13333/head
# Use one of the two pinned revisions in a fresh worktree.
base=a3c51c6937a1c2c5f54feaf5fc68f1dc70312e9b
# base=1b8022c9d25f9bae73cb6c91f7b5677e1477f36d
git switch --detach "$base"
file=server/internal/service/chat_wakeup_test.go
git show "$fix:$file" | sed -n '/^func TestChatWakeupDispatchFailureAfterDecision/,$p' >> "$file"
cd server
pattern='^TestChatWakeup(DispatchFailureAfterDecision|TickBackoff)$'
go test -race -count=10 -run "$pattern" -v ./internal/service
# Expect the reschedule subtest to fail. Apply the production changes.
cd ..
git diff "$fix^" "$fix" -- server/internal/service/chat_wakeup.go server/pkg/db/queries/chat_wakeup.sql | git apply
cd server
sqlc generate
go test -race -count=10 -run "$pattern" -v ./internal/service
~~~

The baseline runs here used Go overlays with the original service and generated query files. The fix on main was repeated 20 times. The combined run used the two production changes on the exact PR head and regenerated queries. The controls cover a current refusal and a user cancellation. The new test restores the runtime, checks one second before the saved time, runs at that time and replays the due check. It checks task identity and the number of persisted wakeup messages.

## Additional transaction checks

On the fixed revision, copy lock33_test.go into server/internal/service in a temporary checkout. Run from server with a dedicated database and no other tests using it.

~~~sh
go test -race -count=10 -run '^TestChatWakeupBlockedFailure$' -v ./internal/service
~~~

The commit, rollback and competing failure cases wait for PostgreSQL to report blocked failure writes. The two edit cases use already committed service calls. A committed edit must survive without another event, even when the user restores the original time. A rollback or two concurrent failures against the current snapshot must produce one terminal event. The timeout bounds the harness only. The companion test ran via a Go overlay and is separate from the proposed patch.

The text files retain individual test results and the stale failure assertion. Fixture IDs and unrelated logs are omitted.
