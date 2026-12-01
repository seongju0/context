// Frozen actual schema2/Project3 fixture; deliberately does not call current initialize/createTodo.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
// Frozen DDL snapshot from baseline 9d536555 (not current initialization or migration constants).
const schema2 = `
CREATE TABLE "owners"(id TEXT PRIMARY KEY, document TEXT NOT NULL CHECK(json_valid(document)) CHECK(json_extract(document,'$.id')=id) CHECK(json_extract(document,'$.version')=3) CHECK(json_extract(document,'$.type')='project'));
CREATE TABLE artifact_revisions(owner_id TEXT NOT NULL REFERENCES owners(id), version TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(owner_id,version));
CREATE TABLE retained_legacy_files(owner_id TEXT NOT NULL REFERENCES owners(id), relative_path TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(owner_id,relative_path));
CREATE TABLE store_metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE knowledge_entries(id TEXT PRIMARY KEY, current_revision INTEGER NOT NULL, FOREIGN KEY(id,current_revision) REFERENCES knowledge_revisions(entry_id,revision) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE knowledge_revisions(entry_id TEXT REFERENCES knowledge_entries(id) DEFERRABLE INITIALLY DEFERRED, revision INTEGER, document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(entry_id,revision));
CREATE TABLE context_links(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, from_kind TEXT NOT NULL CHECK(from_kind IN ('project','knowledge')), from_id TEXT NOT NULL, to_kind TEXT NOT NULL CHECK(to_kind IN ('project','knowledge')), to_id TEXT NOT NULL, relation TEXT NOT NULL, reason TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, origin TEXT CHECK(origin IS NULL OR json_valid(origin)));
CREATE UNIQUE INDEX context_links_active ON context_links(from_kind,from_id,to_kind,to_id,relation) WHERE active=1;
CREATE INDEX context_links_outgoing ON context_links(from_kind,from_id,id);
CREATE INDEX context_links_incoming ON context_links(to_kind,to_id,id);
CREATE TABLE context_link_revisions(link_id TEXT REFERENCES context_links(id), revision INTEGER, document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(link_id,revision));
CREATE TABLE context_operations(session_id TEXT,key TEXT,digest TEXT NOT NULL,result TEXT NOT NULL CHECK(json_valid(result)),created_at TEXT NOT NULL,PRIMARY KEY(session_id,key));
`;
export function project3Fixture(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  db.exec(schema2);
  db.prepare("INSERT INTO store_metadata VALUES(?,?)").run("application", "pi-todo");
  db.prepare("INSERT INTO store_metadata VALUES(?,?)").run("context_model", "3");
  db.prepare("INSERT INTO store_metadata VALUES(?,?)").run("origin", "frozen-source");
  db.prepare("INSERT INTO store_metadata VALUES(?,?)").run(
    "source_fingerprint",
    "original-fingerprint",
  );
  db.exec("PRAGMA user_version=2");
  const date = "2025-01-02T03:04:05.000Z";
  const oldChanges = {
    linear: { url: "https://linear.app/example/issue/EX-1/preserved", coverage: "partial" },
  };
  const projects = ["todo", "in_progress", "done", "canceled"].map((status, ordinal) => ({
    version: 3,
    id: `11111111-1111-1111-1111-${String(ordinal + 1).padStart(12, "0")}`,
    type: "project",
    title: `Frozen ${status}`,
    outcome: "Preserve old contracts",
    status,
    revision: 7 + ordinal,
    created_at: date,
    updated_at: date,
    context_refs: [],
    current_state: {
      evidence: [{ id: "22222222-2222-2222-2222-222222222222", text: "Exact historical evidence" }],
      summary: "Retained summary",
    },
    decisions: [],
    open_questions: [],
    depends_on: [],
    next_actions: ["Retained legacy action"],
    references: [oldChanges.linear.url],
    artifacts: [],
    ...(ordinal < 3
      ? {
          linear: {
            ...oldChanges.linear,
            url:
              ordinal === 0
                ? oldChanges.linear.url
                : `https://linear.app/example/issue/EX-${ordinal + 1}/snapshot`,
            coverage: ordinal === 1 ? "whole" : "partial",
            ...(ordinal === 1 ? { status: "Opaque", status_type: "source" } : {}),
            ...(ordinal === 2 ? { refreshed_at: date } : {}),
          },
        }
      : {}),
    last_checkpoint: {
      key: "old-accepted",
      digest: createHash("sha256").update(JSON.stringify(oldChanges)).digest("hex"),
      session_id: "old-session",
      at: date,
      base_revision: 6 + ordinal,
    },
  }));
  const artifactId = "33333333-3333-3333-3333-333333333333";
  const path = `artifacts/${artifactId}-2.md`;
  projects[0].artifacts.push({
    id: artifactId,
    title: "Frozen design",
    kind: "design",
    path,
    description: "Retained source",
    lifecycle: "current",
    required: true,
    applies_to: [],
  });
  projects[1].context_refs.push({
    id: "44444444-4444-4444-4444-444444444444",
    kind: "artifact",
    source_owner_id: projects[0].id,
    artifact_id: artifactId,
    follow: "current",
    requirement: "source",
    reason: "Required design",
  });
  projects[1].depends_on = [projects[2].id];
  for (const project of projects)
    db.prepare("INSERT INTO owners VALUES(?,?)").run(project.id, JSON.stringify(project));
  for (const [version, body] of [
    [path, Buffer.from("frozen body\n")],
    [path.replace("-2.md", "-1.md"), Buffer.from([0, 255, 128, 10])],
  ])
    db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(projects[0].id, version, body);
  db.prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)").run(
    projects[0].id,
    "historical.bin",
    Buffer.from([0, 255, 127]),
  );
  const knowledgeId = "55555555-5555-5555-5555-555555555555";
  const entry = {
    id: knowledgeId,
    revision: 1,
    version: 1,
    lifecycle: "current",
    payload: {
      title: "Historical knowledge",
      summary: "Preserved",
      scope: "Fixture",
      explanation: "History",
      limits: "",
      sources: [],
    },
    provenance: { session_id: "old-session" },
    change_note: "Created",
    created_at: date,
    updated_at: date,
  };
  db.prepare("INSERT INTO knowledge_entries VALUES(?,?)").run(knowledgeId, 1);
  db.prepare("INSERT INTO knowledge_revisions VALUES(?,?,?)").run(
    knowledgeId,
    1,
    JSON.stringify(entry),
  );
  const linkId = "66666666-6666-6666-6666-666666666666";
  const link = {
    id: linkId,
    revision: 1,
    from_kind: "project",
    from_id: projects[0].id,
    to_kind: "knowledge",
    to_id: knowledgeId,
    relation: "uses",
    reason: "Retained",
    active: true,
    created_at: date,
    updated_at: date,
  };
  db.prepare("INSERT INTO context_links VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(
    linkId,
    1,
    "project",
    projects[0].id,
    "knowledge",
    knowledgeId,
    "uses",
    "Retained",
    1,
    date,
    date,
    null,
  );
  db.prepare("INSERT INTO context_link_revisions VALUES(?,?,?)").run(
    linkId,
    1,
    JSON.stringify(link),
  );
  const operationResult = JSON.stringify({
    historical: "Project3 linear context_project_linear",
    bytes: "unchanged",
  });
  db.prepare("INSERT INTO context_operations VALUES(?,?,?,?,?)").run(
    "old-session",
    "retained-operation",
    "a".repeat(64),
    operationResult,
    date,
  );
  db.exec("COMMIT");
  return { db, projects, oldChanges, path, artifactId, knowledgeId, linkId, operationResult };
}

// Synthetic full-capacity schema3 source. No current runtime writer/initializer is used.
export function project4MemoryFixture(file) {
  const fixture = project3Fixture(file);
  const { db } = fixture;
  const id = (n) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(n).padStart(12, "0")}`;
  const projects = fixture.projects.map(({ linear, ...p }) => ({
    ...p,
    version: 4,
    external_links: linear
      ? [
          {
            id: id(9000 + p.revision),
            url: linear.url,
            label: "Historical tracker",
            kind: "tracking",
            coverage: linear.coverage,
            ...(linear.refreshed_at ? { observation: { observed_at: linear.refreshed_at } } : {}),
          },
        ]
      : [],
  }));
  const main = projects[0];
  main.current_state.evidence = Array.from({ length: 30 }, (_, i) => ({
    id: id(1000 + i),
    text: `${i}:` + "x".repeat(2000 - String(i).length - 1),
  }));
  main.decisions = Array.from({ length: 80 }, (_, i) => ({
    id: id(2000 + i),
    summary: `Decision ${i} ` + "s".repeat(1900),
    rationale: "r".repeat(2000),
    approval: i % 2 ? "approved" : "draft",
    evidence: [`Historical agreement ${i}`],
    ...(i === 1 ? { supersedes: id(2000) } : {}),
  }));
  main.open_questions = [{ id: id(3000), text: "Unresolved historical question" }];
  const oldChanges = { questions: { add: ["Unresolved historical question"] } };
  main.last_checkpoint = {
    ...main.last_checkpoint,
    key: "old-question",
    digest: createHash("sha256").update(JSON.stringify(oldChanges)).digest("hex"),
  };
  main.artifacts[0].kind = "imported-contract";
  main.artifacts[0].applies_to = [projects[1].id];
  for (let i = 1; i < 200; i++)
    main.artifacts.push({
      ...main.artifacts[0],
      id: id(4000 + i),
      title: `Topic ${i}`,
      path: i === 1 ? fixture.path : `artifacts/${id(4000 + i)}-2.md`,
      required: i % 3 === 0,
      lifecycle: i % 3 === 0 ? "current" : "reference",
    });
  // A points to B's older committed version while B has advanced. Both the current
  // alias A and B's historical knowledge origin must retain this source body.
  const historicalTopic = main.artifacts[2],
    currentAlias = main.artifacts[3];
  const historicalAliasVersion = `artifacts/${historicalTopic.id}-1.md`;
  currentAlias.path = historicalAliasVersion;
  // The old public full-body writer accepts 100000 input chars, then appends a newline.
  const maxBody = `${"x".repeat(100000).trim()}\n`;
  for (let i = 0; i < 300; i++)
    projects.push({
      ...projects[3],
      id: id(5000 + i),
      title: `Grounding source ${i}`,
      context_refs: [],
      artifacts: [],
      depends_on: [],
    });
  main.context_refs = [
    ...main.artifacts.map((a, i) => ({
      id: id(6000 + i),
      kind: "artifact",
      source_owner_id: main.id,
      artifact_id: a.id,
      follow: "current",
      requirement: "source",
      reason: `Original topic ${i}`,
      origin: { type: "synthetic-import", index: i },
    })),
    ...projects.slice(4).map((p, i) => ({
      id: id(7000 + i),
      kind: "project-grounding",
      source_project_id: p.id,
      reason: `Original grounding ${i}`,
    })),
  ];
  main.context_policy = {
    consult_on_demand_decisions: [main.decisions[0].id],
    consult_on_demand_artifacts: [main.artifacts[2].id],
    reason: "Preserved visibility",
  };
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  db.exec(
    schema2
      .split(";")[0]
      .replace("'$.version')=3", "'$.version')=4")
      .replace('"owners"', "owners_new"),
  );
  for (const p of projects)
    db.prepare("INSERT INTO owners_new VALUES(?,?)").run(p.id, JSON.stringify(p, null, 2) + "\n");
  db.exec("DROP TABLE owners; ALTER TABLE owners_new RENAME TO owners; PRAGMA user_version=3");
  db.prepare("UPDATE store_metadata SET value='4' WHERE key='context_model'").run();
  for (const a of main.artifacts.slice(2))
    db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(
      main.id,
      a.path,
      Buffer.from(a.id === main.artifacts[4].id ? maxBody : `Exact topic ${a.id} 😀\r\n`),
    );
  const opaque = `artifacts/${main.artifacts[1].id}-91.md`,
    unassigned = `opaque/retained-history\u0000.bin`;
  db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(
    main.id,
    opaque,
    Buffer.from("Explicit older alias origin\n"),
  );
  db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(
    main.id,
    unassigned,
    Buffer.from([0, 255, 128, 10]),
  );
  // SQLite BINARY ordering differs from JavaScript UTF-16 ordering for this pair.
  for (const path of ["legacy/😀.bin", "legacy/！.bin"])
    db.prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)").run(
      main.id,
      path,
      Buffer.from(path),
    );
  const reused = "opaque/reused-history";
  const reusedBytes = Buffer.from("Already retained raw history\n");
  db.prepare("INSERT INTO artifact_revisions VALUES(?,?,?)").run(main.id, reused, reusedBytes);
  db.prepare("INSERT INTO retained_legacy_files VALUES(?,?,?)").run(
    main.id,
    "project-memory-v5/artifact-revisions/" + Buffer.from(reused).toString("base64url"),
    reusedBytes,
  );
  const knowledge = JSON.parse(
    db.prepare("SELECT document FROM knowledge_revisions WHERE entry_id=?").get(fixture.knowledgeId)
      .document,
  );
  knowledge.provenance.origin = {
    project_id: main.id,
    artifact_id: main.artifacts[1].id,
    artifact_version: opaque,
  };
  db.prepare("UPDATE knowledge_revisions SET document=? WHERE entry_id=?").run(
    JSON.stringify(knowledge),
    fixture.knowledgeId,
  );
  const historicalKnowledge = {
    ...knowledge,
    revision: 2,
    provenance: {
      ...knowledge.provenance,
      origin: {
        project_id: main.id,
        artifact_id: historicalTopic.id,
        artifact_version: historicalAliasVersion,
      },
    },
  };
  db.prepare("INSERT INTO knowledge_revisions VALUES(?,?,?)").run(
    fixture.knowledgeId,
    2,
    JSON.stringify(historicalKnowledge),
  );
  db.prepare("UPDATE knowledge_entries SET current_revision=2 WHERE id=?").run(fixture.knowledgeId);
  db.exec("COMMIT; PRAGMA foreign_keys=ON");
  return {
    ...fixture,
    projects,
    main,
    oldChanges,
    opaque,
    unassigned,
    historicalTopic,
    currentAlias,
    historicalAliasVersion,
    maxBody,
  };
}
