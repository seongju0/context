# Context

Durable project memory, immutable versioned artifacts, and reusable knowledge shared across **Pi**, **Antigravity** (Desktop, CLI, IDE), and any **MCP** host. Requires **Node.js 26+** (`node:sqlite` + native TypeScript).

## Architecture

```mermaid
flowchart LR
  subgraph Hosts
    PI["Pi Host"]
    AGY["Antigravity (Desktop / CLI / IDE)"]
    MCP["Any MCP Client"]
  end

  subgraph Adapters["src/adapters/ & src/antigravity/"]
    PI_A["adapters/pi/\nExtension + Anchoring + Compaction"]
    AGY_P["antigravity/\nPlugin + Hooks + Rules + Skills"]
    MCP_A["adapters/mcp/\nStdio MCP Server + Session Store"]
  end

  subgraph Core["src/core/ (Pure Node 26+, zero host deps)"]
    DOM["Domain, Validation, Schemas, Receipts"]
    DB["SQLite Schema 2 / Project 3 (WAL)"]
  end

  STORE[("~/.local/share/context/context.sqlite")]

  PI --> PI_A --> DOM
  AGY --> AGY_P --> MCP_A --> DOM
  MCP --> MCP_A
  DOM --> DB --> STORE
```

## Harness Integration Matrix

Context stores durable understanding; each harness keeps ownership of execution permissions, task checklists, compaction scheduling, and subagent orchestration.

| Integration Surface | Pi Harness (`adapters/pi/`) | Antigravity Harness (`antigravity/` + `adapters/mcp/`) | Generic MCP Harness (`adapters/mcp/`) |
| --- | --- | --- | --- |
| **Discovery** | `~/.pi/agent/extensions/context` (`index.ts` or `package.json` `pi.extensions`) | `~/.gemini/config/plugins/context` or `plugins.json` (`plugin.json` manifest) | Client MCP config running `node .../adapters/mcp/server.ts` |
| **Runtime model** | In-process TypeScript extension (`ExtensionAPI`) | Out-of-process stdio MCP server + synchronous command hooks (`hooks.json`) | Out-of-process stdio MCP server |
| **Session identity** | Pi `sessionManager.getSessionId()` + branch entries (`todo-selection-v1`) | `PreToolUse` hook injects `conversationId` as `_session_id`; state in `$PLUGIN_DATA/sessions/` | `CONTEXT_SESSION_ID` env or process-local `mcp-<uuid>` |
| **Brief & drift** | `pi.on("context")` pins brief at first-delivery anchor & injects drift notes | `attach`/`refresh` returns brief in tool output; `PreInvocation` injects drift `systemMessage` | `attach`/`refresh` returns brief in tool output |
| **Dirty tracking** | `before_agent_start` + `tool_execution_end` | `PostToolUse` hook (`write_file\|edit_file\|run_command`) | Manual `checkpoint` / `ack` |
| **Approval gating** | `approval_evidence` or native `ctx.ui.confirm()` dialog | Current-conversation `approval_evidence` | Current-conversation `approval_evidence` |
| **Recap evidence** | Pi `sessionManager.getBranch()` (`pi-history:v1/...` refs) | Antigravity `transcript.jsonl` (path bound by `SessionStart` / `PreToolUse`) | Store-only orientation |
| **Compaction** | `turn_end` 90% preservation + `session_before_compact` / `session_compact` | Harness-native compaction (no plugin compaction hooks) | Harness-native |
| **Workflow triggers** | `/context` slash command | Bundled progressive-disclosure `skills/` (`context-recap`, `context-checkpoint`, `context-tighten`) + `rules/AGENTS.md` | Model-driven tool calls |

## Documentation Index

| Guide | Scope |
| --- | --- |
| [src/core/README.md](src/core/README.md) | Domain model, SQLite Schema 2 map, compatibility invariants, module table |
| [src/adapters/pi/README.md](src/adapters/pi/README.md) | Pi turn lifecycle, prompt anchoring, compaction, scoped subagent reader |
| [src/adapters/mcp/README.md](src/adapters/mcp/README.md) | MCP request pipeline, cross-host session isolation, transcript recap |
| [src/antigravity/README.md](src/antigravity/README.md) | Plugin anatomy, hook sequence diagram, macOS GUI `PATH` launcher |

## Quick Start

Set `CONTEXT_ROOT` to your checkout's absolute path, for example:

```sh
export CONTEXT_ROOT="$HOME/code/context"
```

All integrations need the intact checkout layout.

### Antigravity (Desktop, CLI, IDE)
Register the intact checkout (do **not** copy `src/antigravity` in isolation — its launcher and hooks import `../../adapters/mcp/` and `../../core/`):

```sh
# Symlink into global plugins directory:
ln -s "$CONTEXT_ROOT/src/antigravity" ~/.gemini/config/plugins/context
```
Or declare it in `~/.gemini/config/plugins.json`:
```json
{ "entries": [{ "path": "/absolute/path/to/context/src/antigravity" }] }
```

### Pi
```sh
# Try in one session:
pi -e "$CONTEXT_ROOT/src/adapters/pi/index.ts"

# Symlink adapter dir (exposes index.ts, delegation.ts, reader.ts):
ln -s "$CONTEXT_ROOT/src/adapters/pi" ~/.pi/agent/extensions/context

# Or symlink repo root (discovered via package.json pi.extensions):
ln -s "$CONTEXT_ROOT" ~/.pi/agent/extensions/context
```
*(Session-local `task` / `/task` is decoupled from this package.)*

### Generic MCP Host
```sh
node "$CONTEXT_ROOT/src/adapters/mcp/server.ts"
```

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `CONTEXT_STORE_PATH` | `~/.local/share/context` (`context.sqlite`) | Store directory or explicit `.sqlite`/`.db` file path |
| `CONTEXT_SESSION_DIR` | `$PLUGIN_DATA/sessions` → `~/.local/state/context/sessions` | Per-conversation MCP/hook session state directory |
| `CONTEXT_SESSION_ID` | *(none)* | Explicit session ID for generic MCP processes |
| `CONTEXT_HOST` | `mcp` (`antigravity` in plugin) | Selects host guidance and workspace-pointer eligibility |
| `CONTEXT_NODE_BIN` | auto-detected Node 26+ | Explicit Node 26+ binary override for GUI launchers |

## Tests

```sh
npm test          # core + mcp + pi (if Pi SDK is installed)
npm run test:core # pure Node 26+ SQLite domain, storage, library
npm run test:mcp  # stdio MCP server + Antigravity hooks/launcher
npm run test:pi   # Pi extension discovery, delegation, projects
```
