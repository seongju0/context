# Context

Durable understanding for AI-assisted work. Context is a TypeScript library with a Pi extension and MCP integrations, so a project can continue across conversations without starting from scratch.

## Why Context

A chat transcript records what happened. Continuing the work needs something more useful: what the goal is, why decisions were made, which constraints still apply, and what remains uncertain.

Context gives that understanding a home outside any one conversation. It helps an agent resume a project, retrieve the reasoning behind a decision, and keep a specification current instead of repeatedly reconstructing it from old messages.

## What it keeps

- **Projects:** identity, goal, status, open questions, prerequisites and qualified external relationships.
- **Brief and documents:** one canonical Markdown Brief for concise understanding, topic documents for detailed contracts/reasons/approval provenance, and a generated source-qualified index. SQL owns metadata and immutable body revisions; project JSON has no duplicate catalog or decision register.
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

## Tools available to the agent

The Pi extension and the MCP server used by the Antigravity plugin expose the same 11 tools:

| Tool                         | Purpose                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `context`                    | Discover projects and reusable knowledge; attach, refresh, or detach a project.                       |
| `context_project`            | Create, list, search, and inspect projects; manage attachment and prerequisites.                      |
| `context_project_recap`      | Gather read-only grounding for a project status recap.                                                |
| `context_project_search`     | Search project metadata, questions and enrolled document text.                                        |
| `context_project_record`     | Read one saved question in bounded, revision-pinned pages.                                            |
| `context_project_checkpoint` | Save metadata, questions, prerequisites and external links; outcome changes require consent.          |
| `context_project_artifact`   | Read Brief/topic/source documents; maintain Brief/topics with strict version pins and anchored edits. |
| `context_project_tighten`    | Maintain topic visibility through explicit hide/restore/retirement.                                   |
| `context_project_ack`        | Record that reconciliation needs no change, or that approval is needed.                               |
| `context_knowledge`          | Explicitly create and maintain reusable knowledge, including review, supersession, and history.       |
| `context_link`               | Maintain internal associations and required-context references.                                       |

The tools advertise their parameter schemas and permission requirements to the agent. Pi also supplies the human-facing `/context` command; it is not another agent tool. Session tasks, session-history search, and subagent orchestration belong to separate extensions. External links are checkpoint metadata, not a provider-sync capability.

Delegated children using the optional [scoped reader](src/pi/README.md#subagent-scoped-reader-boundary) receive only assigned, version-pinned artifact reads—not the full tool set. See the [Pi guide](src/pi/README.md), [Antigravity plugin guide](src/antigravity/README.md), and [MCP guide](src/mcp/README.md) for host-specific setup and lifecycle behavior, and the [core guide](src/core/README.md#maintaining-current-understanding) for an example of keeping saved understanding current.

## Format and activation boundary

This checkout targets SQLite schema4 / Project5 and orientation `context_model:3`. Source implementation and synthetic checks do not mean an installed client or live store has adopted it. Ordinary reads never migrate older stores. Existing schema2 stores must use the retained explicit schema2→3 external-links command, then the explicit schema3→4 project-memory command; intermediate schema3 is not a current-runtime fallback. See the [cutover guide](src/core/README.md#explicit-all-project-cutover).

Migration is clean **format**, not semantic curation or identical initial exposure: former findings seed the Brief; exact pre-cutover owner JSON becomes an immutable, on-demand source archive. Its body may exceed 100000 characters solely as migration-preserved source, never as an increase to editable Brief/topic bounds. Read historical source when current documents do not explain a governing constraint; do not infer currentness or approval, and ask on contradictions.

## Installation

Requires **Node.js 26+**. Keep the checkout intact; adapters import the shared library.

```sh
export CONTEXT_ROOT="$HOME/code/context" # your checkout's absolute path
cd "$CONTEXT_ROOT"
npm ci
```

Choose the integration you need:

- **Pi — try in one session:** `pi -e "$CONTEXT_ROOT/src/pi/index.ts"`. See the [Pi guide](src/pi/README.md#installation) for a persistent install. Existing sessions with retired `todo-*` metadata use [explicit reattachment and recovery guidance](src/pi/README.md#resume-sessions-after-the-label-cleanup), not journal conversion.
- **Antigravity — register the plugin:**
  ```sh
  mkdir -p "$HOME/.gemini/config/plugins"
  ln -s "$CONTEXT_ROOT/src/antigravity" "$HOME/.gemini/config/plugins/context"
  ```
  See the [plugin guide](src/antigravity/README.md) for host configuration.
- **Other MCP clients — configure this stdio command:** `node "$CONTEXT_ROOT/src/mcp/server.ts"`. See the [MCP guide](src/mcp/README.md#configuration) for session configuration.

## Read-only usage analysis

The optional [Context usage-analysis skill](src/antigravity/skills/context-usage-analyze/SKILL.md) discovers project-associated Pi/Antigravity sessions, analyzes explicitly selected native snapshots and pages selected evidence. Its [standalone Node CLI](src/usage/README.md) needs no MCP connection or new recording. Roots/files and content reads remain explicitly scoped; partial history, copied work and native usage are not universal efficiency or billing proof. This adds no advertised Context tools or persistent transcript index. See the host guides for skill discovery; loading/discovery is separate from running an analysis.

## Development

```sh
npm run check # lint, formatting, types, and available test suites
```

Tests favor complete caller-to-outcome workflows with real SQLite and internal collaborators. See [testing patterns](tests/README.md) for the end-to-end approach, suite boundaries, and Pi SDK setup.

For library interfaces, storage configuration, and module ownership, see the [core guide](src/core/README.md).
