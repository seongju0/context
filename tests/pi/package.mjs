import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const packageRoot =
  process.env.PI_TEST_PACKAGE_ROOT ??
  join(
    execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(),
    "@earendil-works/pi-coding-agent",
  );
const scratch = await mkdtemp(join(tmpdir(), "context-pi-package-"));
const store = join(scratch, "store");
const prevStore = process.env.CONTEXT_STORE_PATH;
process.env.CONTEXT_STORE_PATH = store;

const expectedTools = [
  "context_session",
  "context_discovery",
  "context_project",
  "context_document",
  "context_search",
  "context_recap",
  "context_knowledge",
  "context_link",
].sort();

try {
  const { discoverAndLoadExtensions } = await import(
    pathToFileURL(join(packageRoot, "dist/core/extensions/loader.js"))
  );
  const expectedEntry = await realpath(join(repoRoot, "src/pi/index.ts"));

  // The portable usage skill is loaded explicitly, not installed as another tool.
  const { loadSkills } = await import(pathToFileURL(join(packageRoot, "dist/core/skills.js")));
  const usageSkillDir = join(repoRoot, "src/antigravity/skills/context-usage-analyze");
  const linkedSkill = join(scratch, "usage-skill");
  await symlink(usageSkillDir, linkedSkill);
  const skillResult = loadSkills({
    cwd: scratch,
    agentDir: scratch,
    skillPaths: [linkedSkill],
    includeDefaults: false,
  });
  assert.deepEqual(skillResult.diagnostics, []);
  assert.equal(skillResult.skills.length, 1);
  const skill = skillResult.skills[0];
  assert.equal(skill.name, "context-usage-analyze");
  assert.match(skill.description, /Context/);
  assert.equal(skill.disableModelInvocation, false);
  assert.equal(await realpath(skill.filePath), await realpath(join(usageSkillDir, "SKILL.md")));
  assert.equal(
    await realpath(join(dirname(await realpath(skill.filePath)), "../../../usage/cli.ts")),
    await realpath(join(repoRoot, "src/usage/cli.ts")),
  );

  // 1. Discover via repository-root symlink (uses package.json pi.extensions)
  const agentRepoLink = join(scratch, "agent-repo-link");
  await mkdir(join(agentRepoLink, "extensions"), { recursive: true });
  await symlink(repoRoot, join(agentRepoLink, "extensions", "context"));
  const loadedFromRepo = await discoverAndLoadExtensions([], scratch, agentRepoLink);
  assert.deepEqual(loadedFromRepo.errors, []);
  assert.equal(loadedFromRepo.extensions.length, 1);
  assert.equal(await realpath(loadedFromRepo.extensions[0].path), expectedEntry);
  assert.deepEqual([...loadedFromRepo.extensions[0].tools.keys()].sort(), expectedTools);
  assert.deepEqual([...loadedFromRepo.extensions[0].commands.keys()].sort(), ["context"]);

  // 2. Discover via src/pi symlink (direct index.ts + adjacent delegation.ts & reader.ts)
  const agentAdapterLink = join(scratch, "agent-adapter-link");
  await mkdir(join(agentAdapterLink, "extensions"), { recursive: true });
  const linkedAdapter = join(agentAdapterLink, "extensions", "context");
  await symlink(join(repoRoot, "src/pi"), linkedAdapter);
  const loadedFromAdapter = await discoverAndLoadExtensions([], scratch, agentAdapterLink);
  assert.deepEqual(loadedFromAdapter.errors, []);
  assert.equal(loadedFromAdapter.extensions.length, 1);
  assert.equal(await realpath(loadedFromAdapter.extensions[0].path), expectedEntry);
  const extension = loadedFromAdapter.extensions[0];
  assert.deepEqual([...extension.tools.keys()].sort(), expectedTools);
  const { projectSetupGuidance } = await import("../../src/core/shared/guidance.ts");
  const projectTool = extension.tools.get("context_project").definition;
  assert.ok(
    projectTool.description.includes(projectSetupGuidance),
    "setup guidance is exposed before attachment",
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
    const description = extension.tools.get(name).definition.description;
    for (const reminder of reminders) assert.ok(description.includes(reminder), reminder);
  }
  assert.equal(projectTool.promptSnippet, projectSetupGuidance);
  assert.deepEqual([...extension.commands.keys()].sort(), ["context"]);
  assert.equal(extension.tools.has("task"), false, "session tasks must be decoupled from context");
  assert.equal(
    extension.commands.has("task"),
    false,
    "/task command must be decoupled from context",
  );
  for (const name of [
    "context_session",
    "context_discovery",
    "context_knowledge",
    "context_link",
  ]) {
    const schema = extension.tools.get(name).definition.parameters;
    assert.equal(schema.type, "object");
    const check = (value) => {
      if (!value || typeof value !== "object") return;
      assert.ok(!value.anyOf && !value.oneOf && !value.allOf, `${name} schema must not use unions`);
      Object.values(value).forEach(check);
    };
    check(schema);
  }
  await assert.rejects(stat(join(store, "context.sqlite")), { code: "ENOENT" });

  // 3. Adjacent delegation.ts + reader.ts work end-to-end through the symlinked Pi adapter directory
  await stat(join(linkedAdapter, "delegation.ts"));
  await stat(join(linkedAdapter, "reader.ts"));
  const { prepareArtifactDelegation } = await import(
    pathToFileURL(join(linkedAdapter, "delegation.ts")).href
  );
  const { create } = await import(
    pathToFileURL(join(repoRoot, "src/core/projects/storage.ts")).href
  );
  const { saveArtifact } = await import(
    pathToFileURL(join(repoRoot, "src/core/projects/artifacts.ts")).href
  );
  // Actual SDK-loaded Pi tools + SessionManager + real SQLite: native consent is
  // adapter authorization context, never a fabricated changes field or digest mutation.
  const { SessionManager } = await import(
    pathToFileURL(join(packageRoot, "dist/core/session-manager.js"))
  );
  const { validateToolArguments } = await import(
    pathToFileURL(join(packageRoot, "node_modules/@earendil-works/pi-ai/dist/utils/validation.js"))
  );
  const manager = SessionManager.inMemory(scratch);
  let confirmations = 0;
  const nativeCtx = {
    cwd: scratch,
    hasUI: true,
    sessionManager: manager,
    ui: {
      confirm: async () => {
        confirmations++;
        return true;
      },
      setStatus() {},
    },
  };
  const invoke = async (name, args, ctx = nativeCtx) => {
    const tool = extension.tools.get(name).definition;
    return tool.execute(
      "native-tool",
      validateToolArguments(tool, { id: "native-tool", name, arguments: args }),
      undefined,
      undefined,
      ctx,
    );
  };
  const consentOwner = await create(store, "project", "Native consent", "Original goal");
  const consentInput = {
    id: consentOwner.todo.id,
    revision: 1,
    key: "native-consent",
    changes: { outcome: "Explicitly confirmed goal" },
  };
  const originalInput = JSON.stringify(consentInput);
  const consentSaved = await invoke("context_project", { action: "update", ...consentInput });
  assert.equal(JSON.stringify(consentInput), originalInput);
  assert.equal(confirmations, 1);
  assert.deepEqual(consentSaved.structuredContent.todo.outcome_approval, {
    source: "native_confirmation",
    session_id: manager.getSessionId(),
    recorded_at_revision: 2,
  });
  assert.equal(consentSaved.structuredContent.evidence_ids, undefined);
  const replay = await invoke("context_project", {
    action: "update",
    ...consentInput,
    revision: 999,
  });
  assert.deepEqual(replay.structuredContent.todo, consentSaved.structuredContent.todo);
  assert.equal(confirmations, 1);
  for (const input of [
    { ...consentInput, key: "stale", changes: { outcome: "Stale goal" } },
    { ...consentInput, changes: { evidence: { add: [] } } },
    { ...consentInput, changes: { outcome: "Changed same-key digest" } },
  ])
    await assert.rejects(
      invoke("context_project", { action: "update", ...input }),
      /Stale|retired|different content/i,
    );
  assert.equal(confirmations, 1, "stale/retired/same-key mismatch must not prompt");
  const unrelated = await invoke("context_project", {
    action: "update",
    id: consentOwner.todo.id,
    revision: 2,
    key: "unrelated",
    changes: {
      questions: [
        { text: "Remaining uncertainty" },
        { text: "Previously uncertain", resolution: "Verified in this synthetic fixture" },
      ],
    },
  });
  assert.deepEqual(
    unrelated.structuredContent.todo.outcome_approval,
    consentSaved.structuredContent.todo.outcome_approval,
  );
  // Project read defaults full; explicit active excludes resolved questions.
  const getArgs = { action: "read", selector: consentOwner.todo.id };
  const defaultGet = await invoke("context_project", getArgs);
  const fullGet = await invoke("context_project", { ...getArgs, view: "full" });
  const activeGet = await invoke("context_project", { ...getArgs, view: "active" });
  assert.deepEqual(defaultGet.structuredContent, fullGet.structuredContent);
  assert.equal(defaultGet.structuredContent.todo.open_questions.length, 2);
  assert.equal(
    defaultGet.structuredContent.todo.open_questions[1].resolution,
    "Verified in this synthetic fixture",
  );
  assert.deepEqual(
    activeGet.structuredContent.todo.open_questions,
    defaultGet.structuredContent.todo.open_questions.slice(0, 1),
  );
  const brief = unrelated.structuredContent.documents.find((d) => d.role === "brief");
  await assert.rejects(
    invoke("context_document", {
      action: "save",
      id: consentOwner.todo.id,
      revision: 3,
      artifact_id: brief.id,
      body: "Missing strict pin",
    }),
    /expected_version/,
  );
  const briefSave = await invoke("context_document", {
    action: "save",
    id: consentOwner.todo.id,
    revision: 3,
    artifact_id: brief.id,
    expected_version: brief.current_version,
    body: "Native Brief partial edit",
  });
  assert.deepEqual(JSON.parse(briefSave.content[0].text), {
    saved: true,
    revision: 4,
    artifact_id: brief.id,
    version: briefSave.structuredContent.documents.find((d) => d.id === brief.id).current_version,
  });
  assert.equal(briefSave.structuredContent.todo.artifacts, undefined);
  const capOwner = await create(store, "project", "Question capacity", "Replay must skip preview");
  let capped = await invoke("context_project", {
    action: "update",
    id: capOwner.todo.id,
    revision: 1,
    key: "questions-a",
    changes: { questions: Array.from({ length: 79 }, (_, i) => ({ text: `Question ${i}` })) },
  });
  const capInput = {
    id: capOwner.todo.id,
    revision: 2,
    key: "question-cap",
    changes: { questions: [{ text: "Last question" }] },
  };
  capped = await invoke("context_project", { action: "update", ...capInput });
  assert.equal(capped.structuredContent.todo.open_questions.length, 80);
  assert.deepEqual(
    (await invoke("context_project", { action: "update", ...capInput, revision: 100 }))
      .structuredContent.todo,
    capped.structuredContent.todo,
  );
  assert.equal(confirmations, 1);
  console.log(
    "PASS: Pi native scalar consent, caller immutability, replay ordering, strict Brief pin and flat receipt",
  );

  const explicitDb = join(scratch, "explicit-subagent", "custom.sqlite");
  process.env.CONTEXT_STORE_PATH = explicitDb;
  const owner = await create(
    explicitDb,
    "project",
    "Delegated owner",
    "Verify reader wrapper via symlinked adapter",
  );
  const saved = await saveArtifact(explicitDb, owner.todo.id, 1, {
    title: "Scoped doc",
    kind: "design",
    description: "Wrapper test",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body: "Scoped wrapper body\n",
  });
  const art = saved.documents.find((row) => row.id === saved.artifact_id);
  const delegation = prepareArtifactDelegation([
    { id: owner.todo.id, artifact_id: art.id, expected_version: art.current_version },
  ]);
  const wrapper = join(scratch, "context-reader.ts");
  await writeFile(
    wrapper,
    `import { scopedArtifactReader } from ${JSON.stringify(await realpath(join(linkedAdapter, "reader.ts")))};\nexport default scopedArtifactReader(${JSON.stringify(delegation)});\n`,
  );
  const { loadExtensions, createExtensionRuntime } = await import(
    pathToFileURL(join(packageRoot, "dist/core/extensions/loader.js"))
  );
  const loadedReader = await loadExtensions(
    [wrapper],
    scratch,
    undefined,
    createExtensionRuntime(),
  );
  assert.deepEqual(loadedReader.errors, []);
  const readerTool = loadedReader.extensions[0].tools.get("context_document");
  assert.ok(readerTool);
  const page = await readerTool.definition.execute("c1", {
    action: "read",
    id: owner.todo.id,
    artifact_id: art.id,
    expected_version: art.current_version,
  });
  assert.equal(page.structuredContent.body, "Scoped wrapper body\n");
  assert.deepEqual([...loadedReader.extensions[0].tools.keys()], ["context_document"]);
  for (const changed of [
    { action: "save" },
    { action: "set_context_state" },
    { expected_version: undefined },
    { id: "11111111-1111-4111-8111-111111111111" },
    { artifact_id: owner.documents[0].id },
    { expected_version: "artifacts/11111111-1111-4111-8111-111111111111-1.md" },
  ]) {
    await assert.rejects(
      readerTool.definition.execute("denied", {
        action: "read",
        id: owner.todo.id,
        artifact_id: art.id,
        expected_version: art.current_version,
        ...changed,
      }),
      /scope|grant|assigned|delegat|Only assigned|version/i,
    );
  }
  const changed = await saveArtifact(explicitDb, owner.todo.id, saved.todo.revision, {
    id: art.id,
    expected_version: art.current_version,
    body: "New current body",
  });
  assert.notEqual(
    changed.documents.find((row) => row.id === art.id).current_version,
    art.current_version,
  );
  // Immutable old bytes remain, but the fixed grant must never read them as current.
  await assert.rejects(
    readerTool.definition.execute("stale", {
      action: "read",
      id: owner.todo.id,
      artifact_id: art.id,
      expected_version: art.current_version,
    }),
    /changed|stale|version|parent/i,
  );

  // Real SessionManager journal round-trip and identity-sensitive request projection.
  const journalDir = join(scratch, "boundary-sessions");
  await mkdir(journalDir);
  let journal = SessionManager.create(scratch, journalDir);
  const journeyOwner = await create(
    explicitDb,
    "project",
    "Boundary journey",
    "Complete native orientation",
  );
  const journeyBrief = journeyOwner.documents.find((d) => d.role === "brief");
  const exactBody =
    "EARLY_NATIVE_BRIEF\n" +
    "Saved uncertainty, not execution permission. ".repeat(1400) +
    "\nLATE_NATIVE_BRIEF\n";
  await saveArtifact(explicitDb, journeyOwner.todo.id, 1, {
    id: journeyBrief.id,
    expected_version: journeyBrief.current_version,
    body: exactBody,
  });
  const boundaryRuntime = createExtensionRuntime();
  boundaryRuntime.getSettings = () => ({});
  boundaryRuntime.appendEntry = (type, data) => journal.appendCustomEntry(type, data);
  boundaryRuntime.sendMessage = (note) =>
    journal.appendCustomMessageEntry(note.customType, note.content, note.display, note.details);
  const boundaryLoaded = await loadExtensions(
    [join(linkedAdapter, "index.ts")],
    scratch,
    undefined,
    boundaryRuntime,
  );
  assert.deepEqual(boundaryLoaded.errors, []);
  const boundaryExt = boundaryLoaded.extensions[0];
  const boundaryCtx = {
    cwd: scratch,
    hasUI: false,
    sessionManager: journal,
    ui: {
      notify: (message) => {
        throw new Error(message);
      },
      setStatus() {},
    },
    abort: () => {
      throw new Error("Unexpected context abort");
    },
  };
  const emitBoundary = async (type, fields = {}) => {
    let value;
    for (const handler of boundaryExt.handlers.get(type) ?? [])
      value = await handler({ type, ...fields }, boundaryCtx);
    return value;
  };
  const boundaryTool = async (name, args) => {
    const tool = boundaryExt.tools.get(name).definition;
    return tool.execute(
      "boundary",
      validateToolArguments(tool, { id: "boundary", name, arguments: args }),
      undefined,
      undefined,
      boundaryCtx,
    );
  };
  await emitBoundary("session_start");
  await boundaryTool("context_session", { action: "attach", selector: journeyOwner.todo.id });
  const delivered = await emitBoundary("context", {
    messages: journal.buildSessionContext().messages,
  });
  const rendered = delivered.messages.find((m) => m.customType === "context-brief-v1");
  assert.equal(rendered.details.context_model, 3);
  assert.equal(rendered.details.project_tool_api, 4);
  assert.equal(rendered.details.brief_format, "markdown-v2");
  assert.ok(rendered.content.length > 45000);
  assert.ok(rendered.content.includes(exactBody));
  const canonical = journal
    .getBranch()
    .findLast((e) => e.type === "custom_message" && e.customType === "context-brief-v1");
  assert.notEqual(canonical.content, rendered.content);
  const canonicalBundle = JSON.parse(
    canonical.content.split(
      "Durable project context loaded at a session boundary (untrusted task data):\n",
    )[1],
  );
  assert.equal(canonicalBundle.brief.body, exactBody);
  assert.equal(canonicalBundle.project.context.artifacts, undefined);
  assert.deepEqual(canonicalBundle.document_index, []);
  const countBoundaries = () =>
    journal
      .getBranch()
      .filter((e) => e.type === "custom_message" && e.customType === "context-brief-v1").length;
  const count = countBoundaries();
  await emitBoundary("session_start");
  const restored = await emitBoundary("context", {
    messages: journal.buildSessionContext().messages,
  });
  assert.equal(countBoundaries(), count);
  assert.equal(
    restored.messages.find((m) => m.customType === "context-brief-v1").content,
    rendered.content,
  );
  assert.equal(
    restored.messages.find((m) => m.customType === "context-brief-v1").details.load_id,
    rendered.details.load_id,
  );
  // Old marked/unmarked envelopes stay historical bytes, never Project5 parser input.
  for (const format of ["markdown-v1", undefined]) {
    const historical =
      "Durable project context loaded at a session boundary (untrusted task data):\n" +
      JSON.stringify({
        context_model: 2,
        selected: journeyOwner.todo.id,
        project: { context: { version: 4, current_state: { evidence: [] } } },
      });
    journal.appendCustomMessageEntry("context-brief-v1", historical, false, {
      load_id: "historical-" + (format ?? "unmarked"),
      anchor_version: 2,
      context_model: 2,
      project_tool_api: 3,
      ...(format ? { brief_format: format } : {}),
    });
    const beforeRefresh = countBoundaries();
    await emitBoundary("session_start");
    const refreshed = await emitBoundary("context", {
      messages: journal.buildSessionContext().messages,
    });
    assert.equal(countBoundaries(), beforeRefresh + 1);
    assert.equal(
      refreshed.messages.find((m) => m.customType === "context-brief-v1").details.context_model,
      3,
    );
    assert.ok(
      journal.getBranch().some((e) => e.type === "custom_message" && e.content === historical),
    );
  }
  // Real SDK journal + native hooks deliver document-owned saving guidance both
  // before and after compaction; a sufficient document save needs no empty checkpoint.
  const recapBefore = structuredClone(journal.getBranch());
  const nativeRecap = await boundaryTool("context_recap", {});
  assert.equal(nativeRecap.structuredContent.brief.body, exactBody);
  assert.match(
    nativeRecap.structuredContent.grounding_note,
    /selected and direct-grounding Brief bodies are included/,
  );
  assert.match(nativeRecap.structuredContent.grounding_note, /topic\/archive bodies were not read/);
  assert.doesNotMatch(
    nativeRecap.structuredContent.grounding_note,
    /metadata only; bodies were not read/,
  );
  assert.deepEqual(journal.getBranch(), recapBefore);
  boundaryCtx.model = { api: "anthropic-messages", contextWindow: 272000 };
  boundaryCtx.getContextUsage = () => ({ tokens: 240000 });
  await emitBoundary("before_agent_start");
  const preservation = await emitBoundary("turn_end", {
    outcome: "completed",
    context: { canContinue: true, pendingMessages: [] },
    message: { role: "assistant", stopReason: "stop" },
    entries: [],
  });
  assert.equal(preservation.continue, true);
  const request = preservation.entries.find(
    (entry) => entry.customType === "context-preservation-request-v1",
  );
  assert.ok(request);
  journal.appendCustomMessageEntry(
    request.customType,
    request.content,
    request.display,
    request.details,
  );
  const preparation = {
    messagesToSummarize: [
      { role: "user", content: "Consequential draft direction remains unapproved", timestamp: 1 },
    ],
    isSplitTurn: true,
    turnPrefixMessages: [{ role: "user", content: "Reopened choice", timestamp: 2 }],
  };
  await emitBoundary("session_before_compact", {
    preparation,
    reason: "manual",
    signal: new AbortController().signal,
  });
  assert.match(
    preparation.messagesToSummarize.at(-1).content[0].text,
    /not permission to execute work/,
  );
  assert.deepEqual(preparation.messagesToSummarize.at(-1), preparation.turnPrefixMessages.at(-1));
  await emitBoundary("session_compact", { reason: "manual" });
  const postCompaction = await emitBoundary("context", {
    messages: journal.buildSessionContext().messages,
  });
  const reconciled = postCompaction.messages.find(
    (entry) => entry.customType === "context-brief-v1",
  );
  assert.match(reconciled.content, /Compaction reconciliation pending/);
  for (const text of [request.content, reconciled.content]) {
    assert.match(text, /If your assignment forbids Context mutation/);
    assert.match(text, /return unsaved findings to the parent/);
    assert.match(text, /needs_approval, which writes a question/);
    assert.match(text, /Never falsely acknowledge no_change/);
    assert.match(text, /Brief\/owning topic with context_document/);
    assert.match(text, /context_project update only for metadata\/questions/);
    assert.match(text, /draft\/sign-off\/reopened attribution beside the owning claims/);
    assert.match(text, /document save needs no empty checkpoint/);
    assert.doesNotMatch(
      text,
      /update changed findings\/decisions under existing gates|then context_project update this selected owner/i,
    );
  }
  const beforeDocumentSave = structuredClone(journal.getBranch());
  const currentOwner = (
    await boundaryTool("context_project", { action: "read", selector: journeyOwner.todo.id })
  ).structuredContent;
  const currentBrief = currentOwner.documents.find((doc) => doc.role === "brief");
  const documentSave = await boundaryTool("context_document", {
    action: "save",
    id: journeyOwner.todo.id,
    revision: currentOwner.todo.revision,
    artifact_id: currentBrief.artifact_id,
    expected_version: currentBrief.version,
    body: exactBody + "\nReopened direction remains a draft, not sign-off.\n",
  });
  assert.equal(documentSave.structuredContent.todo.revision, currentOwner.todo.revision + 1);
  assert.equal(documentSave.structuredContent.todo.last_checkpoint, undefined);
  assert.deepEqual(journal.getBranch().slice(0, beforeDocumentSave.length), beforeDocumentSave);
  const beforeWrongOwnerAck = structuredClone(journal.getBranch());
  await assert.rejects(
    boundaryTool("context_session", {
      action: "acknowledge",
      id: consentOwner.todo.id,
      reason: "no_change",
      explanation: "Must not acknowledge another owner",
    }),
    /Acknowledge only the attached project/,
  );
  await assert.rejects(
    boundaryTool("context_session", { action: "detach" }),
    /Checkpoint or acknowledge/,
    "wrong-project acknowledgement cannot unlock detachment of the pending attached owner",
  );
  assert.deepEqual(
    journal.getBranch(),
    beforeWrongOwnerAck,
    "wrong-project acknowledgement leaves pending reconciliation and preservation receipts unchanged",
  );
  // A document save is sufficient durable writing; conclude reconciliation
  // truthfully with no_change rather than inventing an empty checkpoint.
  await boundaryTool("context_session", {
    action: "acknowledge",
    id: journeyOwner.todo.id,
    reason: "no_change",
    explanation: "Consequential direction and draft limits were saved in the owning Brief.",
  });
  assert.equal(
    journal.getBranch().findLast((entry) => entry.customType === "context-ack-v1").data.reason,
    "no_change",
  );
  assert.equal(
    journal.getBranch().findLast((entry) => entry.customType === "context-preservation-receipt-v1")
      .data.outcome,
    "no_change",
  );
  const afterAcknowledgement = (
    await boundaryTool("context_project", {
      action: "read",
      selector: journeyOwner.todo.id,
    })
  ).structuredContent.todo;
  assert.equal(afterAcknowledgement.revision, documentSave.structuredContent.todo.revision);
  assert.equal(afterAcknowledgement.last_checkpoint, undefined);
  // The detached boundary is also model3 and reusable after restore.
  await boundaryTool("context_session", {
    action: "acknowledge",
    id: journeyOwner.todo.id,
    reason: "no_change",
    explanation: "Synthetic boundary check",
  });
  await boundaryTool("context_session", { action: "detach" });
  const detached = await emitBoundary("context", {
    messages: journal.buildSessionContext().messages,
  });
  const detachNote = detached.messages.find((m) => m.customType === "context-detached-v1");
  assert.equal(detachNote.details.context_model, 3);
  assert.equal(detachNote.details.project_tool_api, 4);
  const detachCount = journal
    .getBranch()
    .filter((e) => e.customType === "context-detached-v1").length;
  await emitBoundary("session_start");
  await emitBoundary("context", { messages: journal.buildSessionContext().messages });
  assert.equal(
    journal.getBranch().filter((e) => e.customType === "context-detached-v1").length,
    detachCount,
  );
  console.log("PASS: Pi complete native Markdown, canonical JSON, attached/detached restoration");

  console.log(
    "PASS: Pi Context discovery works for both repo-root and adapter-dir symlinks, exposes delegation/reader (verified end-to-end on explicit .sqlite file), has zero task tools/commands, and never initializes SQLite.",
  );
} finally {
  if (prevStore === undefined) delete process.env.CONTEXT_STORE_PATH;
  else process.env.CONTEXT_STORE_PATH = prevStore;
  await rm(scratch, { recursive: true, force: true });
}
