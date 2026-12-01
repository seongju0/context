# Testing Context

Prefer end-to-end behavior scenarios over a collection of small unit tests. Start at the interface a real caller uses, keep internal collaborators real, and follow the operation through to its observable result and persisted state. Extend an existing scenario before adding another file or harness.

For Context, the useful boundary is usually a complete library operation, an MCP conversation over stdio, or the Pi extension loaded through the real SDK. A test does not need a browser or a live model to prove those contracts. Be explicit about the boundary: an SDK-driven Pi scenario is not proof of the full interactive app, and a hook subprocess test is not proof of every Antigravity host.

## Run the checks

Use Node.js 26+ and the checkout's installed dependencies (`npm ci` from the repository root).

```sh
npm run check     # lint, formatting, typecheck, then available suites
npm test          # core + MCP + usage + Pi when the Pi SDK is available
npm run test:core # real SQLite library/storage scenarios
npm run test:mcp  # stdio MCP conversations and hook/launcher subprocesses
npm run test:pi   # Pi SDK discovery, tools, lifecycle, scoped-reader and skill-loading scenarios
npm run test:usage # real read-only CLI over synthetic Pi/AGY native files
```

The runner finds a globally installed `@earendil-works/pi-coding-agent` or accepts its absolute package directory in `PI_TEST_PACKAGE_ROOT`:

```sh
PI_TEST_PACKAGE_ROOT="/absolute/path/to/@earendil-works/pi-coding-agent" npm run check
```

Without that SDK, `npm test` and `npm run check` visibly skip the Pi suites; `npm run test:pi` fails instead of silently skipping. Report which suites actually ran.

Tests create disposable stores, session files, and transcripts under temporary directories. Keep test targets explicit, close subprocesses and remove owned fixtures in `finally`, and never point a regression test at a user's database, journals, or installed configuration. Live host checks and external-service effects require their own authorization.

### API4 and repeated-compaction acceptance boundary

Exactly eight executable tools share action-specific validation: project/document reads reject mutation fields; grouped knowledge admits 12000-character content pages while list/history stay at 50. Existing Pi loader and MCP stdio journeys follow regenerated read targets and continuations, preserve retry-before-UI/consent behavior, and keep fixed-grant workers read-only. Removed names are recognized only by read-only historical analytics, including shared-name historical actions.

The real `createAgentSession` synthetic-provider journey changes a fictional rule in both Brief and topic, performs two successful native compactions with different summaries, reopens the saved journal/resource loader between cycles, and retrieves the current topic at its new pin. Document saves alone leave reconciliation pending; explicit truthful acknowledgement clears it and survives reopen. Native failed/aborted/split-turn/overflow/priority/deduplication checks remain. The synthetic provider proves transport, tools and persistence—not generative reasoning, semantic coherence, live adoption or lossless continuity. Paid semantic acceptance and real project curation are separate, unrun work.

### Brief/index acceptance boundary

Current-runtime scenarios target schema4/Project5 and context_model3, not legacy findings/decision writers. Extend the existing SDK/stdio journeys for exact Brief body and complete Markdown (including late content beyond 45000 characters), flat artifact receipts, strict update pins, scalar native outcome consent, replay-before-preview at the question cap, retired/stale calls without UI, historical journal refresh and current-only worker grants despite retained old revisions. Usage checks distinguish old historical envelopes from new brief/index/grounding attribution and unknown capture from known zero. Migration fixtures belong to frozen offline codecs, followed by the explicit migration chain—not monkeypatched live compatibility. These synthetic checks prove neither model semantic adherence nor live adoption.

## Choose the existing owner

| Contract                                                                   | Extend             | What should stay real                                                           |
| -------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------- |
| Project mutations, artifacts, history, references, prerequisites, rollback | `core/domain.mjs`  | Library entry points and SQLite transactions/readback                           |
| Knowledge maintenance, links, replay, unified discovery and paging         | `core/library.mjs` | Domain operations, receipt table, revisions, and downstream readers             |
| Store selection, unsupported roots and existing-only reads                 | `core/storage.mjs` | Filesystem and current-schema SQLite stores                                     |
| Advertised tools, session isolation, attachment, mutations and readback    | `mcp/server.mjs`   | SDK client → stdio server subprocess → library → disposable store/session files |
| Hook input/output and plugin launch paths                                  | `mcp/hooks.mjs`    | Hook/launcher subprocesses and synthetic host payloads                          |
| Extension discovery, scoped-reader composition and portable usage skill    | `pi/package.mjs`   | Real Pi extension/skill loaders, physical helper path and generated wrapper     |
| Pi tools, approvals, journal projection and lifecycle                      | `pi/projects.mjs`  | Real SDK loader/argument validation, extension handlers, library, and SQLite    |
| Offline usage discovery, native accounting, pins and selected field pages  | `usage.mjs`        | Real CLI subprocesses and disposable synthetic Pi/AGY files, no live sources    |

The usage suite needs no installed Pi SDK. Run it directly with `node tests/usage.mjs`, through `npm run test:usage`, or with `node tests/run.mjs --usage`. Its scenarios preserve source bytes/trees and cover shared scan/output budgets, privacy-safe diagnostics, branches/windows, explicit copied ancestry, direct/nested usage, compact AGY host truncation and whitelisted field reads. Skill-loader checks establish packaging/path discovery, not automatic model activation; no live source crawl or paid model trial is part of these tests.

These suites own different boundaries. Do not repeat every domain permutation through every adapter.

## Patterns to follow

### 1. Conversation → mutation → fresh readback

`mcp/server.mjs` connects a real MCP client, creates and attaches a project, updates metadata and the intrinsic Brief, then reads saved state and the SQL catalog through tools. Its artifact scenario saves a document, reads pinned lines, and applies a real anchored edit.

For a new behavior, extend that journey and assert the user-visible outcome through a subsequent read. Do not stop at “the handler returned success” or replace the library writer with a stub. A fresh read through the API—or a reopened client/process when restart continuity is the behavior under test—should expose a missing or incorrect write.

### 2. Rejection → unchanged state → legitimate recovery

Use a realistic bad action: a stale revision, missing approval, malformed request, or an out-of-scope document. Assert the rejection **and** unchanged persisted state. Where meaningful, follow it with the valid action so the test also catches an accidentally unusable recovery path.

For example, the MCP conversation verifies that a malformed acknowledgement cannot unlock detach. Core scenarios compare history/receipt counts around rejected mutations. Keep distinct authorization, wrong-session, cancellation, rollback, and partial-effect protections rather than collapsing them into one generic error assertion.

### 3. Accepted write → retry → same outcome

Exercise the actual operation twice with the same session/key/payload. Assert the replayed result and that revision/history/receipt counts did not grow. Then reuse the key with a changed payload and check rejection without another write.

`core/library.mjs` already tests accepted replay and agreement between adapter preflight and the write-time digest. Keep the real receipt lookup and transaction: mocking either would bypass the behavior this scenario protects.

### 4. Persisted session → restore → consumer behavior

Use the real Pi loader and existing lifecycle helpers to exercise restored selection, delivered notes, drift, or compaction. Assert the messages the consumer receives and the saved journal entries—not just that a registration callback ran. Keep the distinction between proposed and committed entries, especially for preservation deduplication and prompt anchors.

Pi tests control UI responses, context usage, and host events to make these scenarios deterministic. Those controlled host surfaces do not prove scheduling or usability in a running TUI; retain actual `SessionManager` restoration scenarios where persistence is the contract.

## Keep the proof useful

- **Mock external effects, not the behavior being proved.** UI choices, clocks, and genuinely external responses may be controlled; internal validation, orchestration, writes, and downstream decisions should execute when the scenario claims to cover them. External-link scenarios exercise metadata checkpoints and assert no provider dispatch, rather than mocking a provider executor that no longer exists.
- **Make the regression concrete.** Name the plausible wrong behavior that would fail an assertion. Check returned results, persisted state, and subsequent consumers rather than helper-call counts, source text, or private function layout.
- **Add coverage only for a distinct gap.** A small focused test is useful when complex logic has a meaningful outcome the workflow scenarios miss; it is not required for every helper or refactor. Preserve existing security, rollback, compatibility, and retry protection before consolidating tests.
- **Keep fixtures minimal and synthetic.** Prefer API-created state. Direct SQLite setup is appropriate for a controlled unsupported/corrupt starting state, but label that injection and let the real operation decide the outcome.
- **Report the test delta.** Say which behavior was added, retained, consolidated, or removed and which boundaries were controlled. Do not claim a full-host or live integration result from a narrower automated scenario.
