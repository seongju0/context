import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const scratch = mkdtempSync(join(tmpdir(), "context-mcp-test-"));
const store = join(scratch, "store");
const sessions = join(scratch, "sessions");
const transcript = join(scratch, "transcript.jsonl");
mkdirSync(sessions, { recursive: true });
writeFileSync(
  transcript,
  [
    JSON.stringify({ role: "user", content: "Investigate MCP extraction" }),
    JSON.stringify({ role: "assistant", content: "Core SQLite tests are passing." }),
  ].join("\n") + "\n",
);

const { project3Fixture } = await import("../core/fixtures/project3.mjs");
const { applyExternalLinksMigration } = await import("../../src/core/shared/migrations.ts");
const frozen = project3Fixture(join(store, "context.sqlite"));
frozen.db.close();
await applyExternalLinksMigration(store, join(scratch, "mcp-preimage.sqlite"));
const { applyProjectMemory } = await import("../../src/core/shared/project-memory-migration.ts");
await applyProjectMemory(store, join(scratch, "mcp-memory-preimage.sqlite"));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(repoRoot, "src/mcp/server.ts")],
  env: {
    ...process.env,
    CONTEXT_STORE_PATH: store,
    CONTEXT_SESSION_DIR: sessions,
    CONTEXT_SESSION_ID: "mcp-test-session-1",
    CONTEXT_HOST: "antigravity",
  },
});
const client = new Client({ name: "context-test-client", version: "0.1.0" });

async function call(name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  return response;
}

try {
  await client.connect(transport);

  // 1. Tool listing: 11 context tools, matching mcpToolNames 1:1, zero task/linear tools
  const { mcpToolNames } = await import("../../src/core/shared/schemas.ts");
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [...mcpToolNames].sort());
  // ListTools is the model-visible contract, not just a schema inventory.
  const descriptions = new Map(tools.map((tool) => [tool.name, tool.description]));
  const { projectSetupGuidance } = await import("../../src/core/shared/guidance.ts");
  assert.ok(
    descriptions.get("context_project").includes(projectSetupGuidance),
    "MCP exposes setup guidance before attachment",
  );
  for (const [name, reminders] of [
    [
      "context_project",
      [
        "read requires selector, not id",
        "update requires id/revision/key/changes",
        "read_question requires id/expected_revision/record_id on every page",
      ],
    ],
    [
      "context_session",
      [
        "attach uses selector",
        "status/refresh/detach accept action only",
        "acknowledge requires explicit id/reason/explanation",
        "id must name the attached project",
      ],
    ],
    [
      "context_document",
      [
        "read uses id/artifact_id",
        "save requires id AND revision even on creation",
        "existing updates also require artifact_id/current expected_version",
        "saved/revision/artifact_id/version",
        "revision is the owner revision for a next save",
        "version is an opaque document pin",
        "does not clear reconciliation",
      ],
    ],
  ]) {
    for (const reminder of reminders)
      assert.ok(descriptions.get(name).includes(reminder), reminder);
  }
  const contracts = [
    [
      "context_search",
      [
        /metadata, questions/,
        /one-hop Brief\/topic/,
        /Full view includes historical archive bytes/,
      ],
      /Find saved findings, decisions/,
    ],
    [
      "context_project",
      [
        /Read one saved question/,
        /record_id and expected_revision are required on every page/,
        /Retired evidence\/reference\/decision records/,
      ],
      /evidence\/reference require index/,
    ],
    [
      "context_project",
      [
        /Project list\/search\/read\/create\/update\/read_question/,
        /include_done includes done\/canceled/,
        /ranks title exact\/phrase\/all terms, then mixed, then goal-only/,
        /metadata only: title, outcome, status, depends_on, questions and external_links/,
        /context_document save/,
        /Changed outcome requires explicit current-request approval_evidence/,
        /Retired.*rejected before replay/,
        /changed canonical URL clears old observations/,
        /links grant no external authority/,
      ],
      /write evidence \{add|Approved decisions.*require approval_evidence|native confirmation/,
    ],
    [
      "context_document",
      [
        /topic visibility/,
        /Brief\/archive cannot be hidden\/retired/,
        /Findings\/decision\/reference edits are retired/,
      ],
      /hide\/restore decisions|curate evidence by ID/,
    ],
    [
      "context_document",
      [
        /Read Brief\/topic\/archive/,
        /Creation requires title, kind, description, lifecycle, required and body/,
        /EVERY existing update requires current revision and expected_version/,
        /including full-body\/metadata-only updates/,
        /Omitted metadata is preserved/,
        /omit kind for Brief or to preserve imported kind/,
        /source archive is immutable/,
        /Authored approval is provenance, not execution authority/,
      ],
      /complete catalog metadata/,
    ],
  ];
  for (const [name, required, retired] of contracts) {
    for (const pattern of required) assert.match(descriptions.get(name), pattern, name);
    assert.doesNotMatch(descriptions.get(name), retired, name);
  }

  // Unknown tool with malformed _session_id returns Unknown tool error (not TypeError)
  const unknownTool = await call("nonexistent_tool", { _session_id: 42 });
  assert.equal(unknownTool.isError, true);
  assert.match(unknownTool.content[0].text, /Unknown tool/);

  // Retired tool and exact old accepted input reject through actual advertised schema.
  assert.equal(
    (await call("context_project_linear", { id: frozen.projects[0].id, revision: 7 })).isError,
    true,
  );
  const { withExistingRead } = await import("../../src/core/shared/database.ts");
  const retainedBytes = () =>
    withExistingRead(store, (db) => ({
      owner: db.prepare("SELECT document FROM owners WHERE id=?").get(frozen.projects[0].id)
        .document,
      operations: db.prepare("SELECT * FROM context_operations ORDER BY session_id,key").all(),
    }));
  const oldBytes = retainedBytes();
  const oldRead = await call("context_project", {
    action: "read",
    selector: frozen.projects[0].id,
    view: "full",
  });
  const rejectedOld = await call("context_project", {
    action: "update",
    id: frozen.projects[0].id,
    revision: 6,
    key: "old-accepted",
    changes: frozen.oldChanges,
    _session_id: "old-session",
  });
  assert.equal(rejectedOld.isError, true);
  assert.match(rejectedOld.content[0].text, /linear|Unknown field/);
  assert.deepEqual(retainedBytes(), oldBytes);
  assert.deepEqual(
    (
      await call("context_project", {
        action: "read",
        selector: frozen.projects[0].id,
        view: "full",
      })
    ).structuredContent.todo,
    oldRead.structuredContent.todo,
  );

  // 2. Unattached status & recap
  const status0 = await call("context_session", { action: "status" });
  assert.equal(status0.isError, undefined);
  assert.equal(status0.structuredContent.selected, null);

  const recap0 = await call("context_recap");
  assert.equal(recap0.structuredContent.attached, false);

  // 3. Create project, attach, verify brief + AGY guidance (no Pi-only codemode/pi-history)
  const created = await call("context_project", {
    action: "create",
    title: "Extract Context MCP",
    outcome: "Use durable context across Pi and Antigravity",
  });
  const projectId = created.structuredContent.todo.id;
  assert.ok(projectId);

  const attached = await call("context_session", { action: "attach", selector: projectId });
  assert.equal(attached.structuredContent.selected, projectId);
  assert.equal(attached.structuredContent.brief.context_model, 3);
  assert.doesNotMatch(attached.structuredContent.guidance, /codemode|pi-history/);
  assert.match(
    attached.structuredContent.guidance,
    /locate the old claim and known companion qualifications/,
  );
  assert.match(attached.structuredContent.guidance, /Read back affected excerpts before handoff/);

  // 4. Detach blocked until checkpoint or ack; malformed ack & malformed _session_id must NOT unlock detach
  const blockedDetach = await call("context_session", { action: "detach" });
  assert.equal(blockedDetach.isError, true);
  assert.match(blockedDetach.content[0].text, /Checkpoint or acknowledge/);

  const badAck = await call("context_session", { action: "acknowledge", id: projectId });
  assert.equal(badAck.isError, true);
  const missingOwnerAck = await call("context_session", {
    action: "acknowledge",
    reason: "no_change",
    explanation: "Inspected only; owner must not be inferred",
  });
  assert.equal(missingOwnerAck.isError, true);
  assert.match(
    missingOwnerAck.content[0].text,
    /^input\.id is required context_session action=acknowledge: required fields: action, id, reason, explanation; allowed fields: action, id, reason, explanation\. Remove fields not allowed for this action\./,
  );
  for (const [tool, args, diagnostic] of [
    [
      "context_project",
      { action: "read", id: projectId },
      /^input\.selector is required context_project action=read: required fields: action, selector; allowed fields: action, selector, view\. Remove fields not allowed for this action\./,
    ],
    [
      "context_project",
      { action: "read", id: projectId, selector: projectId },
      /^Unknown field: input\.id context_project action=read: required fields: action, selector; allowed fields: action, selector, view\. Remove fields not allowed for this action\./,
    ],
    [
      "context_session",
      { action: "refresh", selector: projectId },
      /^Unknown field: input\.selector context_session action=refresh: accepts only action\. Remove fields not allowed for this action\./,
    ],
    [
      "context_document",
      { action: "save", id: projectId },
      /^input\.revision is required context_document action=save: required fields: action, id, revision; allowed fields: .*\. Remove fields not allowed for this action\./,
    ],
  ]) {
    const rejected = await call(tool, args);
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, diagnostic);
  }
  for (const args of [
    {},
    { action: "invalid" },
    { action: "read", selector: 42 },
    { action: "list", unexpected: true },
  ]) {
    const rejected = await call("context_project", args);
    assert.equal(rejected.isError, true);
    assert.doesNotMatch(rejected.content[0].text, /TypeError|undefined/);
  }
  const afterShapeErrors = await call("context_project", { action: "read", selector: projectId });
  assert.equal(afterShapeErrors.structuredContent.todo.revision, 1);
  assert.equal(
    (await call("context_session", { action: "status" })).structuredContent.selected.id,
    projectId,
  );
  assert.equal((await call("context_session", { action: "refresh" })).isError, undefined);
  const badNumericSessionAck = await call("context_session", {
    action: "acknowledge",
    id: projectId,
    reason: "no_change",
    explanation: "Malformed numeric session ID",
    _session_id: 42,
  });
  assert.equal(badNumericSessionAck.isError, true);
  const badOverlengthSessionAck = await call("context_session", {
    action: "acknowledge",
    id: projectId,
    reason: "no_change",
    explanation: "Malformed overlength session ID",
    _session_id: "x".repeat(201),
  });
  assert.equal(badOverlengthSessionAck.isError, true);
  const stillBlockedDetach = await call("context_session", { action: "detach" });
  assert.equal(stillBlockedDetach.isError, true);

  // Valid ack starting from unacknowledged state unlocks bookkeeping
  const ackInitial = await call("context_session", {
    action: "acknowledge",
    id: projectId,
    reason: "no_change",
    explanation: "Verified initial attached state before checkpoint",
  });
  assert.equal(ackInitial.isError, undefined);

  // 5. Checkpoint with evidence, and verify approval gate on outcome change
  const gated = await call("context_project", {
    action: "update",
    id: projectId,
    revision: 1,
    key: "cp-gated",
    changes: { outcome: "Unauthorized scope expansion" },
  });
  assert.equal(gated.isError, true);
  assert.match(gated.content[0].text, /approval_evidence/);

  const cp = await call("context_project", {
    action: "update",
    id: projectId,
    revision: 1,
    key: "cp-1",
    changes: { questions: [{ text: "Stdio MCP server verified with real SDK client?" }] },
  });
  assert.equal(cp.isError, undefined);
  assert.equal(cp.structuredContent.todo.revision, 2);
  assert.equal(cp.structuredContent.todo.open_questions.length, 1);
  assert.equal(cp.structuredContent.evidence_ids, undefined);

  // 6. Malformed artifact action must reject without mutating revision or catalog
  const badArt = await call("context_document", {
    action: "not-a-supported-action",
    id: projectId,
    revision: 2,
    title: "Should reject",
    kind: "design",
    description: "Malformed action",
    lifecycle: "current",
    required: false,
    applies_to: [],
    body: "Must not save",
  });
  assert.equal(badArt.isError, true);
  const unchangedAfterBadArt = await call("context_project", {
    action: "read",
    selector: projectId,
    view: "active",
  });
  assert.equal(unchangedAfterBadArt.structuredContent.todo.revision, 2);
  assert.equal(
    unchangedAfterBadArt.structuredContent.documents.filter((d) => d.role === "topic").length,
    0,
  );

  // 7. Artifact upsert + pinned line read + real anchored body_edits edit
  const art = await call("context_document", {
    action: "save",
    id: projectId,
    revision: 2,
    title: "MCP Design",
    kind: "design",
    description: "Architecture notes",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body: "Line one\nLine two\n",
  });
  assert.equal(art.isError, undefined);
  const savedReceipt = JSON.parse(art.content[0].text);
  const artifactId = savedReceipt.artifact_id;
  const version = savedReceipt.version;
  assert.equal(artifactId, art.structuredContent.artifact_id);
  assert.equal(
    version,
    art.structuredContent.documents.find((d) => d.id === artifactId).current_version,
  );
  assert.deepEqual(savedReceipt, {
    saved: true,
    revision: 3,
    artifact_id: artifactId,
    version,
  });

  const lines = await call("context_document", {
    action: "read",
    id: projectId,
    artifact_id: artifactId,
    expected_version: version,
    start_line: 1,
    end_line: 2,
  });
  assert.equal(lines.isError, undefined);
  assert.match(
    lines.structuredContent.body,
    /^1:[a-f0-9]{16}\|Line one\n2:[a-f0-9]{16}\|Line two\n$/,
  );
  const line2Anchor = lines.structuredContent.body.split("\n")[1].split("|")[0];
  const editedArt = await call("context_document", {
    action: "save",
    id: projectId,
    revision: savedReceipt.revision,
    artifact_id: artifactId,
    expected_version: version,
    title: "MCP Design",
    kind: "design",
    description: "Architecture notes",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body_edits: [{ start: line2Anchor, new_text: "Line two updated" }],
  });
  assert.equal(editedArt.isError, undefined);
  const editedVersion = editedArt.structuredContent.documents.find(
    (d) => d.id === artifactId,
  ).current_version;
  assert.deepEqual(JSON.parse(editedArt.content[0].text), {
    saved: true,
    revision: savedReceipt.revision + 1,
    artifact_id: artifactId,
    version: editedVersion,
  });
  const readEdited = await call("context_document", {
    action: "read",
    id: projectId,
    artifact_id: artifactId,
    expected_version: editedVersion,
    offset: 0,
  });
  assert.equal(readEdited.structuredContent.body, "Line one\nLine two updated\n");

  // 8. Exercise context_project_search, context_project_record, context_project_tighten, context_project_ack
  const projSearch = await call("context_search", {
    query: "Line two updated",
    selector: projectId,
  });
  assert.equal(projSearch.isError, undefined);
  assert.equal(projSearch.structuredContent.results.length, 1);

  const recPage = await call("context_project", {
    action: "read_question",
    id: projectId,
    expected_revision: 4,
    record_id: cp.structuredContent.todo.open_questions[0].id,
  });
  assert.equal(recPage.isError, undefined);
  assert.match(recPage.structuredContent.body, /Stdio MCP server verified/);
  const questionStart = await call("context_project", {
    action: "read_question",
    id: projectId,
    expected_revision: 4,
    record_id: cp.structuredContent.todo.open_questions[0].id,
    limit: 8,
  });
  const { tool: questionTool, ...questionNext } = questionStart.structuredContent.read;
  assert.equal(questionTool, "context_project");
  assert.equal(questionNext.action, "read_question");
  const questionContinuation = await call(questionTool, questionNext);
  assert.equal(questionContinuation.isError, undefined);
  assert.equal(
    questionStart.structuredContent.body + questionContinuation.structuredContent.body,
    recPage.structuredContent.body.slice(0, 16),
  );
  const bestEntities = await call("context_discovery", {
    action: "search",
    kind: "project",
    scope_project_id: projectId,
    query: "MCP",
  });
  const passages = await call("context_search", { selector: projectId, query: "MCP" });
  assert.equal(
    bestEntities.structuredContent.results.length,
    1,
    "discovery ranks one best entity hit",
  );
  assert(
    passages.structuredContent.results.length >= 2,
    "project-memory search retains multiple same-owner passages",
  );
  const { tool: projectTargetTool, ...projectTarget } =
    bestEntities.structuredContent.results[0].read;
  assert.equal((await call(projectTargetTool, projectTarget)).isError, undefined);
  assert.equal(
    (await call("context_session", { action: "status" })).structuredContent.selected.id,
    projectId,
  );
  const beforeInvalid = (await call("context_project", { action: "read", selector: projectId }))
    .structuredContent;
  for (const [tool, args] of [
    ["context_project", { action: "read", selector: projectId, changes: {} }],
    [
      "context_document",
      { action: "read", id: projectId, artifact_id: artifactId, body: "forbidden" },
    ],
  ])
    assert.equal((await call(tool, args)).isError, true);
  assert.deepEqual(
    (await call("context_project", { action: "read", selector: projectId })).structuredContent,
    beforeInvalid,
  );

  const tightened = await call("context_document", {
    action: "set_context_state",
    id: projectId,
    revision: 4,
    reason: "Test reversible tightening",
    retire: [artifactId],
  });
  assert.equal(tightened.isError, undefined);
  assert.equal(tightened.structuredContent.revision, 5);
  assert.equal(
    (await call(questionTool, questionNext)).isError,
    true,
    "continuations reject changed owners",
  );
  const afterTighten = await call("context_project", {
    action: "read",
    selector: projectId,
    view: "full",
  });
  const retiredArt = afterTighten.structuredContent.documents.find(
    (a) => a.artifact_id === artifactId,
  );
  assert.equal(retiredArt.lifecycle, "reference");
  assert.equal(retiredArt.required, false);
  // Project get defaults full, unlike the unified context read default (active).
  const defaultGet = await call("context_project", { action: "read", selector: projectId });
  assert.equal(defaultGet.isError, undefined);
  assert.deepEqual(defaultGet.structuredContent, afterTighten.structuredContent);
  const activeGet = await call("context_project", {
    action: "read",
    selector: projectId,
    view: "active",
  });
  const defaultRead = await call("context_project", {
    action: "read",
    view: "active",
    selector: projectId,
  });
  for (const response of [activeGet, defaultRead]) {
    assert.equal(response.isError, undefined);
    assert.ok(!response.structuredContent.documents.some((doc) => doc.artifact_id === artifactId));
  }

  const ackOk = await call("context_session", {
    action: "acknowledge",
    id: projectId,
    reason: "no_change",
    explanation: "Verified current state",
  });
  assert.equal(ackOk.isError, undefined);

  // 9. Knowledge + context_link require approval_evidence and succeed with it
  const kbDenied = await call("context_knowledge", {
    action: "create",
    key: "kb-1",
    fields: {
      title: "MCP Notes",
      summary: "How MCP works",
      scope: "All hosts",
      explanation: "Stdio JSON-RPC",
    },
  });
  assert.equal(kbDenied.isError, true);

  const kbOk = await call("context_knowledge", {
    action: "create",
    key: "kb-1",
    approval_evidence: "User explicitly asked to save MCP architecture knowledge",
    fields: {
      title: "MCP Notes",
      summary: "How MCP works",
      scope: "All hosts",
      explanation: "Stdio JSON-RPC\n".repeat(1000),
    },
  });
  assert.equal(kbOk.isError, undefined);
  const kbId = kbOk.structuredContent.id;
  assert.ok(kbId);

  const linked = await call("context_link", {
    action: "link",
    from: { kind: "project", id: projectId },
    to: { kind: "knowledge", id: kbId },
    relation: "uses",
    reason: "References MCP architecture notes",
    key: "link-1",
    approval_evidence: "User explicitly asked to link project to MCP knowledge",
  });
  assert.equal(linked.isError, undefined);
  const listedLinks = await call("context_link", {
    action: "list",
    endpoint: { kind: "project", id: projectId },
  });
  assert.equal(listedLinks.isError, undefined);
  assert.equal(listedLinks.structuredContent.items.length, 1);

  const found = await call("context_discovery", { action: "search", query: "Stdio JSON-RPC" });
  assert.equal(found.structuredContent.results.length, 1);
  assert.equal(found.structuredContent.results[0].kind, "knowledge");
  const { tool: knowledgeTool, ...knowledgeTarget } = found.structuredContent.results[0].read;
  assert.equal(knowledgeTool, "context_knowledge");
  const knowledgePage = await call(knowledgeTool, { ...knowledgeTarget, offset: 0, limit: 12000 });
  assert.equal(knowledgePage.isError, undefined);
  assert.equal(
    knowledgePage.structuredContent.body.length,
    12000,
    "grouped schema admits full content pages",
  );
  const { tool: nextKnowledgeTool, ...nextKnowledge } = knowledgePage.structuredContent.read;
  assert.equal((await call(nextKnowledgeTool, nextKnowledge)).isError, undefined);
  for (const action of ["list", "history"]) {
    assert.equal(
      (
        await call("context_knowledge", {
          action,
          ...(action === "history" ? { id: kbId } : {}),
          limit: 51,
        })
      ).isError,
      true,
    );
  }
  for (const field of ["key", "fields", "approval_evidence"]) {
    assert.equal(
      (
        await call("context_knowledge", {
          action: "read",
          id: kbId,
          [field]: field === "fields" ? {} : "forbidden",
        })
      ).isError,
      true,
    );
  }
  const knowledgeList = await call("context_knowledge", { action: "list", limit: 50 });
  const { tool: summaryTool, ...summaryTarget } = knowledgeList.structuredContent.items.find(
    (item) => item.id === kbId,
  ).read;
  assert.equal((await call(summaryTool, summaryTarget)).structuredContent.section, "summary");

  // 8. Recap returns orientation bundle
  const recap1 = await call("context_recap");
  assert.equal(recap1.structuredContent.attached, true);
  assert.equal(recap1.structuredContent.selected, projectId);
  assert.match(
    recap1.structuredContent.grounding_note,
    /selected and direct-grounding Brief bodies are included/,
  );
  assert.match(recap1.structuredContent.grounding_note, /topic\/archive bodies were not read/);
  assert.doesNotMatch(
    recap1.structuredContent.grounding_note,
    /metadata only; bodies were not read/,
  );
  assert.ok(recap1.content[0].text.includes(recap1.structuredContent.brief.body));

  // 9. Detach succeeds after checkpoint/ack
  const detached = await call("context_session", { action: "detach" });
  assert.equal(detached.isError, undefined);
  assert.equal(detached.structuredContent.detached, true);

  // 10. Parallel conversation isolation via _session_id (as injected by Antigravity PreToolUse)
  // + real Antigravity transcript.jsonl parsing in recap (excluding thinking & SYSTEM_MESSAGE)
  const agyTranscript = join(scratch, "agy-transcript.jsonl");
  writeFileSync(
    agyTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-11-26T18:11:46Z",
        content:
          "<USER_REQUEST>\nVerify parallel Antigravity sessions\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-11-26T18:11:47Z",
        content: "SECRET_SYSTEM_REMINDER_MUST_NOT_APPEAR",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-26T18:11:48Z",
        thinking: "SECRET_THINKING_MUST_NOT_APPEAR",
        tool_calls: [{ name: "read_file", args: { Path: "README.md" } }],
      }),
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-26T18:11:49Z",
        content: "README contents ok",
      }),
      JSON.stringify({
        step_index: 4,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-26T18:11:50Z",
        thinking: "MORE_SECRET_THINKING",
        content: "Verified Antigravity parallel session isolation.",
      }),
    ].join("\n") + "\n",
  );
  const { registerWorkspaceSession } = await import("../../src/mcp/session-store.ts");
  process.env.CONTEXT_SESSION_DIR = sessions;
  registerWorkspaceSession("conv-A", { cwd: scratch, transcriptPath: agyTranscript });
  registerWorkspaceSession("conv-B", { cwd: scratch });

  const projectB = (
    await call("context_project", {
      action: "create",
      title: "Parallel Project B",
      outcome: "Stay isolated from conv-A",
      _session_id: "conv-B",
    })
  ).structuredContent.todo.id;

  await call("context_session", { action: "attach", selector: projectId, _session_id: "conv-A" });
  await call("context_session", { action: "attach", selector: projectB, _session_id: "conv-B" });

  const statusA = await call("context_session", { action: "status", _session_id: "conv-A" });
  const statusB = await call("context_session", { action: "status", _session_id: "conv-B" });
  assert.equal(statusA.structuredContent.selected.id, projectId);
  assert.equal(statusB.structuredContent.selected.id, projectB);

  const recapA = await call("context_recap", { _session_id: "conv-A" });
  assert.equal(recapA.structuredContent.selected, projectId);
  assert.equal(recapA.structuredContent.session_evidence.transcript_available, true);
  const excerpts = recapA.structuredContent.session_evidence.entries;
  assert.equal(excerpts.length, 4);
  assert.equal(excerpts[0].kind, "user");
  assert.equal(excerpts[0].excerpt, "Verify parallel Antigravity sessions");
  assert.equal(excerpts[1].kind, "assistant_tool_call");
  assert.deepEqual(excerpts[1].tool_calls, ["read_file"]);
  assert.equal(excerpts[2].kind, "tool_result");
  assert.equal(excerpts[3].kind, "assistant");
  assert.equal(excerpts[3].excerpt, "Verified Antigravity parallel session isolation.");
  assert.match(recapA.content[0].text, /## Session evidence/);
  for (const entry of excerpts) {
    assert.ok(recapA.content[0].text.includes(entry.excerpt));
    assert.ok(recapA.content[0].text.includes(`"index": ${entry.index}`));
  }
  assert.ok(recapA.content[0].text.includes(recapA.structuredContent.session_evidence.coverage));
  assert.ok(recapA.content[0].text.includes(recapA.structuredContent.synthesis_contract));
  assert.ok(recapA.content[0].text.includes(recapA.structuredContent.grounding_note));
  const serialized = JSON.stringify(excerpts);
  assert.doesNotMatch(serialized, /SECRET_SYSTEM_REMINDER_MUST_NOT_APPEAR/);
  assert.doesNotMatch(serialized, /SECRET_THINKING_MUST_NOT_APPEAR/);
  assert.doesNotMatch(serialized, /MORE_SECRET_THINKING/);

  // Large orientations must be complete on the text surface, not only structuredContent.
  const largeSession = "large-orientation";
  const largeCall = (name, args = {}) => call(name, { ...args, _session_id: largeSession });
  const largeCreated = await largeCall("context_project", {
    action: "create",
    title: "Large orientation",
    outcome: "Keep late findings and source navigation available to text consumers",
  });
  const largeId = largeCreated.structuredContent.todo.id;
  const lateFinding = "LATE_ORIENTATION_FINDING";
  const largeBody =
    "Approved direction, not execution permission\nRetain the causal explanation\nApproval scope remains narrow\nDraft alternative remains uncertain\nNot yet verified\nDo not infer approval\n" +
    Array.from({ length: 26 }, (_, i) => `Synthetic understanding ${i}: ${"x".repeat(1850)}`).join(
      "\n",
    ) +
    "\n" +
    lateFinding +
    "\n";
  const largeBrief = largeCreated.structuredContent.documents.find((d) => d.role === "brief");
  const briefSaved = await largeCall("context_document", {
    action: "save",
    id: largeId,
    revision: 1,
    artifact_id: largeBrief.id,
    expected_version: largeBrief.current_version,
    body: largeBody,
  });
  assert.equal(briefSaved.isError, undefined);
  assert.ok(briefSaved.content[0].text.length < 45000);
  assert.doesNotMatch(briefSaved.content[0].text, /LATE_ORIENTATION_FINDING/);
  const largeCheckpoint = await largeCall("context_project", {
    action: "update",
    id: largeId,
    revision: briefSaved.structuredContent.todo.revision,
    key: "large-orientation-metadata",
    changes: {
      questions: [{ text: "Which remaining uncertainty needs evidence?" }],
      external_links: {
        add: [
          {
            url: "https://example.test/orientation-tracking",
            label: "Qualified tracking snapshot",
            kind: "tracking",
            coverage: "partial",
            observation: { observed_at: "2025-01-01T05:30:00.123+05:30" },
          },
        ],
      },
    },
  });
  assert.equal(largeCheckpoint.isError, undefined);
  const requiredBody = "REQUIRED_ORIENTATION_BODY\nRead from the text-delivered target.\n";
  const largeArtifact = await largeCall("context_document", {
    action: "save",
    id: largeId,
    revision: largeCheckpoint.structuredContent.todo.revision,
    title: "Required orientation source",
    kind: "design",
    description: "Source navigation must survive the large orientation",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body: requiredBody,
  });
  assert.equal(largeArtifact.isError, undefined);
  assert.ok(largeArtifact.content[0].text.length < 45000);
  assert.doesNotMatch(largeArtifact.content[0].text, /LATE_ORIENTATION_FINDING/);
  const directReference = await largeCall("context_link", {
    action: "reference_add",
    project_id: largeId,
    expected_revision: largeArtifact.structuredContent.todo.revision,
    reference: {
      kind: "project-grounding",
      source_project_id: frozen.projects[0].id,
      reason: "Read the explicitly qualified source, not its neighbors",
    },
    key: "large-direct-grounding",
    approval_evidence: "Synthetic current request authorizes this direct context reference",
  });
  assert.equal(directReference.isError, undefined);
  const largeVersion = (
    await largeCall("context_project", {
      action: "read",
      selector: largeId,
      view: "active",
    })
  ).structuredContent.todo.revision;
  const requiredId = largeArtifact.structuredContent.artifact_id;

  function readCompleteOrientation(response) {
    assert.equal(response.isError, undefined);
    assert.ok(response.content[0].text.length > 45000);
    const text = response.content[0].text;
    const orientation = response.structuredContent.context_loaded
      ? response.structuredContent.brief
      : response.structuredContent;
    assert.match(text, /# Context brief/);
    assert.doesNotMatch(text, /\[Display truncated;/);
    for (const value of [
      largeBody,
      largeId,
      requiredId,
      frozen.projects[0].id,
      "Approved direction, not execution permission",
      "Retain the causal explanation",
      "Approval scope remains narrow",
      "Draft alternative remains uncertain",
      "Not yet verified",
      "Do not infer approval",
      "Which remaining uncertainty needs evidence?",
      "Qualified tracking snapshot",
      '"coverage": "partial"',
      "2025-01-01T05:30:00.123+05:30",
      "Read the explicitly qualified source, not its neighbors",
      "Historical",
      '"context_refs":',
      '"watch":',
      '"next_cursor":',
      "Required orientation source",
      "Source navigation must survive the large orientation",
      '"required": true',
      '"applies_to": []',
      '"lifecycle": "current"',
    ])
      assert.ok(text.includes(value), `Missing orientation text value: ${value}`);
    for (const entry of orientation.document_index) {
      assert.ok(text.includes(JSON.stringify(entry.read, null, 2).replaceAll("\n", "\n  ")));
      assert.ok(text.includes(entry.version));
    }
    if (response.structuredContent.context_loaded) {
      assert.ok(text.includes(response.structuredContent.guidance));
    } else {
      assert.match(text, /## Session evidence/);
      assert.ok(text.includes(orientation.synthesis_contract));
      assert.ok(text.includes(orientation.grounding_note));
      assert.ok(text.includes(orientation.session_evidence.coverage));
      for (const entry of orientation.session_evidence.entries)
        assert.ok(text.includes(entry.excerpt));
    }
    assert.equal(orientation.selected, largeId);
    assert.equal(orientation.brief.body, largeBody);
    assert.equal(
      orientation.document_index.find((entry) => entry.artifact_id === requiredId).required,
      true,
    );
    assert.equal(orientation.project.context.artifacts, undefined);
    assert.ok(
      orientation.watch.some((entry) => entry.id === largeId && entry.revision === largeVersion),
    );
    return orientation;
  }

  const largeAttachResponse = await largeCall("context_session", {
    action: "attach",
    selector: largeId,
  });
  const largeAttached = readCompleteOrientation(largeAttachResponse);
  const { loadSession } = await import("../../src/mcp/session-store.ts");
  const deliveredBody = largeAttachResponse.content[0].text.slice(
    largeAttachResponse.content[0].text.indexOf("# Context brief"),
  );
  const loadedEstimate = Math.max(1, Math.ceil(deliveredBody.length / 4));
  assert.notEqual(
    loadedEstimate,
    Math.ceil(largeAttachResponse.content[0].text.length / 4),
    "host guidance and envelope are outside the body estimate",
  );
  assert.equal(loadSession(largeSession).selected_meta.brief_tokens, loadedEstimate);
  readCompleteOrientation(await largeCall("context_session", { action: "refresh" }));
  assert.equal(loadSession(largeSession).selected_meta.brief_tokens, loadedEstimate);
  readCompleteOrientation(
    await largeCall("context_session", { action: "attach", selector: largeId }),
  );
  readCompleteOrientation(await largeCall("context_session", { action: "refresh" }));
  const beforeRecapSession = loadSession(largeSession);
  const largeRecap = readCompleteOrientation(await largeCall("context_recap"));
  assert.equal(largeRecap.brief.body, largeBody);
  assert.equal(largeRecap.required_artifacts, undefined);
  assert.deepEqual(
    loadSession(largeSession),
    beforeRecapSession,
    "recap must not refresh or observe",
  );
  // Read one known target from the actual text surface, not a structured-only navigation path.
  const expectedRead = largeAttached.document_index.find((d) => d.artifact_id === requiredId).read;
  const exactReadJson = JSON.stringify(expectedRead, null, 2).replaceAll("\n", "\n  ");
  assert.ok(largeAttachResponse.content[0].text.includes(exactReadJson));
  const targetAt = largeAttachResponse.content[0].text.indexOf(exactReadJson);
  assert.ok(targetAt >= 0, "exact pinned target must be usable from text");
  const textRead = JSON.parse(
    largeAttachResponse.content[0].text.slice(targetAt, targetAt + exactReadJson.length),
  );
  assert.deepEqual(textRead, expectedRead);
  const { tool: requiredTool, ...requiredArgs } = textRead;
  const requiredRead = await largeCall(requiredTool, requiredArgs);
  assert.equal(requiredRead.isError, undefined);
  assert.equal(requiredRead.structuredContent.body, requiredBody);

  // Ordinary inspection stays bounded while its full programmatic value remains available.
  const largeGet = await largeCall("context_project", {
    action: "read",
    selector: largeId,
    view: "active",
  });
  assert.equal(largeGet.isError, undefined);
  assert.doesNotMatch(largeGet.content[0].text, /LATE_ORIENTATION_FINDING/);
  assert.ok(largeGet.structuredContent.documents.some((d) => d.artifact_id === largeBrief.id));
  assert.equal(largeGet.structuredContent.todo.current_state, undefined);
  assert.equal(
    loadSession(largeSession).selected_meta.brief_tokens,
    loadedEstimate,
    "ordinary observation retains the loaded brief estimate",
  );

  // 11. Cross-host isolation: generic MCP (CONTEXT_HOST=mcp) sharing session dir & cwd
  // must NOT inherit Antigravity's workspace pointer or change identity when pointers update.
  const genericEnv = {
    ...process.env,
    CONTEXT_STORE_PATH: store,
    CONTEXT_SESSION_DIR: sessions,
    CONTEXT_HOST: "mcp",
  };
  delete genericEnv.CONTEXT_SESSION_ID;
  const genericTransport = new StdioClientTransport({
    command: process.execPath,
    args: [join(repoRoot, "src/mcp/server.ts")],
    cwd: scratch,
    env: genericEnv,
  });
  const genericClient = new Client({ name: "generic-mcp-client", version: "0.1.0" });
  try {
    await genericClient.connect(genericTransport);
    const genericStatus1 = await genericClient.callTool({
      name: "context_session",
      arguments: { action: "status" },
    });
    assert.equal(genericStatus1.structuredContent.selected, null);
    const genericRecap = await genericClient.callTool({
      name: "context_recap",
      arguments: {},
    });
    assert.equal(genericRecap.structuredContent.attached, false);
    assert.ok(genericRecap.content[0].text.includes(genericRecap.structuredContent.message));
    assert.match(genericRecap.content[0].text, /"attached": false/);
    // Attach a distinct project inside the generic MCP process, then update Antigravity workspace pointer;
    // generic MCP must retain its own attachment rather than following Antigravity's pointer.
    const genericAttached = await genericClient.callTool({
      name: "context_session",
      arguments: { action: "attach", selector: projectB },
    });
    assert.equal(genericAttached.structuredContent.selected, projectB);
    assert.match(genericAttached.content[0].text, /# Context brief/);
    assert.ok(genericAttached.content[0].text.includes(genericAttached.structuredContent.title));
    registerWorkspaceSession("conv-C", { cwd: scratch, transcriptPath: agyTranscript });
    const genericStatus2 = await genericClient.callTool({
      name: "context_session",
      arguments: { action: "status" },
    });
    assert.equal(genericStatus2.structuredContent.selected.id, projectB);

    // The same completeness policy applies to generic MCP without changing its default session.
    readCompleteOrientation(
      await genericClient.callTool({
        name: "context_session",
        arguments: { action: "attach", selector: largeId, _session_id: "generic-large" },
      }),
    );
    const genericLargeRecap = readCompleteOrientation(
      await genericClient.callTool({
        name: "context_recap",
        arguments: { _session_id: "generic-large" },
      }),
    );
    assert.equal(genericLargeRecap.brief.body, largeBody);
  } finally {
    await genericClient.close().catch(() => {});
  }

  // Noninteractive outcome evidence and replay-before-preview at the question cap.
  const capCreated = await call("context_project", {
    action: "create",
    title: "Question cap",
    outcome: "Replay ordering",
  });
  const capId = capCreated.structuredContent.todo.id;
  const capFirst = await call("context_project", {
    action: "update",
    id: capId,
    revision: 1,
    key: "cap-first",
    changes: {
      outcome: "User-approved goal",
      approval_evidence: "User explicitly approves this exact goal",
      questions: Array.from({ length: 79 }, (_, i) => ({
        text: `Question ${i}: ${"q".repeat(600)}`,
      })),
    },
  });
  assert.equal(capFirst.isError, undefined);
  assert.deepEqual(capFirst.structuredContent.todo.outcome_approval, {
    source: "user_evidence",
    evidence: "User explicitly approves this exact goal",
    recorded_at_revision: 2,
  });
  const capInput = {
    id: capId,
    revision: 2,
    key: "cap-last",
    changes: { questions: [{ text: "Last question" }] },
  };
  const capSaved = await call("context_project", { action: "update", ...capInput });
  assert.equal(capSaved.isError, undefined);
  assert.equal(capSaved.structuredContent.todo.open_questions.length, 80);
  const capFull = await call("context_project", { action: "read", selector: capId, view: "full" });
  assert.equal(capFull.isError, undefined);
  assert.deepEqual(capFull.structuredContent.todo, capSaved.structuredContent.todo);
  assert.equal(
    capFull.structuredContent.todo.open_questions[78].text,
    capFirst.structuredContent.todo.open_questions[78].text,
  );
  assert.ok(JSON.stringify(capFull.structuredContent).length > 45000);
  assert.ok(capFull.content[0].text.length < JSON.stringify(capFull.structuredContent).length);
  assert.match(capFull.content[0].text, /Display truncated/);
  assert.deepEqual(
    (await call("context_project", { action: "update", ...capInput, revision: 999 }))
      .structuredContent.todo,
    capSaved.structuredContent.todo,
  );
  for (const changes of [
    { evidence: {} },
    { decisions: [] },
    { references: [] },
    { current_state: {} },
    { questions: [{ text: "Different digest" }] },
  ]) {
    const denied = await call("context_project", { action: "update", ...capInput, changes });
    assert.equal(denied.isError, true);
    assert.deepEqual(
      (await call("context_project", { action: "read", selector: capId, view: "full" }))
        .structuredContent.todo,
      capSaved.structuredContent.todo,
    );
  }

  const resolvedQuestion = capSaved.structuredContent.todo.open_questions[0];
  const capResolved = await call("context_project", {
    action: "update",
    id: capId,
    revision: capSaved.structuredContent.todo.revision,
    key: "resolve-evidence",
    changes: {
      questions: [
        {
          ...resolvedQuestion,
          resolution: "Supported by this synthetic readback, not mere task completion",
        },
      ],
    },
  });
  assert.equal(capResolved.isError, undefined);
  const resolvedRead = {
    action: "read_question",
    id: capId,
    expected_revision: capResolved.structuredContent.todo.revision,
    record_id: resolvedQuestion.id,
  };
  assert.equal((await call("context_project", resolvedRead)).isError, true);
  const fullQuestion = await call("context_project", { ...resolvedRead, view: "full", limit: 40 });
  assert.equal(fullQuestion.isError, undefined);
  const { tool: resolvedTool, ...resolvedNext } = fullQuestion.structuredContent.read;
  assert.equal(resolvedNext.view, "full");
  assert.equal((await call(resolvedTool, resolvedNext)).isError, undefined);

  // Shared external metadata journey, receipts, invalid rollback, replay and fresh readback.
  const metadataProject = (
    await call("context_project", {
      action: "create",
      title: "External metadata",
      outcome: "No provider effects",
    })
  ).structuredContent.todo;
  await call("context_session", {
    action: "attach",
    selector: metadataProject.id,
    _session_id: "metadata",
  });
  const addInput = {
    id: metadataProject.id,
    revision: 1,
    key: "metadata-add",
    changes: {
      external_links: {
        add: [
          {
            url: "https://tracker.example/item/1",
            label: "Scoped tracking",
            kind: "tracking",
            coverage: "partial",
            observation: { observed_at: "2025-01-01T05:30:00.123+05:30" },
          },
        ],
      },
    },
    _session_id: "metadata",
  };
  const added = await call("context_project", { action: "update", ...addInput });
  assert.equal(added.isError, undefined);
  const externalId = added.structuredContent.external_link_ids[0];
  assert.deepEqual(JSON.parse(added.content[0].text).external_link_ids, [externalId]);
  assert.deepEqual(
    (await call("context_project", { action: "update", ...addInput, revision: 99 }))
      .structuredContent.todo,
    added.structuredContent.todo,
  );
  for (const changes of [
    { external_links: { add: [{ url: "file:///secret", label: "bad", kind: "reference" }] } },
    {
      external_links: {
        add: [{ url: "https://tracker.example/missing", label: "bad", kind: "tracking" }],
      },
    },
    { external_links: { update: [{ id: externalId }] } },
    { external_links: { remove: ["ffffffff-ffff-ffff-ffff-ffffffffffff"] } },
    { external_links: { update: [{ id: externalId, observation: { unknown: "bad" } }] } },
    ...["2025-01-01", "2025-02-30T00:00:00Z"].map((observed_at) => ({
      external_links: { update: [{ id: externalId, observation: { observed_at } }] },
    })),
    {
      external_links: {
        add: [
          {
            url: "https://tracker.example/incomplete-date",
            label: "Missing timezone",
            kind: "reference",
            observation: { observed_at: "2025-01-01T00:00:00" },
          },
        ],
      },
    },
  ]) {
    const bad = await call("context_project", {
      action: "update",
      id: metadataProject.id,
      revision: 2,
      key: "bad-metadata",
      changes,
      _session_id: "metadata",
    });
    assert.equal(bad.isError, true);
    assert.deepEqual(
      (
        await call("context_project", {
          action: "read",
          selector: metadataProject.id,
          view: "full",
        })
      ).structuredContent.todo,
      added.structuredContent.todo,
    );
  }
  assert.equal(
    (await call("context_project", { action: "update", ...addInput, key: "stale-metadata" }))
      .isError,
    true,
  );
  const observed = await call("context_project", {
    action: "update",
    id: metadataProject.id,
    revision: 2,
    key: "metadata-observe",
    changes: {
      external_links: {
        update: [
          { id: externalId, observation: { status: "Done", observed_at: "2025-01-01T00:00:00Z" } },
        ],
      },
    },
    _session_id: "metadata",
  });
  assert.equal(observed.isError, undefined);
  assert.equal(observed.structuredContent.todo.status, "in_progress");
  const freshObserved = await call("context_project", {
    action: "read",
    selector: metadataProject.id,
    view: "full",
  });
  assert.deepEqual(freshObserved.structuredContent.todo.external_links[0].observation, {
    status: "Done",
    observed_at: "2025-01-01T00:00:00Z",
  });
  const removed = await call("context_project", {
    action: "update",
    id: metadataProject.id,
    revision: 3,
    key: "metadata-remove",
    changes: { external_links: { remove: [externalId] } },
    _session_id: "metadata",
  });
  assert.equal(removed.isError, undefined);
  assert.deepEqual(
    (await call("context_project", { action: "read", selector: metadataProject.id, view: "full" }))
      .structuredContent.todo.external_links,
    [],
  );

  console.log(
    "PASS: Stdio MCP server integration tests (all eight tools invoked, schema validation, anchored edits, parallel _session_id isolation, cross-host MCP isolation, AGY transcript recap)",
  );
} finally {
  await client.close().catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
}
