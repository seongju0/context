# Stdio MCP Adapter (`src/mcp/`)

Host-agnostic Model Context Protocol server (`@modelcontextprotocol/sdk`) exposing the 8 host-independent Context tools over stdio. Used by the Antigravity plugin and any generic MCP client.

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
  CORE --> OUT["5. Observe / Save Session\n→ bounded JSON / complete Markdown orientation / page receipt"]
```

- **Approval authority:** Unlike Pi's interactive `ctx.ui.confirm()`, MCP mutations requiring sign-off (`context_knowledge`, `context_link`, direction-changing `context_project action=update`) require explicit current-conversation `approval_evidence`.
- **External relationships:** Both hosts expose the same 8 tools. Use `context_project update` with `changes.external_links` for relationship metadata and useful observations, not provider execution. The Linear tool is retired, with no alias or replacement sync. See [the shared contract and explicit schema2 migration](../core/README.md#external-project-links); existing authorized external tools and host/agent policy own external effects and confirmations.

API4 is an executable catalog cutover, not a store migration. Reconnect/reload the client catalog and explicitly call `context_session refresh` only under coordinated adoption authority. Generic MCP has no native compaction event stream or automatic post-compaction injection guarantee.

## Response Policy

- **Complete orientation:** `context_session` attach/refresh and `context_recap` return complete, sectioned Markdown text with full explanations, source attribution and pinned read targets. Their full canonical JSON values remain in `structuredContent`; text is intentionally no longer JSON-parseable or text-equal to that object. Context does not slice these responses mid-document. Shared rendering lives in `core/projects/brief.ts`; this adapter owns the host guidance/envelope, and `recap.ts` owns bounded transcript collection. Both attachment orientation and recap use context_model3: one exact Brief descriptor/body, one document_index and one-hop direct-source Brief grounding. Topics and the immutable source archive are descriptors only. Recap does not refresh, observe or acknowledge the loaded brief.
- **Other results:** Ordinary JSON displays retain the 45,000-character text limit and truncation notice. Successful mutations use compact text receipts while retaining their full structured results. Record/artifact readers continue returning the same bounded page in text and structured content.
- **Client boundary:** MCP clients own output limits, offloading and model context budgets. Complete server text does not guarantee that a client exposes every field to its model or that the model has read it.

### Loaded-brief estimate

Normal attach/refresh stores `selected_meta.brief_tokens` as a character-based estimate of the shared Markdown brief body (`ceil(chars / 4)`, minimum 1). It excludes host guidance/envelope, recap evidence and later conversation/tool output; it is not provider billing or Pi's SDK token estimator. Observation and recap retain the loaded estimate rather than recomputing current saved context. Existing session estimates are not migrated on installation. Client offloading can further change what reaches the model.

### Project reads and writes

Pi and MCP `context_project read` share active/full project read views with SQL-derived document descriptors, never a JSON catalog. Existing Brief/topic updates require current owner revision and expected_version in every mode; omitted metadata stays unchanged, Brief omits kind, and archives reject writes. Compact artifact receipts are flat `{saved:true, revision, artifact_id, version, status?}`; complete updated structured values retain the SQL catalog.

Checkpoint accepts only metadata/questions/external_links and explicit outcome approval evidence. Both adapters reject retired fields before replay. A matching latest key defers exact digest/session replay to core without preview or UI; fresh calls check revision first. Knowledge and link authority remain separate. Source archives may exceed the 100000-character authoring cap only as immutable migration source, never editable content. Installation/reconnection does not migrate a live store; coordinate explicit all-project cutover separately.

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
