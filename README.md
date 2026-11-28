# Context

Durable understanding for AI-assisted work. Context is a TypeScript library with a Pi extension and MCP integrations, so a project can continue across conversations without starting from scratch.

## Why Context

A chat transcript records what happened. Continuing the work needs something more useful: what the goal is, why decisions were made, which constraints still apply, and what remains uncertain.

Context gives that understanding a home outside any one conversation. It helps an agent resume a project, retrieve the reasoning behind a decision, and keep a specification current instead of repeatedly reconstructing it from old messages.

## What it keeps

- **Projects:** goals, findings, decisions, open questions, and prerequisites for an independent outcome.
- **Artifacts:** substantial research and design documents, with immutable revisions and version-pinned reads and edits.
- **External links:** tracker-agnostic relationship metadata and recorded observations; agents use existing authorized tools for external actions. Context never fetches or synchronizes providers.
- **Knowledge:** reusable understanding maintained separately from projects, with its own sources, scope, and history. Creating or promoting knowledge requires an explicit user request.

Projects can refer to required context and link to related work. Links are navigation—not inherited ownership, permission, or automatic status rollups.

## How it works

```text
Find a project → Attach its saved understanding → Read relevant sources
                         ↑                              ↓
                    Resume later ← Preserve what changed
```

1. **Find and attach.** Discover an existing project before creating another. Attaching loads its current brief and direct required-context references; it does not start implementation.
2. **Read progressively.** Follow search results and document references when detail is needed, rather than loading every document or linked project. Version pins keep multi-page reads and targeted edits tied to the source you inspected.
3. **Preserve understanding.** Update conclusions, reasons, constraints, and substantial documents when they change—not a per-turn diary. Reconcile outdated claims rather than append conflicting corrections.
4. **Continue elsewhere.** Another conversation can attach the same project and consult its saved sources. Each conversation keeps its own attachment and execution state.

The library owns validation, revision checks, history, and transactional storage in local SQLite (`~/.local/share/context/context.sqlite` by default). Host adapters expose its tools and connect them to their conversation lifecycle. Your harness still owns execution permissions, task checklists, compaction, and subagent orchestration. Saved context is evidence, not permission or a guarantee that an agent will follow it correctly.

## Installation

Requires **Node.js 26+**. Keep the checkout intact; adapters import the shared library.

```sh
export CONTEXT_ROOT="$HOME/code/context" # your checkout's absolute path
cd "$CONTEXT_ROOT"
npm ci
```

Choose the integration you need:

- **Pi — try in one session:** `pi -e "$CONTEXT_ROOT/src/pi/index.ts"`. See the [Pi guide](src/pi/README.md#installation) for a persistent install.
- **Antigravity — register the plugin:**
  ```sh
  mkdir -p "$HOME/.gemini/config/plugins"
  ln -s "$CONTEXT_ROOT/src/antigravity" "$HOME/.gemini/config/plugins/context"
  ```
  See the [plugin guide](src/antigravity/README.md) for host configuration.
- **Other MCP clients — configure this stdio command:** `node "$CONTEXT_ROOT/src/mcp/server.ts"`. See the [MCP guide](src/mcp/README.md#configuration) for session configuration.

## Development

```sh
npm run check # lint, formatting, types, and available test suites
```

Tests favor complete caller-to-outcome workflows with real SQLite and internal collaborators. See [testing patterns](tests/README.md) for the end-to-end approach, suite boundaries, and Pi SDK setup.

For library interfaces, storage configuration, and module ownership, see the [core guide](src/core/README.md).
