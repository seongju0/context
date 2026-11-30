# Core Domain (`src/core/`)

Node.js 26+ (`node:sqlite`) library organized around projects, reusable knowledge, and their relationships, with **no host SDK or UI dependencies**. Pi, MCP, and Antigravity integrations use these operations rather than implementing their own persistence rules.

## Storage Configuration

The default store is `~/.local/share/context/context.sqlite`. Set `CONTEXT_STORE_PATH` to a directory (which contains `context.sqlite`) or an explicit `.sqlite` / `.db` file path. Hosts can share this store while keeping their conversation attachment state separate.

Ordinary library reads through `withRead` may create and initialize a missing store. `withExistingRead`, used by scoped readers and host probes, requires an existing supported store and never initializes domain data; SQLite may still manage WAL/SHM sidecars. Write operations validate and commit through the same database boundary. Use the exported `./core` package surface for external consumers; internal modules import their specific owners.

## Domain Model

```mermaid
flowchart TD
  P["Project (owners)\ngoal, status, evidence[], decisions[],\nopen_questions[], references[], context_policy"]
  A["Artifact Revisions\n(immutable BLOBs, version-pinned)"]
  L["Links (context_links)\nrelated | contributes-to | uses | originated-in"]
  K["Knowledge Library\n(independently versioned reusable docs)"]
  O["Operation Receipts\n(session_id + key idempotency)"]

  P -- "owns catalog →" --> A
  P -- "depends_on (acyclic DAG)" --> P
  P -- "context_refs (one-hop required grounding/artifact)" --> P
  P <--> L
  K <--> L
  O -. "guards mutations" .-> K
  O -. "guards mutations" .-> L
```

## Agent-facing brief presentation

`projects/session.ts` owns active visibility and one-hop orientation assembly. `projects/brief.ts` derives readable Markdown from that assembled snapshot; it does not read the store, select relevant sentences, call a model, or change canonical data. Pi and MCP share its orientation/recap renderers and literal-data fencing while retaining their own session integration and evidence collection.

The view preserves full active explanations, approval states, source identities and pinned document navigation. Remaining fields stay visible as JSON metadata. Only an exactly duplicated selected-owner artifact array may be omitted; required descriptors and catalog entries remain separately readable. This is a presentation boundary, not a second authored summary or a claim of reduced tokens or better model adherence.

## Maintaining current understanding

When consequential understanding changes, the agent—not SQLite—must reconcile the affected explanation:

1. **Identify and consult.** Name the old rule and known places carrying it. Use current sources; search within the owner for old wording or domain terms when a location is unknown, then follow the bounded, pinned read targets. Consult known companion explanations and prerequisites even when their wording differs. Literal search is not a completeness check.
2. **Reconcile within authority.** Replace or qualify affected documents and visible records in one work pass. Distinguish current behavior, selected target, historical rationale, and unanswered choices beside each claim. Direct-source access does not grant permission to edit another owner or reusable knowledge.
3. **Check the excerpts.** Inspect changed ranges and known related qualifications through supported readers or already returned current values before handoff. If evidence, ownership, or approval prevents reconciliation, state the specific remaining inconsistency instead of claiming it is complete.

These steps apply to meaningful changes, not every read or routine write. They require neither a whole-store search nor a redundant full-document reread. Each document/checkpoint transaction protects its own data; a multi-document maintenance pass is not one atomic transaction, and successful writes do not certify semantic consistency.

### Fictional changed-direction example

A project still runs **Runtime A** but selects **Runtime B** as its target. Two user choices settle retention of disposable app-owned proof-of-concept sessions and use of the configured resource profile for new app-owned sessions. Recovery remains unanswered. The current opening alone is not enough:

| Surface                      | Before the choices                                    | Reconciled excerpt                                                                                                                                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening                      | Runtime choice is open; three choices are pending.    | Runtime A remains executable. Runtime B is selected, not implemented. Two choices are settled; recovery remains open.                                                                                                                                                       |
| Companion explanation        | Compare A and B before selecting an engine.           | B is selected. The A comparison remains historical rationale, not a reopened selection.                                                                                                                                                                                     |
| Resource prerequisite        | New sessions require the restricted resource profile. | New app-owned sessions use the selected configured profile, with native approvals intact. The old restricted profile explains the earlier baseline; it is not the current prerequisite. No unrelated host history, configuration, or authentication deletion is authorized. |
| Readiness                    | Settle all three choices before building.             | Retention and configured-profile choices are settled. Recovery still needs an answer; the design is not build-ready.                                                                                                                                                        |
| Visible finding and question | Three decisions are unresolved.                       | The finding records the two selected choices and their scope. Only the recovery question remains unresolved; the two answers cannot resolve it implicitly.                                                                                                                  |

A correct opening plus an old restricted-profile prerequisite would fail this example even if every anchored edit succeeded. Preserve the old reasons where useful, but qualify them locally. This is a documentation example, not a scripted model test or evidence of improved model adherence; tests can prove guidance delivery and retained tool behavior, not that an agent will reconcile every claim.

## SQLite Schema 3 / Project 4 Invariants

> **Do not break compatibility constants:** `shared/database.ts` validates exact DDL equality against `sqlite_schema`, `PRAGMA user_version = 3`, `PRAGMA journal_mode = wal`, `store_metadata.application = "pi-todo"`, and `store_metadata.context_model = "4"`. Renaming `"pi-todo"` or altering DDL breaks existing stores.

| Table                                       | Responsibility                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `owners`                                    | Canonical Project JSON (`version: 4`, `type: "project"`) keyed by UUID    |
| `artifact_revisions`                        | Immutable `(owner_id, version)` UTF-8/binary artifact body BLOBs          |
| `retained_legacy_files`                     | Preserved unknown files from legacy JSON imports (read-only archive)      |
| `knowledge_entries` / `knowledge_revisions` | Current pointer + immutable revision history for reusable knowledge       |
| `context_links` / `context_link_revisions`  | Active/inactive associations + immutable revision history                 |
| `context_operations`                        | `(session_id, key)` digest + result cache for idempotent mutation retries |
| `store_metadata`                            | Schema/application/origin/fingerprint markers                             |

Historical JSON roots and schema1 databases are no longer imported or upgraded. Schema2 stores require the explicit all-owner upgrade below; ordinary reads/writes reject them. Unsupported roots and incomplete-cutover markers are rejected rather than initialized as empty stores. Use `CONTEXT_STORE_PATH` for configuration; `PI_TODO_PATH` is no longer read.

## External project links

Project4 has `external_links: []`, separate from internal associations, required context references and ordinary reference strings. Context stores metadata; the agent uses an existing authorized external tool to inspect or act, then checkpoints useful observations. No URL fetch, provider dispatch, polling, status mapping or remote write occurs inside Context. A link grants no authority. Partial tracking coverage cannot justify completing a broader external item from this project's progress; broader actions require separate authorization, full-scope review and the external tool's protections.

Use the existing checkpoint tool, for example:

```json
{
  "external_links": {
    "add": [
      {
        "url": "https://tracker.example/items/42",
        "label": "Routing scope",
        "kind": "tracking",
        "coverage": "partial"
      }
    ]
  }
}
```

Adds return `external_link_ids` in full and compact receipts. Update/remove by stable ID; there is no bulk replacement. Each array and the final collection are bounded to 30. URLs are absolute HTTP(S), at most 2000 characters, without credentials; never store reusable access tokens. Labels are nonblank, at most 300 characters. Tracking requires whole/partial coverage; reference forbids it. Canonical URL identity detects duplicates and supports project selectors without changing the supplied URL. Shared URLs across projects are allowed and make URL selection ambiguous.

Updates preserve omitted scalars. An observation replaces the whole object; null clears it. A changed canonical URL clears old observations unless replaced in the same patch. Changing to reference drops old tracking coverage; changing to tracking requires coverage in that patch. Observation status/status_type are opaque labels (at most 100 characters); newly supplied observed_at values require a complete date-time with a timezone (for example, `2025-01-01T00:00:00Z`). Historical parseable snapshot dates are preserved unchanged and remain readable. Missing time means unknown freshness, never now. After uncertain remote effects, or remote success followed by failed checkpointing, inspect remote state before retrying: a failed memory save never justifies repeating a remote write. Missing/ambiguous tools require disclosure, not guessed tool names or connectors.

New-format retries succeed only while the last checkpoint slot retains the same key/session/original changes digest, including after non-checkpoint mutations retaining that slot. A later checkpoint overwrites the slot. All retired `changes.linear` requests reject, even exact previously accepted retries: reread current state and recover with the new interface.

## Explicit schema2 upgrade

This is a separately coordinated maintenance operation, **not** part of ordinary reads or installation. Identify every affected Pi/MCP/direct-core writer and in-flight hook, let active turns finish, and obtain specific permission to gracefully drain/close or restart obsolete store-using code. Schema checks fence newly opened old clients, not already-open connections writing non-owner tables. Do not interrupt active turns, replace the database inode/path, or assume BEGIN IMMEDIATE fences future stale writers. If writers cannot be identified/drained, cutover is blocked.

Node26+ commands require an explicit existing target (directory or .sqlite/.db file, including an explicitly named current todo.sqlite):

```sh
node src/core/cli/migrate-external-links.ts inspect --root ROOT
node src/core/cli/migrate-external-links.ts apply --root ROOT --backup ABSENT_OUTSIDE_STORE_FILE --apply
node src/core/cli/migrate-external-links.ts verify --root ROOT --backup PREIMAGE_FILE
```

Inspect validates exact schema2/Project3 documents and all owner statuses, references, graph, artifact pointers and FKs. Valid old URLs longer than 2000 block the entire migration and report affected IDs only; separately resolve source data, never truncate/omit/grandfather it. Apply reserves a private absent backup outside the resolved source directory, uses SQLite's WAL-consistent backup API, validates the preimage, then compares full logical fingerprints under BEGIN IMMEDIATE before atomically converting every owner. It changes only model3->4 and linear->external_links in owner values, retains application="pi-todo", and records namespaced migration provenance. Revisions, times, IDs, receipts and protected history/BLOB bytes remain unchanged. Old snapshots become tracking observations without invented dates; unlinked owners get an empty collection.

Failure before commit rolls back; keep the diagnostic preimage and inspect before retrying. Already-target apply validates and returns already_migrated without reserving a backup or rewriting anything. Verify is an immediate migration-only preservation check: later legitimate writes invalidate that comparison, not the store. Never auto-restore/reapply after a mismatch or lost response; forward repair is the default after new writes. Resume only upgraded clients after verification. Pi API2 refreshes old anchored briefs through existing handling; MCP requires client reconnect and normal context refresh. Journals, task JSON, orientation envelope2/anchor2, database identity and Pi saved tags are not migrated here. Historical documents may retain old names as evidence, never callable contracts.

## Folder Structure & Module Ownership

```text
src/core/
├── projects/      # Independent projects, artifacts, prerequisites, tightening, delegation
├── knowledge/     # Independently versioned reusable knowledge
├── links/         # Cross-entity associations and required references
├── discovery/     # Cross-context read-only facade (`context` list / search / read)
└── shared/        # Infrastructure & contracts (SQLite DB, operations, paging, schemas, receipts, guidance)
```

| Folder / Module              | Responsibility                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `projects/state.ts`          | Project aggregate types, `validate()`, ID-addressed evidence/decision/question mutations, approval gates (`needsApproval`)          |
| `projects/storage.ts`        | `configuredRoot()`, transactional project CRUD (`create`, `list`, `locate`, `mutate`, `checkpoint`) with retry digest verification  |
| `projects/artifacts.ts`      | Immutable artifact upserts, character paging, pinned line reads (`N:16hex\|text`), atomic `body_edits`                              |
| `projects/dependencies.ts`   | Store-wide acyclic `depends_on` DAG validation, readiness, transitive prerequisites, downstream effects                             |
| `projects/session.ts`        | Active projection (`compact`) and one-hop `orientationBundle` / `resumeBundle` assembly                                             |
| `projects/brief.ts`          | Pure orientation/recap Markdown rendering, verbatim explanations, residual metadata and safe literal blocks                         |
| `projects/tightening.ts`     | Reversible visibility hiding/restoring (`consult_on_demand_*`), artifact retirement, evidence curation                              |
| `projects/records.ts`        | Revision-pinned single-record reader (`context_project_record`)                                                                     |
| `projects/search.ts`         | Title/goal-only project discovery ranking (`context_project search`)                                                                |
| `projects/project-search.ts` | Project-memory literal substring search (`context_project_search`) across records & cataloged artifact bodies                       |
| `projects/delegation.ts`     | Fixed, version-pinned read-only artifact grants (`context-artifact-read-v1`) for subprocesses                                       |
| `knowledge/library.ts`       | Reusable knowledge library (`context_knowledge` CRUD, review, supersede, history, versioned paging)                                 |
| `links/links.ts`             | Associations, backlinks, required `context_refs` mutations, and `validateLinkInput`                                                 |
| `discovery/discovery.ts`     | Unified `context` facade (`list`, `search`, `read` across projects and knowledge)                                                   |
| `shared/database.ts`         | Store path resolution (`context.sqlite` or explicit `.sqlite` file), WAL/FK/FULL setup, `withRead`, `withWrite`, `withExistingRead` |
| `shared/operations.ts`       | Canonical digest, accepted-operation preflight/replay, and transactional approval/receipt acceptance                                |
| `shared/retrieval.ts`        | Shared bounded paging (`textPage`, `pageResult`, `cursorPage`) and search excerpts                                                  |
| `shared/schemas.ts`          | Shared JSON Schemas (`toolSchemas`), `mcpToolNames`, and runtime `validateSchema`                                                   |
| `shared/receipts.ts`         | Compact receipts (`checkpointReceipt`, `tightenReceipt`, `artifactUpsertReceipt`) and database-backed link enrichment               |
| `shared/guidance.ts`         | Host-parameterized brief guidance (`pi` vs `antigravity`/`mcp`) and shared `recapFormat`                                            |
