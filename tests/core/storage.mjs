import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configuredRoot, create, list } from "../../src/core/projects/storage.ts";
import { saveArtifact } from "../../src/core/projects/artifacts.ts";
import {
  prepareArtifactDelegation,
  readDelegatedArtifactPage,
} from "../../src/core/projects/delegation.ts";
import {
  defaultDatabaseFile,
  resolveStorePaths,
  withExistingRead,
} from "../../src/core/shared/database.ts";
import { guidanceFor } from "../../src/core/shared/guidance.ts";

const scratch = mkdtempSync(join(tmpdir(), "context-storage-"));
const originalEnv = {
  HOME: process.env.HOME,
  CONTEXT_STORE_PATH: process.env.CONTEXT_STORE_PATH,
  PI_TODO_PATH: process.env.PI_TODO_PATH,
};
try {
  // Default path is ~/.local/share/context with context.sqlite
  process.env.HOME = join(scratch, "home");
  delete process.env.CONTEXT_STORE_PATH;
  delete process.env.PI_TODO_PATH;
  mkdirSync(process.env.HOME, { recursive: true });
  const defaultRoot = configuredRoot();
  assert.equal(defaultRoot, join(process.env.HOME, ".local", "share", "context"));
  assert.deepEqual(resolveStorePaths(defaultRoot), {
    dir: defaultRoot,
    fileName: defaultDatabaseFile,
  });

  // CONTEXT_STORE_PATH directory override
  const customDir = join(scratch, "custom-dir");
  process.env.CONTEXT_STORE_PATH = customDir;
  assert.equal(configuredRoot(), customDir);
  await create(configuredRoot(), "project", "Custom dir project", "Verify custom directory store");
  assert(existsSync(join(customDir, "context.sqlite")));
  assert.equal((await list(configuredRoot())).length, 1);

  // CONTEXT_STORE_PATH explicit .sqlite file path override (e.g. pointing at a legacy todo.sqlite)
  const explicitFile = join(scratch, "legacy-dir", "todo.sqlite");
  process.env.CONTEXT_STORE_PATH = explicitFile;
  assert.equal(configuredRoot(), explicitFile);
  assert.deepEqual(resolveStorePaths(explicitFile), {
    dir: join(scratch, "legacy-dir"),
    fileName: "todo.sqlite",
  });
  const createdExplicit = await create(
    configuredRoot(),
    "project",
    "Explicit file project",
    "Verify explicit sqlite file path",
  );
  assert(existsSync(explicitFile));
  assert(!existsSync(join(scratch, "legacy-dir", "context.sqlite")));
  assert.equal((await list(explicitFile)).length, 1);
  assert.equal(
    withExistingRead(explicitFile, (db) => db.prepare("SELECT count(*) AS n FROM owners").get().n),
    1,
  );

  // Delegated-read preparation preserves the explicit canonical database filename (not just directory)
  const savedArt = await saveArtifact(explicitFile, createdExplicit.todo.id, 1, {
    title: "Legacy-file design",
    kind: "design",
    description: "Verify delegated read preserves explicit filename",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body: "Delegated explicit-file body\n",
  });
  const art = savedArt.todo.artifacts[0];
  const delegation = prepareArtifactDelegation([
    { id: createdExplicit.todo.id, artifact_id: art.id, expected_version: art.path },
  ]);
  assert.equal(
    delegation.root.endsWith("todo.sqlite"),
    true,
    `expected explicit filename in delegation.root, got ${delegation.root}`,
  );
  const delegatedPage = readDelegatedArtifactPage(delegation, {
    id: createdExplicit.todo.id,
    artifact_id: art.id,
    expected_version: art.path,
  });
  assert.equal(delegatedPage.body, "Delegated explicit-file body\n");
  assert.equal(delegatedPage.complete, true);

  // Host-specific guidance omits Pi-only jargon for Antigravity/MCP
  assert.match(guidanceFor("pi"), /codemode|pi-history/);
  assert.doesNotMatch(guidanceFor("antigravity"), /codemode|pi-history/);
  assert.doesNotMatch(guidanceFor("mcp"), /codemode|pi-history/);

  console.log(
    "PASS: storage path defaults, CONTEXT_STORE_PATH overrides (dir + explicit file), and host guidance",
  );
} finally {
  if (originalEnv.HOME === undefined) delete process.env.HOME;
  else process.env.HOME = originalEnv.HOME;
  if (originalEnv.CONTEXT_STORE_PATH === undefined) delete process.env.CONTEXT_STORE_PATH;
  else process.env.CONTEXT_STORE_PATH = originalEnv.CONTEXT_STORE_PATH;
  if (originalEnv.PI_TODO_PATH === undefined) delete process.env.PI_TODO_PATH;
  else process.env.PI_TODO_PATH = originalEnv.PI_TODO_PATH;
  rmSync(scratch, { recursive: true, force: true });
}
