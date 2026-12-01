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
  ├── plugin.json                      → enables plugin & allocates PLUGIN_ROOT + PLUGIN_DATA
  ├── rules/AGENTS.md                  → merged into always-on system rules (memory contract)
  ├── skills/*/SKILL.md                → registered for progressive disclosure (on-demand workflows)
  ├── mcp_config.json                  → spawns ./bin/start-mcp.sh (stdio MCP server, lazy tools via call_mcp_tool)
  ├── hooks.json                       → spawns ./bin/run-node.sh ./hooks/*.ts on lifecycle events (JSON stdin/stdout)
  ├── bin/statusline.sh                → optional Antigravity CLI statusLine script (stacked below default bar)
  └── sidecars/context-status/         → Antigravity 2.0 Desktop Auxiliary Pane UI showing attached Context status
```

| Harness Touchpoint           | Mechanism                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool routing**             | Antigravity exposes plugin MCP tools lazily through `call_mcp_tool({ ServerName: "context_context", ToolName, Arguments })`.                                                                                                                                              |
| **Per-conversation binding** | `PreToolUse` matches `call_mcp_tool\|mcp_tool`, checks `ServerName` contains `"context"`, and returns `overwrite: { Arguments: { ...args, _session_id: conversationId } }` so parallel chats in the same workspace stay isolated.                                         |
| **Brief & drift delivery**   | `attach`/`refresh` returns the brief directly in tool output; `PreInvocation` checks watched SQLite revisions and returns `injectSteps: [{ systemMessage: { systemMessage } }]` when external changes occur (persisted in trajectory, deduplicated via `last_drift_key`). |
| **Shared plugin state**      | Both the MCP server and hook subprocesses receive the same `PLUGIN_DATA` env var and share `$PLUGIN_DATA/sessions/<conversationId>.json` (caching `selected_meta` for instant, zero-SQLite UI reads).                                                                     |
| **Status indicators (UI)**   | **CLI (`agy`)**: configure `statusLine` to run `./bin/statusline.sh` with `stack_with_default: true` (renders only when a project is attached). **Desktop 2.0**: bundled `sidecars/context-status` renders a live Auxiliary Pane card (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`). |
| **Harness-owned concerns**   | Task checklists (`update_steps`), tool approval prompts (`permissions`), compaction, and subagent orchestration remain Antigravity-owned.                                                                                                                                 |

## Plugin Bundle Anatomy

```text
src/antigravity/
├── plugin.json                    # Plugin manifest (name: "context")
├── mcp_config.json                # Launches ./bin/start-mcp.sh (CONTEXT_HOST=antigravity)
├── hooks.json                     # Lifecycle event bindings
├── statusline.ts                  # Antigravity CLI statusLine formatter (fail-open, zero SQLite reads)
├── bin/
│   ├── run-node.sh                # Finds Node.js 26+ (even under minimal macOS GUI PATH)
│   ├── start-mcp.sh               # Physical-path (cd -P / pwd -P) launcher for mcp/server.ts
│   └── statusline.sh              # Physical-path launcher for statusline.ts (works via plugin symlinks)
├── hooks/
│   ├── session-start.ts           # Binds conversationId + transcriptPath + cwd
│   ├── pre-tool-use.ts            # Injects _session_id into Context MCP calls (parallel-chat isolation)
│   ├── pre-invocation.ts          # Checks watched SQLite revisions; injects drift systemMessage once & flags drift
│   └── post-tool-use.ts           # Marks attached session acknowledged=false after file/command edits
├── sidecars/
│   └── context-status/
│       ├── sidecar.json           # Desktop 2.0 Auxiliary Pane web UI sidecar manifest
│       └── server.ts              # Localhost-only HTTP server serving live attached-project status
├── rules/AGENTS.md                # Concise Context memory contract for Antigravity
└── skills/                        # Workflow skills, including portable context-usage-analyze
```

## Read-only usage analysis

The plugin's `skills/` directory also contains [context-usage-analyze](skills/context-usage-analyze/SKILL.md), a portable workflow shared with Pi. Its [standalone Node CLI](../usage/README.md) reads explicitly authorized existing source snapshots; it adds no MCP tool, hook, recording or persistent index. AGY discovery takes separate registry and transcript roots and honors the exact saved `transcript_path`, including compact exports, without probing a sibling full transcript. Current bindings, original operation evidence and host-truncation gaps remain distinct.

The intact plugin checkout supplies the helper at `../../../usage/cli.ts` relative to the **physical** skill directory. Plugin skill discovery is not proof of automatic model activation; loading the skill neither starts an analysis nor grants broader transcript/content access. Existing host/plugin reload is a separate user-controlled operation.

## Brief/index ownership

MCP orientation context_model3 supplies one exact Markdown Brief body, one current-topic document index and direct-source Brief grounding in one hop. Detailed rules/reasons/scoped approval provenance live in owning topics, not a live decision register. Archive source is immutable/on demand and may exceed100000 characters only for exact migration preservation; editable Brief/topic bounds remain100000. Checkpoint owns metadata/questions/external_links, not findings or record writes. Existing topic/Brief updates require a strict pin in every mode; omitted metadata stays unchanged. Shared Markdown and structured values remain complete, subject to host offloading limits.

No new status UI/settings are introduced. Existing cached brief cost remains a character heuristic, not billing or attention. This checkout does not activate itself: writer coordination, explicit all-project migration, reconnect and fresh orientation require separate authority. Format conversion is not semantic curation, identical initial exposure or automatic approval.

## Hook Lifecycle & Request Flow

```mermaid
sequenceDiagram
  participant AGY as Antigravity Host
  participant Hooks as hooks/*.ts
  participant Store as plugin_data/sessions/<convId>.json
  participant MCP as mcp/server.ts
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

## Status Indicators (CLI & Desktop 2.0)

### Antigravity CLI (`agy`) Statusline

Antigravity CLI supports a custom `statusLine` script in `~/.gemini/antigravity-cli/settings.json` (or via `/statusline <path>`). Use `"stack_with_default": true` to keep Antigravity's default status bar and display the attached Context project directly underneath it:

```json
{
  "statusLine": {
    "type": "command",
    "command": "~/.gemini/config/plugins/context/bin/statusline.sh",
    "enabled": true,
    "stack_with_default": true,
    "padding": 0
  }
}
```

- **When attached:** renders `● context · ▶ in progress · r4 · brief ~2.1k (0.2%) · <Project Title>` (plus `⚠ drift` if external changes were detected).
- **When detached:** outputs nothing so the default statusline stays uncluttered.
- **Zero-SQLite / fail-open:** reads only the per-conversation session JSON (automatically discovering `$PLUGIN_DATA/sessions` via `~/.local/state/context/antigravity-sessions-dir.txt`) and always exits `0`.

### Antigravity Desktop (2.0) Auxiliary Pane Sidecar

`sidecars/context-status/sidecar.json` declares a localhost-only Node HTTP sidecar (`ANTIGRAVITY_SIDECAR_WEB_PORT`, strict loopback `Host`/`Origin` validation) targeting `SIDECAR_UI_ENTRYPOINT_AUX_PANE`. By default `/` renders an overview of all active attached Context sessions (title, status, revision, brief size, drift alert, and bookkeeping state); if `?conversationId=<id>` (or `?cascadeId=<id>`) is supplied, it highlights that conversation and lists other attached conversations below. (Live Desktop 2.0 host activation and automatic conversation-ID injection are not yet verified against a live Desktop host.)

## Packaging & macOS GUI Notes

- **Intact checkout required:** Register `src/antigravity` in `~/.gemini/config/plugins.json` or symlink `~/.gemini/config/plugins/context` → `src/antigravity`. Do not copy `src/antigravity` without the parent repo (`start-mcp.sh` resolves its physical directory with `cd -P`/`pwd -P` to reach `../../mcp/server.ts`).
- **Node 26+ discovery:** `bin/run-node.sh` checks `CONTEXT_NODE_BIN`, `PATH`, `/opt/homebrew/bin/node`, `/usr/local/bin/node`, Volta, nvm, fnm, and mise to find a compatible runtime even under a minimal Finder/Dock environment. Set `CONTEXT_NODE_BIN` to an explicit Node 26+ binary when needed.
- **Storage and session configuration:** See the [core store settings](../core/README.md#storage-configuration) and [MCP session settings](../mcp/README.md#configuration). The plugin sets `CONTEXT_HOST=antigravity` and shares `PLUGIN_DATA` between its MCP server and hooks.
- **Fail-open hooks:** All hooks catch errors and return safe defaults (`{}` or `{"decision":"allow"}`) so they never block unrelated Antigravity operations.
