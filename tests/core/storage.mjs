import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { project3Fixture } from "./fixtures/project3.mjs";
import { inspectExternalLinks } from "../../src/core/shared/migrations.ts";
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
  process.env.PI_TODO_PATH = join(scratch, "retired-env-is-ignored");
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

  // CONTEXT_STORE_PATH explicit .sqlite file path override
  const explicitFile = join(scratch, "explicit-dir", "custom.sqlite");
  process.env.CONTEXT_STORE_PATH = explicitFile;
  assert.equal(configuredRoot(), explicitFile);
  assert.deepEqual(resolveStorePaths(explicitFile), {
    dir: join(scratch, "explicit-dir"),
    fileName: "custom.sqlite",
  });
  const createdExplicit = await create(
    configuredRoot(),
    "project",
    "Explicit file project",
    "Verify explicit sqlite file path",
  );
  assert(existsSync(explicitFile));
  assert(!existsSync(join(scratch, "explicit-dir", "context.sqlite")));
  assert.equal((await list(explicitFile)).length, 1);
  assert.equal(
    withExistingRead(explicitFile, (db) => db.prepare("SELECT count(*) AS n FROM owners").get().n),
    1,
  );

  // Delegated-read preparation preserves the explicit canonical database filename (not just directory)
  const savedArt = await saveArtifact(explicitFile, createdExplicit.todo.id, 1, {
    title: "Explicit-file design",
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
    delegation.root.endsWith("custom.sqlite"),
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

  // The historical basename is still a valid explicit filename for current stores.
  const namedFile = join(scratch, "explicit-name", "todo.sqlite");
  await create(namedFile, "project", "Explicit basename", "No basename restriction");
  assert.equal((await list(namedFile)).length, 1);
  const secondFile = join(scratch, "explicit-name", "second.sqlite");
  const second = await create(secondFile, "project", "Second explicit store", "Independent file");
  assert.equal((await list(secondFile))[0].todo.id, second.todo.id);
  assert.equal((await list(namedFile))[0].todo.title, "Explicit basename");

  // Unsupported roots/fences must not acquire a new default database over historical data.
  for (const marker of [
    "11111111-1111-1111-1111-111111111111",
    "11111111-1111-1111-1111-111111111111.creating",
    ".write-lock",
    ".todo-import-unresolved",
    "todo.sqlite",
  ]) {
    const historicalRoot = join(scratch, `unsupported-${marker}-root`);
    mkdirSync(historicalRoot);
    if (marker === "todo.sqlite") writeFileSync(join(historicalRoot, marker), "historical bytes");
    else mkdirSync(join(historicalRoot, marker));
    await assert.rejects(list(historicalRoot), /Unsupported historical/);
    assert(!existsSync(join(historicalRoot, "context.sqlite")));
    if (marker === "todo.sqlite")
      assert.equal(readFileSync(join(historicalRoot, marker), "utf8"), "historical bytes");
  }
  const schema1File = join(scratch, "schema1.sqlite");
  const old = new DatabaseSync(schema1File);
  old.exec(
    "CREATE TABLE historical(value TEXT); INSERT INTO historical VALUES('unchanged'); PRAGMA user_version=1",
  );
  old.close();
  await assert.rejects(list(schema1File), /Unsupported project database schema/);
  const unchanged = new DatabaseSync(schema1File, { readOnly: true });
  assert.equal(unchanged.prepare("PRAGMA user_version").get().user_version, 1);
  assert.equal(unchanged.prepare("SELECT value FROM historical").get().value, "unchanged");
  unchanged.close();

  // Native existing-only migration CLI: explicit directory/file targeting, strict flags and private backup.
  const cli = fileURLToPath(
    new URL("../../src/core/cli/migrate-external-links.ts", import.meta.url),
  );
  const runMigration = (...args) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  for (const args of [
    ["inspect"],
    ["inspect", "--root", customDir, "--unknown"],
    ["inspect", "--root", customDir, "--root", customDir],
    ["apply", "--root", customDir, "--backup", join(scratch, "unused.sqlite")],
    ["verify", "--root", customDir, "--backup", join(scratch, "unused.sqlite"), "--apply"],
  ])
    assert.notEqual(runMigration(...args).status, 0);
  const missingMigration = join(scratch, "missing-migration");
  assert.notEqual(runMigration("inspect", "--root", missingMigration).status, 0);
  assert(!existsSync(missingMigration));
  const emptyMigration = join(scratch, "empty.sqlite");
  writeFileSync(emptyMigration, "");
  assert.notEqual(runMigration("inspect", "--root", emptyMigration).status, 0);
  assert.equal(readFileSync(emptyMigration).length, 0);
  assert.notEqual(runMigration("inspect", "--root", schema1File).status, 0);
  for (const [name, mutate] of [
    [
      "wrong-marker",
      (db) => db.prepare("UPDATE store_metadata SET value='wrong' WHERE key='application'").run(),
    ],
    ["tampered", (db) => db.exec("CREATE TABLE unexpected(id TEXT)")],
  ]) {
    const target = join(scratch, name, "context.sqlite");
    const fixture = project3Fixture(target);
    mutate(fixture.db);
    fixture.db.close();
    assert.throws(() => inspectExternalLinks(target), /Unsupported/);
  }
  for (const fileName of ["context.sqlite", "todo.sqlite"]) {
    const dir = join(scratch, "cli-" + fileName + "-root");
    const file = join(dir, fileName);
    const fixture = project3Fixture(file);
    fixture.db.close();
    const target = fileName === "context.sqlite" ? dir : file;
    // A backup is an explicit file even when its suffix is not a store locator suffix.
    const backup = join(
      scratch,
      fileName === "context.sqlite" ? "preimage.backup" : "backup-" + fileName,
    );
    const inspected = runMigration("inspect", "--root", target);
    assert.equal(inspected.status, 0, inspected.stderr);
    assert.equal(JSON.parse(inspected.stdout).owners, 4);
    assert.notEqual(
      runMigration("apply", "--root", target, "--backup", join(dir, "unsafe.sqlite"), "--apply")
        .status,
      0,
    );
    const applied = runMigration("apply", "--root", target, "--backup", backup, "--apply");
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(JSON.parse(applied.stdout).verified, true);
    const { statSync } = await import("node:fs");
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    assert.equal((await list(target)).length, 4);
    assert.equal(runMigration("verify", "--root", target, "--backup", backup).status, 0);
    const unusedBackup = join(scratch, "unused-" + fileName);
    assert.equal(
      JSON.parse(
        runMigration("apply", "--root", target, "--backup", unusedBackup, "--apply").stdout,
      ).status,
      "already_migrated",
    );
    assert(!existsSync(unusedBackup));
  }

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
