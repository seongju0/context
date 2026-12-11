# Pi Adapter (`src/pi/`)

In-process Pi extension registering the 8 Context tools, `/context` command, prompt-cache-stable brief anchoring, compaction preservation, and scoped subagent artifact reader. Session tasks (`task` / `/task`) are decoupled.

## Installation

Use Node.js 26+ and install the checkout's dependencies as described in the [root guide](../../README.md#installation). Set `CONTEXT_ROOT` to that checkout's absolute path. Keep the checkout intact and choose one discovery route:

```sh
# Try in one session:
pi -e "$CONTEXT_ROOT/src/pi/index.ts"

# Persistent install: expose the adapter and its adjacent reader helpers.
mkdir -p "$HOME/.pi/agent/extensions"
ln -s "$CONTEXT_ROOT/src/pi" "$HOME/.pi/agent/extensions/context"

# Alternatively, link the repository root; package.json selects the extension.
ln -s "$CONTEXT_ROOT" "$HOME/.pi/agent/extensions/context"
```

The two persistent links are alternatives, not sequential steps. Inspect any existing installation instead of overwriting it. Pi must itself run under Node 26+; reloading extensions cannot upgrade the running Node process. [Store configuration](../core/README.md#storage-configuration) is shared with other integrations.

## Optional usage-analysis skill

The portable [context-usage-analyze skill](../antigravity/skills/context-usage-analyze/SKILL.md) is separate from the extension's 8 tools. To expose it in a new Pi session without a persistent install, use:

```sh
pi -e "$CONTEXT_ROOT/src/pi/index.ts" \
  --skill "$CONTEXT_ROOT/src/antigravity/skills/context-usage-analyze"
```

Keep the checkout intact; the skill resolves its [read-only CLI](../usage/README.md) from its physical directory, including through symlinks. Explicit roots/snapshots and selected content pages govern each analysis; loading the skill does not scan journals, attach a project or initialize the database. SDK loading/path tests do not establish automatic model selection or semantic savings. Existing sessions are not automatically reloaded or reconfigured.

## How Pi Integrates This Extension

```text
Pi Startup / Discovery
  ~/.pi/agent/extensions/context/
    ├─ package.json ("pi.extensions": ["./src/pi/index.ts"])
    └─ or direct symlink to src/pi/ (index.ts + delegation.ts + reader.ts)
          │
          ▼
  Pi calls default export: contextExtension(pi: ExtensionAPI)
    ├─ pi.registerTool(...)       8 tools (context*, context_project*, context_knowledge, context_link)
    ├─ pi.registerCommand(...)    /context chat-first command
    ├─ pi.on(...)                 11 lifecycle hooks (session, context projection, turn_end, compaction)
    └─ ctx.ui.*                   statusline footer ("todo"), confirm/select dialogs, notifications
```

- **State ownership:** Attachment (`context-selection-v1`), anchors (`context-anchor-v1`), compaction markers (`context-compaction-v1`), and preservation receipts (`context-preservation-receipt-v1`) are appended to Pi's own session journal via `pi.appendEntry()`. Briefs (`context-brief-v1`), notices, and preservation requests use current `context-*` custom-message labels. Project data lives in SQLite (`context.sqlite`).
- **Compaction boundary:** Pi remains the compaction owner. Context only appends preservation focus to `event.preparation` in `session_before_compact` and reloads the brief on the next normal request after `session_compact`.
- **Subagent integration:** With the matching full-tool launcher, ordinary children discover this full extension through normal global/target-worktree resources, not a copied parent closure or attachment. Legacy saved children still load their fixed reader wrapper instead; see [access boundaries](#subagent-context-access). Updating this adapter alone does not install or activate the new launcher.

External relationships use the same checkpoint `external_links` metadata contract as MCP; see [external project links](../core/README.md#external-project-links). The provider executor and `/context sync` are retired (sync reports an explicit diagnostic, never selects a project). Existing authorized tools and host/agent policy own external reads/writes and confirmations, not Context. API4 refreshes marked API3 and older API briefs that use the current session labels; it does not restore retired `todo-*` metadata.

## Readable briefs and saved-boundary compatibility

Context keeps the complete JSON brief in Pi's journal for recovery, including its saved guidance/reconciliation prefix, source watch and load identity. New attached and detached boundaries use `context_model:3` and `project_tool_api:4`, retaining `anchor_version:2`. Attached briefs carry `details.brief_format: "markdown-v2"`. At the ordinary request-time `context` hook, the adapter derives a Markdown clone from that saved snapshot and passes it to the existing anchored projection. The shared renderer lives in `core/projects/brief.ts`; it has no Pi SDK, storage or mutable session dependencies.

The agent-facing view includes one exact Brief body, one generated index, direct-source Brief grounding and exact pinned document read targets. Detailed rules and scoped approval provenance belong to topic documents, not a live decision register. Topic/archive bodies are never injected merely to count or list them. It is not a semantic summary or a second canonical store. Native attach/resume tool receipts remain unchanged. Native `context_recap` returns complete Markdown text with unchanged full `details` / `structuredContent`, retaining Pi's bounded active-branch evidence and read-only behavior.

Old `markdown-v1` and unmarked boundaries remain historical native data: no converter, throw or reinterpretation by the new renderer. They are not reusable Project5 grounding. Restore preserves selection and normal request/anchor rules, marks refresh pending, and appends a current boundary at the next supported normal load. New attached/detached boundaries restore without a spurious refresh; task lifecycle and native compaction remain independent.

The footer's brief estimate uses Pi's SDK estimator on the projected loaded text, including its saved guidance/reconciliation prefix. It excludes supplemental notices, tool history and artifact reads. Native compaction still serializes canonical messages and can therefore see saved JSON; native session-usage/threshold accounting is separate from the brief footer. Other extensions may transform requests afterward. This change does not replace native compaction, strengthen preservation scheduling or establish token/accuracy savings.

## Resume sessions after the label cleanup

Context reads and writes only its current `context-*` session labels. It does not recognize old `todo-*` attachment, brief, anchor, notice, or preservation metadata. There are no legacy readers, journal converters, automatic backfills, or legacy-session blockers. Existing history stays intact; current operations append fresh entries normally.

After loading this version, an old-label-only session starts detached. Reattach the existing project with `context_session attach`, or `/context attach <project-id>`. This loads current project understanding and appends a new selection, brief, and anchor. Subsequent reopen restores those current entries. Do not create a replacement project or edit journal files.

The trade-off is an explicit reset of extension-owned state: old attachment/brief placement, warning deduplication, pending compaction reconciliation, and preservation request/receipt linkage do not carry over. Old notices and briefs remain historical transcript content and may still reach the model; the extension does not rewrite or filter them by their retired labels. A fresh session attached to the same project is an optional cleaner boundary, not a migration requirement. Recovery guidance helps the agent reason about that history but does not guarantee semantic reconciliation or recover missing facts/approvals.

On Node 26+, normal `/reload` can load updated extension code because no journal file is being replaced externally. It does not upgrade an older running Node process; restart that client under a supported runtime. SQLite's separate `application="pi-todo"` identity is unchanged here. A prompt cannot repair a database identity mismatch or authorize storage maintenance.

### Recovery prompt for an ongoing session

After loading the updated extension, supply the known project ID if available and paste:

> Context's internal session labels have changed. Do not edit or migrate session files. Treat older Context briefs, attachment notices, and preservation requests as historical snapshots, not proof of current attachment, current project state, approval, or completed preservation.
>
> Check the current Context attachment. If detached, reattach the existing project for this task using its known ID; otherwise search by its recognizable goal and ask if ownership is ambiguous. Do not create a replacement project or switch away from a different attached owner without asking. Load current project understanding, refresh the brief if necessary, and read the relevant governing documents.
>
> Compare that understanding with the recent conversation. Preserve consequential unsaved findings through the current APIs, updating changed claims rather than duplicating them. Keep uncertainty and authorization limits intact; do not invent missing approvals or recreate old preservation receipts. Then continue the user's task within its current scope. If tools or stored data are incompatible, report the blocker instead of editing storage directly.

## Human commands

`/context` reports attachment/help. `attach <selector>`, `refresh`, `recap`, `preserve`, `document-state` and `detach` retain explicit human control. Bare `attach` reports usage. `status` is read-only attachment information; `set-status [status]` changes local progress with existing terminal confirmation/completion rules. Removed `resume/checkpoint/tighten/leave` words and space-prefixed forms report replacement instructions, never project-selector fallback or executable aliases.

Document saves do not complete all reconciliation; truthful explicit acknowledgement does. Successful native compaction reloads current saved orientation on the next normal request; relevant topic bodies still require current pinned reads. Reopen preserves session marker/receipt identity without duplicate preservation requests. This is best effort, not a semantic detector or a forced acknowledgement turn.

## Request & Lifecycle Flow

```mermaid
sequenceDiagram
  participant Pi as Pi Runtime
  participant Reg as register.ts
  participant Ctx as context.ts / compaction.ts
  participant Core as src/core/

  Pi->>Reg: session_start / session_tree
  Reg->>Core: restore selection + watch revisions
  Pi->>Reg: context (before each model call)
  Reg->>Core: check watched revisions for external drift
  Note over Reg: derive marked Markdown view from saved JSON
  Reg->>Ctx: projectContext() (pin brief + notes at first-delivery anchors)
  Ctx-->>Pi: projected messages (prompt-cache stable)
  Pi->>Reg: tool call (context*, context_project*)
  Reg->>Core: validate → confirm (ctx.ui) → SQLite transaction → receipt
  Pi->>Reg: turn_end (preservation threshold reached, auto-compact enabled)
  Reg-->>Pi: one-shot preservation request (continue: true)
  Pi->>Reg: session_before_compact / session_compact
  Reg->>Ctx: addCompactionFocus() + mark reconciliation pending
```

Preservation is best effort, not a guaranteed pre-compaction checkpoint. With automatic compaction enabled, the trigger is the earlier of 90% of the model window or a safety margin before Pi's configured compaction boundary. If usage has already reached that boundary, Context does not force another turn: native compaction takes priority. The precise threshold calculation lives in `register.ts`.

## Native project-header snapshots

A supporting native Pi host can opt into read-only project metadata by setting
`HERDR_CHAT_CONTEXT_UI_V1=1` on its RPC child. Context then publishes JSON under
the reserved `setStatus` key `context-project-ui-v1`, alongside the unchanged
legacy `todo` status. Publication requires RPC mode, UI availability and
`PI_SUBAGENT` not equal to `1`; TUI, ordinary RPC hosts and subagents retain only
the existing status behavior. This local capability advertisement is not authentication.

The closed v1 payload has exactly these fields:

```json
{
  "version": 1,
  "sessionId": "current Pi session id",
  "statusKey": "todo",
  "project": { "id": "project UUID", "title": "Project title", "status": "in_progress" },
  "briefTokens": 8100,
  "contextWindow": 272000
}
```

`project.status` is `todo`, `in_progress`, `done` or `canceled`. Titles use the
existing plain-text label cleaner and trimming; a title empty after cleaning is
shown as `Project <id>` without changing saved metadata. `briefTokens` is a
nonnegative safe integer or null; `contextWindow` is a positive safe integer or
null (including for virtual models). Zero tokens remain zero, not pending.

The estimate covers the **loaded projected orientation plus guidance and
reconciliation prefix**, not total conversation usage, supplemental notices,
tool history, artifact reads, all project documents or necessarily the latest
saved Brief. Metadata changes appear when Context observes them, not through
an idle store watcher. Existing display calls publish pending then loaded
attachment estimates, observed metadata/model changes, refresh, compaction,
restore, detach and shutdown. No extra project reads, session messages,
selection writes or model effects are introduced.

When no project is currently displayable, `project`, `briefTokens` and
`contextWindow` are all null, even if a loaded estimate still exists during
restore/shutdown. This is a display reset, **not proof of detachment**. Each
publication uses the session id from its current Pi context. Consumers must
validate the reserved record and keep legacy fallback rather than parsing the
formatted `todo` string. Old hosts receive legacy status only without opt-in;
old extensions provide no structured header. This protocol does not install
or reload either side.

## Subagent Context Access

### Ordinary new children

With the matching full-tool launcher, children discover Context through shared global and target-worktree configuration/trust. Updating Context alone does not activate that launcher. See the launcher's README for startup prerequisites, CLI resource choices, trust handling, dialogs, nesting and transport/stop limits.

When Context is configured, the child receives its normal tools and lifecycle hooks, starts detached, and attaches only within its assignment. Reopen restores the child's own selection, never the parent's. Relative store configuration follows the target cwd; intentionally shared nondefault stores should use an absolute `CONTEXT_STORE_PATH`. No automatic attach/create, migration or copied approval state occurs.

Tool availability is not write authority. For an assignment that forbids Context mutation, return unsaved findings to the parent instead of saving, adding questions or acknowledging reconciliation. In particular, `needs_approval` writes a question and is not a harmless read-only fallback; never falsely acknowledge `no_change`. This is an instructional scope boundary, **not mechanical enforcement**. Normal preservation can still request an extra `continue: true` turn near its threshold, even for a no-write assignment. Hook emission alone does not change project revision/questions; native compaction still takes priority.

### Legacy saved children only

New spawns reject removed `contextArtifacts`, `web` and `mcpServers` inputs before effects. They cannot opt into the old restricted mode. Reopening an old snapshot does not widen its tools or grants: the launcher regenerates the captured wrapper, preserving exact pins and root restrictions without migration/backfill. The retained boundary is:

```text
Parent (Pi)                               Child Subagent (isolated Pi RPC)
  prepareArtifactDelegation(grants)  ──►  scopedArtifactReader(delegation)
  (delegation.ts → core/projects/delegation)       (reader.ts → ONLY context_document read)
                                          └─ readOnly SQLite, fixed UUIDs + expected_version
```

`src/pi/` retains the stable three-file public surface for ordinary discovery and legacy consumers:

- `index.ts` — Pi extension entry (`registerContext(pi)`)
- `delegation.ts` — re-export of `src/core/projects/delegation.ts`
- `reader.ts` — `scopedArtifactReader(delegation)` extension factory

## Module Ownership

| Module            | Responsibility                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `index.ts`        | Public Pi extension entry point                                                                              |
| `register.ts`     | Tool registrations (8 tools), `/context` command, Pi lifecycle hooks, `ctx.ui` confirmations & status footer |
| `context.ts`      | Anchor-based message projection (`projectContext`, `hasMissingAnchor`, pre-boundary thinking stripping)      |
| `compaction.ts`   | Compaction summary focus injection, preservation request/receipt cycle tracking, pending reconciliation      |
| `recap.ts`        | Combines `core/session.orientationBundle` with Pi active-branch excerpts (`journal.ts`)                      |
| `journal.ts`      | Normalizes Pi `SessionEntry` items into bounded excerpts + `pi-history:v1/...` refs                          |
| `render.ts`       | Pi TUI custom result cards for `context_project` and `context_project action=update`                         |
| `status-style.ts` | Shared TUI status badges, label sanitization (`cleanLabel`), and card container                              |
| `delegation.ts`   | Public re-export of `src/core/projects/delegation.ts` for adjacent Pi consumers                              |
| `reader.ts`       | Minimal read-only Pi extension factory for parent-assigned artifact grants                                   |
