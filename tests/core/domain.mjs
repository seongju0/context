// Actual schema2/Project3 domain proof. All state is synthetic and private before any source import.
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
const knowledge = await import("../../src/core/projects/project-search.ts");
const records = await import("../../src/core/projects/records.ts");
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
    "PASS: Project3/schema2 domain, existing-only reads, archive/provenance, DAG, direct scope, replay and rollback",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
