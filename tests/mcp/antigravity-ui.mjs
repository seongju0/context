import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkpoint, create } from "../../src/core/projects/storage.ts";
import { writeReference } from "../../src/core/links/links.ts";
import { loadSession } from "../../src/mcp/session-store.ts";
import { formatStatusLine } from "../../src/antigravity/statusline.ts";
import {
  createSidecarServer,
  routeSidecarRequest,
} from "../../src/antigravity/sidecars/context-status/server.ts";

function loopbackHttpGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const pluginDir = join(repoRoot, "src/antigravity");
const scratch = mkdtempSync(join(tmpdir(), "context-agy-ui-"));
const store = join(scratch, "store");
const pluginData = join(scratch, "plugin-data");
const pointerFile = join(scratch, "sessions-pointer.txt");
const workspace = join(scratch, "workspace");
mkdirSync(pluginData, { recursive: true });
mkdirSync(workspace, { recursive: true });

function runStatusLine(launcher, stdin, extraEnv = {}) {
  const res = spawnSync(launcher, [], {
    cwd: workspace,
    env: {
      ...process.env,
      NO_COLOR: "1",
      CONTEXT_SESSIONS_POINTER_FILE: pointerFile,
      ...extraEnv,
    },
    input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `statusline failed: ${res.stderr}`);
  return res.stdout;
}

try {
  // 1. Validate sidecar.json manifest structure
  const sidecarManifest = JSON.parse(
    readFileSync(join(pluginDir, "sidecars/context-status/sidecar.json"), "utf8"),
  );
  assert.equal(sidecarManifest.has_web_ui, true);
  assert.equal(sidecarManifest.ui_config.views[0].entrypoint, "SIDECAR_UI_ENTRYPOINT_AUX_PANE");
  assert.equal(sidecarManifest.ui_config.views[0].path, "/");

  // 2. Unit tests for formatStatusLine (detached, attached, drift, truncation, sanitization)
  assert.equal(
    formatStatusLine(
      {
        version: 1,
        session_id: "c1",
        selected: null,
        acknowledged: false,
        watch: [],
        load_id: null,
        last_drift_key: "",
        updated_at: new Date().toISOString(),
      },
      1_000_000,
      { color: false },
    ),
    "",
  );

  const sanitizedLine = formatStatusLine(
    {
      version: 1,
      session_id: "c1",
      selected: "11111111-1111-1111-1111-111111111111",
      selected_meta: {
        title: "Clean\x1b[31mTitle\n" + "x".repeat(80),
        status: "in_progress",
        revision: 3,
        brief_tokens: 2100,
        has_drift: true,
      },
      acknowledged: false,
      watch: [],
      load_id: "l1",
      last_drift_key: "k1",
      updated_at: new Date().toISOString(),
    },
    1_000_000,
    { color: false, maxTitleLength: 24 },
  );
  assert.ok(!sanitizedLine.includes("\x1b"), "control chars must be stripped from title");
  assert.ok(sanitizedLine.includes("● context"));
  assert.ok(sanitizedLine.includes("▶ in progress"));
  assert.ok(sanitizedLine.includes("r3"));
  assert.ok(sanitizedLine.includes("⚠ drift"));
  assert.ok(sanitizedLine.includes("brief ~2.1k (0.2%)"));
  assert.ok(sanitizedLine.includes("…"));

  // 3. End-to-end MCP attach/checkpoint/drift/required-source-read/refresh/detach with PLUGIN_DATA pointer discovery
  const sourceProject = await create(
    store,
    "project",
    "Required grounding source",
    "Provide upstream grounding for drift clearing test",
  );
  const created = await create(
    store,
    "project",
    "Antigravity statusline project",
    "Show live status in CLI and Desktop sidecar",
  );
  writeReference(
    store,
    {
      action: "reference_add",
      project_id: created.todo.id,
      expected_revision: 1,
      reference: {
        kind: "project-grounding",
        source_project_id: sourceProject.todo.id,
        reason: "Upstream contract required by Antigravity UI project",
      },
      key: "ui-ref-1",
    },
    { session_id: "setup", approval_evidence: "user approved reference for test" },
  );
  const convId = "conv-ui-e2e-1";
  const convOther = "conv-ui-e2e-2";
  const convDetached = "conv-ui-e2e-detached";

  const mcpEnv = {
    ...process.env,
    CONTEXT_HOST: "antigravity",
    CONTEXT_STORE_PATH: store,
    PLUGIN_DATA: pluginData,
    CONTEXT_SESSIONS_POINTER_FILE: pointerFile,
  };
  delete mcpEnv.CONTEXT_SESSION_DIR;

  function runPreInvocation(conversationId) {
    const hookRes = spawnSync(
      join(pluginDir, "bin/run-node.sh"),
      [join(pluginDir, "hooks/pre-invocation.ts")],
      {
        cwd: pluginDir,
        env: mcpEnv,
        input: JSON.stringify({ conversationId, hookEventName: "PreInvocation" }),
        encoding: "utf8",
      },
    );
    assert.equal(hookRes.status, 0, hookRes.stderr);
    return JSON.parse(hookRes.stdout);
  }

  const client = new Client({ name: "ui-e2e", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command: join(pluginDir, "bin/start-mcp.sh"),
    args: [],
    cwd: workspace,
    env: mcpEnv,
  });

  await client.connect(transport);
  try {
    // Detached -> empty output
    assert.equal(
      runStatusLine(join(pluginDir, "bin/statusline.sh"), { conversation_id: convId }),
      "",
    );

    // Attach via MCP -> populates selected_meta and writes PLUGIN_DATA pointer
    const attached = await client.callTool({
      name: "context_session",
      arguments: { action: "attach", selector: created.todo.id, _session_id: convId },
    });
    assert.equal(attached.isError, undefined);

    // Attach a second parallel conversation to sourceProject for multi-session sidecar coverage
    const attachedOther = await client.callTool({
      name: "context_session",
      arguments: { action: "attach", selector: sourceProject.todo.id, _session_id: convOther },
    });
    assert.equal(attachedOther.isError, undefined);

    const sessionsDir = join(pluginData, "sessions");
    const saved = loadSession(convId, sessionsDir);
    assert.equal(saved.selected, created.todo.id);
    assert.equal(saved.selected_meta?.title, "Antigravity statusline project");
    assert.equal(saved.selected_meta?.status, "todo");
    assert.equal(saved.selected_meta?.revision, 2);
    assert.ok((saved.selected_meta?.brief_tokens ?? 0) > 0);

    // Run statusline.sh WITHOUT PLUGIN_DATA set (simulating external agy CLI process) via both checkout & symlink
    const linkRoot = join(scratch, "plugins");
    mkdirSync(linkRoot, { recursive: true });
    const linkedPlugin = join(linkRoot, "context");
    symlinkSync(pluginDir, linkedPlugin);

    for (const launcher of [
      join(pluginDir, "bin/statusline.sh"),
      join(linkedPlugin, "bin/statusline.sh"),
    ]) {
      const out = runStatusLine(
        launcher,
        { conversation_id: convId, context_window: { context_window_size: 1_000_000 } },
        { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
      );
      assert.match(out, /● context · ○ todo · r2 · brief ~\d+.* · Antigravity statusline project/);
    }

    // Malformed stdin -> fail-open empty output
    assert.equal(runStatusLine(join(pluginDir, "bin/statusline.sh"), "not-json{"), "");

    // Checkpoint updates status & revision in selected_meta
    const cp = await client.callTool({
      name: "context_project",
      arguments: {
        action: "update",
        id: created.todo.id,
        revision: 2,
        key: "ui-cp-1",
        changes: { status: "in_progress", questions: [{ text: "Remaining UI work?" }] },
        _session_id: convId,
      },
    });
    assert.equal(cp.isError, undefined);
    const outAfterCp = runStatusLine(
      join(pluginDir, "bin/statusline.sh"),
      { session_id: convId },
      { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
    );
    assert.match(outAfterCp, /▶ in progress · r3/);

    // Required-source drift -> PreInvocation flags drift -> observing A preserves drift while B is stale ->
    // reading B via context_project get clears watch diff -> next PreInvocation clears drift badge
    await checkpoint(
      store,
      sourceProject.todo.id,
      1,
      { questions: [{ text: "Upstream source uncertainty updated externally?" }] },
      "ui-src-ext-1",
      "other-session",
    );
    const srcDriftHook = runPreInvocation(convId);
    assert.equal(srcDriftHook.injectSteps.length, 1);
    const outSrcDrift = runStatusLine(
      join(pluginDir, "bin/statusline.sh"),
      { conversation_id: convId },
      { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
    );
    assert.match(outSrcDrift, /⚠ drift/);

    // Observing A while required source B is still stale must NOT prematurely clear the drift badge
    const getA = await client.callTool({
      name: "context_project",
      arguments: { action: "read", selector: created.todo.id, view: "active", _session_id: convId },
    });
    assert.equal(getA.isError, undefined);
    assert.match(
      runStatusLine(
        join(pluginDir, "bin/statusline.sh"),
        { conversation_id: convId },
        { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
      ),
      /⚠ drift/,
    );

    // Reading changed required source B updates its watch revision; next PreInvocation clears the badge
    const getB = await client.callTool({
      name: "context_project",
      arguments: {
        action: "read",
        selector: sourceProject.todo.id,
        view: "active",
        _session_id: convId,
      },
    });
    assert.equal(getB.isError, undefined);
    assert.deepEqual(runPreInvocation(convId), {});
    const outAfterSrcRead = runStatusLine(
      join(pluginDir, "bin/statusline.sh"),
      { conversation_id: convId },
      { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
    );
    assert.ok(!outAfterSrcRead.includes("⚠ drift"), "drift badge must clear after reading source");

    // External checkpoint on A triggers PreInvocation drift flag in selected_meta
    await checkpoint(
      store,
      created.todo.id,
      3,
      { questions: [{ text: "External edit from another agent?" }] },
      "ui-ext-1",
      "other-session",
    );
    const driftHookA = runPreInvocation(convId);
    assert.equal(driftHookA.injectSteps.length, 1);
    const outDrift = runStatusLine(
      join(pluginDir, "bin/statusline.sh"),
      { conversation_id: convId },
      { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
    );
    assert.match(outDrift, /⚠ drift/);

    // 4. Desktop Auxiliary Pane sidecar: router unit checks + real loopback HTTP Host/Origin enforcement
    assert.equal(
      routeSidecarRequest("GET", "/api/status", { sessionsDir }, { host: "attacker.example:3333" })
        .statusCode,
      403,
    );
    assert.equal(
      routeSidecarRequest(
        "GET",
        "/api/status",
        { sessionsDir },
        { host: "127.0.0.1:3333", origin: "http://attacker.example:3333" },
      ).statusCode,
      403,
    );
    assert.equal(routeSidecarRequest("POST", "/api/status", { sessionsDir }).statusCode, 405);
    assert.equal(routeSidecarRequest("GET", "/missing", { sessionsDir }).statusCode, 404);

    const sidecar = createSidecarServer({ sessionsDir });
    await new Promise((resolve) => sidecar.listen(0, "127.0.0.1", resolve));
    const address = sidecar.address();
    assert.ok(address && typeof address === "object");
    const port = address.port;
    try {
      const health = await loopbackHttpGet(port, "/health", { host: `127.0.0.1:${port}` });
      assert.equal(health.statusCode, 200);
      assert.deepEqual(JSON.parse(health.body), { ok: true });

      const htmlRes = await loopbackHttpGet(port, "/", { host: `localhost:${port}` });
      assert.equal(htmlRes.statusCode, 200);
      assert.match(String(htmlRes.headers["content-type"] ?? ""), /text\/html/);
      assert.match(htmlRes.body, /Attached Context/);

      // Foreign Host + Origin must be rejected with 403 and leak no session titles
      const foreignHostRes = await loopbackHttpGet(port, "/api/status", {
        host: `attacker.example:${port}`,
        origin: `http://attacker.example:${port}`,
      });
      assert.equal(foreignHostRes.statusCode, 403);
      assert.ok(!foreignHostRes.body.includes("Antigravity statusline project"));
      assert.ok(!foreignHostRes.body.includes("Required grounding source"));

      // Loopback Host with foreign Origin must also be rejected
      const foreignOriginRes = await loopbackHttpGet(port, "/api/status", {
        host: `127.0.0.1:${port}`,
        origin: `http://attacker.example:${port}`,
      });
      assert.equal(foreignOriginRes.statusCode, 403);

      // Allowed loopback request returns primary session + both attached conversations
      const statusAttachedRes = await loopbackHttpGet(
        port,
        `/api/status?conversationId=${encodeURIComponent(convId)}`,
        { host: `127.0.0.1:${port}` },
      );
      assert.equal(statusAttachedRes.statusCode, 200);
      const statusAttached = JSON.parse(statusAttachedRes.body);
      assert.equal(statusAttached.conversation_id, convId);
      assert.equal(statusAttached.session.project_id, created.todo.id);
      assert.equal(statusAttached.session.title, "Antigravity statusline project");
      assert.equal(statusAttached.session.status, "in_progress");
      assert.equal(statusAttached.session.revision, 3);
      assert.equal(statusAttached.session.has_drift, true);
      assert.equal(statusAttached.active_sessions.length, 2);
      assert.ok(
        statusAttached.active_sessions.some(
          (item) => item.conversation_id === convOther && item.project_id === sourceProject.todo.id,
        ),
      );

      // Second attached conversation gets its own isolated primary view
      const statusOtherRes = await loopbackHttpGet(
        port,
        `/api/status?conversationId=${encodeURIComponent(convOther)}`,
        { host: `127.0.0.1:${port}` },
      );
      assert.equal(statusOtherRes.statusCode, 200);
      const statusOther = JSON.parse(statusOtherRes.body);
      assert.equal(statusOther.session.project_id, sourceProject.todo.id);
      assert.equal(statusOther.session.title, "Required grounding source");
      assert.equal(statusOther.active_sessions.length, 2);

      // Detached conversation gets session=null while still listing active_sessions
      const statusDetachedRes = await loopbackHttpGet(
        port,
        `/api/status?conversationId=${encodeURIComponent(convDetached)}`,
        { host: `127.0.0.1:${port}` },
      );
      assert.equal(statusDetachedRes.statusCode, 200);
      const statusDetached = JSON.parse(statusDetachedRes.body);
      assert.equal(statusDetached.session, null);
      assert.equal(statusDetached.active_sessions.length, 2);
    } finally {
      await new Promise((resolve) => sidecar.close(resolve));
    }

    // Refresh clears drift and bumps revision to 4
    const refreshed = await client.callTool({
      name: "context_session",
      arguments: { action: "refresh", _session_id: convId },
    });
    assert.equal(refreshed.isError, undefined);
    const outRefreshed = runStatusLine(
      join(pluginDir, "bin/statusline.sh"),
      { conversation_id: convId },
      { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
    );
    assert.match(outRefreshed, /r4/);
    assert.ok(!outRefreshed.includes("⚠ drift"));

    // Acknowledge and detach -> statusline returns empty output again
    await client.callTool({
      name: "context_session",
      arguments: {
        action: "acknowledge",
        id: created.todo.id,
        reason: "no_change",
        explanation: "Finished UI test",
        _session_id: convId,
      },
    });
    await client.callTool({
      name: "context_session",
      arguments: { action: "detach", _session_id: convId },
    });
    assert.equal(
      runStatusLine(
        join(pluginDir, "bin/statusline.sh"),
        { conversation_id: convId },
        { PLUGIN_DATA: "", CONTEXT_SESSION_DIR: "" },
      ),
      "",
    );
  } finally {
    await client.close().catch(() => {});
  }

  console.log(
    "PASS: Antigravity UI indicators (enriched session_meta, CLI statusline.sh + PLUGIN_DATA pointer, drift/detach, Desktop Auxiliary Pane sidecar)",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
