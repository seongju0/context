# Core domain (`src/core/`)

Node.js 26+ (`node:sqlite`) owns project memory, reusable knowledge and relationships without host SDK/UI dependencies. Pi and MCP share these operations; Antigravity uses MCP.

## Storage configuration

Default: `~/.local/share/context/context.sqlite`. `CONTEXT_STORE_PATH` accepts a directory or explicit `.sqlite` / `.db` path. Ordinary `withRead` can initialize a missing store. `withExistingRead` requires an existing supported store and initializes no domain data; SQLite may manage WAL/SHM sidecars. Never use the default store for synthetic checks.

## One information owner

```text
Project metadata       identity / goal / status / questions / prerequisites / external links
Intrinsic Brief        concise current understanding and uncertainty, with pointers
Topic documents        detailed rules / rationale / alternatives / scoped approval provenance
Source archive         exact pre-cutover owner JSON, historical and immutable
Native history / QA    execution receipts
```

Project5 has no live current_state, evidence, decisions, references, next_actions or artifacts array. There is no approval register or typed decision query. Authored agreement prose is useful provenance, not enforcement of arbitrary prose or permission to act. A changed outcome requires actual user evidence or native Pi confirmation; core stamps only the current outcome's optional `outcome_approval` scalar. Unrelated writes preserve it. Knowledge/link maintenance retains independent current-request authority gates.

## SQLite schema4 / Project5 invariants

Exact DDL, WAL, `user_version=4`, `context_model=5` and `application="pi-todo"` are validated. The application identity is intentionally unchanged.

| Table                                       | Ownership                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `owners`                                    | Canonical Project5 metadata JSON, keyed by UUID                                             |
| `project_documents`                         | Owner/document identity, stable ordinal, role, format, metadata and current version pointer |
| `project_document_revisions`                | Immutable `(owner_id,document_id,version)` body BLOBs and UTF16 character counts            |
| `retained_legacy_files`                     | Exact retained source/history bytes, not runtime fallback                                   |
| `knowledge_entries` / `knowledge_revisions` | Independently versioned reusable knowledge                                                  |
| `context_links` / `context_link_revisions`  | Associations and their history                                                              |
| `context_operations`                        | Knowledge/link session-key digest receipts                                                  |
| `store_metadata`                            | Schema/application/provenance markers                                                       |

Document ordinals are nonnegative and unique per owner. Brief is ordinal0 and exactly one per project; SQL enforces at most one and domain validation enforces existence. Composite current-pointer/revision foreign keys include owner AND document identity. Metadata and body/pointer/ref/owner revision changes commit or roll back together. `Located.documents` is SQL-derived metadata, never a stored JSON catalog.

## Read, load and edit

`projects/session.ts` owns `projectReadView` for active/full project reads. `context_project read` defaults full; regenerated discovery/link targets explicitly use active. Shared per-action validators in `projects/inputs.ts` reject irrelevant project/document fields in both adapters before reads/UI; consent and exact accepted replay remain with domain owners. Orientation context_model3 is `{selected,project:{directory,context,dependency},brief,document_index,grounding,prerequisites,links,watch}`. Exactly one selected Brief descriptor/body is inline; its body is not duplicated in project.context. The generated index includes only explicitly enrolled, non-hidden current topics plus the selected owner's immutable archive descriptor when present. Removing a ref removes topic enrollment. Own intrinsic Brief is not repeated in the index. Archive is a labelled historical descriptor exception, not a current governing topic.

Direct project-grounding loads only that source's compact metadata and Brief in one hop, not its topics/archive/neighbors. Topic counts use stored revision metadata, not body reads. `projects/brief.ts` renders complete deterministic Markdown with safe literal blocks and residual metadata; it does not summarize, infer approval or choose different sources. Recap is read-only saved orientation plus bounded host-owned session evidence, not live verification or automatic progress prose.

Descriptors are source-qualified: `{source_owner_id,artifact_id,role,kind,format,title,description,lifecycle,required,version,chars,applies_to,read_only,read}`. Versions are opaque; `.md` tokens do not imply physical files or content type. Character pages stay at most12000 characters, with pinned continuations; line reads require current expected_version on every page and return hash anchors.

- New topics require title/kind/description/lifecycle/required/body; new kind is research/design and applies_to is empty if supplied. Topic bound200 excludes intrinsic roles.
- Every existing update requires current owner revision AND expected_version, including metadata-only/full-body updates. Omitted metadata stays unchanged. Omit kind for Brief or to preserve an imported historical kind.
- body/body_edits are exclusive. Anchored edits use original nonoverlapping ranges; Brief/topic authoring bound remains100000 characters. Brief cannot be hidden, retired or weakened from current/required.
- Archive is migration-only, JSON and immutable. Its exact source body may exceed100000 characters: preservation exception, NOT larger editable bounds or a generic archive authoring API.
- Compact save receipt is flat `{saved:true,revision,artifact_id,version,status?}`; full structured output retains refreshed SQL metadata. saveArtifact returns the affected ID directly, never inferred by list order.
- After uncertain writes inspect current catalog/body before retrying. No automatic rebase, multi-document atomicity or guaranteed undo.

### Chaining confirmed document saves

For two already-read fictional documents A and B under one owner, carry the returned **owner revision** forward while keeping each document's **own opaque pin**. This is caller pseudocode, not a batching API:

```text
catalog = context_project(read, selector=owner)
R = catalog.todo.revision
A, B = select the matching document descriptors from catalog.documents
pinA, pinB = A.version, B.version
read A and B at pinA/pinB, covering the rule and relevant qualifiers
read consequential source lines at those pins to obtain A's and B's hash anchors
receiptA = compact JSON from context_document(
  save, id=owner, revision=R, artifact_id=A.artifact_id, expected_version=pinA,
  body_edits=A's anchored changes)
require receiptA.saved; R1 = receiptA.revision
receiptB = compact JSON from context_document(
  save, id=owner, revision=R1, artifact_id=B.artifact_id, expected_version=pinB,
  body_edits=B's own anchored changes)
require receiptB.saved
read back consequential changed excerpts of A/B at their returned/current pins
```

Ordinary clients consume the compact JSON receipt; Pi codemode callers can instead use the existing full result's `todo.revision` and the matching document's catalog `current_version`. Not every programmatic tool result is the compact JSON object. Never substitute A's returned version for B's pin or decode opaque version filenames into revisions.

An immediate returned revision can replace a redundant owner read only when the caller already has the needed current source/pins and knows of no intervening drift or uncertain effect. Separate saves are not a transaction: B can reject after A succeeds. Preserve A's success; on drift or uncertain effects inspect the current catalog and relevant bodies before deciding or retrying. Never blindly replay a save or assume automatic rebase/undo. A positive receipt proves persistence, not correct semantic targeting.

Read back consequential changed excerpts before handoff, keeping needed scope, negation and approval qualifiers visible locally. This requires neither a saved-body echo nor a whole-store scan or full document reacquisition. Document saves do not acknowledge project-wide reconciliation: after all consequential understanding is reconciled, explicitly acknowledge with the attached owner's id and a truthful reason/explanation.

Question-only `context_project action=read_question` retains bounded revision-pinned reads. Literal search covers metadata/questions and direct explicit Brief/topic sources; archive body is full-view historical provenance only. No reconstructed decision query, FTS or recursive neighbor search. Tighten hides/restores/retires topics; unhiding a reference/superseded topic does not promote lifecycle. Refs remain context_link's responsibility.

## Maintaining current understanding

Topics own detailed rules and reasons; the Brief stays concise with current qualifications and read routes. This is targeted maintenance, not permission to reorganize target-project memory, create a second index or perform size-only cleanup.

Identify the old rule and affected representations, read current pinned sources, then replace or qualify contradicted claims in their owning documents. Preserve reasons, negation, uncertainty and source of agreement. Check changed excerpts before handoff. Literal search is not proof that every affected explanation was found. Direct-source access does not authorize edits to another owner or knowledge library. Consult historical source when current documents do not explain a governing constraint; do not infer currentness/approval, and ask on contradictions.

The format cutover is not thematic reorganization, semantic curation or identical initial exposure: former findings seed a transitional Brief, while former decisions/references remain available in exact archive source. No measured token benefit or model adherence follows from renderer/source tests.

## Checkpoint ordering and consent

Public changes permit title/outcome/status/depends_on/questions/external_links/approval_evidence only. Retired Project4 fields and linear reject before replay or destructuring, even when empty or matching an old digest. Both adapters defer a matching latest key directly to core for exact digest/session replay before stale-revision checks, preview or UI (including question-cap replay). Fresh calls check revision before preview/approval. Core repeats authorization inside the transaction. Pi passes real native session confirmation as an internal eighth checkpoint argument after signal; it never mutates caller changes/digest or fabricates user evidence. MCP needs explicit evidence for changed outcomes. The latest checkpoint slot is not a project history ledger.

## External project links

External relationships remain metadata, not provider execution. Checkpoint external_links uses explicit add/update/remove, stable IDs, at most30 entries, absolute credential-free HTTP(S) URLs and nonblank labels. Tracking requires whole/partial coverage; reference forbids coverage. Omitted scalars remain; observation replaces as a whole, null clears, changed canonical URL clears stale observations unless replaced. Missing observed_at means unknown freshness. No polling, status mapping or external write occurs. After uncertain remote effects inspect the remote system before retrying; a failed memory save never authorizes repeating a remote write.

## Explicit all-project cutover

This is a future separately authorized operational step, not installation or ordinary reads. Source implementation/synthetic tests do not prove live adoption. Coordinate stopped/drained Pi/MCP/direct writers and in-flight hooks; do not auto-discover, interrupt, reload or replace live processes/database paths. If coordination is unavailable, cutover is blocked.

For an existing schema3/Project4 store, explicit Node26+ commands are:

```sh
node src/core/cli/migrate-project-memory.ts inspect --root ROOT
node src/core/cli/migrate-project-memory.ts apply --root ROOT --backup ABSENT_OUTSIDE_STORE_FILE --apply
node src/core/cli/migrate-project-memory.ts verify --root ROOT --backup PREIMAGE_FILE
```

Inspect is existing-only/read-only. Apply reserves a private absent backup, takes a WAL-consistent preimage and compares logical fingerprints under the write lock before transformation. Every source owner gets revision+1 without starting/changing status, deterministic Brief/archive IDs, exact source JSON archive, preserved topic metadata/order/pins/refs and protected knowledge/link/operation/history bytes. Ambiguous unassignable old body history is retained raw rather than guessed/deleted. No invented outcome approval. Exact current targets return already_migrated before reserving backup. Failures before commit roll back; after uncertain or postcommit failure inspect, never blindly reapply/restore. After legitimate new writes the preimage is forensic, not stale rollback. Verify preservation, reconnect supported clients and explicitly load fresh orientation.

The retained older `migrate-external-links.ts inspect/apply/verify` command is frozen schema2/Project3→schema3/Project4 offline conversion with the same explicit root/backup discipline. Chain it THEN the new schema3→4 command before current readers. It is not automatic migration, replay-only compatibility or a current runtime fallback. Schema1/JSON roots and PI_TODO_PATH are not resurrected.

## Module ownership

- `projects/state.ts`: Project5 validation, metadata/questions/outcome consent.
- `projects/storage.ts`: transactional CRUD/checkpoint and latest-key replay.
- `projects/documents.ts`: synchronous SQL document metadata/revision operations inside the caller connection/transaction.
- `projects/artifacts.ts`: public document saves and existing character/line/hash editor.
- `projects/session.ts`, `brief.ts`: shared read views/orientation and pure complete Markdown.
- `projects/delegation.ts`: fixed exact owner/document/current-version grants, existing-only transactions; retained old bytes never satisfy a stale grant.
- `projects/records.ts`, `project-search.ts`, `tightening.ts`: questions, bounded literal search and topic visibility.
- `projects/dependencies.ts`: acyclic prerequisite DAG/readiness, not execution authority.
- `knowledge/library.ts`, `links/links.ts`: independent knowledge/relationship authority and history. Knowledge origin may identify an exact historical committed composite tuple; worker grants remain current-only.
- `discovery/discovery.ts`: shared read-only facade.
- `shared/database.ts`, `operations.ts`, `schemas.ts`, `receipts.ts`, `guidance.ts`: infrastructure and shared tool contracts.
- Frozen legacy codecs and explicit migration modules/CLIs: offline preservation, never ordinary runtime fallback.
