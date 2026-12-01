// Explicit schema2 -> schema3 cutover only. Ordinary readers never decode Project3.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { resolveStorePaths } from "./database.ts";
import {
  readProject4Rows as readRows,
  schema3 as schema,
  validateProject4Database as validateDatabase,
  validateProject4References as validateReferences,
  project4ArtifactBytes as artifactBytes,
  type LocatedProject4,
} from "../projects/legacy-project4.ts";
import { upgradeProject3, validateProject3, type Project3 } from "../projects/legacy-project3.ts";
import { validateGraph } from "../projects/dependencies.ts";

export const schema2 = `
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
const provenanceKey = "migration:external-links:schema2-to-3";
const protectedTables = [
  "artifact_revisions",
  "retained_legacy_files",
  "knowledge_entries",
  "knowledge_revisions",
  "context_links",
  "context_link_revisions",
  "context_operations",
];
function normalize(sql: string) {
  return sql.trim().replace(/\s+/g, " ");
}
export function validateSchema2(db: DatabaseSync) {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (typeof version === "number" && version > 3)
    throw new Error(
      "This offline command targets schema3 only; use migrate-project-memory inspect/verify for schema4. Do not reapply or reset.",
    );
  if (version !== 2) throw new Error("Expected exact source schema2");
  const actual = db
    .prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
    .all()
    .map((row) => normalize(String(row.sql)))
    .sort();
  const expected = schema2.split(";").map(normalize).filter(Boolean).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error("Unsupported source schema objects");
  const metadata = Object.fromEntries(
    db
      .prepare("SELECT key,value FROM store_metadata")
      .all()
      .map((row) => [row.key, row.value]),
  );
  if (metadata.application !== "pi-todo" || metadata.context_model !== "3")
    throw new Error("Unsupported source metadata");
  if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal")
    throw new Error("Expected source WAL");
}
function integrity(db: DatabaseSync, rows: LocatedProject4[]) {
  validateGraph(rows);
  validateReferences(rows);
  for (const row of rows)
    for (const artifact of row.todo.artifacts) artifactBytes(db, row.todo.id, artifact.path);
  if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Foreign key violation");
  for (const row of db.prepare("SELECT from_kind,from_id,to_kind,to_id FROM context_links").all()) {
    for (const side of ["from", "to"]) {
      const table = row[`${side}_kind`] === "project" ? "owners" : "knowledge_entries";
      if (!db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(row[`${side}_id`]!))
        throw new Error("Missing context link endpoint");
    }
  }
}
export function sourceProjects(db: DatabaseSync): Project3[] {
  validateSchema2(db);
  const projects = db
    .prepare("SELECT id,document FROM owners ORDER BY id")
    .all()
    .map((row) => {
      const project = validateProject3(JSON.parse(String(row.document)));
      if (project.id !== row.id) throw new Error("Invalid source owner identity");
      return project;
    });
  const oversized = projects
    .filter((project) => project.linear && project.linear.url.length > 2000)
    .map((project) => project.id);
  if (oversized.length)
    throw new Error(
      `Source URLs exceed target 2000-character bound; remediate separately. Affected owner IDs: ${oversized.join(", ")}`,
    );
  const rows = projects.map((project) => ({
    todo: upgradeProject3(project),
    directory: project.id,
  }));
  integrity(db, rows);
  return projects;
}
// Frame every value, including binary bytes; order rows by all columns, never rowid.
export function logicalFingerprint(db: DatabaseSync, tables?: string[]): string {
  const hash = createHash("sha256");
  function frame(value: Uint8Array | string) {
    const bytes = typeof value === "string" ? Buffer.from(value) : value;
    hash.update(String(bytes.length) + ":");
    hash.update(bytes);
  }
  const names =
    tables ??
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
  for (const table of [...names].sort()) {
    frame(table);
    const columns = db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map((row) => String(row.name));
    columns.forEach(frame);
    const statement = db.prepare(
      `SELECT * FROM "${table}" ORDER BY ${columns.map((col) => `"${col}"`).join(",")}`,
    );
    statement.setReadBigInts(true);
    for (const row of statement.all()) {
      frame("row");
      for (const col of columns) {
        const value = row[col];
        frame(value instanceof Uint8Array ? "blob" : typeof value);
        frame(
          value instanceof Uint8Array
            ? value
            : typeof value === "bigint"
              ? value.toString()
              : JSON.stringify(value),
        );
      }
    }
  }
  return hash.digest("hex");
}
function current(db: DatabaseSync) {
  validateDatabase(db);
  integrity(db, readRows(db, ""));
}
function existingFile(target: string): string {
  const { dir, fileName } = resolveStorePaths(target);
  return existingDatabaseFile(join(dir, fileName));
}
function existingDatabaseFile(path: string): string {
  const file = join(realpathSync(dirname(path)), resolve(path).split(/[\\/]/).at(-1)!);
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0)
    throw new Error("Migration requires an existing nonempty regular nonsymlink database");
  return file;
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
export function inspectExternalLinks(target: string) {
  return readSnapshot(existingFile(target), (db) => {
    if (db.prepare("PRAGMA user_version").get()?.user_version === 3) {
      current(db);
      return { status: "already_migrated", owners: readRows(db, "").length };
    }
    const projects = sourceProjects(db);
    return { status: "ready", owners: projects.length, source_fingerprint: logicalFingerprint(db) };
  });
}
/** Caller owns a dedicated connection. No await, backup or network within this transaction. */
export function upgradeSchema2InTransaction(
  db: DatabaseSync,
  expectedFingerprint: string,
  signal?: AbortSignal,
) {
  const foreignKeys = db.prepare("PRAGMA foreign_keys").get()!.foreign_keys;
  db.exec("PRAGMA foreign_keys=OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    signal?.throwIfAborted();
    const projects = sourceProjects(db);
    if (logicalFingerprint(db) !== expectedFingerprint)
      throw new Error("Source fingerprint changed since backup; inspect before retrying");
    const protectedBefore = logicalFingerprint(db, protectedTables);
    const metadata = db.prepare("SELECT key,value FROM store_metadata ORDER BY key").all();
    if (metadata.some((row) => row.key === provenanceKey))
      throw new Error("Unexpected source migration provenance");
    db.exec(schema.split(";")[0].replace('"owners"', "owners_new"));
    const insert = db.prepare("INSERT INTO owners_new(id,document) VALUES(?,?)");
    for (const project of projects)
      insert.run(project.id, JSON.stringify(upgradeProject3(project)));
    db.exec("DROP TABLE owners; ALTER TABLE owners_new RENAME TO owners");
    db.prepare("UPDATE store_metadata SET value='4' WHERE key='context_model'").run();
    db.prepare("INSERT INTO store_metadata(key,value) VALUES(?,?)").run(
      provenanceKey,
      JSON.stringify({
        source_version: 2,
        source_fingerprint: expectedFingerprint,
        mapping_version: 1,
      }),
    );
    db.exec("PRAGMA user_version=3");
    current(db);
    if (logicalFingerprint(db, protectedTables) !== protectedBefore)
      throw new Error("Protected history changed");
    for (const row of metadata)
      if (
        row.key !== "context_model" &&
        db.prepare("SELECT value FROM store_metadata WHERE key=?").get(row.key!)?.value !==
          row.value
      )
        throw new Error("Protected metadata changed");
    signal?.throwIfAborted();
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec(`PRAGMA foreign_keys=${foreignKeys === 1 ? "ON" : "OFF"}`);
  }
}
export async function applyExternalLinksMigration(
  target: string,
  backupPath: string,
  signal?: AbortSignal,
) {
  const file = existingFile(target);
  const inspected = inspectExternalLinks(file);
  if (inspected.status === "already_migrated") return inspected;
  if (!isAbsolute(backupPath))
    throw new Error("Backup must be an absolute absent file outside the source directory");
  const backupFile = join(
    realpathSync(dirname(backupPath)),
    resolve(backupPath).split(/[\\/]/).at(-1)!,
  );
  const rel = relative(dirname(file), backupFile);
  if (!rel.startsWith(".." + "/") && !isAbsolute(rel))
    throw new Error("Backup must be outside the source directory");
  signal?.throwIfAborted();
  closeSync(openSync(backupFile, "wx", 0o600));
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
    // backup() copies committed WAL state, not merely the main file.
    await backup(db, backupFile);
    const fingerprint = readSnapshot(backupFile, (preimage) => {
      sourceProjects(preimage);
      return logicalFingerprint(preimage);
    });
    signal?.throwIfAborted();
    upgradeSchema2InTransaction(db, fingerprint, signal);
  } finally {
    db.close();
  }
  const verified = verifyExternalLinksMigration(file, backupFile);
  readSnapshot(file, current);
  return { status: "migrated", ...verified };
}
export function verifyExternalLinksMigration(target: string, backupPath: string) {
  const preimageFile = existingDatabaseFile(backupPath);
  return readSnapshot(preimageFile, (preimage) => {
    const projects = sourceProjects(preimage);
    const fingerprint = logicalFingerprint(preimage);
    return readSnapshot(existingFile(target), (db) => {
      current(db);
      const expected = projects.map(upgradeProject3);
      const actual = readRows(db, "").map((row) => row.todo);
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(
          "Migration-only owner comparison failed; later legitimate writes invalidate this check, not the store. Do not restore/reapply blindly",
        );
      if (logicalFingerprint(db, protectedTables) !== logicalFingerprint(preimage, protectedTables))
        throw new Error("Protected history comparison failed");
      const metadata = db.prepare("SELECT key,value FROM store_metadata ORDER BY key").all();
      const oldMetadata = preimage
        .prepare("SELECT key,value FROM store_metadata ORDER BY key")
        .all();
      const expectedMetadata = [
        ...oldMetadata.map((row) => ({
          key: row.key,
          value: row.key === "context_model" ? "4" : row.value,
        })),
        {
          key: provenanceKey,
          value: JSON.stringify({
            source_version: 2,
            source_fingerprint: fingerprint,
            mapping_version: 1,
          }),
        },
      ].sort((a, b) => String(a.key).localeCompare(String(b.key)));
      const comparable = [...metadata].sort((a, b) => String(a.key).localeCompare(String(b.key)));
      if (JSON.stringify(comparable) !== JSON.stringify(expectedMetadata))
        throw new Error("Migration metadata comparison failed");
      return { owners: projects.length, source_fingerprint: fingerprint, verified: true };
    });
  });
}
