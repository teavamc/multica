# What gets saved when you edit quickly?

These are controlled reproductions with synthetic data. The counts describe selected edge cases, not production failure rates. Each recording shows the baseline first, followed by the fix.

| Surface | Recording | Baseline | Patched |
|---|---|---|---|
| [Autopilot](#autopilot) | [Before and after](https://github.com/teavamc/multica/raw/refs/heads/evidence/editor-saves/ap.mp4) | HTTP 200, SQL NULL | Full runbook |
| [Squad](#squad) | [Before and after](https://github.com/teavamc/multica/raw/refs/heads/evidence/editor-saves/sq.mp4) | HTTP 200, empty string | Full instructions |
| [Doc replies](#doc-replies) | [Before and after](https://github.com/teavamc/multica/raw/refs/heads/evidence/editor-saves/doc.mp4) | Follow-up disappeared | Follow-up stayed until sent |

[All 90 component observations](matrix.csv) · [Browser observations](#browser-method) · [Reproduction notes](#component-method)

## Autopilot

[Patch c19c641](https://github.com/teavamc/multica/commit/c19c64137d37dd11a943e4e081f5d4faf3e2a280) · [Main](main-ap.json) · [Fixed](fixed-ap.json) · [Retry](retry-ap.json)

Open an existing Autopilot, click Edit, clear the Runbook and wait 700 ms. Paste the replacement below and immediately save. Open Edit again after reloading.

The old request sent a null description 10.7 ms after paste. PostgreSQL stored NULL and the editor reopened empty. With the fix the request at 22.7 ms contained the replacement, and the database and reopened editor agreed. The component matrix found 15 mismatches in 18 attempts before and none after. Creation is covered separately by the committed regression test.

## Squad

[Patch bfee7bf](https://github.com/teavamc/multica/commit/bfee7bfa1ba86a2ec26aa84b582c8bd49b4f76b3) · [Main](main-sq.json) · [Fixed](fixed-sq.json) · [Retry](retry-sq.json)

Open a squad you manage and edit Instructions. Clear the text, wait 700 ms, paste the replacement and save immediately. Reload the squad.

The original request at 19.4 ms sent an empty string. The fixed request at 22 ms stored the entire replacement, which was also visible after reload. Across 18 component attempts, mismatches fell from 12 to zero.

## Doc replies

[Patch 07231fe](https://github.com/teavamc/multica/commit/07231fe6651fa3781afffb22a38ead5eb902d31a) · [Main](main-doc.json) · [Fixed](fixed-doc.json)

Open an existing thread. Send “I can check the links.” Hold the outgoing POST, select the current composer text and replace it with “I will also review the examples.” Release the request one second after entering the follow-up.

The real server returned 201. On both builds only the first message existed in PostgreSQL after that response. On main the editor was now empty. On the patch the follow-up was still there, and only clicking Reply a second time wrote a second row. This tests a mounted reply composer, not durable drafts across navigation.

## Browser method

- Base [07ef625](https://github.com/multica-ai/multica/commit/07ef625a5793eca7d01ed69aac411224e82986c4). The patched local app included the three independent changes together. Each linked commit has the same base and touches only its own component and test.
- Local Next.js web app, Go API and isolated PostgreSQL 17 database migrated through 847. Chromium 156, Playwright, 1280 × 800, light theme, English. The test workspace had a synthetic member and offline agent. No agent work was run.
- Start text for both instruction fields was “Original instructions”. The clipboard contained “Review only. Wait for approval before publishing.” Playwright used Ctrl+V, read the editor text and triggered the enabled Save button via DOM click. JSON ms measures browser paste event to just before that click, not network latency.
- Browser records include the outgoing field, response status and a direct database read after the response. For Autopilot the reopened field is the editor text. For Squad it is whether the replacement was visible. For Docs it records whether the first message was visible after reload. The draft was sampled before the optional second send. The string &lt;NULL&gt; denotes SQL NULL.
- Both retry cases deliberately returned a synthetic HTTP 503 for the first save. The original row was unchanged. Clicking Save again without retyping reached the actual server, returned 200 and persisted the replacement.
- The videos are Playwright recordings of the running app. Captions summarize the observed result. Initial loading and blank reload frames were trimmed, and the final frame is held briefly. The Next.js dev indicator was hidden. No application content was substituted.

Read-only checks for your own disposable fixtures, using psql variables for the IDs:

```sql
SELECT description, description IS NULL FROM autopilot WHERE id = :'autopilot_id';
SELECT instructions, length(instructions) FROM squad WHERE id = :'squad_id';
SELECT content FROM doc_comment WHERE parent_id = :'root_id' ORDER BY created_at;
```

## Component method

Each matrix row uses the real view and Tiptap editor with mocked surrounding services. Tests set the editor document, wait 420 ms for the previous value, then change it to “Review only” and click Save at the indicated delay. An immediate click follows the change in the same test turn. The named cases use a previous blank, the original Autopilot value, or “Baseline” for Squad. The CSV uses &lt;omitted&gt; for an absent property and &lt;null&gt; for an explicit JSON null.

| Save delay or prior value | Autopilot mismatches on main | Squad mismatches on main |
|---|---:|---:|
| 0 ms | 3/3 | 3/3 |
| 75 ms | 3/3 | 3/3 |
| 200 ms | 3/3 | 0/3 |
| 400 ms | 0/3 | 0/3 |
| Cleared, then replaced | 3/3 | 3/3 |
| Original or Baseline, then replaced | 3/3 | 3/3 |

For Docs a deferred mutation submits “First”. The test changes the editor to “First and second” and waits 200 ms before settling the mutation. All three successful requests with new input lost that input on main. All three failures preserved it. All three unedited success controls cleared normally. The patch matched expectations in all nine cases.

To run the committed regression tests, install the frozen workspace dependencies and run the relevant command from packages/views on each branch. Copy just its changed test file onto the base to see the failing assertions there.

```sh
pnpm exec vitest run autopilots/components/autopilot-dialog.project.test.tsx
pnpm exec vitest run squads/components/squad-detail-page.test.tsx
pnpm exec vitest run docs/components/doc-comments-panel.test.tsx
```

## Regression results

The combined patched checkout passed 754 tests in 45 files with the command below. ESLint passed on the six changed files and the views TypeScript check passed. A first parallel run hit two 5-second menu timeouts and picked up temporary probes that had been moved. The isolated squad file passed all 20 tests, followed by a clean rerun of the three directories with two workers.

```sh
pnpm exec vitest run autopilots/ squads/ docs/ --maxWorkers=2
```

[Per-test results](tests.txt) · [Input matrix](matrix.csv)

The optional timing probes are included under [probes](probes/). Each is a standalone test fixture derived from the corresponding Multica test on 07ef625. Copy the .tsx.txt file into the component folder, remove the .txt suffix and run it with Vitest on the baseline or the corresponding branch. Compare the logged RESULT rows to the expected values in the CSV. The probes log observations, so a passing probe alone does not establish correctness.
