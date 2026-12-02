#!/usr/bin/env node
/**
 * Stdio MCP server exposing the 8 host-agnostic Context tools via `@modelcontextprotocol/sdk`.
 * Validates raw arguments against advertised schemas (including `_session_id`) before dispatch.
 */
import { randomUUID } from "node:crypto";
import {
  validateProjectInput,
  validateDocumentInput,
  validateSessionInput,
} from "../core/projects/inputs.ts";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  applyChanges,
  needsApproval,
  rejectRetiredProject4Changes,
  type Changes,
  type Todo,
} from "../core/projects/state.ts";
import {
  checkpoint,
  configuredRoot,
  create,
  list,
  locate,
  type Located,
} from "../core/projects/storage.ts";
import { readArtifactLines, readArtifactPage, saveArtifact } from "../core/projects/artifacts.ts";
import { searchKnowledge } from "../core/projects/project-search.ts";
import { readRecordPage } from "../core/projects/records.ts";
import { tighten, type TighteningInput } from "../core/projects/tightening.ts";
import {
  projectReadView,
  resumeBundle,
  summary,
  type OrientationBundle,
} from "../core/projects/session.ts";
import {
  literalBlock,
  renderOrientationMarkdown,
  renderRecapMarkdown,
} from "../core/projects/brief.ts";
import {
  guidanceFor,
  projectSetupGuidance,
  projectActionFieldGuidance,
  sessionActionFieldGuidance,
  documentActionFieldGuidance,
  type GuidanceHost,
} from "../core/shared/guidance.ts";
import { dependencyView } from "../core/projects/dependencies.ts";
import { validateContextInput, contextOperation } from "../core/discovery/discovery.ts";
import { validateKnowledgeInput, knowledgeOperation } from "../core/knowledge/library.ts";
import {
  writeLink,
  writeReference,
  listLinks,
  linkHistory,
  validateLinkInput,
} from "../core/links/links.ts";
import { toolSchemas, validateSchema } from "../core/shared/schemas.ts";
import {
  artifactUpsertReceipt,
  checkpointReceipt,
  discoveryMetadata,
  projectMetadata,
  tightenReceipt,
  validateArtifactUpsertParams,
} from "../core/shared/receipts.ts";
import { discoverySummary, search } from "../core/projects/search.ts";
import { preflightOperation, type Authority } from "../core/shared/operations.ts";
import {
  loadSession,
  resolveActiveSessionId,
  saveSession,
  type SelectedProjectMeta,
  type SessionState,
} from "./session-store.ts";
import { mcpRecap, recapFormat } from "./recap.ts";

const hostKind: GuidanceHost = process.env.CONTEXT_HOST === "antigravity" ? "antigravity" : "mcp";
const processFallbackSessionId = `mcp-${randomUUID()}`;

function jsonResult(data: unknown, display: unknown = data) {
  const text = JSON.stringify(display, null, 2);
  return {
    content: [
      {
        type: "text" as const,
        text:
          text.length <= 45000
            ? text
            : `${text.slice(0, 45000)}\n[Display truncated; narrow the query or read in bounded pages.]`,
      },
    ],
    structuredContent:
      typeof data === "object" && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : { result: data },
  };
}

// Orientation has no narrowing or continuation input; keep its text recoverable in full.
function orientationResult(data: unknown, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent:
      typeof data === "object" && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : { result: data },
  };
}

function envelopeResult(data: { brief: OrientationBundle; guidance: string }) {
  const { brief, guidance, ...metadata } = data;
  return orientationResult(
    data,
    [
      "# Host guidance",
      guidance,
      "## Host metadata",
      literalBlock(JSON.stringify(metadata, null, 2), "json"),
      renderOrientationMarkdown(brief),
    ].join("\n\n"),
  );
}

function pageMcpResult<T extends object>(data: T, text: string) {
  const metadata = { ...data } as Record<string, unknown>;
  delete metadata.body;
  delete metadata.text;
  return {
    content: [{ type: "text" as const, text: `${JSON.stringify(metadata)}\n\n${text}` }],
    structuredContent: data as Record<string, unknown>,
  };
}

function withInternalSessionField(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return {
    ...schema,
    properties: {
      ...properties,
      _session_id: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description:
          "Internal host conversation ID injected by Antigravity PreToolUse hook; omit manually.",
      },
    },
  };
}

const toolDefinitions = Object.entries(toolSchemas).map(([name, schema]) => ({
  name,
  annotations: {
    readOnlyHint: ["context_discovery", "context_search", "context_recap"].includes(name),
    destructiveHint: false,
    openWorldHint: false,
  },
  description: (
    {
      context_session:
        "Current host attachment status/attach/refresh/detach/acknowledge. Conclude project bookkeeping for the attached project. no_change means no unsaved understanding remains, including after document saves already made. needs_approval durably records a pending approval question without granting authority. Only attach selects a project; refresh reloads Brief/index. Detach/switch requires reconciliation." +
        " " +
        sessionActionFieldGuidance,
      context_discovery:
        "Discover independent projects and reusable knowledge without attaching or starting work. list defaults to open projects; include_closed includes completed/canceled projects and superseded knowledge. search is bounded literal substring search; scope_project_id includes only own/direct required sources and linked knowledge, not ordinary neighbor bodies. No attachment.",
      context_knowledge:
        "List and read independent knowledge summary/content (up to 12000 characters per content page); list/history limits 1..50. Create or maintain reusable knowledge separately from project checkpoints; never auto-extract, attach, promote or close a project. Mutations need key and actual current-conversation approval_evidence quoting explicit user approval; saved/task-report approvals are not permission. Create fields requires title/summary/scope/explanation. Update scalar fields preserves omissions; explanation_edits are exact unique nonoverlapping original-text replacements. history is read-only.",
      context_link:
        "Explicit associations and project required-context references, not ownership or prerequisites. Mutations require key and actual scoped current-conversation approval_evidence. Endpoint/relation identity is immutable; unlink then create to change it, restore inactive identity by ID. list/history are read-only. Reference edits require project expected_revision.",
      context_project:
        "Project list/search/read/create/update/read_question; no attachment. " +
        projectSetupGuidance +
        " list defaults to open projects; include_done includes done/canceled. search requires query across current titles/goals and all statuses, with optional status/type filters. Case/punctuation-insensitive literal terms must all occur across title/goal; ranks title exact/phrase/all terms, then mixed, then goal-only. No fuzzy matching or document-body search. update owns project metadata only: title, outcome, status, depends_on, questions and external_links. The Brief owns concise understanding; topics own detailed rules, reasons, alternatives and scoped approval provenance. Write those with context_document save, not checkpoint findings or a decision register. Questions save by ID; omit ID to create. Changed outcome requires explicit current-request approval_evidence quoting explicit current-conversation user approval. Saved sign-off never grants execution authority. Current revision and unique retry key required; retry identical key/payload/session after lost response. Exact accepted retries precede stale checks. Meaningful saves start only their not-started project; completion requires transitive prerequisites done. No status rollups/provider calls. external_links use add/update/remove, preserve omissions and require whole/partial coverage for tracking links. Retired findings/evidence/decisions/references/current_state fields are rejected before replay. external_links mutations allow at most 30 links and return external_link_ids for adds. Reference links forbid tracking coverage. Observation is whole-object replacement; null clears. A changed canonical URL clears old observations unless replaced. Metadata and observations never dispatch external tools or change local status from external labels; links grant no external authority. Read defaults full metadata; active excludes inactive material. list/search/read/create never attach. Create requires explicit user intent, title and outcome. Read one saved question as a bounded page (max 12000 characters). record_id and expected_revision are required on every page. Follow exact search/read targets; stale owners require fresh reads. Retired evidence/reference/decision records are not current APIs; read the owning document or immutable source archive." +
        " " +
        projectActionFieldGuidance,
      context_document:
        "Read Brief/topic/archive documents in character pages (max 12000) or pinned line/hash pages. Continue with expected_version; every line read needs it. Create research/design topics or update an existing Brief/topic. Creation requires title, kind, description, lifecycle, required and body; applies_to must be [] if supplied. EVERY existing update requires current revision and expected_version, including full-body/metadata-only updates. Omitted metadata is preserved; omit kind for Brief or to preserve imported kind. body and body_edits are exclusive; edits use original nonoverlapping line-anchor ranges. Authoring input/edited-result limit is 100000 characters; full-body newline normalization may store 100001. Reads preserve imported bytes without applying the authoring cap. Brief stays current/required; migration source archive is immutable and not authorable. Topics enroll only through explicit refs. Compact save receipt is flat saved/revision/artifact_id/version with optional status, not the body; structured output includes SQL catalog. Inspect catalog/body before uncertain-write retry; never rebase. Authored approval is provenance, not execution authority. Maintain topic visibility with current revision and reason. hide adds hidden topics; restore unhides; retire demotes to non-required reference. Unhiding does not promote lifecycle. Brief/archive cannot be hidden/retired. Refs belong to context_link. Findings/decision/reference edits are retired. No deletion, automatic size/age curation, orientation refresh or execution approval. Inspect state before uncertain-write retry. Save alone does not acknowledge reconciliation." +
        " " +
        documentActionFieldGuidance,
      context_search:
        "Bounded literal search of project metadata, questions and explicit one-hop Brief/topic sources. No recursive neighbors or old body revisions. Active view respects topic visibility/current lifecycle. Full view includes historical archive bytes, not reconstructed decision records. Hits carry qualified pinned read targets; historical source is not current agreement. Omit selector for the whole project store. Search is case-insensitive literal substring matching with punctuation preserved; view defaults to active.",
      context_recap: `Read-only saved grounding for attached-project recap; no refresh/write/live verification. ${recapFormat}`,
    } as Record<string, string>
  )[name],
  inputSchema: withInternalSessionField(schema),
}));

export function createContextMcpServer(options?: { root?: string; host?: GuidanceHost }) {
  const root = options?.root ?? configuredRoot();
  const host = options?.host ?? hostKind;
  const server = new Server({ name: "context", version: "0.1.0" }, { capabilities: { tools: {} } });

  function currentSession(explicitSessionId?: string): SessionState {
    const id =
      explicitSessionId?.trim() ||
      resolveActiveSessionId(processFallbackSessionId, process.cwd(), host === "antigravity");
    return loadSession(id);
  }

  function estimateBriefTokens(bundle: OrientationBundle): number {
    return Math.max(1, Math.ceil(renderOrientationMarkdown(bundle).length / 4));
  }

  function buildSelectedMeta(
    todo: Pick<Todo, "title" | "status" | "revision">,
    brief_tokens?: number,
    has_drift = false,
  ): SelectedProjectMeta {
    return {
      title: todo.title,
      status: todo.status,
      revision: todo.revision,
      ...(brief_tokens !== undefined ? { brief_tokens } : {}),
      ...(has_drift ? { has_drift: true } : {}),
    };
  }

  function observe(state: SessionState, item: Located): SessionState {
    if (!state.watch.some((w) => w.id === item.todo.id)) return state;
    const watch = state.watch.map((w) =>
      w.id === item.todo.id ? { id: item.todo.id, revision: item.todo.revision } : w,
    );
    const selected_meta =
      state.selected === item.todo.id
        ? buildSelectedMeta(
            item.todo,
            state.selected_meta?.brief_tokens,
            state.selected_meta?.has_drift === true,
          )
        : state.selected_meta;
    return saveSession({ ...state, watch, last_drift_key: "", selected_meta });
  }

  const withProjectLinks = <T extends { todo: Todo }>(data: T) => projectMetadata(root, data);
  const withDiscoveryLinks = <T extends { id: string }>(rows: T[]) => discoveryMetadata(root, rows);

  async function attachProject(state: SessionState, selector: string) {
    const item = await locate(root, selector);
    const bundle = await resumeBundle(root, item.todo.id);
    if (state.selected && state.selected !== item.todo.id && !state.acknowledged) {
      throw new Error("Checkpoint or acknowledge the current project before switching");
    }
    const next = saveSession({
      ...state,
      selected: item.todo.id,
      selected_meta: buildSelectedMeta(item.todo, estimateBriefTokens(bundle)),
      acknowledged: false,
      watch: bundle.watch,
      load_id: randomUUID(),
      last_drift_key: "",
    });
    return {
      selected: next.selected,
      title: item.todo.title,
      revision: item.todo.revision,
      context_loaded: true,
      dependency: dependencyView(await list(root), item),
      guidance: guidanceFor(host),
      brief: bundle,
    };
  }

  async function refreshProject(state: SessionState) {
    if (!state.selected) throw new Error("No project attached");
    const item = await locate(root, state.selected);
    const bundle = await resumeBundle(root, state.selected);
    const next = saveSession({
      ...state,
      selected_meta: buildSelectedMeta(item.todo, estimateBriefTokens(bundle)),
      watch: bundle.watch,
      load_id: randomUUID(),
      last_drift_key: "",
    });
    return {
      selected: next.selected,
      context_loaded: true,
      guidance: guidanceFor(host),
      brief: bundle,
    };
  }

  function detachProject(state: SessionState) {
    if (state.selected && !state.acknowledged) {
      throw new Error("Checkpoint or acknowledge no_change/needs_approval before leaving");
    }
    const { selected_meta: _cleared, ...rest } = state;
    saveSession({
      ...rest,
      selected: null,
      acknowledged: false,
      watch: [],
      load_id: null,
      last_drift_key: "",
    });
    return { detached: true };
  }

  function mutationAuthority(state: SessionState, input: any): Authority {
    const authority: Authority = {
      session_id: state.session_id,
      ...(input.approval_evidence !== undefined
        ? { approval_evidence: input.approval_evidence }
        : {}),
    };
    if (
      preflightOperation(root, input.action, input, authority, input.key) ||
      input.approval_evidence
    ) {
      return authority;
    }
    throw new Error(
      "Explicit current-conversation approval_evidence is required for this mutation; ask the user for approval first",
    );
  }

  const advertisedSchemas = new Map(toolDefinitions.map((def) => [def.name, def.inputSchema]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolDefinitions,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const rawParams = (request.params.arguments ?? {}) as Record<string, any>;

    try {
      const schema = advertisedSchemas.get(name);
      if (!schema) throw new Error(`Unknown tool: ${name}`);
      validateSchema(schema, rawParams, name);
      if (rawParams._session_id !== undefined && !rawParams._session_id.trim()) {
        throw new Error(`${name}._session_id must be nonblank`);
      }
      const injectedSessionId =
        typeof rawParams._session_id === "string" ? rawParams._session_id : undefined;
      const { _session_id: _ignored, ...params } = rawParams;
      let state = currentSession(injectedSessionId);
      switch (name) {
        case "context_session": {
          validateSessionInput(params);
          switch (params.action) {
            case "status":
              return jsonResult({
                selected: state.selected ? summary(await locate(root, state.selected)) : null,
              });
            case "attach":
              return envelopeResult(await attachProject(state, params.selector));
            case "refresh":
              return envelopeResult(await refreshProject(state));
            case "detach":
              return jsonResult(detachProject(state));
            case "acknowledge": {
              if (state.selected !== params.id)
                throw new Error("Acknowledge only the attached project");
              if (params.reason === "needs_approval") {
                const item = await locate(root, params.id);
                const text = `Awaiting approval: ${params.explanation}`;
                if (
                  !item.todo.open_questions.some(
                    (question) => question.text === text && !question.resolution,
                  )
                ) {
                  const updated = await checkpoint(
                    root,
                    params.id,
                    item.todo.revision,
                    { questions: [{ text }] },
                    `approval-${randomUUID()}`,
                    state.session_id,
                  );
                  state = observe(state, updated);
                }
              }
              saveSession({ ...state, acknowledged: true });
              return jsonResult(params);
            }
          }
          throw new Error("Invalid session action");
        }
        case "context_discovery": {
          validateContextInput(params);
          return jsonResult(await contextOperation(root, params));
        }

        case "context_knowledge": {
          validateKnowledgeInput(params);
          if (["list", "read", "history"].includes(params.action))
            return jsonResult(await knowledgeOperation(root, params as any));
          const authority = mutationAuthority(state, params);
          return jsonResult(
            await knowledgeOperation(root, params as any, {
              ...authority,
              ...(state.selected ? { session_project_id: state.selected } : {}),
            }),
          );
        }

        case "context_link": {
          validateLinkInput(params);
          const { action, approval_evidence: _ae, ...args } = params;
          if (action === "list") return jsonResult(listLinks(root, args as any));
          if (action === "history") return jsonResult(linkHistory(root, args as any));
          const authority = mutationAuthority(state, params);
          const data = action.startsWith("reference_")
            ? writeReference(root, { action, ...args } as any, authority)
            : writeLink(root, { action, ...args } as any, authority);
          if (action.startsWith("reference_"))
            observe(state, await locate(root, params.project_id!));
          return jsonResult(data);
        }

        case "context_project": {
          validateProjectInput(params);
          switch (params.action) {
            case "list": {
              const rows = await list(root);
              const titles = new Map(rows.map((row) => [row.todo.id, row.todo.title]));
              return jsonResult(
                withDiscoveryLinks(
                  rows
                    .filter(
                      (row) =>
                        params.include_done || !["done", "canceled"].includes(row.todo.status),
                    )
                    .map((row) => ({
                      ...discoverySummary(row, titles),
                      dependency: dependencyView(rows, row),
                    })),
                ),
              );
            }
            case "search": {
              if (!params.query) throw new Error("query required");
              return jsonResult(
                withDiscoveryLinks(
                  search(
                    await list(root),
                    params.query,
                    params.status as Todo["status"] | undefined,
                    params.type as Todo["type"] | undefined,
                  ),
                ),
              );
            }
            case "read": {
              if (!params.selector) throw new Error("selector required");
              const item = await locate(root, params.selector);
              observe(state, item);
              return jsonResult(
                withProjectLinks(projectReadView(await list(root), item, params.view ?? "full")),
              );
            }
            case "create": {
              if (!params.title || !params.outcome) throw new Error("title and outcome required");
              const created = await create(
                root,
                (params.type ?? "project") as Todo["type"],
                params.title,
                params.outcome,
                params.parent,
                undefined,
                params.depends_on,
              );
              return jsonResult(created, {
                saved: true,
                id: created.todo.id,
                revision: created.todo.revision,
                ...(created.todo.depends_on.length ? { dependency: created.dependency } : {}),
              });
            }
            case "read_question": {
              const { action: _action, ...input } = params;
              const page = await readRecordPage(root, { ...input, source_kind: "question" } as any);
              return pageMcpResult(page, page.body);
            }

            case "update": {
              rejectRetiredProject4Changes(params.changes);
              const item = await locate(root, params.id);
              if (item.todo.last_checkpoint?.key !== params.key) {
                if (item.todo.revision !== params.revision)
                  throw new Error("Stale revision; read the project before retrying");
                applyChanges(item.todo, params.changes as Changes);
                if (needsApproval(item.todo, params.changes as Changes)) {
                  throw new Error(
                    "Changed outcome requires explicit approval_evidence quoting current-conversation user approval.",
                  );
                }
              }
              const updated = await checkpoint(
                root,
                params.id,
                params.revision,
                params.changes as Changes,
                params.key,
                state.session_id,
              );
              state = observe(state, updated);
              if (state.selected === params.id) saveSession({ ...state, acknowledged: true });
              const receipt = checkpointReceipt(
                params.id,
                item.todo,
                updated,
                params.changes as Changes,
              );
              return jsonResult(receipt.full, receipt.display);
            }

            default:
              throw new Error(`Invalid context_project action: ${String(params.action)}`);
          }
        }

        case "context_recap": {
          const data = await mcpRecap(
            root,
            state.selected,
            state.session_id,
            state.transcript_path,
          );
          return orientationResult(data, renderRecapMarkdown(data));
        }

        case "context_search":
          return jsonResult(await searchKnowledge(root, params as any));

        case "context_document": {
          validateDocumentInput(params);
          switch (params.action) {
            case "set_context_state": {
              const { id: projectId, revision: expected, reason, hide, restore, retire } = params;
              const input = {
                reason,
                consult_on_demand_artifacts: hide,
                restore_artifacts: restore,
                retire_artifacts: retire,
              };
              const updated = await tighten(root, projectId, expected, input as TighteningInput);
              state = observe(state, updated);
              if (state.selected === projectId) saveSession({ ...state, acknowledged: true });
              return jsonResult(
                tightenReceipt(projectId, expected, updated, input as TighteningInput),
              );
            }
          }
          if (params.action === "read") {
            if (params.body_edits !== undefined)
              throw new Error("body_edits is only valid on save");
            if (!params.artifact_id) throw new Error("artifact_id required");
            const item = await locate(root, params.id);
            const page =
              params.start_line !== undefined || params.end_line !== undefined
                ? await readArtifactLines(root, item, params.artifact_id, params as any)
                : await readArtifactPage(
                    root,
                    item,
                    params.artifact_id,
                    params.offset,
                    params.limit,
                    params.expected_version,
                  );
            return pageMcpResult(page, page.body);
          }
          if (params.action !== "save")
            throw new Error(`Invalid context_document action: ${String(params.action)}`);
          validateArtifactUpsertParams(params);
          const before = (await locate(root, params.id)).todo;
          const updated = await saveArtifact(root, params.id, params.revision, {
            id: params.artifact_id,
            title: params.title,
            kind: params.kind,
            description: params.description,
            lifecycle: params.lifecycle,
            required: params.required,
            applies_to: params.applies_to,
            body: params.body,
            body_edits: params.body_edits,
            expected_version: params.expected_version,
          });
          observe(state, updated);
          return jsonResult(updated, artifactUpsertReceipt(params, updated, before));
        }

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } catch (error) {
      return {
        content: [{ type: "text" as const, text: (error as Error).message }],
        isError: true,
      };
    }
  });

  return server;
}

if (import.meta.main) {
  const server = createContextMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
