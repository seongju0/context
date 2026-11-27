# Antigravity Plugin (`src/antigravity/`)

Shared declarative plugin bundle for **Antigravity Desktop (2.0)**, **Antigravity CLI (`agy`)**, and **Antigravity IDE**. The automated tests exercise hook subprocesses and launchers, not every host's plugin discovery and hook delivery.

## Installation

Prepare the intact checkout and its dependencies using the [root guide](../../README.md#installation), with `CONTEXT_ROOT` set to its absolute path. Register the plugin with a symlink:

```sh
mkdir -p "$HOME/.gemini/config/plugins"
ln -s "$CONTEXT_ROOT/src/antigravity" "$HOME/.gemini/config/plugins/context"
```

Alternatively, declare its absolute path in `~/.gemini/config/plugins.json`:

```json
{ "entries": [{ "path": "/absolute/path/to/context/src/antigravity" }] }
```

Choose one registration method and inspect existing configuration rather than replacing it. The plugin needs the rest of the checkout; copying this directory alone is unsupported.

## How Antigravity Integrates This Plugin

Antigravity (Desktop 2.0, CLI `agy`, and IDE) discovers plugins declaratively from `~/.gemini/config/plugins/<name>/` or `plugins.json` and mounts each component into the agent loop without loading in-process JS:

```text
Antigravity Host (Desktop / CLI / IDE)
  ├── plugin.json        → enables plugin & allocates PLUGIN_ROOT + PLUGIN_DATA
  ├── rules/AGENTS.md    → merged into always-on system rules (memory contract)
  ├── skills/*/SKILL.md  → registered for progressive disclosure (on-demand workflows)
  ├── mcp_config.json    → spawns ./bin/start-mcp.sh (stdio MCP server, lazy tools via call_mcp_tool)
  └── hooks.json         → spawns ./bin/run-node.sh ./hooks/*.ts on lifecycle events (JSON stdin/stdout)
```

| Harness Touchpoint           | Mechanism                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool routing**             | Antigravity exposes plugin MCP tools lazily through `call_mcp_tool({ ServerName: "context_context", ToolName, Arguments })`.                                                                                                                                              |
| **Per-conversation binding** | `PreToolUse` matches `call_mcp_tool\|mcp_tool`, checks `ServerName` contains `"context"`, and returns `overwrite: { Arguments: { ...args, _session_id: conversationId } }` so parallel chats in the same workspace stay isolated.                                         |
| **Brief & drift delivery**   | `attach`/`refresh` returns the brief directly in tool output; `PreInvocation` checks watched SQLite revisions and returns `injectSteps: [{ systemMessage: { systemMessage } }]` when external changes occur (persisted in trajectory, deduplicated via `last_drift_key`). |
| **Shared plugin state**      | Both the MCP server and hook subprocesses receive the same `PLUGIN_DATA` env var and share `$PLUGIN_DATA/sessions/<conversationId>.json`.                                                                                                                                 |
| **Harness-owned concerns**   | Task checklists (`update_steps`), tool approval prompts (`permissions`), compaction, and subagent orchestration remain Antigravity-owned.                                                                                                                                 |

## Plugin Bundle Anatomy

```text
src/antigravity/
├── plugin.json          # Plugin manifest (name: "context")
├── mcp_config.json      # Launches ./bin/start-mcp.sh (CONTEXT_HOST=antigravity)
├── hooks.json           # Lifecycle event bindings
├── bin/
│   ├── run-node.sh      # Finds Node.js 26+ (even under minimal macOS GUI PATH)
│   └── start-mcp.sh     # Physical-path (cd -P / pwd -P) launcher for adapters/mcp/server.ts
├── hooks/
│   ├── session-start.ts # Binds conversationId + transcriptPath + cwd
│   ├── pre-tool-use.ts  # Injects _session_id into Context MCP calls (parallel-chat isolation)
│   ├── pre-invocation.ts# Checks watched SQLite revisions; injects drift systemMessage once
│   └── post-tool-use.ts # Marks attached session acknowledged=false after file/command edits
├── rules/AGENTS.md      # Concise Context memory contract for Antigravity
└── skills/              # Workflow skills: context-recap, context-checkpoint, context-tighten
```

## Hook Lifecycle & Request Flow

```mermaid
sequenceDiagram
  participant AGY as Antigravity Host
  participant Hooks as hooks/*.ts
  participant Store as plugin_data/sessions/<convId>.json
  participant MCP as adapters/mcp/server.ts
  participant DB as context.sqlite

  AGY->>Hooks: SessionStart {conversationId, transcriptPath, cwd}
  Hooks->>Store: save transcript_path + workspace pointer

  AGY->>Hooks: PreInvocation {conversationId}
  Hooks->>Store: load selected + watch[]
  Hooks->>DB: withExistingRead (check watched revisions)
  alt external revision changed
    Hooks->>Store: update last_drift_key
    Hooks-->>AGY: injectSteps: [systemMessage drift notice]
  end

  AGY->>Hooks: PreToolUse (call_mcp_tool | mcp_tool)
  alt Context MCP tool
    Hooks-->>AGY: decision: allow + overwrite Arguments._session_id = conversationId
  end
  AGY->>MCP: tools/call with _session_id
  MCP->>DB: read / write transaction
  MCP->>Store: update selected / watch / acknowledged

  AGY->>Hooks: PostToolUse (write_file | edit_file | run_command)
  Hooks->>Store: if !error && selected → acknowledged = false
```

## Packaging & macOS GUI Notes

- **Intact checkout required:** Register `src/antigravity` in `~/.gemini/config/plugins.json` or symlink `~/.gemini/config/plugins/context` → `src/antigravity`. Do not copy `src/antigravity` without the parent repo (`start-mcp.sh` resolves its physical directory with `cd -P`/`pwd -P` to reach `../../adapters/mcp/server.ts`).
- **Node 26+ discovery:** `bin/run-node.sh` checks `CONTEXT_NODE_BIN`, `PATH`, `/opt/homebrew/bin/node`, `/usr/local/bin/node`, Volta, nvm, fnm, and mise to find a compatible runtime even under a minimal Finder/Dock environment. Set `CONTEXT_NODE_BIN` to an explicit Node 26+ binary when needed.
- **Storage and session configuration:** See the [core store settings](../core/README.md#storage-configuration) and [MCP session settings](../adapters/mcp/README.md#configuration). The plugin sets `CONTEXT_HOST=antigravity` and shares `PLUGIN_DATA` between its MCP server and hooks.
- **Fail-open hooks:** All hooks catch errors and return safe defaults (`{}` or `{"decision":"allow"}`) so they never block unrelated Antigravity operations.
