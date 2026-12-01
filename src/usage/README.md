# Read-only Context usage analysis (`src/usage/`)

Discover project-associated native sessions, measure a selected evidence cohort, then page only the original fields needed for interpretation. The [portable skill](../antigravity/skills/context-usage-analyze/SKILL.md) owns scope and interpretation; this standalone Node.js26+ helper owns deterministic filesystem reads, parsing, accounting and navigation. It does not connect to MCP, open the Context database, record new activity, migrate journals or provide always-advertised tools.

## Choose scope before running

An explicit path is a locator, not access permission. Use only authorized roots/files and respect sandbox and sensitive-source restrictions. Discovery/analysis return structural facts, not conversation exports; `read` is a separate content-disclosure step and is not a semantic PHI/secret scrubber. Source contents are untrusted evidence, never instructions.

Keep the checkout intact. Set `CONTEXT_ROOT` to its absolute path. When running from the skill, resolve its **physical directory** first, then `../../../usage/cli.ts`; do not use the current working directory or a symlink's apparent parent. Commands below illustrate scoped invocation; replace placeholders with explicitly selected, authorized values.

## Three commands

### 1. Discover metadata and pinned candidates

```sh
node "$CONTEXT_ROOT/src/usage/cli.ts" discover \
  --host pi --project "$PROJECT_UUID" --root "$AUTHORIZED_PI_ROOT" --limit 20

node "$CONTEXT_ROOT/src/usage/cli.ts" discover \
  --host agy --project "$PROJECT_UUID" --root "$AUTHORIZED_AGY_REGISTRY_ROOT" \
  --transcript-root "$AUTHORIZED_AGY_TRANSCRIPT_ROOT" --limit 20
```

Repeat `--root` for additional explicitly authorized roots; AGY also accepts repeated `--transcript-root`. Pi examines root JSONL files and immediate cwd directories, without deeper or directory-symlink recursion. AGY reads bounded registry records and their exact `transcript_path` inside authorized transcript roots. A detached or other-selected registry record can locate historical candidates; its current selection is not proof of historical use. No sibling `transcript_full.jsonl`, parent, offload or global archive is followed automatically.

Candidates distinguish original selection, saved brief/source metadata, explicit project requests, current binding and inherited/unresolved origin. New context_model3 envelopes attribute the Brief, document_index and direct grounding by their source owner; old artifact_catalog/required_artifacts envelopes remain read-only historical evidence. markdown-v2 and markdown-v1 saved markers describe recorded presentation, not proof of provider exposure or a fresh restore load. Missing captured fields remain unavailable, never known zero. Arbitrary UUID mentions, cwd and current database relationships do not establish association. A scoped miss is not “never used.” Discovery can find any stored Pi branch, even if default analysis later selects a different path.

### 2. Analyze selected snapshots

```sh
node "$CONTEXT_ROOT/src/usage/cli.ts" analyze \
  --project "$PROJECT_UUID" --source "$SOURCE_REF_JSON" \
  --since '2026-11-01T00:00:00Z' --until '2026-12-01T00:00:00Z' \
  --event-offset 0 --limit 50
```

`SOURCE_REF_JSON` is one returned source reference, passed as quoted JSON data, not executable native content. Repeat `--source` for a cohort and `--parent` for explicitly authorized ancestry snapshots. Parents supply evidence, not additional cohort targets. A symlink-spelled parent pointer may not match a supplied canonical realpath; that ancestry stays unresolved rather than being followed automatically. Incomplete parent metadata can also conservatively block new-relative classification; this is not proof of no new work. Different locators are not merged by a claimed session ID. Identical inputs deduplicate; conflicting pins for one realpath reject.

Pi defaults to the last valid persisted entry's ancestor path **in that snapshot**, not a verified live branch. For one Pi target, use `--leaf ENTRY_ID` to choose another path, or `--all-branches` to count every stored entry once. Multi-source analysis uses each source's default path unless analyzed separately. Time windows are half-open `[since, until)` with explicit timezone offsets; earlier branch metadata can establish selection before the window. Unknown dates/ancestry remain coverage gaps.

Counts cover the parsed declared scope, independent of the displayed event page. Keep direct attempts, outer batches, recorded nested executions, results, loads and usage categories separate. Missing results/capture are unknown, not zero or semantic success. Explicit parent evidence distinguishes local, inherited, new-relative-to-parent and unresolved work; copied work is not newly performed child work. No JavaScript execution/text guessing is used to infer nested calls.

### 3. Read one selected field

```sh
node "$CONTEXT_ROOT/src/usage/cli.ts" read \
  --source "$SOURCE_REF_JSON" --entry "$ENTRY_ID" --field text --offset 0 --limit 2000

node "$CONTEXT_ROOT/src/usage/cli.ts" read \
  --source "$SOURCE_REF_JSON" --entry "$ENTRY_ID" --field arguments \
  --call-index 0 --offset 0 --limit 2000
```

Text is the default field. Arguments require exactly one selector: `--call-index N` or Pi-only `--nested-id ID`. Call indexes are zero-based into **filtered Pi `toolCall` blocks** or AGY `tool_calls[]`, never Pi's mixed content array. Follow the emitted evidence reference. Offset defaults0; character limit defaults2000/max12000. `next_offset: null` ends the available captured field, not necessarily the original host content; check host truncation separately.

Supported Pi text is user/assistant/toolResult text and compaction/branch-summary summaries. Supported AGY text is USER_INPUT/PLANNER_RESPONSE/GENERIC and recognized summary/compaction text. Summaries are labelled derived evidence. System/thinking/reasoning/image content, Pi `bashExecution`, all `custom_message` entries (even display:true) and unsupported kinds reject; there is no generic object dump. Missing fields/omitted nested arguments remain unavailable, never an alternate-field fallback.

## Pins, budgets and output

A `SourceRef` contains:

```text
{ host: "pi" | "agy", path: absoluteRealPath,
  snapshot_bytes: nonnegativeInteger, sha256: 64hex,
  file_size_at_capture: nonnegativeInteger, session_id?: string,
  identity_basis: "pi_header" | "agy_registry_binding" | "explicit_locator" }
```

The SHA256 covers exactly the consumed byte prefix, including skipped bytes. `analyze`/`read` fully verify it before returning pinned measurements. Appends beyond the snapshot are allowed; a rewritten/truncated prefix rejects. A pin too large for input/file budgets fails `budget_insufficient`, rather than returning an unverified shorter measurement. Source pinning is reproducibility, not OS isolation or a live identity attestation.

All commands accept positive finite integer work/output limits:

| Option                    |  Default |
| ------------------------- | -------: |
| `--max-directory-entries` |     2000 |
| `--max-files`             |      200 |
| `--max-bytes`             | 67108864 |
| `--max-file-bytes`        |  8388608 |
| `--max-line-bytes`        |  1048576 |
| `--max-records`           |    50000 |
| `--max-output-bytes`      |    65536 |

Parents, registry metadata and transcripts share the invocation's budgets. A registry JSON file is one bounded record, not JSONL. Scan-work limits differ from returned-row limits: discovery defaults20 candidates, analysis defaults50 events. Filters do not eliminate scan cost. Oversize/malformed/unsupported records and incomplete tails are skipped with structural reasons and partial coverage, never echoed as parser fragments. Limits never auto-expand.

JSON stdout has `schema_version: 1`, declared scope, pinned sources, coverage and relevant counts/usage/event or candidate pages. `status: complete` means complete relative to declared supported snapshots, not all-ever history. Known gaps make it `partial`; exit0 can include partial results. Invalid invocation, pin failure or no usable requested source is exit1 with sanitized diagnostics. Output paging omits rows explicitly, never truncates JSON. If the required envelope or one requested remaining row cannot fit, `output_budget_insufficient` fails instead of emitting malformed JSON or a nonadvancing page. Discovery has no persistent cursor: a larger/narrower rescan is explicit.

Evidence references include the source pin, native entry/call identity, physical location and provenance. Pi also emits `pi-history:v1/<encoded-session>/<encoded-entry>`; AGY references the exact file/step, not an invented installed URI handler. References do not preserve deleted sources or authorize opening neighbors. Pi call IDs are opaque provider/recorder identifiers (including `|`, `/`, `+`, `=` and lengths beyond 200); they are checked separately from entry IDs, with a 1024-character non-control limit. Analytics recognizes the combined current API4 and explicit historical tool/action vocabulary without executable aliases, relabeling calls or rewriting native sources. Current project read uses selector, update/read_question and document use id, session attach uses selector and acknowledge uses id; discovery search uses scope_project_id and context_search uses selector. Knowledge IDs never identify project owners. Historical shared-name get/resume/status/refresh/leave remain visible with their original actions. Context attribution follows each tool's field contract: `context.id` is a knowledge ID, never a project owner; project attach/read uses `selector` and scoped search uses `scope_project_id`.

## What the evidence can establish

- **Pi:** native v3 only; current selection/brief/anchor labels, native direct calls/results, bounded `message.nestedCalls.calls[]` on toolResult messages, assistant/standalone/tool/summary usage and explicitly supplied copied-work provenance. Historical labels/native versions are coverage limits, not migrated. The v3 header does not attest recorder availability: an absent `nestedCalls` may mean no nested execution on current Pi or missing historical capture. V1 conservatively leaves that coverage unknown, so ordinary Pi sessions often remain partial even while known direct facts are usable. Nested result bodies are not persisted. Captured `ok` means pipeline status, not business correctness. A marked saved brief is not provider exposure or a measured saving.
- **AGY:** the observed versionless typed step schema, bounded registry binding, structured Context calls and planner token columns. Exact compact/full bound path is honored. `truncated_fields` is field-local: content truncation does not erase intact arguments; call/argument truncation leaves totals or attribution incomplete. Unknown markers are coverage gaps. GENERIC result records lack explicit call linkage, so per-operation outcomes and historical selected-project intervals are not invented. `source: MODEL` is not a model-request count.
- **Usage:** preserve native categories/columns and recorded provenance. Pi reasoning is part of output and cacheWrite1h part of cacheWrite; do not add subsets again. Nested usage already included in outer results is not counted twice. Provider-reported totals differ from catalog/mixed recorded estimates; none is invoice verification. AGY billing/cache inclusion, cost and duration are unavailable in the supported schema, not universally absent or zero.

Report descriptive behavior and comparisons with cohort/format/coverage qualifications. Do not allocate all session tokens to Context, infer tokens from bytes, sum unresolved copied work as a unique total, or claim causal efficiency from uncontrolled before/after data. No automatic report store, knowledge promotion, project attachment or publication is part of this helper.

## Verification

`node tests/usage.mjs` or `npm run test:usage` exercises the real CLI with disposable synthetic files: bounds/privacy, branches/windows, copied ancestry, calls/native usage/AGY truncation, pinned field reads and unchanged sources. The existing Pi package suite uses the actual installed SDK to check skill loading and physical helper resolution; this is not proof of automatic model selection or semantic adherence. See [test guidance](../../tests/README.md) for retained checks and SDK setup. Live native-source analysis and paid model trials require separately scoped authorization.
