# Pi Adapter (`src/pi/`)

In-process Pi extension registering the 11 Context tools, `/context` command, prompt-cache-stable brief anchoring, compaction preservation, and scoped subagent artifact reader. Session tasks (`task` / `/task`) are decoupled.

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

## How Pi Integrates This Extension

```text
Pi Startup / Discovery
  ~/.pi/agent/extensions/context/
    ├─ package.json ("pi.extensions": ["./src/pi/index.ts"])
    └─ or direct symlink to src/pi/ (index.ts + delegation.ts + reader.ts)
          │
          ▼
  Pi calls default export: contextExtension(pi: ExtensionAPI)
    ├─ pi.registerTool(...)       11 tools (context*, context_project*, context_knowledge, context_link)
    ├─ pi.registerCommand(...)    /context chat-first command
    ├─ pi.on(...)                 11 lifecycle hooks (session, context projection, turn_end, compaction)
    └─ ctx.ui.*                   statusline footer ("todo"), confirm/select dialogs, notifications
```

- **State ownership:** Attachment (`todo-selection-v1`), anchors (`todo-context-anchor-v1`), compaction markers (`todo-compaction-v1`), and preservation receipts (`todo-preservation-receipt-v1`) are appended to Pi's own session journal via `pi.appendEntry()`. Project data lives in SQLite (`context.sqlite`).
- **Compaction boundary:** Pi remains the compaction owner. Context only appends preservation focus to `event.preparation` in `session_before_compact` and reloads the brief on the next normal request after `session_compact`.
- **Subagent integration:** Pi's `subagent` extension imports `delegation.ts` (to prepare/validate grants in the parent) and generates a per-child wrapper pointing at `realpath(reader.ts)`, which Pi loads into the child RPC process instead of the full `index.ts`.

External relationships use the same checkpoint `external_links` metadata contract as MCP; see [external project links](../core/README.md#external-project-links). The provider executor and `/context sync` are retired (sync reports an explicit diagnostic, never selects a project). Existing authorized tools and host/agent policy own external reads/writes and confirmations, not Context. API2 refreshes old anchored briefs through the existing lifecycle without rewriting journals, selection IDs or task state.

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

## Subagent Scoped Reader Boundary

```text
Parent (Pi)                               Child Subagent (isolated Pi RPC)
  prepareArtifactDelegation(grants)  ──►  scopedArtifactReader(delegation)
  (delegation.ts → core/projects/delegation)       (reader.ts → ONLY context_project_artifact read)
                                          └─ readOnly SQLite, fixed UUIDs + expected_version
```

`src/pi/` exposes the stable three-file public surface expected by Pi and `subagent`:

- `index.ts` — Pi extension entry (`registerContext(pi)`)
- `delegation.ts` — re-export of `src/core/projects/delegation.ts`
- `reader.ts` — `scopedArtifactReader(delegation)` extension factory

## Module Ownership

| Module            | Responsibility                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `index.ts`        | Public Pi extension entry point                                                                               |
| `register.ts`     | Tool registrations (11 tools), `/context` command, Pi lifecycle hooks, `ctx.ui` confirmations & status footer |
| `context.ts`      | Anchor-based message projection (`projectContext`, `hasMissingAnchor`, pre-boundary thinking stripping)       |
| `compaction.ts`   | Compaction summary focus injection, preservation request/receipt cycle tracking, pending reconciliation       |
| `recap.ts`        | Combines `core/session.orientationBundle` with Pi active-branch excerpts (`journal.ts`)                       |
| `journal.ts`      | Normalizes Pi `SessionEntry` items into bounded excerpts + `pi-history:v1/...` refs                           |
| `render.ts`       | Pi TUI custom result cards for `context_project` and `context_project_checkpoint`                             |
| `status-style.ts` | Shared TUI status badges, label sanitization (`cleanLabel`), and card container                               |
| `delegation.ts`   | Public re-export of `src/core/projects/delegation.ts` for adjacent Pi consumers                               |
| `reader.ts`       | Minimal read-only Pi extension factory for parent-assigned artifact grants                                    |
