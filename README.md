# Five ways a draft could diverge from the last edit

I used a local development workspace with synthetic data, Chromium 156.0.8078.79 and PostgreSQL 17.12. The baseline was [multica-ai/multica 7cf67e0](https://github.com/multica-ai/multica/commit/7cf67e05c742a3d4bd19855aea5d0f8bd902db5e). Each fix branches directly from that revision.

[44 trials per revision](trials.csv) · [Browser observations](browser.txt) · [Test results](checks.txt) · [Independent branch checks](branches.txt)

The matrix includes controls. This measures behavior under selected timings. It cannot estimate production incidence. Browser checks used the local web app and Go API. I held selected requests with Playwright, then continued the original requests to the server. The hook and inspector timing matrices used fake timers. The extra browser checks for those two cases are separate from the 88 rows.

## Builder

Resume a seeded AI builder session with instructions set to Approved. Type Discarded, restore Approved within the 800 ms debounce, wait 1.6 s and navigate to All agents. Open the session again. I saw Discarded on main and Approved with the fix. The runtime was offline. No model invocation was needed.

I also ran the sync hook three times each for immediate exit after undo, delayed exit after undo, an ordinary edit and no edit. I replayed the captured drafts against the local save API and read agent_builder_draft.draft. Both undo cases wrote the reverted text on main (6/6) and skipped that write after the change (6/6). The CSV counts writes after seeding. Both controls agreed with the editor in all runs. An unrelated initial write of Approved is visible in the browser trace.

## Instructions

Open an agent, edit instructions and hold the PUT after clicking Save. Replace the text again, then release the request. Trial 0 leaves the editor untouched. In trials 1–3 the original PUT returned 200 and agent.instructions contained the submitted text in both builds. On main the editor closed and reopening showed only that text. With the change the later edit stayed visible and a second explicit save persisted it in all three runs. The trace records the second database read separately.

## Project

Hold the project POST, change Project A to Project B in the title and release after at least 600 ms. Check project.title and reopen New project. Both builds created A (201). The next draft was empty on main and contained B on the branch in all three edited trials. The unedited control cleared normally. A newline in the CSV represents an empty title editor.

## Issue

In manual New Issue, enter a title and type before in the description. Wait 750 ms, replace with after and press Escape after a target wait of 0, 100 or 700 ms. Reopen after 800 ms. The last two CSV fields refer to local draft recovery. Elapsed time includes the key event and excludes the unmount animation. Four of six quick closes restored before on main and zero of six did so after the change. All six slower controls across both builds retained after. No issue was submitted.

## Starters

Enable conversation starters, choose Customize, fill the first label and prompt, blur, then unmount the inspector after 0, 300, 649, 651 or 1000 ms. Advance another 2 s. The CSV records calls to a mocked update callback. Main missed all nine updates below 650 ms. The change emitted one update in all 15 trials. In a separate browser run I pressed Escape after filling both fields, queried agent.conversation_starters and reloaded General settings. The baseline had an empty list. The fixed run returned 200 and restored both fields. The reopen counts in the trace are matches for the saved prompt and for Customize, respectively.

## Regression checks

Run the command below from packages/views with workspace dependencies installed. For the baseline, keep just the test changes from the five branches. I saw 6 failed and 111 passed on main with those tests, then 117 passed with the changes together. Adding the editor, dialog, autosave and inspector description suites brought the total to 188 passing tests. The views TypeScript check, ESLint on changed files and the UI token check passed. I did not run the entire monorepo suite.

~~~sh
pnpm exec vitest run --maxWorkers=3 agents/create/use-create-agent-form.test.tsx agents/components/agent-detail-inspector.starters.test.tsx agents/components/tabs/instructions-tab.test.tsx modals/create-project.test.tsx modals/create-issue.test.tsx settings/components/use-auto-save.test.tsx editor/content-editor.test.tsx modals/create-issue-dialog.test.tsx agents/components/agent-detail-inspector.description.test.tsx --reporter=verbose
~~~

## Browser screenshots

The numeric suffix identifies a trial. Compare the retained text within each run.

| State | Before | After |
|---|---|---|
| builder-undo | ![Before](before-builder-undo.jpg) | ![After](after-builder-undo.jpg) |
| builder-reopened | ![Before](before-builder-reopened.jpg) | ![After](after-builder-reopened.jpg) |
| agent-pending | ![Before](before-agent-pending.jpg) | ![After](after-agent-pending.jpg) |
| agent-returned | ![Before](before-agent-returned.jpg) | ![After](after-agent-returned.jpg) |
| projects-pending | ![Before](before-projects-pending.jpg) | ![After](after-projects-pending.jpg) |
| projects-reopened | ![Before](before-projects-reopened.jpg) | ![After](after-projects-reopened.jpg) |
| issues-reopen0 | ![Before](before-issues-reopen0.jpg) | ![After](after-issues-reopen0.jpg) |
| starter-reopened | ![Before](before-starter-reopened.jpg) | ![After](after-starter-reopened.jpg) |
