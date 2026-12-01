// Explicit schema3 / Project4 -> schema4 / Project5 cutover. Never used by ordinary opens.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import {
  resolveStorePaths,
  schema,
  validateDatabase,
  readRows,
  validateReferences,
} from "./database.ts";
import { logicalFingerprint } from "./migrations.ts";
import {
  readProject4Rows,
  validateProject4Database,
  project4ArtifactBytes,
  type Project4,
} from "../projects/legacy-project4.ts";
import {
  documentSchema,
  insertDocument,
  insertDocumentRevision,
  documentBytes,
  type DocumentMetadata,
} from "../projects/documents.ts";
import { validateGraph } from "../projects/dependencies.ts";
import { validate, type Todo } from "../projects/state.ts";
import { resumeBundle } from "../projects/session.ts";
import { readArtifactPage } from "../projects/artifacts.ts";

const provenanceKey = "migration:project-memory:schema3-to-4";
const protectedTables = [
  "knowledge_entries",
  "knowledge_revisions",
  "context_links",
  "context_link_revisions",
  "context_operations",
];
const rawPrefix = "project-memory-v5/artifact-revisions/";
function intrinsicId(owner: string, role: "brief" | "archive") {
  const hex = createHash("sha256")
    .update([owner, "project-memory-v5", role].join(":"))
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function existingDatabaseFile(path: string): string {
  const file = join(realpathSync(dirname(path)), resolve(path).split(/[\\/]/).at(-1)!);
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0)
    throw new Error("Migration requires an existing nonempty regular nonsymlink database");
  return file;
}
function existingFile(target: string) {
  const { dir, fileName } = resolveStorePaths(target);
  return existingDatabaseFile(join(dir, fileName));
}
function readSnapshot<T>(file: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("BEGIN");
    return fn(db);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}
function endpoints(db: DatabaseSync) {
  if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Foreign key violation");
  for (const row of db.prepare("SELECT from_kind,from_id,to_kind,to_id FROM context_links").all())
    for (const side of ["from", "to"]) {
      const table = row[`${side}_kind`] === "project" ? "owners" : "knowledge_entries";
      if (!db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(row[`${side}_id`]!))
        throw new Error("Missing context link endpoint");
    }
}
type Revision = {
  owner: string;
  version: string;
  bytes: Buffer;
  documents: string[];
  retained?: string;
};
type Owner = {
  source: Project4;
  raw: string;
  todo: Todo;
  documents: DocumentMetadata[];
  brief: Buffer;
  archive: Buffer;
};
function plan(db: DatabaseSync, timestamp: string) {
  validateProject4Database(db);
  const rows = readProject4Rows(db, "");
  endpoints(db);
  const owners: Owner[] = rows.map(({ todo: source }) => {
    const raw = String(
      db.prepare("SELECT document FROM owners WHERE id=?").get(source.id)!.document,
    );
    const briefId = intrinsicId(source.id, "brief"),
      archiveId = intrinsicId(source.id, "archive");
    if (
      briefId === archiveId ||
      source.artifacts.some((a) => a.id === briefId || a.id === archiveId)
    )
      throw new Error("Deterministic intrinsic document ID collision");
    const revision = source.revision + 1;
    const token = (id: string) => `artifacts/${id}-${revision}.md`;
    const brief = Buffer.from(
      [
        "# Project brief",
        "",
        "Preserved findings from the pre-cutover project. This is a transitional Brief, not a semantic reorganization or new approval. Consult the historical source when the Brief and topics do not explain a constraint; ask about contradictions.",
        "",
        ...source.current_state.evidence.map((e) => `## Finding ${e.id}\n\n${e.text}\n`),
        "## Historical source",
        "",
        `Read-only pre-cutover JSON: context_project_artifact read id=${source.id} artifact_id=${archiveId} expected_version=${token(archiveId)}. Read in pages of at most 12000 characters. Historical evidence is not current approval.`,
        "",
      ].join("\n"),
    );
    if (brief.toString("utf8").length > 100000)
      throw new Error("Initial Brief exceeds 100000 characters");
    const {
      current_state: _state,
      decisions: _decisions,
      references: _references,
      next_actions: _actions,
      artifacts: _artifacts,
      last_checkpoint: _retry,
      context_policy: policy,
      ...common
    } = source;
    const todo = validate({
      ...common,
      version: 5,
      revision,
      updated_at: timestamp,
      ...(policy
        ? {
            context_policy: {
              consult_on_demand_artifacts: policy.consult_on_demand_artifacts,
              reason: policy.reason,
            },
          }
        : {}),
    } as Todo);
    const intrinsic = (
      id: string,
      role: "brief" | "archive",
      ordinal: number,
    ): DocumentMetadata => ({
      owner_id: source.id,
      id,
      ordinal,
      role,
      kind: null,
      format: role === "brief" ? "markdown" : "json",
      title: role === "brief" ? "Project brief" : "Pre-cutover project source",
      description:
        role === "brief"
          ? "Current preserved understanding and pointers"
          : "Exact historical pre-cutover JSON; not current authority or approval",
      lifecycle: role === "brief" ? "current" : "reference",
      required: role === "brief",
      current_version: token(id),
      applies_to: [],
    });
    const documents: DocumentMetadata[] = [
      intrinsic(briefId, "brief", 0),
      ...source.artifacts.map((a, index) => ({
        owner_id: source.id,
        id: a.id,
        ordinal: index + 1,
        role: "topic" as const,
        kind: a.kind,
        format: "markdown" as const,
        title: a.title,
        description: a.description,
        lifecycle: a.lifecycle,
        required: a.required,
        current_version: a.path,
        applies_to: a.applies_to,
      })),
      intrinsic(archiveId, "archive", source.artifacts.length + 1),
    ];
    for (const a of source.artifacts) project4ArtifactBytes(db, source.id, a.path);
    return { source, raw, todo, documents, brief, archive: Buffer.from(raw) };
  });
  const origins = new Map<string, Set<string>>();
  for (const row of db.prepare("SELECT document FROM knowledge_revisions").all()) {
    const origin = JSON.parse(String(row.document))?.provenance?.origin;
    if (
      !origin ||
      typeof origin.project_id !== "string" ||
      typeof origin.artifact_id !== "string" ||
      typeof origin.artifact_version !== "string"
    )
      continue;
    const owner = owners.find((o) => o.source.id === origin.project_id);
    if (
      !owner?.source.artifacts.some((a) => a.id === origin.artifact_id) ||
      !db
        .prepare("SELECT 1 FROM artifact_revisions WHERE owner_id=? AND version=?")
        .get(origin.project_id, origin.artifact_version)
    )
      continue;
    const key = JSON.stringify([origin.project_id, origin.artifact_version]);
    const ids = origins.get(key) ?? new Set<string>();
    ids.add(origin.artifact_id);
    origins.set(key, ids);
  }
  const revisions: Revision[] = db
    .prepare("SELECT owner_id,version,body FROM artifact_revisions ORDER BY owner_id,version")
    .all()
    .map((row) => {
      const owner = String(row.owner_id),
        version = String(row.version),
        bytes = Buffer.from(row.body as Uint8Array);
      const source = owners.find((o) => o.source.id === owner)?.source;
      if (!source) throw new Error("Historical revision has no source owner");
      const current = source.artifacts.filter((a) => a.path === version).map((a) => a.id);
      const explicit = [...(origins.get(JSON.stringify([owner, version])) ?? [])];
      const generated = source.artifacts
        .filter((a) => new RegExp(`^artifacts/${a.id}-[0-9]+\\.md$`).test(version))
        .map((a) => a.id);
      // A current alias and an established historical origin are independent composite
      // identities for the same source bytes. Filename inference never overrides a pointer.
      const documents = [
        ...new Set([...current, ...explicit, ...(current.length ? [] : generated)]),
      ];
      if (documents.length) return { owner, version, bytes, documents };
      const retained = rawPrefix + Buffer.from(version).toString("base64url");
      const previous = db
        .prepare("SELECT body FROM retained_legacy_files WHERE owner_id=? AND relative_path=?")
        .get(owner, retained);
      if (previous && !Buffer.from(previous.body as Uint8Array).equals(bytes))
        throw new Error("Retained historical-key collision");
      return { owner, version, bytes, documents, retained };
    });
  if (db.prepare("SELECT 1 FROM store_metadata WHERE key=?").get(provenanceKey))
    throw new Error("Unexpected source migration provenance");
  return { owners, revisions };
}
function current(db: DatabaseSync) {
  validateDatabase(db);
  const rows = readRows(db, "");
  validateGraph(rows);
  validateReferences(rows);
  endpoints(db);
  for (const row of rows)
    for (const document of row.documents) {
      const bytes = documentBytes(db, row.todo.id, document.id, document.current_version);
      if (bytes.toString("utf8").length !== document.chars)
        throw new Error("Invalid document character count");
    }
  return rows;
}
export function inspectProjectMemory(target: string) {
  return readSnapshot(existingFile(target), (db) => {
    if (db.prepare("PRAGMA user_version").get()?.user_version === 4)
      return { status: "already_migrated", owners: current(db).length };
    const p = plan(db, new Date().toISOString());
    return {
      status: "ready",
      owners: p.owners.length,
      topics: p.owners.reduce((n, o) => n + o.source.artifacts.length, 0),
      raw_historical_revisions: p.revisions.filter((r) => r.retained).length,
      source_fingerprint: logicalFingerprint(db),
      warnings: [
        "Transitional Briefs preserve findings; historical source is on demand, not current approval.",
      ],
    };
  });
}
function metadataExpected(db: DatabaseSync, fingerprint: string, timestamp: string) {
  return [
    ...db
      .prepare("SELECT key,value FROM store_metadata ORDER BY key")
      .all()
      .map((row) => ({
        key: String(row.key),
        value: row.key === "context_model" ? "5" : String(row.value),
      })),
    {
      key: provenanceKey,
      value: JSON.stringify({
        source_version: 3,
        source_fingerprint: fingerprint,
        mapping_version: 1,
        migrated_at: timestamp,
      }),
    },
  ].sort((a, b) => a.key.localeCompare(b.key));
}
function prove(db: DatabaseSync, source: DatabaseSync, timestamp: string) {
  current(db);
  const p = plan(source, timestamp);
  const fingerprint = logicalFingerprint(source);
  const expectedOwners = p.owners.map((o) => ({ id: o.todo.id, document: JSON.stringify(o.todo) }));
  if (
    JSON.stringify(db.prepare("SELECT id,document FROM owners ORDER BY id").all()) !==
    JSON.stringify(expectedOwners)
  )
    throw new Error(
      "Migration-only owner comparison failed; later writes invalidate this check. Do not restore/reapply blindly",
    );
  const expectedRevisions: Array<{
    owner_id: string;
    document_id: string;
    version: string;
    body: Buffer;
    chars: number;
  }> = [];
  const expectedDocuments: Array<Record<string, unknown>> = [];
  const add = (owner_id: string, document_id: string, version: string, body: Buffer) =>
    expectedRevisions.push({
      owner_id,
      document_id,
      version,
      body,
      chars: body.toString("utf8").length,
    });
  for (const o of p.owners) {
    for (const d of o.documents)
      expectedDocuments.push({
        owner_id: d.owner_id,
        id: d.id,
        ordinal: d.ordinal,
        role: d.role,
        kind: d.kind,
        format: d.format,
        title: d.title,
        description: d.description,
        lifecycle: d.lifecycle,
        required: d.required ? 1 : 0,
        current_version: d.current_version,
        applies_to_json: JSON.stringify(d.applies_to),
      });
    add(o.todo.id, o.documents[0]!.id, o.documents[0]!.current_version, o.brief);
    const archive = o.documents.at(-1)!;
    add(o.todo.id, archive.id, archive.current_version, o.archive);
  }
  for (const r of p.revisions) for (const id of r.documents) add(r.owner, id, r.version, r.bytes);
  // Compare SQL values, including BLOBs, without JSON's Buffer/Uint8Array serialization differences.
  const sameRows = (table: string, expected: Array<Record<string, unknown>>, order: string) => {
    const actual = db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all();
    const canonical = (rows: Array<Record<string, unknown>>) =>
      rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k,
            v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v,
          ]),
        ),
      );
    const keys = order.split(",");
    expected.sort((a, b) => {
      for (const k of keys) {
        const left = a[k],
          right = b[k];
        if (left === right) continue;
        // Match SQLite BINARY's UTF-8 byte order, not JavaScript's UTF-16 order.
        if (typeof left === "string" && typeof right === "string")
          return Buffer.compare(Buffer.from(left), Buffer.from(right));
        return left! < right! ? -1 : 1;
      }
      return 0;
    });
    if (JSON.stringify(canonical(actual)) !== JSON.stringify(canonical(expected)))
      throw new Error(`Preservation comparison failed: ${table}`);
  };
  sameRows("project_documents", expectedDocuments, "owner_id,ordinal");
  sameRows("project_document_revisions", expectedRevisions, "owner_id,document_id,version");
  const retained: Array<Record<string, unknown>> = source
    .prepare("SELECT * FROM retained_legacy_files ORDER BY owner_id,relative_path")
    .all();
  for (const r of p.revisions)
    if (
      r.retained &&
      !retained.some((row) => row.owner_id === r.owner && row.relative_path === r.retained)
    )
      retained.push({ owner_id: r.owner, relative_path: r.retained, body: r.bytes });
  sameRows("retained_legacy_files", retained, "owner_id,relative_path");
  if (logicalFingerprint(db, protectedTables) !== logicalFingerprint(source, protectedTables))
    throw new Error("Protected history comparison failed");
  const metadata = db
    .prepare("SELECT key,value FROM store_metadata")
    .all()
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));
  if (JSON.stringify(metadata) !== JSON.stringify(metadataExpected(source, fingerprint, timestamp)))
    throw new Error("Protected metadata comparison failed");
  return { owners: p.owners.length, source_fingerprint: fingerprint, verified: true };
}
/** Dedicated connection only. Synchronous locked revalidation; no await in the transaction. */
export function upgradeProjectMemoryInTransaction(
  db: DatabaseSync,
  preimage: DatabaseSync,
  signal?: AbortSignal,
) {
  const fingerprint = logicalFingerprint(preimage),
    timestamp = new Date().toISOString();
  const fk = db.prepare("PRAGMA foreign_keys").get()!.foreign_keys;
  db.exec("PRAGMA foreign_keys=OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    signal?.throwIfAborted();
    const p = plan(db, timestamp);
    if (logicalFingerprint(db) !== fingerprint)
      throw new Error("Source fingerprint changed since backup; inspect before retrying");
    db.exec(schema.split(";")[0]!.replace('"owners"', "owners_new"));
    for (const o of p.owners)
      db.prepare("INSERT INTO owners_new(id,document) VALUES(?,?)").run(
        o.todo.id,
        JSON.stringify(o.todo),
      );
    db.exec("DROP TABLE owners; ALTER TABLE owners_new RENAME TO owners");
    db.exec(documentSchema);
    for (const o of p.owners) {
      for (const d of o.documents) insertDocument(db, d);
      for (const [d, bytes] of [
        [o.documents[0]!, o.brief],
        [o.documents.at(-1)!, o.archive],
      ] as const)
        insertDocumentRevision(db, o.todo.id, d.id, d.current_version, bytes);
    }
    for (const r of p.revisions) {
      for (const id of r.documents) insertDocumentRevision(db, r.owner, id, r.version, r.bytes);
      if (r.retained)
        db.prepare(
          "INSERT OR IGNORE INTO retained_legacy_files(owner_id,relative_path,body) VALUES(?,?,?)",
        ).run(r.owner, r.retained, r.bytes);
    }
    db.exec("DROP TABLE artifact_revisions");
    db.prepare("UPDATE store_metadata SET value='5' WHERE key='context_model'").run();
    const provenance = metadataExpected(preimage, fingerprint, timestamp).find(
      (row) => row.key === provenanceKey,
    )!;
    db.prepare("INSERT INTO store_metadata(key,value) VALUES(?,?)").run(
      provenance.key,
      provenance.value,
    );
    db.exec("PRAGMA user_version=4");
    prove(db, preimage, timestamp);
    signal?.throwIfAborted();
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec(`PRAGMA foreign_keys=${fk === 1 ? "ON" : "OFF"}`);
  }
}
export async function applyProjectMemory(target: string, backupPath: string, signal?: AbortSignal) {
  const file = existingFile(target),
    inspected = inspectProjectMemory(file);
  if (inspected.status === "already_migrated") return inspected;
  if (!isAbsolute(backupPath))
    throw new Error("Backup must be an absolute absent file outside the source directory");
  const backupFile = join(
    realpathSync(dirname(backupPath)),
    resolve(backupPath).split(/[\\/]/).at(-1)!,
  );
  const rel = relative(dirname(file), backupFile);
  if (!rel.startsWith("../") && !isAbsolute(rel))
    throw new Error("Backup must be outside the source directory");
  signal?.throwIfAborted();
  closeSync(openSync(backupFile, "wx", 0o600));
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
    await backup(db, backupFile);
    readSnapshot(backupFile, (preimage) => {
      plan(preimage, new Date().toISOString());
      upgradeProjectMemoryInTransaction(db, preimage, signal);
    });
  } finally {
    db.close();
  }
  return { status: "migrated", ...(await verifyProjectMemory(file, backupFile)) };
}
export async function verifyProjectMemory(target: string, backupPath: string) {
  const file = existingFile(target);
  const result = readSnapshot(existingDatabaseFile(backupPath), (source) =>
    readSnapshot(file, (db) => {
      const provenance = db
        .prepare("SELECT value FROM store_metadata WHERE key=?")
        .get(provenanceKey);
      if (!provenance) throw new Error("Missing migration provenance");
      const timestamp = JSON.parse(String(provenance.value)).migrated_at;
      if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)))
        throw new Error("Invalid migration timestamp");
      return prove(db, source, timestamp);
    }),
  );
  // Exercise the ordinary orientation and bounded source reader, not a migration-only facade.
  const rows = readSnapshot(file, (db) => current(db));
  const item = rows[0];
  if (item) {
    const orientation = await resumeBundle(file, item.todo.id);
    const brief = item.documents.find((d) => d.role === "brief")!;
    const archive = item.documents.find((d) => d.role === "archive")!;
    const expected = readSnapshot(file, (db) =>
      documentBytes(db, item.todo.id, brief.id, brief.current_version).toString("utf8"),
    );
    if (
      orientation.context_model !== 3 ||
      orientation.brief.body !== expected ||
      !orientation.document_index.some((d) => d.artifact_id === archive.id)
    )
      throw new Error("Normal orientation verification failed");
    const page = await readArtifactPage(file, item, archive.id, 0, 12000, archive.current_version);
    const source = readSnapshot(file, (db) =>
      documentBytes(db, item.todo.id, archive.id, archive.current_version).toString("utf8"),
    );
    if (page.body !== source.slice(0, 12000) || !page.read_only)
      throw new Error("Normal archive page verification failed");
  }
  return result;
}
