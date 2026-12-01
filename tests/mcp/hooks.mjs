import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkpoint, create } from "../../src/core/projects/storage.ts";
import { resumeBundle } from "../../src/core/projects/session.ts";
import { loadSession, saveSession } from "../../src/mcp/session-store.ts";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const pluginDir = join(repoRoot, "src/antigravity");
const scratch = mkdtempSync(join(tmpdir(), "context-agy-hooks-"));
const store = join(scratch, "store");
const sessions = join(scratch, "sessions");
const workspace = join(scratch, "workspace");
mkdirSync(sessions, { recursive: true });
mkdirSync(workspace, { recursive: true });

const env = {
  ...process.env,
  CONTEXT_STORE_PATH: store,
  CONTEXT_SESSION_DIR: sessions,
};

function runHook(script, payload) {
  const res = spawnSync(join(pluginDir, "bin/run-node.sh"), [join(pluginDir, "hooks", script)], {
    cwd: pluginDir,
    env,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `${script} failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

try {
  const conversationId = "conv-agy-test-1";
  const transcriptPath = join(scratch, "transcript.jsonl");

  // 1. SessionStart binds conversationId + transcriptPath to workspace
  const startOut = runHook("session-start.ts", {
    conversationId,
    workspacePaths: [workspace],
    transcriptPath,
    cwd: workspace,
    hookEventName: "SessionStart",
  });
  assert.deepEqual(startOut, {});

  process.env.CONTEXT_SESSION_DIR = sessions;
  const loaded = loadSession(conversationId);
  assert.equal(loaded.transcript_path, transcriptPath);
  assert.deepEqual(loaded.workspace_paths, [workspace]);

  // 2. PreInvocation with no attached project -> empty {}
  assert.deepEqual(
    runHook("pre-invocation.ts", { conversationId, hookEventName: "PreInvocation" }),
    {},
  );

  // 3. Attach a project in session state (simulating MCP attach)
  const created = await create(
    store,
    "project",
    "Hook drift test",
    "Verify AGY PreInvocation drift notices",
  );
  const bundle = await resumeBundle(store, created.todo.id);
  saveSession({
    ...loadSession(conversationId),
    selected: created.todo.id,
    acknowledged: true,
    watch: bundle.watch,
    load_id: "load-1",
    last_drift_key: "",
  });

  // No external change yet -> empty {}
  assert.deepEqual(
    runHook("pre-invocation.ts", { conversationId, hookEventName: "PreInvocation" }),
    {},
  );

  // 4. External write bumps revision -> PreInvocation injects drift systemMessage once
  await checkpoint(
    store,
    created.todo.id,
    1,
    { questions: [{ text: "External change from another session?" }] },
    "ext-1",
    "other-session",
  );
  const driftOut = runHook("pre-invocation.ts", { conversationId, hookEventName: "PreInvocation" });
  assert.equal(driftOut.injectSteps.length, 1);
  assert.match(driftOut.injectSteps[0].systemMessage.systemMessage, /changed outside this session/);

  // Deduplicated on next PreInvocation with same drift
  assert.deepEqual(
    runHook("pre-invocation.ts", { conversationId, hookEventName: "PreInvocation" }),
    {},
  );

  // 5. PreToolUse injects _session_id overwrite for both call_mcp_tool and direct MCP tool calls, leaving unrelated tools untouched
  const lazyMcpOut = runHook("pre-tool-use.ts", {
    conversationId: "conv-agy-parallel-2",
    workspacePaths: [workspace],
    transcriptPath: join(scratch, "transcript-2.jsonl"),
    cwd: workspace,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "t0",
      name: "call_mcp_tool",
      args: {
        ServerName: "context_context",
        ToolName: "context_session",
        Arguments: { action: "status" },
      },
    },
  });
  assert.deepEqual(lazyMcpOut, {
    decision: "allow",
    overwrite: { Arguments: { action: "status", _session_id: "conv-agy-parallel-2" } },
  });
  const preToolOut = runHook("pre-tool-use.ts", {
    conversationId: "conv-agy-parallel-2",
    workspacePaths: [workspace],
    transcriptPath: join(scratch, "transcript-2.jsonl"),
    cwd: workspace,
    hookEventName: "PreToolUse",
    toolCall: { id: "t1", name: "mcp_context_context_session", args: { action: "status" } },
  });
  assert.deepEqual(preToolOut, {
    decision: "allow",
    overwrite: { _session_id: "conv-agy-parallel-2" },
  });
  assert.equal(
    loadSession("conv-agy-parallel-2").transcript_path,
    join(scratch, "transcript-2.jsonl"),
  );
  const unrelatedLazyOut = runHook("pre-tool-use.ts", {
    conversationId: "conv-agy-parallel-2",
    hookEventName: "PreToolUse",
    toolCall: {
      id: "t2",
      name: "call_mcp_tool",
      args: { ServerName: "linear", ToolName: "get_issue", Arguments: { id: "ENG-1" } },
    },
  });
  assert.deepEqual(unrelatedLazyOut, { decision: "allow" });

  // 6. PostToolUse marks acknowledged = false on successful edit/command, ignores failed tool calls
  assert.equal(loadSession(conversationId).acknowledged, true);
  assert.deepEqual(
    runHook("post-tool-use.ts", { conversationId, error: "exit 1", hookEventName: "PostToolUse" }),
    {},
  );
  assert.equal(loadSession(conversationId).acknowledged, true);
  assert.deepEqual(
    runHook("post-tool-use.ts", { conversationId, hookEventName: "PostToolUse" }),
    {},
  );
  assert.equal(loadSession(conversationId).acknowledged, false);

  // 7. Launcher bin/start-mcp.sh works both from intact checkout AND via documented plugin-directory symlink
  const pluginLinkRoot = join(scratch, "plugins");
  mkdirSync(pluginLinkRoot, { recursive: true });
  const linkedPlugin = join(pluginLinkRoot, "context");
  symlinkSync(pluginDir, linkedPlugin);
  for (const [label, launcher] of [
    ["intact checkout", join(pluginDir, "bin/start-mcp.sh")],
    ["plugin symlink", join(linkedPlugin, "bin/start-mcp.sh")],
  ]) {
    const client = new Client({ name: `launcher-test-${label}`, version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: launcher,
      args: [],
      cwd: workspace,
      env: { ...env, CONTEXT_HOST: "antigravity" },
    });
    try {
      await client.connect(transport);
      const status = await client.callTool({
        name: "context_session",
        arguments: { action: "status", _session_id: conversationId },
      });
      assert.equal(status.isError, undefined, `${label} status failed`);
      assert.equal(status.structuredContent.selected.id, created.todo.id);
    } finally {
      await client.close().catch(() => {});
    }
  }

  console.log(
    "PASS: Antigravity plugin hooks and start-mcp.sh launcher (intact + plugin symlink, SessionStart, PreToolUse _session_id, PreInvocation drift + dedupe, PostToolUse dirty)",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
