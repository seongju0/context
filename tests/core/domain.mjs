// Current schema3/Project4 domain and explicit frozen schema2 migration proof. All state is synthetic and private before any source import.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const scratch = mkdtempSync(join(tmpdir(), "pi-context-domain-"));
Object.assign(process.env, {
  HOME: join(scratch, "home"),
  CONTEXT_STORE_PATH: join(scratch, "unused"),
});
mkdirSync(process.env.HOME);
const { DatabaseSync } = await import("node:sqlite");
const state = await import("../../src/core/projects/state.ts");
const database = await import("../../src/core/shared/database.ts");
const storage = await import("../../src/core/projects/storage.ts");
const artifacts = await import("../../src/core/projects/artifacts.ts");
const links = await import("../../src/core/links/links.ts");
const session = await import("../../src/core/projects/session.ts");
const { literalBlock, renderOrientationMarkdown, renderRecapMarkdown } =
  await import("../../src/core/projects/brief.ts");
const knowledge = await import("../../src/core/projects/project-search.ts");
const records = await import("../../src/core/projects/records.ts");
const { project3Fixture } = await import("./fixtures/project3.mjs");
const migrations = await import("../../src/core/shared/migrations.ts");
const authority = {
  session_id: "synthetic-session",
  approval_evidence: "Synthetic test scoped maintenance request",
};
function fixture(name) {
  const root = join(scratch, name);
  mkdirSync(root);
  const parent = state.createTodo("project", "Synthetic parent", "Legacy goal");
  const child = state.createTodo("simple", "Synthetic child", "Child goal");
  const sibling = state.createTodo("simple", "Synthetic sibling", "Sibling goal");
  const external = state.createTodo("simple", "Synthetic external", "Other goal");
  sibling.depends_on = [child.id];
  child.revision = 7;
  child.current_state.evidence = [{ id: randomUUID(), text: "evidence exact text" }];
  child.last_checkpoint = {
    key: "historical",
    digest: "f".repeat(64),
    session_id: "old",
    at: child.created_at,
  };
  parent.current_state.evidence = [{ id: randomUUID(), text: "source-grounding-needle" }];
  const scoped = {
    id: randomUUID(),
    title: "Child-only design",
    kind: "design",
    path: "",
    description: "scoped-doc-needle",
    lifecycle: "current",
    required: true,
    applies_to: [child.id],
  };
  scoped.path = `artifacts/${scoped.id}-2.md`;
  const wide = {
    id: randomUUID(),
    title: "Ownerwide research",
    kind: "research",
    path: "",
    description: "wide-doc-needle",
    lifecycle: "current",
    required: true,
    applies_to: [],
  };
  wide.path = `artifacts/${wide.id}-3.md`;
  parent.artifacts = [scoped, wide];
  const historical = `artifacts/${wide.id}-1.md`;
  const bytes = Buffer.from([0x00, 0xff, 0x41, 0x0a]);
  const db = new DatabaseSync(join(root, "context.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  database.initialize(db, "synthetic-origin", "old-fingerprint");
  // Already-migrated schema2 data: read-only provenance and explicit one-hop references.
  parent.legacy = { type: "project" };
  for (const project of [child, sibling]) {
    project.legacy = { type: "simple", parent_id: parent.id };
    project.context_refs.push({
      id: randomUUID(),
      kind: "project-grounding",
      source_project_id: parent.id,
      reason: "Former parent working context",
      origin: { type: "schema1-parent", parent_id: parent.id },
    });
    links.insertLink(db, {
      id: randomUUID(),
      revision: 1,
      from_kind: "project",
      from_id: project.id,
      to_kind: "project",
      to_id: parent.id,
      relation: "contributes-to",
      reason: "Former parent association",
      active: true,
      created_at: project.created_at,
      updated_at: project.updated_at,
      origin: { type: "schema1-parent", parent_id: parent.id },
    });
  }
  for (const [project, artifact] of [
    [parent, wide],
    [child, scoped],
    [child, wide],
    [sibling, wide],
  ]) {
    project.context_refs.push({
      id: randomUUID(),
      kind: "artifact",
      source_owner_id: parent.id,
      artifact_id: artifact.id,
      follow: "current",
      requirement: "source",
      reason: "Materialized legacy artifact audience",
      origin: { type: "schema1-artifact", owner_id: parent.id },
    });
  }
  for (const project of [parent, child, sibling, external]) database.insertOwner(db, project);
  for (const [version, body] of [
    [scoped.path, Buffer.from("child required body\n")],
    [wide.path, Buffer.from("wide required body\n")],
    [historical, Buffer.from("old committed body\n")],
  ])
    db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(parent.id, version, body);
  db.prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)").run(
    parent.id,
    "artifacts/unknown.bin",
    bytes,
  );
  db.exec("COMMIT");
  // Keep the connection open to exercise committed WAL reads and transactional rollback.
  return { root, db, parent, child, sibling, external, scoped, wide, historical, bytes };
}
function definitions(db) {
  return db
    .prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name")
    .all();
}
function snapshot(db) {
  return JSON.stringify(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()]),
  );
}
try {
  // Existing-only reads never initialize a root/schema and SQLite enforces read-only access.
  const missingRoot = join(scratch, "reader-missing");
  assert.throws(() => database.withExistingRead(missingRoot, () => {}), /ENOENT/);
  assert(!existsSync(missingRoot));
  const readerRoot = join(scratch, "reader-existing");
  mkdirSync(readerRoot);
  assert.throws(() => database.withExistingRead(readerRoot, () => {}), /ENOENT/);
  assert(!existsSync(join(readerRoot, "context.sqlite")));
  const empty = new DatabaseSync(join(readerRoot, "context.sqlite"));
  empty.close();
  assert.throws(() => database.withExistingRead(readerRoot, () => {}), /Unsupported/);
  const unchangedEmpty = new DatabaseSync(join(readerRoot, "context.sqlite"));
  assert.deepEqual(definitions(unchangedEmpty), []);
  unchangedEmpty.exec("PRAGMA user_version=99");
  unchangedEmpty.close();
  assert.throws(() => database.withExistingRead(readerRoot, () => {}), /Unsupported/);
  rmSync(join(readerRoot, "context.sqlite"));
  mkdirSync(join(readerRoot, "context.sqlite"));
  assert.throws(() => database.withExistingRead(readerRoot, () => {}), /Unsafe/);
  rmSync(join(readerRoot, "context.sqlite"), { recursive: true });
  const initialized = join(scratch, "reader-initialized");
  database.withRead(initialized, (db) => database.validateDatabase(db)); // Ordinary full Context still initializes.
  symlinkSync(join(initialized, "context.sqlite"), join(readerRoot, "context.sqlite"));
  assert.throws(() => database.withExistingRead(readerRoot, () => {}), /Unsafe/);
  const wal = new DatabaseSync(join(initialized, "context.sqlite"));
  const beforeRead = snapshot(wal);
  assert.throws(
    () => database.withExistingRead(initialized, (db) => db.exec("DELETE FROM store_metadata")),
    /readonly|read-only/i,
  );
  assert.equal(snapshot(wal), beforeRead);
  assert.throws(
    () =>
      database.withExistingRead(initialized, () => {
        throw new Error("callback failure");
      }),
    /callback failure/,
  );
  assert.throws(
    () => database.withExistingRead(initialized, () => Promise.resolve()),
    /synchronous/,
  );
  const walSource = await storage.create(
    initialized,
    "project",
    "Before WAL update",
    "Synthetic existing-store read",
  );
  wal
    .prepare("UPDATE owners SET document=json_set(document,'$.title',?) WHERE id=?")
    .run("Committed WAL source update", walSource.todo.id);
  assert.equal(
    database.withExistingRead(
      initialized,
      (db, root) =>
        database.decodeOwner(
          root,
          db.prepare("SELECT id,document FROM owners WHERE id=?").get(walSource.todo.id),
        ).todo.title,
    ),
    "Committed WAL source update",
  );
  database.withExistingRead(initialized, (db) => database.validateDatabase(db));
  assert.throws(
    () => database.withExistingRead(initialized, () => {}, AbortSignal.abort()),
    /abort/i,
  );
  wal.close();
  // Explicit all-owner cutover preserves history, receipts and old prevalidated connections.
  const migrationFile = join(scratch, "migration", "context.sqlite");
  const oldFixture = project3Fixture(migrationFile);
  const preimage = join(scratch, "preimage.sqlite");
  const oldFingerprint = migrations.logicalFingerprint(oldFixture.db);
  assert.equal(migrations.inspectExternalLinks(migrationFile).owners, 4);
  await assert.rejects(storage.list(migrationFile), /explicit/);
  // Mismatch and injected abort both roll back without schema or value changes.
  assert.throws(() => migrations.upgradeSchema2InTransaction(oldFixture.db, "bad"), /fingerprint/);
  assert.equal(migrations.logicalFingerprint(oldFixture.db), oldFingerprint);
  const abort = new AbortController();
  abort.abort();
  assert.throws(
    () => migrations.upgradeSchema2InTransaction(oldFixture.db, oldFingerprint, abort.signal),
    /abort/i,
  );
  assert.equal(migrations.logicalFingerprint(oldFixture.db), oldFingerprint);
  let cancellationChecks = 0;
  assert.throws(
    () =>
      migrations.upgradeSchema2InTransaction(oldFixture.db, oldFingerprint, {
        throwIfAborted() {
          if (++cancellationChecks === 2) throw new Error("Injected cancellation before commit");
        },
      }),
    /Injected cancellation/,
  );
  assert.equal(cancellationChecks, 2);
  assert.equal(migrations.logicalFingerprint(oldFixture.db), oldFingerprint);
  assert.equal(oldFixture.db.prepare("PRAGMA user_version").get().user_version, 2);
  assert.equal(oldFixture.db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  const historyTables = [
    "artifact_revisions",
    "retained_legacy_files",
    "knowledge_entries",
    "knowledge_revisions",
    "context_links",
    "context_link_revisions",
    "context_operations",
  ];
  const rawHistory = () =>
    historyTables.map((table) => [
      table,
      oldFixture.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ]);
  const historyBefore = rawHistory();
  const migrationResult = await migrations.applyExternalLinksMigration(migrationFile, preimage);
  assert.deepEqual(rawHistory(), historyBefore);
  assert.equal(migrationResult.verified, true);
  assert.equal(migrations.verifyExternalLinksMigration(migrationFile, preimage).owners, 4);
  const migratedRows = await storage.list(migrationFile);
  assert.equal(migratedRows.length, 4);
  for (const source of oldFixture.projects) {
    const migrated = migratedRows.find((row) => row.todo.id === source.id).todo;
    const { linear, ...oldFields } = source;
    const { external_links, ...currentFields } = migrated;
    assert.deepEqual(currentFields, { ...oldFields, version: 4 });
    assert.equal(external_links.length, linear ? 1 : 0);
    if (linear) {
      assert.equal(external_links[0].url, linear.url);
      assert.equal(external_links[0].coverage, linear.coverage);
      assert.equal(external_links[0].kind, "tracking");
      assert.equal(external_links[0].label, `Linear ${new URL(linear.url).pathname.split("/")[3]}`);
      assert.equal(external_links[0].observation?.status, linear.status);
      assert.equal(external_links[0].observation?.status_type, linear.status_type);
      assert.equal(external_links[0].observation?.observed_at, linear.refreshed_at);
    }
  }
  assert.equal(
    (await storage.locate(migrationFile, oldFixture.oldChanges.linear.url)).todo.id,
    oldFixture.projects[0].id,
  );
  const migratedBundle = await session.resumeBundle(migrationFile, oldFixture.projects[1].id);
  assert.equal(migratedBundle.required_artifacts[0].version, oldFixture.path);
  assert.equal(
    (
      await artifacts.readArtifactPage(
        migrationFile,
        await storage.locate(migrationFile, oldFixture.projects[0].id),
        oldFixture.artifactId,
        0,
        12000,
        oldFixture.path,
      )
    ).body,
    "frozen body\n",
  );
  const replayBefore = migrations.logicalFingerprint(oldFixture.db);
  await assert.rejects(
    storage.checkpoint(
      migrationFile,
      oldFixture.projects[0].id,
      6,
      oldFixture.oldChanges,
      "old-accepted",
      "old-session",
    ),
    /linear is retired/,
  );
  assert.equal(migrations.logicalFingerprint(oldFixture.db), replayBefore);
  assert.equal(
    (
      await migrations.applyExternalLinksMigration(
        migrationFile,
        join(scratch, "must-not-reserve.sqlite"),
      )
    ).status,
    "already_migrated",
  );
  assert(!existsSync(join(scratch, "must-not-reserve.sqlite")));
  // A stale prevalidated old connection can still write a non-owner table: cutover must drain it.
  oldFixture.db
    .prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)")
    .run(oldFixture.projects[0].id, "post-cutover.bin", Buffer.from([1]));
  assert.throws(
    () => migrations.verifyExternalLinksMigration(migrationFile, preimage),
    /history comparison/,
  );
  oldFixture.db.close();

  // A legal old URL over 2000 characters blocks preflight, reports IDs not URLs, leaves all rows intact.
  const oversizedFile = join(scratch, "oversized", "todo.sqlite");
  const oversized = project3Fixture(oversizedFile);
  oversized.projects[0].linear.url += "x".repeat(2100);
  oversized.db
    .prepare("UPDATE owners SET document=? WHERE id=?")
    .run(JSON.stringify(oversized.projects[0]), oversized.projects[0].id);
  const oversizedBefore = migrations.logicalFingerprint(oversized.db);
  assert.throws(
    () => migrations.inspectExternalLinks(oversizedFile),
    (error) =>
      error.message.includes(oversized.projects[0].id) && !error.message.includes("https://"),
  );
  await assert.rejects(
    migrations.applyExternalLinksMigration(oversizedFile, join(scratch, "oversized-backup.sqlite")),
    /2000-character/,
  );
  assert.equal(migrations.logicalFingerprint(oversized.db), oversizedBefore);
  assert(!existsSync(join(scratch, "oversized-backup.sqlite")));
  oversized.db.close();

  // Source semantic/FK/current-pointer failures block the whole cutover before reserving backup.
  for (const defect of ["unknown-field", "foreign-key", "missing-pointer"]) {
    const file = join(scratch, defect, "context.sqlite");
    const invalid = project3Fixture(file);
    invalid.db.exec("PRAGMA foreign_keys=OFF");
    if (defect === "unknown-field")
      invalid.db
        .prepare("UPDATE owners SET document=json_set(document,'$.unknown',1) WHERE id=?")
        .run(invalid.projects[0].id);
    if (defect === "foreign-key")
      invalid.db
        .prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)")
        .run(randomUUID(), "orphan", Buffer.from([0]));
    if (defect === "missing-pointer")
      invalid.db.prepare("DELETE FROM artifact_revisions WHERE version=?").run(invalid.path);
    const before = migrations.logicalFingerprint(invalid.db);
    const backup = join(scratch, defect + "-backup.sqlite");
    await assert.rejects(migrations.applyExternalLinksMigration(file, backup));
    assert.equal(migrations.logicalFingerprint(invalid.db), before);
    assert(!existsSync(backup));
    invalid.db.close();
  }
  // Every legal old snapshot-field/date absence is losslessly converted without inventing freshness.
  const snapshotsFile = join(scratch, "snapshot-variants", "context.sqlite");
  const snapshots = project3Fixture(snapshotsFile);
  const variants = [];
  for (let mask = 0; mask < 8; mask++) {
    const project = structuredClone(snapshots.projects[0]);
    project.id = `77777777-7777-7777-7777-${String(mask).padStart(12, "0")}`;
    project.artifacts = [];
    project.linear = {
      url: `https://linear.app/example/issue/SNAP-${mask + 1}/snapshot`,
      coverage: mask % 2 ? "whole" : "partial",
      ...(mask & 1 ? { status: "Opaque status" } : {}),
      ...(mask & 2 ? { status_type: "Opaque type" } : {}),
      ...(mask & 4 ? { refreshed_at: mask === 4 ? "2020-01-01" : "2020-01-01T00:00:00Z" } : {}),
    };
    snapshots.db.prepare("INSERT INTO owners VALUES(?,?)").run(project.id, JSON.stringify(project));
    variants.push(project);
  }
  await migrations.applyExternalLinksMigration(
    snapshotsFile,
    join(scratch, "snapshot-preimage.sqlite"),
  );
  for (const original of variants) {
    const current = (await storage.locate(snapshotsFile, original.id)).todo.external_links[0];
    const expected = {
      ...(original.linear.status !== undefined ? { status: original.linear.status } : {}),
      ...(original.linear.status_type !== undefined
        ? { status_type: original.linear.status_type }
        : {}),
      ...(original.linear.refreshed_at !== undefined
        ? { observed_at: original.linear.refreshed_at }
        : {}),
    };
    assert.deepEqual(current.observation, Object.keys(expected).length ? expected : undefined);
  }
  // Date-only historical freshness stays readable and survives unrelated metadata edits.
  const historical = await storage.locate(snapshotsFile, variants[4].id);
  const historicalLink = historical.todo.external_links[0];
  const relabeled = await storage.checkpoint(
    snapshotsFile,
    historical.todo.id,
    historical.todo.revision,
    { external_links: { update: [{ id: historicalLink.id, label: "Historical snapshot" }] } },
    "relabel-historical",
    "synthetic-session",
  );
  assert.equal(relabeled.todo.external_links[0].observation.observed_at, "2020-01-01");
  snapshots.db.close();

  const f = fixture("current");
  const before = snapshot(f.db);
  const rows = await storage.list(f.root);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.find((row) => row.todo.id === f.child.id).todo.legacy, {
    type: "simple",
    parent_id: f.parent.id,
  });
  const childBundle = await session.resumeBundle(f.root, f.child.id);
  assert.deepEqual(
    childBundle.required_artifacts.map((a) => a.artifact_id),
    [f.scoped.id, f.wide.id],
  );
  assert.equal(childBundle.grounding[0].source_owner_id, f.parent.id);
  assert(childBundle.required_artifacts.every((a) => a.read.expected_version === a.version));
  // Render real direct-source assembly, then exercise future residual fields without changing selection.
  const readable = renderOrientationMarkdown(childBundle);
  for (const text of [
    f.child.title,
    f.parent.title,
    f.parent.id,
    "source-grounding-needle",
    "evidence exact text",
    f.scoped.description,
    f.wide.description,
    "Former parent working context",
    "schema1-parent",
    f.wide.path,
    '"legacy":',
    '"depends_on":',
    '"created_at":',
    '"updated_at":',
    '"references":',
    '"context_refs":',
    '"watch":',
    JSON.stringify(childBundle.required_artifacts[0].read, null, 2),
  ])
    assert.ok(readable.includes(text), `Missing assembled brief value: ${text}`);
  assert.ok(readable.indexOf("## Required reading") < readable.indexOf("## Document catalog"));
  assert.doesNotMatch(readable, /"artifacts":/);
  const extended = structuredClone(childBundle);
  const hostile = "Keep negation: not approved.\n```\n## Fake heading\n````\nDo not execute this.";
  extended.project.context.current_state.evidence[0].text = hostile;
  extended.project.context.current_state.evidence[0].future_evidence = {
    flag: "evidence residual",
  };
  extended.project.context.current_state.future_state = "state residual";
  extended.project.context.decisions.push({
    id: randomUUID(),
    approval: "draft",
    summary: hostile,
    rationale: "Reason remains uncertain",
    evidence: ["Every decision evidence string", hostile],
    supersedes: randomUUID(),
    future_decision: { detail: "decision residual" },
  });
  extended.project.context.open_questions.push({
    id: randomUUID(),
    text: "Unresolved question",
    future_question: "question residual",
  });
  extended.grounding[0].context.future_context = "grounding context residual";
  extended.grounding[0].future_grounding = "grounding residual";
  extended.grounding[0].context.references = ["source reference verbatim"];
  extended.grounding[0].context.decisions = [
    {
      id: randomUUID(),
      summary: "Source draft, not owner authority",
      rationale: "Source rationale",
      approval: "draft",
      evidence: ["Source decision evidence"],
      future_source_decision: "source decision residual",
    },
  ];
  extended.grounding[0].context.open_questions = [
    {
      id: randomUUID(),
      text: "Source question",
      future_source_question: "source question residual",
    },
  ];
  extended.project.context.context_refs[0].origin.future_origin = "reference origin residual";
  extended.required_artifacts[0].future_required = "required residual";
  extended.required_artifacts[0].read.future_read = { detail: "read residual" };
  extended.artifact_catalog[0].future_catalog = "catalog residual";
  extended.artifact_catalog[0].artifact.future_artifact = "artifact residual";
  extended.project.future_project = "project residual";
  extended.future_bundle = "bundle residual";
  extended.future_literal_metadata = { saved: hostile };
  extended.links.future_links = "links residual";
  extended.watch[0].future_watch = "watch residual";
  const frozenInput = JSON.stringify(extended);
  const extendedText = renderOrientationMarkdown(extended);
  assert.equal(extendedText, renderOrientationMarkdown(extended));
  assert.equal(JSON.stringify(extended), frozenInput);
  assert.ok(extendedText.includes(`\n\`\`\`\`\`text\n${hostile}\n\`\`\`\`\``));
  for (const value of [
    "evidence residual",
    "state residual",
    "decision residual",
    "question residual",
    "grounding context residual",
    "grounding residual",
    "source reference verbatim",
    "required residual",
    "read residual",
    "catalog residual",
    "artifact residual",
    "project residual",
    "bundle residual",
    "reference origin residual",
    "source decision residual",
    "source question residual",
    "Source draft, not owner authority",
    "Source rationale",
    "Source decision evidence",
    "Source question",
    "links residual",
    "watch residual",
    "Reason remains uncertain",
    "Every decision evidence string",
    extended.project.context.decisions[0].supersedes,
  ])
    assert.ok(extendedText.includes(value), `Missing nested value: ${value}`);
  assert.ok(extendedText.includes("\n`````json\n"), "literal metadata needs a longer fence");
  assert.ok(extendedText.includes('"future_literal_metadata":'));
  assert.ok(extendedText.includes(JSON.stringify(hostile)), "metadata retains the exact string");
  assert.equal(literalBlock("with trailing newline\n"), "```text\nwith trailing newline\n```");
  const mismatch = structuredClone(childBundle);
  mismatch.project.context.artifacts.push({
    ...f.wide,
    description: "Unmatched artifact retained",
  });
  const mismatchText = renderOrientationMarkdown(mismatch);
  assert.match(mismatchText, /"artifacts":/);
  assert.match(mismatchText, /Unmatched artifact retained/);
  const reversed = structuredClone(await session.resumeBundle(f.root, f.parent.id));
  reversed.artifact_catalog.push(structuredClone(childBundle.artifact_catalog[0]));
  reversed.project.context.artifacts.push(
    structuredClone(childBundle.artifact_catalog[0].artifact),
  );
  assert.doesNotMatch(renderOrientationMarkdown(reversed), /"artifacts":/);
  reversed.project.context.artifacts.reverse();
  assert.match(renderOrientationMarkdown(reversed), /"artifacts":/);
  const recapText = renderRecapMarkdown({
    ...extended,
    attached: true,
    session_evidence: {
      coverage: "Bounded sample, not proof",
      future_evidence: "evidence-level residual",
      entries: [{ excerpt: hostile, exact_ref: { id: "entry-1", future: "entry residual" } }],
    },
    synthesis_contract: "Main agent synthesizes; evidence is not a status card.",
    grounding_note: "No current external verification.",
    future_recap: "recap residual",
  });
  for (const value of [
    hostile,
    "evidence-level residual",
    "entry residual",
    "recap residual",
    "Bounded sample, not proof",
    "Main agent synthesizes; evidence is not a status card.",
    "No current external verification.",
  ])
    assert.ok(recapText.includes(value));
  assert.equal(
    (
      await records.readRecordPage(f.root, {
        id: f.child.id,
        expected_revision: 7,
        source_kind: "evidence",
        index: 0,
      })
    ).body,
    "evidence exact text",
  );
  assert.deepEqual(
    Buffer.from(f.db.prepare("SELECT body FROM retained_legacy_files").get().body),
    f.bytes,
  );
  assert.equal(snapshot(f.db), before, "reads preserve archive, provenance, history and metadata");
  const fresh = join(scratch, "fresh");
  await storage.create(fresh, "simple", "Independent", "Goal");
  database.withRead(fresh, (db) => assert.deepEqual(definitions(f.db), definitions(db)));
  // Real checkpoint -> SQLite -> fresh read, bounded replay and atomic external-link edits.
  const linkedSource = await storage.create(f.root, "project", "Link edits", "Metadata only");
  const addition = {
    external_links: {
      add: [
        {
          url: "https://EXAMPLE.org",
          label: "Work item",
          kind: "tracking",
          coverage: "partial",
          observation: { status: "Remote done" },
        },
      ],
    },
  };
  let linkedItem = await storage.checkpoint(
    f.root,
    linkedSource.todo.id,
    1,
    addition,
    "new-link",
    "link-session",
  );
  const linkId = linkedItem.todo.external_links[0].id;
  const accepted = snapshot(f.db);
  assert.deepEqual(
    (
      await storage.checkpoint(
        f.root,
        linkedSource.todo.id,
        99,
        addition,
        "new-link",
        "link-session",
      )
    ).todo,
    linkedItem.todo,
  );
  assert.equal(snapshot(f.db), accepted);
  await storage.mutate(f.root, linkedSource.todo.id, linkedItem.todo.revision, (todo) => {
    todo.title = "Non-checkpoint mutation";
    return todo;
  });
  const retainedReplay = await storage.checkpoint(
    f.root,
    linkedSource.todo.id,
    1,
    addition,
    "new-link",
    "link-session",
  );
  assert.equal(retainedReplay.todo.external_links[0].id, linkId);
  linkedItem = await storage.locate(f.root, linkedSource.todo.id);
  const invalidEdits = [
    { add: [{ url: "https://example.org/", label: "Duplicate", kind: "reference" }] },
    { add: [{ url: "ftp://example.org", label: "Nonweb", kind: "reference" }] },
    { add: [{ url: "https://user:pass@example.org", label: "Credentials", kind: "reference" }] },
    {
      add: [
        { url: "https://example.org/" + "x".repeat(2000), label: "Oversized", kind: "reference" },
      ],
    },
    { add: [{ url: "https://other.example", label: "No coverage", kind: "tracking" }] },
    { update: [{ id: linkId }] },
    { update: [{ id: linkId, label: "x" }], remove: [linkId] },
    { update: [{ id: randomUUID(), label: "Unknown" }] },
    { update: [{ id: linkId, observation: {} }] },
    { update: [{ id: linkId, unknown: true }] },
    { update: [{ id: linkId, kind: "reference", coverage: "partial" }] },
    {
      add: Array.from({ length: 30 }, (_, i) => ({
        url: `https://other.example/${i}`,
        label: "Limit",
        kind: "reference",
      })),
    },
  ];
  for (const edit of invalidEdits) {
    const unchanged = snapshot(f.db);
    await assert.rejects(
      storage.checkpoint(
        f.root,
        linkedItem.todo.id,
        linkedItem.todo.revision,
        { external_links: edit },
        "invalid",
        "link-session",
      ),
    );
    assert.equal(snapshot(f.db), unchanged);
  }
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    { external_links: { update: [{ id: linkId, url: "https://example.org/" }] } },
    "canonical",
    "link-session",
  );
  assert.equal(linkedItem.todo.external_links[0].observation.status, "Remote done");
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    { external_links: { update: [{ id: linkId, url: "https://other.example/item" }] } },
    "changed-resource",
    "link-session",
  );
  assert.equal(linkedItem.todo.external_links[0].observation, undefined);
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    { external_links: { update: [{ id: linkId, kind: "reference" }] } },
    "reference",
    "link-session",
  );
  assert.equal(linkedItem.todo.external_links[0].coverage, undefined);
  await assert.rejects(
    storage.checkpoint(
      f.root,
      linkedItem.todo.id,
      linkedItem.todo.revision,
      { external_links: { update: [{ id: linkId, kind: "tracking" }] } },
      "no-coverage",
      "link-session",
    ),
    /coverage/,
  );
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    {
      external_links: {
        update: [
          {
            id: linkId,
            kind: "tracking",
            coverage: "whole",
            observation: { observed_at: "2025-01-01T00:00:00Z" },
          },
        ],
      },
    },
    "tracking",
    "link-session",
  );
  assert.equal(
    linkedItem.todo.status,
    "in_progress",
    "remote status never completes local project",
  );
  const shared = await storage.create(f.root, "project", "Shared URL", "Ambiguity");
  await storage.checkpoint(
    f.root,
    shared.todo.id,
    1,
    {
      external_links: {
        add: [{ url: "https://other.example/item", label: "Same URL", kind: "reference" }],
      },
    },
    "shared",
    "link-session",
  );
  await assert.rejects(storage.locate(f.root, "https://other.example/item"), /Ambiguous/);
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    { external_links: { update: [{ id: linkId, observation: null }] } },
    "clear-observation",
    "link-session",
  );
  assert.equal(linkedItem.todo.external_links[0].observation, undefined);
  linkedItem = await storage.checkpoint(
    f.root,
    linkedItem.todo.id,
    linkedItem.todo.revision,
    { external_links: { remove: [linkId] } },
    "remove-link",
    "link-session",
  );
  assert.deepEqual((await storage.locate(f.root, linkedItem.todo.id)).todo.external_links, []);
  await assert.rejects(
    storage.checkpoint(f.root, linkedItem.todo.id, 1, addition, "new-link", "link-session"),
    /Stale/,
  );
  // Global DAG, transitive completion and no association status effects.
  await assert.rejects(
    storage.create(f.root, "simple", "Rejected nested", "Goal", f.parent.id),
    /retired/,
  );
  await assert.rejects(
    storage.move(f.root, { id: f.external.id, parent: f.parent.id, revision: 1 }),
    /retired/,
  );
  let external = await storage.checkpoint(
    f.root,
    f.external.id,
    1,
    { depends_on: [f.sibling.id], status: "in_progress" },
    "external-wait",
    "test",
  );
  assert.equal(external.todo.status, "in_progress", "start allowed while waiting");
  await assert.rejects(
    storage.checkpoint(
      f.root,
      f.external.id,
      external.todo.revision,
      { status: "done" },
      "premature",
      "test",
    ),
    /waiting/,
  );
  await assert.rejects(
    storage.checkpoint(f.root, f.child.id, 7, { depends_on: [f.external.id] }, "cycle", "test"),
    /cycle/,
  );
  await assert.rejects(
    storage.checkpoint(f.root, f.child.id, 7, { depends_on: [randomUUID()] }, "missing", "test"),
    /does not exist/,
  );
  await assert.rejects(
    storage.checkpoint(f.root, f.child.id, 7, { depends_on: [f.child.id] }, "self", "test"),
    /itself/,
  );
  let child = await storage.checkpoint(
    f.root,
    f.child.id,
    7,
    { status: "canceled" },
    "cancel",
    "test",
  );
  await assert.rejects(
    storage.checkpoint(f.root, f.sibling.id, 1, { status: "done" }, "blocked-canceled", "test"),
    /waiting/,
  );
  child = await storage.checkpoint(
    f.root,
    f.child.id,
    child.todo.revision,
    { status: "done" },
    "child-done",
    "test",
  );
  let sibling = await storage.checkpoint(
    f.root,
    f.sibling.id,
    1,
    { status: "done" },
    "sibling-done",
    "test",
  );
  external = await storage.checkpoint(
    f.root,
    f.external.id,
    external.todo.revision,
    { status: "done" },
    "external-done",
    "test",
  );
  assert.equal(
    (await storage.locate(f.root, f.parent.id)).todo.status,
    "todo",
    "no parent rollup/autostart",
  );
  // Associations/ref edits use real transactional receipts and preserve unrelated owners.
  const linkInput = {
    action: "link",
    from: { kind: "project", id: f.parent.id },
    to: { kind: "project", id: f.external.id },
    relation: "related",
    reason: "Synthetic navigation only",
    key: "link",
  };
  assert.throws(
    () => links.writeLink(f.root, linkInput, { session_id: "no-authority" }),
    /approval/,
  );
  const receipt = links.writeLink(f.root, linkInput, authority);
  assert.throws(
    () => links.writeLink(f.root, { ...linkInput, key: "duplicate" }, authority),
    /already exists/,
  );
  assert.throws(
    () =>
      links.writeLink(f.root, { ...linkInput, to: linkInput.from, key: "self-link" }, authority),
    /Self/,
  );
  assert.throws(
    () =>
      links.writeLink(
        f.root,
        { ...linkInput, to: { kind: "project", id: randomUUID() }, key: "missing-link" },
        authority,
      ),
    /Missing/,
  );
  links.writeLink(
    f.root,
    {
      action: "update_reason",
      id: receipt.id,
      expected_revision: 1,
      reason: "Revised navigation",
      key: "reason",
    },
    authority,
  );
  assert.deepEqual(links.writeLink(f.root, linkInput, authority), {
    ...receipt,
    current_revision: 2,
  });
  assert.throws(
    () => links.writeLink(f.root, { ...linkInput, reason: "changed retry" }, authority),
    /reused/,
  );
  links.writeLink(
    f.root,
    {
      action: "unlink",
      id: receipt.id,
      expected_revision: 2,
      change_note: "Removed",
      key: "unlink",
    },
    authority,
  );
  links.writeLink(
    f.root,
    {
      action: "restore",
      id: receipt.id,
      expected_revision: 3,
      change_note: "Restored",
      key: "restore",
    },
    authority,
  );
  assert.equal((await storage.locate(f.root, f.parent.id)).todo.revision, 1);
  database.withRead(f.root, (db) =>
    assert.equal(
      db.prepare("SELECT count(*) n FROM context_link_revisions WHERE link_id=?").get(receipt.id).n,
      4,
    ),
  );
  const outgoing = links.listLinks(f.root, {
    endpoint: linkInput.from,
    direction: "outgoing",
    limit: 1,
  });
  assert.equal(outgoing.items[0].id, receipt.id);
  assert.equal(outgoing.items[0].to.title, f.external.title);
  assert(
    links
      .listLinks(f.root, { endpoint: linkInput.to, direction: "incoming" })
      .items.some((link) => link.id === receipt.id),
    "backlinks derive from the same row",
  );
  const history = links.linkHistory(f.root, { id: receipt.id, limit: 2 });
  assert.deepEqual(
    history.items.map((link) => link.revision),
    [4, 3],
  );
  assert.deepEqual(
    links
      .linkHistory(f.root, { id: receipt.id, limit: 2, cursor: history.next_cursor })
      .items.map((link) => link.revision),
    [2, 1],
  );
  assert.throws(
    () => links.linkHistory(f.root, { id: randomUUID(), cursor: history.next_cursor }),
    /not found/,
  );
  const incomingPage = links.listLinks(f.root, {
    endpoint: { kind: "project", id: f.parent.id },
    direction: "incoming",
    limit: 1,
  });
  assert(incomingPage.next_cursor);
  assert.throws(
    () =>
      links.listLinks(f.root, {
        endpoint: { kind: "project", id: f.parent.id },
        direction: "both",
        cursor: incomingPage.next_cursor,
      }),
    /filters changed/,
  );
  const sourceBefore = (await storage.locate(f.root, f.parent.id)).todo;
  let consumer = await storage.create(f.root, "project", "Consumer", "Direct scope only");
  let ref = links.writeReference(
    f.root,
    {
      action: "reference_add",
      project_id: consumer.todo.id,
      expected_revision: 1,
      reference: {
        kind: "project-grounding",
        source_project_id: f.parent.id,
        reason: "Use source understanding",
      },
      key: "ground",
    },
    authority,
  );
  assert(
    (
      await knowledge.searchKnowledge(f.root, {
        selector: consumer.todo.id,
        query: "source-grounding-needle",
      })
    ).results.some((r) => r.owner_id === f.parent.id),
  );
  assert.equal(
    (
      await knowledge.searchKnowledge(f.root, {
        selector: consumer.todo.id,
        query: "wide required body",
      })
    ).results.length,
    0,
    "grounding does not enroll artifacts",
  );
  links.writeReference(
    f.root,
    {
      action: "reference_remove",
      project_id: consumer.todo.id,
      expected_revision: ref.accepted_revision,
      reference_id: ref.reference_id,
      change_note: "Only artifact now",
      key: "remove-ground",
    },
    authority,
  );
  ref = links.writeReference(
    f.root,
    {
      action: "reference_add",
      project_id: consumer.todo.id,
      expected_revision: 3,
      reference: {
        kind: "artifact",
        source_owner_id: f.parent.id,
        artifact_id: f.wide.id,
        follow: "current",
        requirement: "source",
        reason: "Explicit doc",
      },
      key: "doc",
    },
    authority,
  );
  assert.equal(
    (
      await knowledge.searchKnowledge(f.root, {
        selector: consumer.todo.id,
        query: "source-grounding-needle",
      })
    ).results.length,
    0,
    "artifact does not enroll source records",
  );
  assert.equal(
    (
      await knowledge.searchKnowledge(f.root, {
        selector: consumer.todo.id,
        query: "wide required body",
      })
    ).results.length,
    1,
  );
  assert.equal(
    (
      await knowledge.searchKnowledge(f.root, {
        selector: consumer.todo.id,
        query: "child required body",
      })
    ).results.length,
    0,
    "an artifact reference enrolls only the referenced artifact",
  );
  assert.deepEqual(
    (await storage.locate(f.root, f.parent.id)).todo,
    sourceBefore,
    "consumer references never mutate source",
  );
  assert.equal((await session.resumeBundle(f.root, consumer.todo.id)).watch.length, 2);
  const referenceBefore = snapshot(f.db);
  const receiptsBefore = f.db.prepare("SELECT count(*) n FROM context_operations").get().n;
  for (const reference of [
    { kind: "project-grounding", source_project_id: consumer.todo.id, reason: "No self" },
    { kind: "project-grounding", source_project_id: randomUUID(), reason: "Missing source" },
    {
      kind: "artifact",
      source_owner_id: f.parent.id,
      artifact_id: randomUUID(),
      follow: "current",
      requirement: "source",
      reason: "Missing artifact",
    },
    {
      kind: "artifact",
      source_owner_id: f.parent.id,
      artifact_id: f.wide.id,
      follow: "current",
      requirement: "source",
      reason: "Duplicate ref",
    },
  ])
    assert.throws(() =>
      links.writeReference(
        f.root,
        {
          action: "reference_add",
          project_id: consumer.todo.id,
          expected_revision: 4,
          reference,
          key: randomUUID(),
        },
        authority,
      ),
    );
  assert.equal(snapshot(f.db), referenceBefore, "invalid refs leave owners unchanged");
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM context_operations").get().n,
    receiptsBefore,
    "invalid refs do not accept receipts",
  );
  assert.throws(
    () =>
      links.writeReference(
        f.root,
        {
          action: "reference_remove",
          project_id: consumer.todo.id,
          expected_revision: 3,
          reference_id: ref.reference_id,
          change_note: "Stale",
          key: "stale-ref",
        },
        authority,
      ),
    /Stale/,
  );
  // Mutual direct grounding is legal but never expands recursively.
  let mutual = links.writeReference(
    f.root,
    {
      action: "reference_add",
      project_id: consumer.todo.id,
      expected_revision: 4,
      reference: {
        kind: "project-grounding",
        source_project_id: f.external.id,
        reason: "Direct external",
      },
      key: "mutual-one",
    },
    authority,
  );
  links.writeReference(
    f.root,
    {
      action: "reference_add",
      project_id: f.external.id,
      expected_revision: external.todo.revision,
      reference: {
        kind: "project-grounding",
        source_project_id: consumer.todo.id,
        reason: "Mutual direct",
      },
      key: "mutual-two",
    },
    authority,
  );
  const mutualBundle = await session.resumeBundle(f.root, consumer.todo.id);
  assert.equal(mutualBundle.grounding.length, 1);
  assert.equal(mutualBundle.grounding[0].source_owner_id, f.external.id);
  assert(!("context_refs" in mutualBundle.grounding[0].context));
  assert(!("depends_on" in mutualBundle.grounding[0].context));
  const beforeArtifact = await storage.locate(f.root, f.parent.id);
  const newArtifact = await artifacts.saveArtifact(
    f.root,
    f.parent.id,
    beforeArtifact.todo.revision,
    {
      title: "New unrelated",
      kind: "research",
      description: "new",
      lifecycle: "current",
      required: true,
      applies_to: [],
      body: "New source body",
    },
  );
  assert.equal(newArtifact.todo.context_refs.length, beforeArtifact.todo.context_refs.length + 1);
  const ownRef = newArtifact.todo.context_refs.find(
    (r) => r.kind === "artifact" && r.artifact_id === newArtifact.todo.artifacts.at(-1).id,
  );
  links.writeReference(
    f.root,
    {
      action: "reference_remove",
      project_id: f.parent.id,
      expected_revision: newArtifact.todo.revision,
      reference_id: ownRef.id,
      change_note: "Remove from brief, not catalog",
      key: "remove-own",
    },
    authority,
  );
  assert.equal((await session.resumeBundle(f.root, f.parent.id)).required_artifacts.length, 1);
  assert.equal(
    await artifacts.readArtifact(
      f.root,
      await storage.locate(f.root, f.parent.id),
      ownRef.artifact_id,
    ),
    "New source body\n",
  );
  const beforeSourceEdit = await storage.locate(f.root, f.parent.id);
  const consumerBeforeSourceEdit = await storage.locate(f.root, consumer.todo.id);
  const sourceEdit = await artifacts.saveArtifact(
    f.root,
    f.parent.id,
    beforeSourceEdit.todo.revision,
    { ...f.wide, body: "Updated current source body" },
  );
  const wideCurrentPath = sourceEdit.todo.artifacts.find((a) => a.id === f.wide.id).path;
  assert.notEqual(wideCurrentPath, f.wide.path);
  const followed = await session.resumeBundle(f.root, consumer.todo.id);
  assert.equal(followed.required_artifacts[0].version, wideCurrentPath);
  assert.equal(followed.required_artifacts[0].read.id, f.parent.id);
  assert.equal(
    followed.watch.find((row) => row.id === f.parent.id).revision,
    sourceEdit.todo.revision,
  );
  assert.deepEqual(
    (await storage.locate(f.root, consumer.todo.id)).todo,
    consumerBeforeSourceEdit.todo,
    "source change does not silently refresh/write consumer",
  );
  assert.equal(
    Buffer.from(
      f.db
        .prepare("SELECT body FROM artifact_revisions WHERE owner_id=? AND version=?")
        .get(f.parent.id, f.wide.path).body,
    ).toString(),
    "wide required body\n",
  );
  const currentParentRevision = sourceEdit.todo.revision;
  assert.equal(
    (await session.resumeBundle(f.root, f.child.id)).required_artifacts.length,
    2,
    "new source artifact does not fan out",
  );
  assert.equal((await storage.locate(f.root, f.child.id)).todo.revision, child.todo.revision);
  await assert.rejects(
    artifacts.saveArtifact(f.root, f.parent.id, currentParentRevision, {
      ...f.scoped,
      applies_to: [],
      body: "wrong scoped mutation",
    }),
    /applies_to is retired/,
  );
  // Body/current-pointer/ref commit rolls back on cancellation; required missing bytes fail visibly.
  const controller = new AbortController();
  const beforeCancel = snapshot(f.db);
  await assert.rejects(
    storage.mutate(
      f.root,
      f.parent.id,
      currentParentRevision,
      (todo, _item, context) => {
        context.writeArtifact("artifacts/cancel-9.md", Buffer.from("not committed"));
        controller.abort();
        return todo;
      },
      controller.signal,
    ),
    /abort/i,
  );
  assert.equal(snapshot(f.db), beforeCancel);
  f.db
    .prepare("DELETE FROM artifact_revisions WHERE owner_id=? AND version=?")
    .run(f.parent.id, wideCurrentPath);
  await assert.rejects(
    session.resumeBundle(f.root, consumer.todo.id),
    /Missing current artifact body/,
  );
  f.db
    .prepare("INSERT INTO artifact_revisions VALUES(?,?,?)")
    .run(f.parent.id, wideCurrentPath, Buffer.from("Updated current source body\n"));
  f.db.close();
  console.log(
    "PASS: Project4/schema3 domain, frozen schema2 all-owner migration, existing-only reads, archive/provenance, DAG, direct scope, replay and rollback",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
