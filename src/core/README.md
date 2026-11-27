# Core Domain (`src/core/`)

Pure Node.js 26+ (`node:sqlite`) domain logic organized by **Domain-Driven Design (DDD)** bounded contexts, with **zero host or UI dependencies**. Every adapter (`pi`, `mcp`, `antigravity` hooks) depends strictly inward on this layer.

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

## SQLite Schema 2 / Project 3 Invariants

> **Do not break compatibility constants:** `shared/database.ts` validates exact DDL equality against `sqlite_schema`, `PRAGMA user_version = 2`, `PRAGMA journal_mode = wal`, `store_metadata.application = "pi-todo"`, and `store_metadata.context_model = "3"`. Renaming `"pi-todo"` or altering DDL breaks existing stores.

| Table                                       | Responsibility                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `owners`                                    | Canonical Project JSON (`version: 3`, `type: "project"`) keyed by UUID    |
| `artifact_revisions`                        | Immutable `(owner_id, version)` UTF-8/binary artifact body BLOBs          |
| `retained_legacy_files`                     | Preserved unknown files from legacy JSON imports (read-only archive)      |
| `knowledge_entries` / `knowledge_revisions` | Current pointer + immutable revision history for reusable knowledge       |
| `context_links` / `context_link_revisions`  | Active/inactive associations + immutable revision history                 |
| `context_operations`                        | `(session_id, key)` digest + result cache for idempotent mutation retries |
| `store_metadata`                            | Schema/application/origin/fingerprint markers                             |

Historical JSON roots and schema1 databases are no longer imported or upgraded. Existing schema2 stores retain their archive bytes and migrated provenance. Unsupported roots and incomplete-cutover markers are rejected rather than initialized as empty stores. Use `CONTEXT_STORE_PATH` for configuration; `PI_TODO_PATH` is no longer read.

## DDD Folder Structure & Module Ownership

```text
src/core/
├── projects/      # Bounded context: Independent Projects, Artifacts, Prerequisites DAG, Tightening, Delegation
├── knowledge/     # Bounded context: Independently versioned Reusable Knowledge Library
├── links/         # Bounded context: Cross-entity Associations & Required References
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
| `projects/tightening.ts`     | Reversible visibility hiding/restoring (`consult_on_demand_*`), artifact retirement, evidence curation                              |
| `projects/records.ts`        | Revision-pinned single-record reader (`context_project_record`)                                                                     |
| `projects/search.ts`         | Title/goal-only project discovery ranking (`context_project search`)                                                                |
| `projects/project-search.ts` | Project-memory literal substring search (`context_project_search`) across records & cataloged artifact bodies                       |
| `projects/delegation.ts`     | Fixed, version-pinned read-only artifact grants (`context-artifact-read-v1`) for subprocesses                                       |
| `knowledge/library.ts`       | Reusable knowledge library (`context_knowledge` CRUD, review, supersede, history, versioned paging)                                 |
| `links/links.ts`             | Associations, backlinks, required `context_refs` mutations, and `validateLinkInput`                                                 |
| `discovery/discovery.ts`     | Unified `context` facade (`list`, `search`, `read` across projects and knowledge)                                                   |
| `shared/database.ts`         | Store path resolution (`context.sqlite` or explicit `.sqlite` file), WAL/FK/FULL setup, `withRead`, `withWrite`, `withExistingRead` |
| `shared/operations.ts`       | Canonical digest, replay check, and approval-authority enforcement inside write transactions                                        |
| `shared/retrieval.ts`        | Shared bounded paging (`textPage`, `pageResult`, `cursorPage`) and search excerpts                                                  |
| `shared/schemas.ts`          | Shared JSON Schemas (`toolSchemas`), `mcpToolNames`, and runtime `validateSchema`                                                   |
| `shared/receipts.ts`         | Shared compact tool receipts (`checkpointReceipt`, `tightenReceipt`, `artifactUpsertReceipt`) & link enrichment                     |
| `shared/guidance.ts`         | Host-parameterized brief guidance (`pi` vs `antigravity`/`mcp`) and shared `recapFormat`                                            |
