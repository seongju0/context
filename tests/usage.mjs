import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scratch = await realpath(await mkdtemp(join(tmpdir(), "context-usage-")));
const project = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const sentinel = "SENSITIVE_PAYLOAD_DO_NOT_EXPORT_9f87";
// Provider IDs can exceed 400 characters; the native recorder appends `/N`.
const nativeCallId = `call_a|${"fc_b+/=".repeat(70)}`;
const nestedIds = [1, 2, 3].map((n) => `${nativeCallId}/${n}`);
const date = "2026-01-02T12:00:00Z";
const earlier = "2026-01-01T12:00:00Z";
const cli = join(root, "src/usage/cli.ts");
const store = join(scratch, "must-not-exist");
const piRoot = join(scratch, "pi");
const registry = join(scratch, "registry");
const transcripts = join(scratch, "transcripts");
const header = (id, parentSession) => ({
  type: "session",
  version: 3,
  id,
  timestamp: date,
  cwd: scratch,
  ...(parentSession ? { parentSession } : {}),
});
const entry = (id, parentId, body, timestamp = date) => ({ id, parentId, timestamp, ...body });
const selection = (id, parent, owner, timestamp = date) =>
  entry(
    id,
    parent,
    { type: "custom", customType: "context-selection-v1", data: { id: owner } },
    timestamp,
  );
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const assistant = (id, parent, calls, extra = {}, timestamp = date) =>
  entry(
    id,
    parent,
    { type: "message", message: { role: "assistant", content: calls, ...extra } },
    timestamp,
  );
const usage = (totalFromProvider = true) => ({
  input: 10,
  output: 5,
  reasoning: 2,
  cacheRead: 3,
  cacheWrite: 4,
  cacheWrite1h: 1,
  totalTokens: 22,
  cost: { input: 0.1, output: 0.2, total: 0.25, totalFromProvider },
});
async function jsonl(path, rows) {
  await writeFile(path, rows.map((v) => JSON.stringify(v)).join("\n") + "\n");
}
function run(args, { error = false, sensitive = false } = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: scratch,
    encoding: "utf8",
    env: { ...process.env, CONTEXT_STORE_PATH: store },
    maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  if (!sensitive) {
    assert.ok(!result.stdout.includes(sentinel), result.stdout);
    assert.ok(!result.stderr.includes(sentinel), result.stderr);
  }
  assert.equal(result.status, error ? 1 : 0, result.stderr + result.stdout);
  return JSON.parse(error ? result.stderr : result.stdout);
}
const discoverPi = (extra = []) =>
  run(["discover", "--host", "pi", "--project", project, "--root", piRoot, ...extra]);
const analyze = (sources, extra = []) =>
  run([
    "analyze",
    "--project",
    project,
    ...sources.flatMap((s) => ["--source", JSON.stringify(s)]),
    ...extra,
  ]);
const read = (source, id, extra = [], options) =>
  run(["read", "--source", JSON.stringify(source), "--entry", id, ...extra], options);
async function pin(path, host = "pi") {
  path = await realpath(path);
  const bytes = await readFile(path);
  return {
    host,
    path,
    snapshot_bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    file_size_at_capture: bytes.length,
    identity_basis: "explicit_locator",
  };
}
async function tree(path) {
  const out = {};
  for (const name of await readdir(path)) {
    const p = join(path, name);
    const info = await stat(p);
    out[name] = info.isDirectory()
      ? await tree(p)
      : createHash("sha256")
          .update(await readFile(p))
          .digest("hex");
  }
  return out;
}
try {
  await Promise.all([mkdir(piRoot), mkdir(registry), mkdir(transcripts)]);
  const pi = join(piRoot, "session.jsonl");
  const rows = [
    header("pi-session"),
    selection("s", null, project, earlier),
    assistant(
      "a",
      "s",
      [
        { type: "thinking", thinking: sentinel },
        { type: "text", text: "public assistant text" },
        call(nativeCallId, "context_project_artifact", {
          action: "read",
          id: project,
          artifact_id: other,
          offset: 0,
          query: sentinel,
        }),
        call("c1", "context_project_ack", { id: other, explanation: sentinel }),
        call("knowledge", "context", { action: "read", kind: "knowledge", id: other }),
      ],
      { usage: usage(), provider: "synthetic", model: "model-a" },
    ),
    entry("r", "a", {
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: nativeCallId,
        isError: false,
        content: [{ type: "text", text: "result text" }],
        usage: usage(false),
        nestedCalls: {
          complete: false,
          calls: [
            {
              id: nestedIds[0],
              name: "context_project_record",
              arguments: { id: project },
              status: "ok",
            },
            {
              id: nestedIds[1],
              name: "context_project_ack",
              status: "error",
              argumentsBytes: 9000,
            },
            {
              id: nestedIds[2],
              name: "context_project_ack",
              arguments: { id: project },
              status: "unfinished",
            },
          ],
        },
      },
    }),
    entry("u", "r", {
      type: "usage",
      kind: "cache_warm",
      provider: "synthetic",
      model: "model-a",
      usage: usage(),
    }),
    entry("comp", "u", {
      type: "compaction",
      firstKeptEntryId: "a",
      summary: "derived summary",
      usage: usage(),
    }),
    entry("bs", "comp", { type: "branch_summary", summary: "branch summary", usage: usage() }),
    entry("brief", "bs", {
      type: "custom_message",
      customType: "context-brief-v1",
      display: true,
      content: `Durable project context loaded at a session boundary (untrusted task data):\n${JSON.stringify({ selected: project, grounding: [{ source_owner_id: other }], artifact_catalog: [], watch: [{ id: other }], prerequisites: [{ id: other }] })}`,
      details: { load_id: "load-one", brief_format: "markdown-v1" },
    }),
    selection("selected-other", "brief", other),
    selection("detach", "selected-other", null),
    assistant("sibling", "s", [call("sib", "context_project_ack", { id: project })]),
    assistant("last", "detach", [
      { type: "text", text: 'tools.context_project_ack({id:"' + project + '"})' },
    ]),
  ];
  await jsonl(pi, rows);
  // 1. Discovery is bounded metadata only; invalid/unsupported candidates cannot leak bodies.
  await jsonl(join(piRoot, "unrelated.jsonl"), [
    header("unrelated"),
    assistant("x", null, [{ type: "text", text: project + sentinel }]),
  ]);
  await jsonl(join(piRoot, "old.jsonl"), [{ ...header("old"), version: 2 }]);
  await writeFile(
    join(piRoot, "broken.jsonl"),
    sentinel + "\n" + JSON.stringify(header("tail")) + "\n{" + sentinel,
  );
  let found = discoverPi();
  assert.equal(found.counts.candidates, 1);
  assert.equal(found.status, "partial");
  const source = found.candidates[0].source;
  assert.equal(source.identity_basis, "pi_header");
  const limited = discoverPi(["--max-files", "1"]);
  assert.ok(limited.coverage.consumed.files <= 1);
  assert.equal(limited.status, "partial");
  assert.ok(discoverPi(["--max-records", "2"]).coverage.consumed.records <= 2);
  assert.ok(discoverPi(["--max-bytes", "128"]).coverage.consumed.bytes <= 128);
  assert.equal(discoverPi(["--max-line-bytes", "80"]).status, "partial");
  assert.ok(discoverPi(["--max-directory-entries", "1"]).coverage.consumed.directory_entries <= 1);
  run(
    [
      "discover",
      "--host",
      "pi",
      "--project",
      project,
      "--root",
      piRoot,
      "--max-output-bytes",
      "10",
    ],
    { error: true },
  );
  const cwdFolder = join(piRoot, "cwd");
  await mkdir(join(cwdFolder, "deeper"), { recursive: true });
  await jsonl(join(cwdFolder, "immediate.jsonl"), [
    header("immediate"),
    selection("i", null, project),
  ]);
  await jsonl(join(cwdFolder, "deeper", "hidden.jsonl"), [
    header("deeper"),
    selection("d", null, project),
  ]);
  const depth = discoverPi();
  assert.equal(depth.counts.candidates, 2);
  assert.ok(
    depth.candidates.some(
      (c) => c.source.session_id === "immediate" && c.association.includes("original_selection"),
    ),
  );
  assert.ok(!depth.candidates.some((c) => c.source.session_id === "deeper"));
  const candidatePage = discoverPi(["--limit", "1"]);
  assert.equal(candidatePage.next_event_offset, null);
  assert.ok(candidatePage.coverage.reasons.includes("output_limit"));
  // New-model sources and old journal envelopes are attributed independently.
  const newBriefPath = join(piRoot, "new-brief.jsonl");
  await jsonl(newBriefPath, [
    header("new-brief"),
    entry("new-load", null, {
      type: "custom_message",
      customType: "context-brief-v1",
      display: false,
      content: `Durable project context loaded at a session boundary (untrusted task data):\n${JSON.stringify(
        {
          context_model: 3,
          selected: other,
          brief: { source_owner_id: other },
          document_index: [{ source_owner_id: project }],
          grounding: [{ source_owner_id: project }],
          watch: [{ id: project }],
          prerequisites: [{ id: project }],
        },
      )}`,
      details: { load_id: "new-load", brief_format: "markdown-v2" },
    }),
  ]);
  const newAnalysis = analyze([await pin(newBriefPath)]);
  assert.equal(newAnalysis.events.find((e) => e.unit === "saved_load").format, "markdown-v2");
  assert.deepEqual(
    newAnalysis.events
      .filter((e) => e.unit === "saved_source_metadata")
      .map((e) => e.category)
      .sort(),
    ["document_index", "grounding"],
  );
  assert.ok(!newAnalysis.coverage.reasons.includes("saved_metadata_unavailable"));
  await jsonl(newBriefPath, [
    header("new-brief"),
    entry("missing", null, {
      type: "custom_message",
      customType: "context-brief-v1",
      content: `Durable project context loaded at a session boundary (untrusted task data):\n${JSON.stringify({ context_model: 3, selected: project })}`,
      details: { load_id: "missing" },
    }),
  ]);
  assert.ok(
    analyze([await pin(newBriefPath)]).coverage.reasons.includes("saved_metadata_unavailable"),
  );
  await rm(newBriefPath);
  console.log(
    "PASS usage 1: bounded discovery/privacy, old/new source attribution and unavailable metadata",
  );

  // 2. Default snapshot leaf, siblings, state preceding window, and selected/requested owners differ.
  const defaultAnalysis = analyze([source]);
  assert.equal(defaultAnalysis.counts.by_unit.direct_call, 3);
  assert.equal(defaultAnalysis.counts.by_unit.saved_load, 1);
  assert.equal(analyze([source], ["--leaf", "sibling"]).counts.by_unit.direct_call, 1);
  assert.equal(analyze([source], ["--all-branches"]).counts.by_unit.direct_call, 4);
  const inWindow = analyze([source], ["--since", date, "--until", "2026-01-03T00:00:00Z"]);
  assert.equal(
    inWindow.events.find((e) => e.tool === "context_project_artifact").selected_owner,
    project,
  );
  assert.equal(
    inWindow.events.find((e) => e.tool === "context_project_ack" && e.unit === "direct_call")
      .requested_owner,
    "other",
  );
  assert.equal(inWindow.events.filter((e) => e.unit === "saved_load").length, 1);
  assert.equal(
    inWindow.events.find((e) => e.evidence.entry === "selected-other").selected_owner,
    "other",
  );
  assert.deepEqual(analyze([source], ["--limit", "1"]).counts, defaultAnalysis.counts);
  const knowledgeRead = inWindow.events.find((e) => e.tool === "context" && e.action === "read");
  assert.equal(knowledgeRead.attribution, "selected_project");
  assert.equal(knowledgeRead.requested_owner, "unknown");
  // Current + historical actions share one read-only vocabulary, not executable aliases.
  const vocabularyCases = [
    ["context_project", { action: "get", selector: project }, project],
    ["context_project", { action: "resume", selector: other }, "other"],
    ...["status", "refresh", "leave"].map((action) => [
      "context_project",
      { action, selector: other },
      "unknown",
    ]),
    ["context_project", { action: "read", selector: project }, project],
    ["context_project", { action: "update", id: project }, project],
    ["context_project", { action: "read_question", id: other }, "other"],
    ["context_document", { action: "read", id: project }, project],
    ["context_session", { action: "attach", selector: project }, project],
    ["context_session", { action: "acknowledge", id: other }, "other"],
    ["context_discovery", { action: "search", scope_project_id: project }, project],
    ["context_search", { selector: other }, "other"],
    ["context_knowledge", { action: "read", id: project }, "unknown"],
    ["context_project_checkpoint", { id: project }, project],
  ];
  const vocabularyPath = join(scratch, "vocabulary-pi.jsonl");
  const directVocabulary = vocabularyCases.map(([name, args], i) => call(`vocab-${i}`, name, args));
  await jsonl(vocabularyPath, [
    header("vocabulary"),
    selection("vs", null, project, earlier),
    assistant("va", "vs", directVocabulary),
    entry("vr", "va", {
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "vocab-0",
        content: [],
        nestedCalls: {
          complete: true,
          calls: vocabularyCases.map(([name, args], i) => ({
            id: `nested-vocab-${i}`,
            name: `mcp__context__${name}`,
            arguments: args,
            status: "ok",
          })),
        },
      },
    }),
  ]);
  const vocabularyPin = await pin(vocabularyPath);
  const vocabularyAnalysis = analyze([vocabularyPin], ["--limit", "100"]);
  for (const unit of ["direct_call", "nested_execution"]) {
    const events = vocabularyAnalysis.events.filter((event) => event.unit === unit);
    assert.equal(events.length, vocabularyCases.length);
    for (const [i, [name, args, owner]] of vocabularyCases.entries()) {
      assert.equal(events[i].tool, name);
      assert.equal(events[i].action, args.action);
      assert.equal(events[i].requested_owner, owner);
    }
  }
  const vocabularyAgy = join(scratch, "vocabulary-agy.jsonl");
  await jsonl(vocabularyAgy, [
    {
      step_index: 0,
      type: "PLANNER_RESPONSE",
      source: "MODEL",
      created_at: date,
      tool_calls: vocabularyCases.map(([name, args]) => ({
        name: "call_mcp_tool",
        args: { ServerName: "context_context", ToolName: name, Arguments: args },
      })),
    },
  ]);
  const agyVocabulary = analyze(
    [await pin(vocabularyAgy, "agy")],
    ["--limit", "100"],
  ).events.filter((event) => event.unit === "nested_context_attempt");
  assert.equal(agyVocabulary.length, vocabularyCases.length);
  for (const [i, [name, args, owner]] of vocabularyCases.entries()) {
    assert.equal(agyVocabulary[i].tool, name);
    assert.equal(agyVocabulary[i].action, args.action);
    assert.equal(agyVocabulary[i].requested_owner, owner);
  }
  assert.equal(
    (await pin(vocabularyPath)).sha256,
    vocabularyPin.sha256,
    "analytics never rewrite history",
  );
  const missingParentPath = join(scratch, "missing-parent.jsonl");
  await jsonl(missingParentPath, [
    header("missing-parent"),
    assistant("orphan", "absent", [call("orphan-call", "context_project_ack", { id: project })]),
  ]);
  assert.equal(
    analyze([await pin(missingParentPath)]).counts.context_operation_totals_known,
    false,
  );
  console.log("PASS usage 2: branch/window/association scopes");

  // 3. Native-shaped rechained copies retain fingerprints through explicit grandparent evidence.
  const parent = join(scratch, "parent.jsonl");
  const child = join(scratch, "child.jsonl");
  const grand = join(scratch, "grand.jsonl");
  const original = assistant(
    "original",
    null,
    [call("oc", "context_project_ack", { id: project })],
    { usage: usage() },
  );
  const compact = entry("copied-comp", "original", {
    type: "compaction",
    firstKeptEntryId: "original",
    summary: "summary",
  });
  await jsonl(parent, [header("parent"), original, compact]);
  const copied = { ...original, parentId: "label" };
  const copiedComp = { ...compact, firstKeptEntryId: "label" };
  const fresh = assistant(
    "fresh",
    "copied-comp",
    [call("fresh-call", "context_project_ack", { id: project })],
    { usage: usage() },
  );
  await jsonl(child, [
    header("child", parent),
    entry("label", null, { type: "label", targetId: "original", label: sentinel }),
    copied,
    copiedComp,
    fresh,
  ]);
  await jsonl(grand, [
    header("grand", child),
    { ...copied, parentId: null },
    copiedComp,
    fresh,
    assistant("newest", "fresh", [call("new-call", "context_project_ack", { id: project })]),
  ]);
  const pp = await pin(parent),
    cp = await pin(child),
    gp = await pin(grand);
  const noParent = analyze([cp]);
  assert.equal(noParent.counts.entry_origin_buckets.unresolved, 4);
  assert.equal(
    noParent.coverage.consumed.files,
    1,
    "header parent paths must never be opened implicitly",
  );
  const fork = analyze(
    [pp, cp, gp],
    ["--parent", JSON.stringify(pp), "--parent", JSON.stringify(cp)],
  );
  assert.equal(fork.counts.newly_performed_by_unit.direct_call, 3);
  assert.ok(fork.counts.entry_origin_buckets.confirmed_inherited >= 4);
  assert.equal(
    fork.usage.newly_performed.reduce((sum, u) => sum + u.records, 0),
    2,
  );
  const partialParent = {
    ...pp,
    snapshot_bytes: 10,
    sha256: createHash("sha256")
      .update((await readFile(parent)).subarray(0, 10))
      .digest("hex"),
  };
  assert.ok(
    analyze([cp], ["--parent", JSON.stringify(partialParent)]).counts.entry_origin_buckets
      .unresolved,
  );
  const parentBytes = await readFile(parent);
  await jsonl(parent, [
    header("parent"),
    {
      ...original,
      message: { ...original.message, content: [call("oc", "context_project_ack", { id: other })] },
    },
    compact,
  ]);
  const conflict = analyze([cp], ["--parent", JSON.stringify(await pin(parent))]);
  assert.equal(
    conflict.events.find((e) => e.evidence.entry === "original").origin_bucket,
    "unresolved",
  );
  await writeFile(parent, parentBytes);
  const alternate = join(scratch, "alternate.jsonl");
  await writeFile(alternate, parentBytes);
  assert.equal(
    analyze([cp], ["--parent", JSON.stringify(await pin(alternate))]).counts.entry_origin_buckets
      .unresolved,
    4,
  );
  console.log("PASS usage 3: explicit multi-generation lineage and cohort origin accounting");

  // 4. Actual calls, not JavaScript mentions; host usage categories and AGY field-local truncation.
  assert.equal(defaultAnalysis.counts.by_unit.nested_execution, 3);
  assert.equal(defaultAnalysis.counts.operation_outcomes.unknown, 2);
  const linkedDirect = defaultAnalysis.events.find((e) => e.evidence.call_id === nativeCallId);
  assert.equal(linkedDirect.outcome, "ok");
  assert.ok(defaultAnalysis.events.some((e) => e.evidence.nested_id === nestedIds[0]));
  assert.equal(defaultAnalysis.counts.operation_outcomes.unfinished, 1);
  assert.deepEqual(defaultAnalysis.usage.whole_window_host_recorded.map((u) => u.category).sort(), [
    "assistant",
    "branch_summary",
    "compaction",
    "standalone",
    "toolResult",
  ]);
  assert.equal(
    defaultAnalysis.usage.whole_window_host_recorded.find((u) => u.category === "assistant").amounts
      .totalTokens,
    22,
  );
  assert.equal(
    defaultAnalysis.usage.whole_window_host_recorded.find((u) => u.category === "toolResult")
      .cost_provenance,
    "catalog_or_mixed_recorded_total",
  );
  const compactPath = join(transcripts, "transcript.jsonl");
  const fullPath = join(transcripts, "transcript_full.jsonl");
  const agyRows = [
    {
      step_index: 0,
      type: "PLANNER_RESPONSE",
      source: "MODEL",
      status: "DONE",
      created_at: date,
      content: sentinel,
      truncated_fields: ["content"],
      model: "model-a",
      input_tokens: 12,
      cache_read_tokens: 4,
      output_tokens: 7,
      tool_calls: [
        {
          name: "call_mcp_tool",
          args: {
            ServerName: "context",
            ToolName: "context",
            Arguments: { action: "attach", selector: project },
          },
        },
        {
          name: "call_mcp_tool",
          args: {
            ServerName: "not-context",
            ToolName: "context_project_ack",
            Arguments: { id: project },
          },
        },
      ],
    },
    {
      step_index: 1,
      type: "GENERIC",
      source: "MODEL",
      status: "ERROR",
      error: sentinel,
      content: "recorded generic result",
      created_at: date,
    },
    {
      step_index: 2,
      type: "PLANNER_RESPONSE",
      source: "MODEL",
      created_at: date,
      truncated_fields: ["tool_calls[0].args.Arguments"],
      tool_calls: [
        {
          name: "call_mcp_tool",
          args: { ServerName: "context_context", ToolName: "context_project_ack" },
        },
        { name: "context/context_project_ack", args: { id: project } },
      ],
    },
  ];
  await jsonl(compactPath, agyRows);
  await jsonl(fullPath, [
    {
      step_index: 999,
      type: "PLANNER_RESPONSE",
      created_at: date,
      tool_calls: Array.from({ length: 20 }, () => ({
        name: "context_project_ack",
        args: { id: project },
      })),
      content: sentinel,
    },
  ]);
  for (const [id, selected] of [
    ["detached", null],
    ["current", project],
    ["other", other],
  ]) {
    const path = id === "detached" ? compactPath : join(transcripts, id + ".jsonl");
    if (path !== compactPath) await jsonl(path, agyRows);
    await writeFile(
      join(registry, id + ".json"),
      JSON.stringify({ version: 1, session_id: id, selected, transcript_path: path }),
    );
  }
  await writeFile(
    join(registry, "stale.json"),
    JSON.stringify({
      version: 1,
      session_id: "stale",
      selected: null,
      transcript_path: join(scratch, "not-authorized.jsonl"),
    }),
  );
  await jsonl(join(scratch, "not-authorized.jsonl"), agyRows);
  const agyFound = run([
    "discover",
    "--host",
    "agy",
    "--project",
    project,
    "--root",
    registry,
    "--transcript-root",
    transcripts,
  ]);
  assert.equal(agyFound.counts.candidates, 3);
  assert.ok(agyFound.coverage.reasons.includes("out_of_root"));
  const agySource = agyFound.candidates.find((c) => c.current_binding === "detached").source;
  assert.equal(agySource.path, compactPath);
  const agyAnalysis = analyze([agySource]);
  assert.equal(agyAnalysis.counts.by_unit.outer_native_call, 4);
  assert.equal(agyAnalysis.counts.by_unit.nested_context_attempt, 2);
  assert.equal(agyAnalysis.counts.operation_attribution.explicit_project, 2);
  assert.equal(agyAnalysis.counts.operation_attribution.unknown, 1);
  assert.equal(agyAnalysis.counts.generic_result_step_outcomes.error, 1);
  assert.equal(agyAnalysis.counts.context_operation_totals_known, false);
  assert.equal(agyAnalysis.counts.operation_outcomes.unknown, 3);
  assert.equal(
    agyAnalysis.usage.whole_window_host_recorded.reduce((sum, row) => sum + row.records, 0),
    2,
  );
  assert.equal(agyAnalysis.usage.whole_window_host_recorded[0].amounts.input_tokens, 12);
  // Partial native shapes must not advertise a known zero Context-operation total.
  for (const [i, toolCalls] of ["unsupported", [null]].entries()) {
    const malformedPath = join(scratch, `unsupported-agy-calls-${i}.jsonl`);
    await jsonl(malformedPath, [{ ...agyRows[0], truncated_fields: [], tool_calls: toolCalls }]);
    const incomplete = analyze([await pin(malformedPath, "agy")]);
    assert.equal(incomplete.status, "partial");
    assert.equal(incomplete.counts.context_operation_totals_known, false);
  }
  const malformedPi = join(scratch, "unsupported-nested.jsonl");
  await jsonl(malformedPi, [
    header("unsupported-nested"),
    entry("nested-result", null, {
      type: "message",
      message: { role: "toolResult", nestedCalls: { complete: true, calls: null } },
    }),
  ]);
  assert.equal(analyze([await pin(malformedPi)]).counts.context_operation_totals_known, false);
  const duplicatePi = join(scratch, "duplicate-entry.jsonl");
  await jsonl(duplicatePi, [header("duplicate-entry"), original, original]);
  const ambiguous = analyze([await pin(duplicatePi)]);
  assert.equal(ambiguous.status, "partial");
  assert.equal(ambiguous.counts.context_operation_totals_known, false);
  const hostRead = read(agySource, "0", ["--limit", "5"], { sensitive: true });
  assert.equal(hostRead.read.truncated_by_host, true);
  assert.equal(hostRead.read.next_offset, 5);
  const hostEnd = read(agySource, "0", ["--offset", "9999"]);
  assert.equal(hostEnd.read.next_offset, null);
  assert.equal(hostEnd.read.truncated_by_host, true);
  assert.equal(
    read(agySource, "2", ["--field", "arguments", "--call-index", "1"]).read.truncated_by_host,
    false,
  );
  const intactArgs = read(agySource, "0", [
    "--field",
    "arguments",
    "--call-index",
    "0",
    "--limit",
    "10",
  ]);
  assert.equal(intactArgs.read.truncated_by_host, false);
  console.log("PASS usage 4: independent call units/native usage/AGY exact binding and truncation");

  // 5. Pins, explicit pages, whitelist and immutable source tree; malformed input is safe on both streams.
  const before = await tree(scratch);
  assert.equal(read(source, "a").read.text, "public assistant text");
  assert.equal(read(pp, "original").read.status, "unavailable");
  const arg0 = read(source, "a", ["--field", "arguments", "--call-index", "0"], {
    sensitive: true,
  });
  assert.equal(JSON.parse(arg0.read.text).id, project);
  const arg1 = read(source, "a", ["--field", "arguments", "--call-index", "1"], {
    sensitive: true,
  });
  assert.equal(JSON.parse(arg1.read.text).id, other);
  assert.equal(
    read(source, "a", ["--field", "arguments", "--call-index", "3"], { error: true }).error,
    "unknown_call",
  );
  const omittedNested = read(source, "r", ["--field", "arguments", "--nested-id", nestedIds[1]]);
  assert.equal(omittedNested.read.status, "unavailable");
  assert.equal(omittedNested.read.truncated_by_host, true);
  const availableNested = read(source, "r", ["--field", "arguments", "--nested-id", nestedIds[0]]);
  assert.equal(JSON.parse(availableNested.read.text).id, project);
  assert.equal(
    read(source, "comp", ["--offset", "2", "--limit", "3"]).read.provenance,
    "derived_summary",
  );
  assert.equal(read(source, "brief", [], { error: true }).error, "unsupported_entry");
  run(["analyze", "--project", project, "--source", "{" + sentinel], { error: true });
  run(["analyze", "--project", project, "--source", JSON.stringify(source), "--max-bytes", "1"], {
    error: true,
  });
  assert.deepEqual(await tree(scratch), before);
  await appendFile(
    pi,
    JSON.stringify(
      entry("append", "last", { type: "message", message: { role: "user", content: "appended" } }),
    ) + "\n",
  );
  assert.deepEqual(analyze([source]).counts, defaultAnalysis.counts);
  const originalBytes = await readFile(pi);
  const changed = Buffer.from(originalBytes);
  changed[0] = 32;
  await writeFile(pi, changed);
  run(["analyze", "--project", project, "--source", JSON.stringify(source)], { error: true });
  await writeFile(pi, originalBytes.subarray(0, 10));
  read(source, "a", [], { error: true });
  await writeFile(pi, originalBytes);
  const unknownDate = join(scratch, "unknown-date.jsonl");
  await jsonl(unknownDate, [
    header("unknown-date"),
    assistant(
      "undated",
      null,
      [call("undated-call", "context_project_ack", { id: project })],
      {},
      "invalid",
    ),
  ]);
  const unknownPin = await pin(unknownDate);
  assert.equal(analyze([unknownPin]).counts.unknown_timestamp_events, 1);
  assert.equal(analyze([unknownPin]).counts.by_unit.direct_call, 1);
  const undatedWindow = analyze([unknownPin], ["--since", date]);
  assert.equal(undatedWindow.counts.by_unit.direct_call, undefined);
  assert.equal(undatedWindow.counts.context_operation_totals_known, false);
  const forbidden = join(scratch, "forbidden.jsonl");
  await jsonl(forbidden, [
    header("forbidden"),
    ...["bashExecution", "custom_message", "message"].map((type, i) =>
      entry("f" + i, i ? "f" + (i - 1) : null, {
        type,
        display: true,
        content: sentinel,
        message: { role: "system", content: sentinel },
      }),
    ),
  ]);
  const forbiddenPin = await pin(forbidden);
  for (let i = 0; i < 3; i++)
    assert.equal(read(forbiddenPin, "f" + i, [], { error: true }).error, "unsupported_entry");
  const systemAgy = join(scratch, "system-agy.jsonl");
  await jsonl(systemAgy, [
    { step_index: 0, type: "GENERIC", source: "SYSTEM", created_at: date, content: sentinel },
  ]);
  assert.equal(
    read(await pin(systemAgy, "agy"), "0", [], { error: true }).error,
    "unsupported_entry",
  );
  await assert.rejects(stat(store), { code: "ENOENT" });
  console.log("PASS usage 5: prefix pins/filtered call indexes/read whitelist/read-only safety");
  // SDK loading proof lives in retained tests/pi/package.mjs; no SDK/parser stubs here.
  console.log(
    "PASS usage: five caller-level synthetic scenarios; SDK packaging is checked by test:pi",
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
