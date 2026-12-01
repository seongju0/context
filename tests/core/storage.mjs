import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  statSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configuredRoot, create, list } from "../../src/core/projects/storage.ts";
import { saveArtifact, readArtifactPage } from "../../src/core/projects/artifacts.ts";
import { checkpoint } from "../../src/core/projects/storage.ts";
import { resumeBundle } from "../../src/core/projects/session.ts";
import {
  inspectProjectMemory,
  applyProjectMemory,
  verifyProjectMemory,
  upgradeProjectMemoryInTransaction,
} from "../../src/core/shared/project-memory-migration.ts";
import { logicalFingerprint } from "../../src/core/shared/migrations.ts";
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
import { project3Fixture, project4MemoryFixture } from "./fixtures/project3.mjs";
import { inspectExternalLinks } from "../../src/core/shared/migrations.ts";
import { guidanceFor } from "../../src/core/shared/guidance.ts";
import { randomUUID, createHash } from "node:crypto";
const intrinsicHash = (input) => {
  const h = createHash("sha256").update(input).digest("hex").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
import {
  documentSchema,
  insertDocument,
  insertDocumentRevision,
  updateDocument,
  readDocuments,
  validateDocumentCatalog,
  documentBytes,
  documentDescriptor,
  nextDocumentOrdinal,
} from "../../src/core/projects/documents.ts";
import {
  readProject4Rows,
  validateProject4Database,
  schema3,
} from "../../src/core/projects/legacy-project4.ts";

const scratch = mkdtempSync(join(tmpdir(), "context-storage-"));
const originalEnv = {
  HOME: process.env.HOME,
  CONTEXT_STORE_PATH: process.env.CONTEXT_STORE_PATH,
  PI_TODO_PATH: process.env.PI_TODO_PATH,
};
try {
  // Future document-table boundary on real disposable SQLite, without changing the runtime schema.
  // No normal runtime opens this deliberately transitional SQL fixture.
  const documentFile = join(scratch, "document-boundary.sqlite");
  const documentDb = new DatabaseSync(documentFile);
  try {
    documentDb.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON");
    documentDb.exec(schema3);
    documentDb.prepare("INSERT INTO store_metadata VALUES(?,?)").run("application", "pi-todo");
    documentDb.prepare("INSERT INTO store_metadata VALUES(?,?)").run("context_model", "4");
    documentDb.exec("PRAGMA user_version=3");
    validateProject4Database(documentDb);
    assert.deepEqual(readProject4Rows(documentDb, scratch), []);
    documentDb.exec(documentSchema);
    const owner = randomUUID(),
      otherOwner = randomUUID(),
      briefId = "ffffffff-ffff-ffff-ffff-ffffffffffff",
      topicId = "00000000-0000-0000-0000-000000000000";
    // Owners are checked by the existing schema3 owner DDL; body identity is separate.
    for (const id of [owner, otherOwner]) {
      const project = {
        version: 4,
        id,
        type: "project",
        title: "SQL fixture",
        outcome: "Synthetic only",
        status: "todo",
        revision: 1,
        created_at: "2025-01-01T00:00:00.000Z",
        updated_at: "2025-01-01T00:00:00.000Z",
        context_refs: [],
        current_state: { evidence: [] },
        decisions: [],
        open_questions: [],
        depends_on: [],
        references: [],
        artifacts: [],
        external_links: [],
      };
      documentDb
        .prepare("INSERT INTO owners(id,document) VALUES(?,?)")
        .run(id, JSON.stringify(project));
    }
    const brief = {
      owner_id: owner,
      id: briefId,
      ordinal: 0,
      role: "brief",
      kind: null,
      format: "markdown",
      title: "Project brief",
      description: "Current preserved understanding and pointers",
      lifecycle: "current",
      required: true,
      current_version: `artifacts/${briefId}-1.md`,
      applies_to: [],
    };
    const topic = {
      ...brief,
      id: topicId,
      ordinal: 1,
      role: "topic",
      kind: "imported-historical-kind",
      title: "Historical topic",
      applies_to: [otherOwner],
      // A legal imported alias: the opaque token is not document identity.
      current_version: brief.current_version,
    };
    documentDb.exec("BEGIN IMMEDIATE");
    insertDocument(documentDb, topic);
    insertDocumentRevision(
      documentDb,
      owner,
      topicId,
      topic.current_version,
      Buffer.from("alias bytes\n"),
    );
    insertDocument(documentDb, brief);
    insertDocumentRevision(documentDb, owner, briefId, brief.current_version, Buffer.from("a😀\n"));
    const catalog = readDocuments(documentDb, owner);
    validateDocumentCatalog(owner, catalog);
    assert.deepEqual(
      catalog.map((row) => row.id),
      [briefId, topicId],
    );
    assert.equal(catalog[0].chars, 4); // UTF16 code units, not 6 UTF8 bytes or 3 code points.
    assert.equal(catalog[1].kind, "imported-historical-kind");
    assert.equal(nextDocumentOrdinal(documentDb, owner), 2);
    assert.equal(
      documentBytes(documentDb, owner, topicId, topic.current_version).toString(),
      "alias bytes\n",
    );
    assert.throws(
      () => documentBytes(documentDb, otherOwner, topicId, topic.current_version),
      /Missing/,
    );
    assert.throws(
      () => documentBytes(documentDb, owner, topicId, `artifacts/${topicId}-9.md`),
      /Missing/,
    );
    const descriptor = documentDescriptor(catalog[1]);
    assert.equal(descriptor.version, topic.current_version);
    assert.equal(descriptor.read.expected_version, topic.current_version);
    assert.equal(descriptor.artifact_id, topicId);
    assert.equal(Object.hasOwn(descriptor, "path"), false);
    assert.throws(
      () =>
        insertDocumentRevision(
          documentDb,
          owner,
          topicId,
          topic.current_version,
          Buffer.from("replacement"),
        ),
      /UNIQUE/,
    );
    assert.throws(() => updateDocument(documentDb, { ...brief, required: false }), /Brief/);
    assert.throws(() => updateDocument(documentDb, { ...topic, applies_to: [] }), /provenance/);
    updateDocument(documentDb, { ...topic, title: "Updated imported title" });
    assert.equal(readDocuments(documentDb, owner)[1].title, "Updated imported title");
    const archiveId = randomUUID();
    const archive = {
      ...brief,
      id: archiveId,
      ordinal: 2,
      role: "archive",
      format: "json",
      lifecycle: "reference",
      required: false,
      current_version: `artifacts/${archiveId}-1.md`,
    };
    const rawArchive = Buffer.from(' { "retired" : "' + "x".repeat(100001) + '" }\n');
    insertDocument(documentDb, archive);
    insertDocumentRevision(documentDb, owner, archiveId, archive.current_version, rawArchive);
    const withArchive = readDocuments(documentDb, owner);
    validateDocumentCatalog(owner, withArchive);
    assert.equal(withArchive[2].chars, rawArchive.toString("utf8").length);
    assert(withArchive[2].chars > 100000);
    assert.equal(documentDescriptor(withArchive[2]).read_only, true);
    assert.deepEqual(
      documentBytes(documentDb, owner, archiveId, archive.current_version),
      rawArchive,
    );
    assert.throws(() => updateDocument(documentDb, { ...archive, format: "markdown" }), /archive/);
    documentDb.exec("COMMIT");
    const before = readDocuments(documentDb, owner);
    // Deferred composite FK must not accept another document's retained version or another owner.
    for (const [identity, token] of [
      [topicId, `artifacts/${briefId}-2.md`],
      [topicId, `artifacts/${topicId}-999.md`],
      [randomUUID(), brief.current_version],
    ]) {
      documentDb.exec("BEGIN IMMEDIATE");
      try {
        insertDocumentRevision(
          documentDb,
          owner,
          briefId,
          `artifacts/${briefId}-2.md`,
          Buffer.from("new brief"),
        );
        documentDb
          .prepare("UPDATE project_documents SET current_version=? WHERE owner_id=? AND id=?")
          .run(token, owner, identity);
        // The missing-document case inserts a pointer whose owner/version exists on another document.
        if (identity !== topicId)
          documentDb
            .prepare(
              "INSERT INTO project_documents SELECT ?,?,2,'topic','design','markdown','Wrong pointer','Synthetic','current',0,?, '[]'",
            )
            .run(otherOwner, identity, token);
        assert.throws(() => documentDb.exec("COMMIT"), /FOREIGN KEY/);
      } finally {
        if (documentDb.isTransaction) documentDb.exec("ROLLBACK");
      }
      assert.deepEqual(readDocuments(documentDb, owner), before);
      assert.throws(
        () => documentBytes(documentDb, owner, briefId, `artifacts/${briefId}-2.md`),
        /Missing/,
      );
    }
    for (const ordinal of [-1, 0]) {
      documentDb.exec("BEGIN IMMEDIATE");
      try {
        assert.throws(
          () =>
            documentDb
              .prepare("UPDATE project_documents SET ordinal=? WHERE owner_id=? AND id=?")
              .run(ordinal, owner, topicId),
          /CHECK|UNIQUE/,
        );
      } finally {
        documentDb.exec("ROLLBACK");
      }
    }
    assert.deepEqual(readDocuments(documentDb, owner), before);
  } finally {
    documentDb.close();
  }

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
  const art = savedArt.documents.find((document) => document.id === savedArt.artifact_id);
  const delegation = prepareArtifactDelegation([
    { id: createdExplicit.todo.id, artifact_id: art.id, expected_version: art.current_version },
  ]);
  assert.equal(
    delegation.root.endsWith("custom.sqlite"),
    true,
    `expected explicit filename in delegation.root, got ${delegation.root}`,
  );
  const delegatedPage = readDelegatedArtifactPage(delegation, {
    id: createdExplicit.todo.id,
    artifact_id: art.id,
    expected_version: art.current_version,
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
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, CONTEXT_STORE_PATH: join(scratch, `fallback-${randomUUID()}`) },
    });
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
    const intermediate = new DatabaseSync(file, { readOnly: true });
    validateProject4Database(intermediate);
    intermediate.close();
    assert.equal(runMigration("verify", "--root", target, "--backup", backup).status, 0);
    const unusedBackup = join(scratch, "unused-" + fileName);
    assert.equal(
      JSON.parse(
        runMigration("apply", "--root", target, "--backup", unusedBackup, "--apply").stdout,
      ).status,
      "already_migrated",
    );
    assert(!existsSync(unusedBackup));
    const chainBackup = join(scratch, "chain-" + fileName + ".backup");
    await applyProjectMemory(target, chainBackup);
    assert.equal((await list(target)).length, 4);
    const newer = runMigration("inspect", "--root", target);
    assert.notEqual(newer.status, 0);
    assert.match(newer.stderr, /schema3|migrate-project-memory/);
  }

  // Full-capacity schema3 -> schema4 through actual CLI, followed by ordinary readers.
  const memoryCli = fileURLToPath(
    new URL("../../src/core/cli/migrate-project-memory.ts", import.meta.url),
  );
  const runMemory = (...args) =>
    spawnSync(process.execPath, [memoryCli, ...args], {
      encoding: "utf8",
      env: { ...process.env, CONTEXT_STORE_PATH: join(scratch, `fallback-${randomUUID()}`) },
    });
  const memoryFile = join(scratch, "memory-source", "context.sqlite");
  const memory = project4MemoryFixture(memoryFile);
  const sourceJson = String(
    memory.db.prepare("SELECT document FROM owners WHERE id=?").get(memory.main.id).document,
  );
  assert(sourceJson.length > 100000);
  assert.equal(memory.main.context_refs.length, 500);
  const bodies = memory.db
    .prepare("SELECT * FROM artifact_revisions ORDER BY owner_id,version")
    .all();
  const protectedNames = [
    "knowledge_entries",
    "knowledge_revisions",
    "context_links",
    "context_link_revisions",
    "context_operations",
  ];
  const protectedHash = logicalFingerprint(memory.db, protectedNames);
  const historicalOrigin = JSON.parse(
    memory.db
      .prepare("SELECT document FROM knowledge_revisions WHERE entry_id=? AND revision=2")
      .get(memory.knowledgeId).document,
  ).provenance.origin;
  assert.deepEqual(historicalOrigin, {
    project_id: memory.main.id,
    artifact_id: memory.historicalTopic.id,
    artifact_version: memory.historicalAliasVersion,
  });
  assert(
    historicalOrigin.artifact_version.startsWith(`artifacts/${historicalOrigin.artifact_id}-`),
  );
  assert(memory.main.artifacts.some((a) => a.id === historicalOrigin.artifact_id));
  assert.notEqual(memory.historicalTopic.path, memory.historicalAliasVersion);
  assert.equal(memory.currentAlias.path, memory.historicalAliasVersion);
  const historicalAliasBytes = Buffer.from(
    memory.db
      .prepare("SELECT body FROM artifact_revisions WHERE owner_id=? AND version=?")
      .get(memory.main.id, memory.historicalAliasVersion).body,
  );
  assert.equal(memory.maxBody.length, 100001);
  memory.db.close();
  const memoryBackup = join(scratch, "memory.preimage");
  const inspection = runMemory("inspect", "--root", memoryFile);
  assert.equal(inspection.status, 0, inspection.stderr);
  assert.equal(JSON.parse(inspection.stdout).raw_historical_revisions, 2);
  const existingBackup = join(scratch, "existing-backup");
  writeFileSync(existingBackup, "untouched");
  for (const unsafe of [
    "relative.backup",
    join(scratch, "memory-source", "unsafe.backup"),
    existingBackup,
  ]) {
    const refused = runMemory("apply", "--root", memoryFile, "--backup", unsafe, "--apply");
    assert.notEqual(refused.status, 0);
  }
  assert.equal(readFileSync(existingBackup, "utf8"), "untouched");
  const linkedSource = join(scratch, "source-symlink.sqlite");
  symlinkSync(memoryFile, linkedSource);
  assert.notEqual(runMemory("inspect", "--root", linkedSource).status, 0);
  assert.equal(inspectProjectMemory(memoryFile).status, "ready");
  const appliedMemory = runMemory(
    "apply",
    "--root",
    memoryFile,
    "--backup",
    memoryBackup,
    "--apply",
  );
  assert.equal(appliedMemory.status, 0, appliedMemory.stderr);
  assert.equal(statSync(memoryBackup).mode & 0o777, 0o600);
  const verified = runMemory("verify", "--root", memoryFile, "--backup", memoryBackup);
  assert.equal(verified.status, 0, verified.stderr);
  const migrated = (await list(memoryFile)).find((row) => row.todo.id === memory.main.id);
  assert.equal(migrated.todo.version, 5);
  assert.equal(migrated.todo.revision, memory.main.revision + 1);
  assert.equal(migrated.todo.status, memory.main.status);
  assert.equal(migrated.todo.created_at, memory.main.created_at);
  assert.deepEqual(migrated.todo.context_refs, memory.main.context_refs);
  assert.deepEqual(migrated.todo.external_links, memory.main.external_links);
  assert.deepEqual(migrated.todo.open_questions, memory.main.open_questions);
  for (const key of [
    "last_checkpoint",
    "outcome_approval",
    "current_state",
    "decisions",
    "references",
    "next_actions",
    "artifacts",
  ])
    assert(!Object.hasOwn(migrated.todo, key));
  assert.deepEqual(migrated.todo.context_policy, {
    consult_on_demand_artifacts: memory.main.context_policy.consult_on_demand_artifacts,
    reason: memory.main.context_policy.reason,
  });
  const brief = migrated.documents.find((d) => d.role === "brief"),
    archive = migrated.documents.find((d) => d.role === "archive");
  assert.equal(migrated.documents.length, 202);
  assert.equal(brief.ordinal, 0);
  assert.equal(archive.ordinal, 201);
  const orientation = await resumeBundle(memoryFile, memory.main.id);
  assert.equal(orientation.context_model, 3);
  assert(orientation.brief.body.length < 100000);
  let previous = -1;
  for (const finding of memory.main.current_state.evidence) {
    const position = orientation.brief.body.indexOf(`## Finding ${finding.id}\n\n${finding.text}`);
    assert(position > previous);
    previous = position;
  }
  assert(orientation.document_index.some((d) => d.artifact_id === archive.id));
  assert(!JSON.stringify(orientation).includes(memory.main.decisions[0].rationale));
  let reconstructed = "",
    offset = 0;
  do {
    const page = await readArtifactPage(
      memoryFile,
      migrated,
      archive.id,
      offset,
      12000,
      archive.current_version,
    );
    assert(page.body.length <= 12000);
    assert.equal(page.read_only, true);
    reconstructed += page.body;
    offset = page.next_offset;
  } while (offset !== null);
  assert.equal(reconstructed, sourceJson);
  const maxTopic = migrated.documents.find((d) => d.id === memory.main.artifacts[4].id);
  assert.equal(maxTopic.chars, 100001);
  const maxFirstPage = await readArtifactPage(
    memoryFile,
    migrated,
    maxTopic.id,
    0,
    12000,
    maxTopic.current_version,
  );
  assert.equal(maxFirstPage.body, memory.maxBody.slice(0, 12000));
  assert.equal(maxFirstPage.next_offset, 12000);
  const maxLastPage = await readArtifactPage(
    memoryFile,
    migrated,
    maxTopic.id,
    99990,
    12000,
    maxTopic.current_version,
  );
  assert.equal(maxLastPage.body, memory.maxBody.slice(99990));
  assert.equal(maxLastPage.complete, true);
  assert.equal(inspectProjectMemory(memoryFile).status, "already_migrated");
  withExistingRead(memoryFile, (db) => {
    assert.equal(logicalFingerprint(db, protectedNames), protectedHash);
    assert.deepEqual(
      documentBytes(db, memory.main.id, memory.currentAlias.id, memory.historicalAliasVersion),
      historicalAliasBytes,
    );
    assert.deepEqual(
      documentBytes(db, memory.main.id, memory.historicalTopic.id, memory.historicalAliasVersion),
      historicalAliasBytes,
    );
    assert.equal(
      migrated.documents.find((d) => d.id === memory.currentAlias.id).current_version,
      memory.historicalAliasVersion,
    );
    assert.equal(
      migrated.documents.find((d) => d.id === memory.historicalTopic.id).current_version,
      memory.historicalTopic.path,
    );
    const preservedOrigin = JSON.parse(
      db
        .prepare("SELECT document FROM knowledge_revisions WHERE entry_id=? AND revision=2")
        .get(memory.knowledgeId).document,
    ).provenance.origin;
    assert.deepEqual(preservedOrigin, historicalOrigin);
    assert.deepEqual(
      documentBytes(
        db,
        preservedOrigin.project_id,
        preservedOrigin.artifact_id,
        preservedOrigin.artifact_version,
      ),
      historicalAliasBytes,
    );
    for (const [index, a] of memory.main.artifacts.entries()) {
      const d = migrated.documents[index + 1];
      assert.deepEqual(
        { ...d, chars: undefined },
        {
          owner_id: memory.main.id,
          id: a.id,
          ordinal: index + 1,
          role: "topic",
          kind: a.kind,
          format: "markdown",
          title: a.title,
          description: a.description,
          lifecycle: a.lifecycle,
          required: a.required,
          current_version: a.path,
          applies_to: a.applies_to,
          chars: undefined,
        },
      );
      assert.deepEqual(
        documentBytes(db, memory.main.id, a.id, a.path),
        Buffer.from(bodies.find((r) => r.owner_id === memory.main.id && r.version === a.path).body),
      );
    }
    for (const oldBody of bodies) {
      const mapped = db
        .prepare("SELECT body FROM project_document_revisions WHERE owner_id=? AND version=?")
        .all(oldBody.owner_id, oldBody.version);
      if (mapped.length)
        for (const r of mapped) assert.deepEqual(Buffer.from(r.body), Buffer.from(oldBody.body));
      else {
        const key =
          "project-memory-v5/artifact-revisions/" +
          Buffer.from(oldBody.version).toString("base64url");
        assert.deepEqual(
          Buffer.from(
            db
              .prepare(
                "SELECT body FROM retained_legacy_files WHERE owner_id=? AND relative_path=?",
              )
              .get(oldBody.owner_id, key).body,
          ),
          Buffer.from(oldBody.body),
        );
      }
    }
    assert.equal(
      documentBytes(db, memory.main.id, memory.main.artifacts[1].id, memory.opaque).toString(),
      "Explicit older alias origin\n",
    );
    assert.deepEqual(
      Buffer.from(
        db
          .prepare(
            "SELECT body FROM retained_legacy_files WHERE owner_id=? AND relative_path='historical.bin'",
          )
          .get(memory.main.id).body,
      ),
      Buffer.from([0, 255, 127]),
    );
  });
  await assert.rejects(
    checkpoint(
      memoryFile,
      memory.main.id,
      memory.main.revision,
      memory.oldChanges,
      "old-question",
      "old-session",
    ),
    /revision|stale/i,
  );
  await assert.rejects(
    checkpoint(
      memoryFile,
      memory.main.id,
      memory.main.revision,
      { evidence: [] },
      "old-question",
      "old-session",
    ),
    /retired|Brief/,
  );
  await assert.rejects(
    saveArtifact(memoryFile, memory.main.id, migrated.todo.revision, {
      id: archive.id,
      expected_version: archive.current_version,
      body: "rewrite",
    }),
    /archive|read.only/i,
  );
  const noBackup = join(scratch, "memory-unused.backup");
  const again = runMemory("apply", "--root", memoryFile, "--backup", noBackup, "--apply");
  assert.equal(JSON.parse(again.stdout).status, "already_migrated");
  assert(!existsSync(noBackup));
  await verifyProjectMemory(memoryFile, memoryBackup);
  await assert.rejects(
    saveArtifact(memoryFile, memory.main.id, migrated.todo.revision, {
      title: "No spare topic",
      kind: "design",
      description: "At topic capacity",
      lifecycle: "current",
      required: false,
      body: "new",
    }),
    /200|limit/i,
  );
  // Same-size corruption defeats count-only proofs, but not source-byte verification.
  const corrupt = new DatabaseSync(memoryFile);
  const originalAlias = documentBytes(
    corrupt,
    memory.main.id,
    memory.main.artifacts[1].id,
    memory.path,
  );
  const updateAlias = corrupt.prepare(
    "UPDATE project_document_revisions SET body=? WHERE owner_id=? AND document_id=? AND version=?",
  );
  const different = Buffer.from(originalAlias);
  different[0] ^= 1;
  updateAlias.run(different, memory.main.id, memory.main.artifacts[1].id, memory.path);
  corrupt.close();
  await assert.rejects(verifyProjectMemory(memoryFile, memoryBackup), /Preservation comparison/);
  const restoreSynthetic = new DatabaseSync(memoryFile);
  restoreSynthetic
    .prepare(
      "UPDATE project_document_revisions SET body=? WHERE owner_id=? AND document_id=? AND version=?",
    )
    .run(originalAlias, memory.main.id, memory.main.artifacts[1].id, memory.path);
  restoreSynthetic.close();

  // Preflight failures are read-only and reserve no backup; locked failures roll back exact source.
  for (const [name, mutate] of [
    [
      "missing-current",
      (f) =>
        f.db
          .prepare("DELETE FROM artifact_revisions WHERE owner_id=? AND version=?")
          .run(f.main.id, f.path),
    ],
    [
      "invalid-ref",
      (f) => {
        f.main.context_refs[0].artifact_id = randomUUID();
        f.db
          .prepare("UPDATE owners SET document=? WHERE id=?")
          .run(JSON.stringify(f.main), f.main.id);
      },
    ],
    ["bad-ddl", (f) => f.db.exec("CREATE TABLE unsupported(id TEXT)")],
    [
      "invalid-owner",
      (f) => {
        f.db.exec("PRAGMA ignore_check_constraints=ON");
        f.db
          .prepare("UPDATE owners SET document=json_set(document,'$.id',?) WHERE id=?")
          .run(randomUUID(), f.main.id);
      },
    ],
    [
      "intrinsic-collision",
      (f) => {
        const hex = intrinsicHash(f.main.id + ":project-memory-v5:brief");
        f.main.artifacts[0].id = hex;
        f.main.context_refs[0].artifact_id = hex;
        f.db
          .prepare("UPDATE owners SET document=? WHERE id=?")
          .run(JSON.stringify(f.main), f.main.id);
      },
    ],
    [
      "history-collision",
      (f) =>
        f.db
          .prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)")
          .run(
            f.main.id,
            "project-memory-v5/artifact-revisions/" +
              Buffer.from(f.unassigned).toString("base64url"),
            Buffer.from("different"),
          ),
    ],
  ]) {
    const file = join(scratch, name, "context.sqlite"),
      f = project4MemoryFixture(file);
    mutate(f);
    const before = logicalFingerprint(f.db);
    f.db.close();
    const absent = join(scratch, name + ".backup");
    const failed = runMemory("apply", "--root", file, "--backup", absent, "--apply");
    assert.notEqual(failed.status, 0, name);
    assert(!existsSync(absent));
    const after = new DatabaseSync(file, { readOnly: true });
    assert.equal(logicalFingerprint(after), before);
    after.close();
  }
  const raceFile = join(scratch, "race", "context.sqlite"),
    race = project4MemoryFixture(raceFile);
  const raceBackup = join(scratch, "race.preimage");
  const { backup: sqliteBackup } = await import("node:sqlite");
  await sqliteBackup(race.db, raceBackup);
  race.db.prepare("INSERT INTO store_metadata VALUES('changed','between backup and lock')").run();
  const changed = logicalFingerprint(race.db),
    preimage = new DatabaseSync(raceBackup, { readOnly: true });
  assert.throws(() => upgradeProjectMemoryInTransaction(race.db, preimage), /fingerprint changed/);
  assert.equal(race.db.isTransaction, false);
  assert.equal(race.db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.equal(logicalFingerprint(race.db), changed);
  validateProject4Database(race.db);
  race.db.prepare("DELETE FROM store_metadata WHERE key='changed'").run();
  const beforeCancellation = logicalFingerprint(race.db);
  let cancellationChecks = 0;
  assert.throws(
    () =>
      upgradeProjectMemoryInTransaction(race.db, preimage, {
        throwIfAborted() {
          if (++cancellationChecks === 2) throw new Error("Injected cancellation before commit");
        },
      }),
    /Injected cancellation/,
  );
  assert.equal(cancellationChecks, 2);
  assert.equal(race.db.isTransaction, false);
  assert.equal(logicalFingerprint(race.db), beforeCancellation);
  validateProject4Database(race.db);
  assert.equal(race.db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  preimage.close();
  race.db.close();
  for (const args of [
    ["inspect"],
    ["inspect", "--root", memoryFile, "--bad"],
    ["inspect", "--root", memoryFile, "--root", memoryFile],
    ["apply", "--root", memoryFile, "--backup", noBackup],
    ["verify", "--root", memoryFile, "--backup", memoryBackup, "--apply"],
    ["inspect", "--root", missingMigration],
    ["inspect", "--root", emptyMigration],
    ["inspect", "--root", schema1File],
  ])
    assert.notEqual(runMemory(...args).status, 0);

  // Host-specific guidance omits Pi-only jargon for Antigravity/MCP
  assert.match(guidanceFor("pi"), /codemode|pi-history/);
  assert.doesNotMatch(guidanceFor("antigravity"), /codemode|pi-history/);
  assert.doesNotMatch(guidanceFor("mcp"), /codemode|pi-history/);

  console.log(
    "PASS: storage paths, document constraints, frozen schema2->3->4 CLI chain, full-capacity schema3 memory migration/byte preservation/readers, collision/race/cancellation rollback, and host guidance",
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
