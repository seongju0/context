# Stdio MCP Adapter (`src/mcp/`)

Host-agnostic Model Context Protocol server (`@modelcontextprotocol/sdk`) exposing the 11 host-independent Context tools over stdio. Used by the Antigravity plugin and any generic MCP client.

## Configuration

After [preparing the checkout](../../README.md#installation), configure your MCP client to run `node /absolute/path/to/context/src/mcp/server.ts` over stdio using Node.js 26+. The client owns process startup and reconnection; the server is not an HTTP endpoint.

| Variable              | Default                                                                             | Purpose                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `CONTEXT_SESSION_DIR` | `$PLUGIN_DATA/sessions` when available, otherwise `~/.local/state/context/sessions` | Per-conversation MCP/hook bookkeeping; separate from the project database      |
| `CONTEXT_SESSION_ID`  | Process-local `mcp-<uuid>` for a generic client                                     | Explicit conversation identity; use distinct IDs for independent conversations |
| `CONTEXT_HOST`        | `mcp`; `antigravity` in the plugin                                                  | Host guidance and eligibility for Antigravity workspace-pointer fallback       |

[Store configuration](../core/README.md#storage-configuration) applies to every host. Sharing the database does not mean sharing conversation identity; see the isolation rules below.

## Request Pipeline

```mermaid
flowchart LR
  IN["tools/call\n(name, rawParams)"] --> VAL["1. Lookup & validate\nadvertised schema\n(incl. _session_id)"]
  VAL --> SID["2. Extract & strip\n_session_id"]
  SID --> SES["3. Resolve SessionState\n(session-store.ts)"]
  SES --> CORE["4. Execute src/core/\n(SQLite transaction)"]
  CORE --> OUT["5. Observe / Save Session\n→ compact JSON / page receipt"]
```

- **Approval authority:** Unlike Pi's interactive `ctx.ui.confirm()`, MCP mutations requiring sign-off (`context_knowledge`, `context_link`, direction-changing `context_project_checkpoint`) require explicit current-conversation `approval_evidence`.
- **External relationships:** Both hosts expose the same 11 tools. Use checkpoint `external_links` for relationship metadata and useful observations, not provider execution. The Linear tool is retired, with no alias or replacement sync. See [the shared contract and explicit schema2 migration](../core/README.md#external-project-links); existing authorized external tools and host/agent policy own external effects and confirmations.

## Session Isolation Matrix

| Host (`CONTEXT_HOST`) | `_session_id` present       | `CONTEXT_SESSION_ID` set | Fallback                                | Shares workspace pointer? |
| --------------------- | --------------------------- | ------------------------ | --------------------------------------- | ------------------------- |
| `antigravity`         | Uses exact `conversationId` | Uses env var             | `_active_<cwdHash>.json` → process UUID | Yes (fallback only)       |
| `mcp` (default)       | Uses exact `_session_id`    | Uses env var             | Process-local `mcp-<uuid>`              | **Never**                 |

> **Concurrency note:** `session-store.ts` writes JSON atomically (temp file + `rename`, mode `0o600`), so files are never torn. Concurrent read-modify-writes from hooks and MCP on the exact same conversation are lockless (last-writer-wins); project data itself is protected by SQLite WAL transactions.

## Module Ownership

| Module             | Responsibility                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `server.ts`        | `@modelcontextprotocol/sdk` stdio server (`createContextMcpServer`), augmented schema validation, tool dispatch                          |
| `session-store.ts` | Per-conversation JSON state (`selected`, `acknowledged`, `watch`, `last_drift_key`, `transcript_path`) shared with hooks                 |
| `recap.ts`         | `mcpRecap()` + bounded `transcript.jsonl` parser (Antigravity step schema + generic JSONL fallback; excludes thinking & system messages) |
