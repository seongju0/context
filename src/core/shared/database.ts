/**
 * SQLite Schema 4 / Project 5 storage boundary (WAL, foreign keys, synchronous=FULL).
 * Compatibility invariant: `application = "pi-todo"`, `context_model = "5"`, `user_version = 4`,
 * and exact DDL strings are validated on every open — never rename or alter without a migration.
 */
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { validate, type Todo } from "../projects/state.ts";
import { randomUUID } from "node:crypto";
import {
  documentSchema,
  readDocuments,
  validateDocumentCatalog,
  insertDocument,
  insertDocumentRevision,
} from "../projects/documents.ts";
import { validateGraph } from "../projects/dependencies.ts";
import type { Located } from "../projects/storage.ts";

export const application = "pi-todo";
export const defaultDatabaseFile = "context.sqlite";

export function isDatabaseFilePath(target: string): boolean {
  return /\.(?:sqlite|db)$/i.test(target);
}

export function resolveStorePaths(target: string): { dir: string; fileName: string } {
  const abs = resolve(target);
  if (isDatabaseFilePath(abs)) return { dir: dirname(abs), fileName: basename(abs) };
  return { dir: abs, fileName: defaultDatabaseFile };
}
export const contextSchema = `CREATE TABLE knowledge_entries(id TEXT PRIMARY KEY, current_revision INTEGER NOT NULL, FOREIGN KEY(id,current_revision) REFERENCES knowledge_revisions(entry_id,revision) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE knowledge_revisions(entry_id TEXT REFERENCES knowledge_entries(id) DEFERRABLE INITIALLY DEFERRED, revision INTEGER, document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(entry_id,revision));
CREATE TABLE context_links(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, from_kind TEXT NOT NULL CHECK(from_kind IN ('project','knowledge')), from_id TEXT NOT NULL, to_kind TEXT NOT NULL CHECK(to_kind IN ('project','knowledge')), to_id TEXT NOT NULL, relation TEXT NOT NULL, reason TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, origin TEXT CHECK(origin IS NULL OR json_valid(origin)));
CREATE UNIQUE INDEX context_links_active ON context_links(from_kind,from_id,to_kind,to_id,relation) WHERE active=1;
CREATE INDEX context_links_outgoing ON context_links(from_kind,from_id,id);
CREATE INDEX context_links_incoming ON context_links(to_kind,to_id,id);
CREATE TABLE context_link_revisions(link_id TEXT REFERENCES context_links(id), revision INTEGER, document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(link_id,revision));
CREATE TABLE context_operations(session_id TEXT,key TEXT,digest TEXT NOT NULL,result TEXT NOT NULL CHECK(json_valid(result)),created_at TEXT NOT NULL,PRIMARY KEY(session_id,key));
`;
export const schema = `
CREATE TABLE "owners"(id TEXT PRIMARY KEY, document TEXT NOT NULL CHECK(json_valid(document)) CHECK(json_extract(document,'$.id')=id) CHECK(json_extract(document,'$.version')=5) CHECK(json_extract(document,'$.type')='project'));
${documentSchema}
CREATE TABLE retained_legacy_files(owner_id TEXT NOT NULL REFERENCES owners(id), relative_path TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(owner_id,relative_path));
CREATE TABLE store_metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
${contextSchema}`;

export function canonicalRoot(root: string): string {
  const { dir } = resolveStorePaths(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return realpathSync(dir);
}
export function privateDatabase(root: string, fileName = defaultDatabaseFile): string {
  const file = join(root, fileName);
  try {
    closeSync(openSync(file, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink())
    throw new Error(`Unsafe project database: ${file}`);
  return file;
}
function version(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()!.user_version);
}
function objects(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}
export function validateDatabase(db: DatabaseSync) {
  if (version(db) !== 4)
    throw new Error(
      "Unsupported project database schema; use explicit migrate-external-links for schema2, then migrate-project-memory inspect/apply for schema3; do not reset or fall back to JSON",
    );
  const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");
  const expected = schema.split(";").map(normalize).filter(Boolean).sort();
  const actual = db
    .prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
    .all()
    .map((row) => normalize(String(row.sql)))
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error("Unsupported project database schema objects");
  if (
    db.prepare("SELECT value FROM store_metadata WHERE key='application'").get()?.value !==
    application
  )
    throw new Error("Not a supported project database");
  if (db.prepare("SELECT value FROM store_metadata WHERE key='context_model'").get()?.value !== "5")
    throw new Error("Unsupported Context project model metadata");
  if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal")
    throw new Error("Unsupported project database journal mode; expected WAL");
}
function freshGuard(root: string, fileName: string) {
  if (
    readdirSync(root).some(
      (name) =>
        /^[a-f0-9-]{36}(\.creating)?$/.test(name) ||
        // Never create a second empty default store beside a historical database.
        (name === "todo.sqlite" && fileName === defaultDatabaseFile) ||
        name === ".write-lock" ||
        name.startsWith(".todo-import-"),
    )
  )
    throw new Error(
      "Unsupported historical project root or incomplete cutover; inspect legacy source/fence/staging before initializing",
    );
}
export function initialize(db: DatabaseSync, origin: string, fingerprint?: string) {
  db.exec(schema);
  const insert = db.prepare("INSERT INTO store_metadata(key,value) VALUES(?,?)");
  insert.run("application", application);
  insert.run("origin", origin);
  if (fingerprint) insert.run("source_fingerprint", fingerprint);
  insert.run("context_model", "5");
  db.exec("PRAGMA user_version=4");
}
function open(target: string, write: boolean): { root: string; db: DatabaseSync } {
  const { dir, fileName } = resolveStorePaths(target);
  const root = canonicalRoot(dir);
  if (!existsSync(join(root, fileName))) freshGuard(root, fileName);
  const file = privateDatabase(root, fileName);
  let db = new DatabaseSync(file, { timeout: write ? 0 : 1000 });
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
    if (version(db) === 0 && objects(db).length === 0) {
      if (!write) {
        db.close();
        db = new DatabaseSync(file, { timeout: 0 });
        db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
      }
      freshGuard(root, fileName);
      db.exec("PRAGMA journal_mode=WAL");
      db.exec("BEGIN IMMEDIATE");
      try {
        if (version(db) === 0 && objects(db).length === 0) {
          freshGuard(root, fileName);
          initialize(db, "fresh");
        } else validateDatabase(db);
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      if (!write) {
        db.close();
        db = new DatabaseSync(file, { timeout: 1000 });
        db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
      }
    }
    validateDatabase(db);
    return { root, db };
  } catch (error) {
    if (db.isOpen) db.close();
    throw error;
  }
}
export function synchronous<T>(value: T): T {
  if (value && typeof (value as any).then === "function")
    throw new Error("Project transaction callbacks must be synchronous");
  return value;
}
function transaction<T>(
  root: string,
  write: boolean,
  operation: (db: DatabaseSync, root: string) => T,
  signal?: AbortSignal,
): T {
  let db: DatabaseSync | undefined;
  try {
    signal?.throwIfAborted();
    const opened = open(root, write);
    db = opened.db;
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = synchronous(operation(db, opened.root));
      signal?.throwIfAborted();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    const sqliteCode = Number((error as Error & { errcode?: number }).errcode) & 0xff;
    if (sqliteCode === 5 || sqliteCode === 6)
      throw new Error("Project store is busy; retry", { cause: error });
    throw error;
  } finally {
    db?.close();
  }
}
/** Existing-store-only reads. SQLite may manage WAL/SHM sidecars; no domain initialization. */
export function withExistingRead<T>(
  target: string,
  operation: (db: DatabaseSync, root: string, file: string) => T,
  signal?: AbortSignal,
): T {
  let db: DatabaseSync | undefined;
  try {
    signal?.throwIfAborted();
    const { dir, fileName } = resolveStorePaths(target);
    const root = realpathSync(dir);
    if (!lstatSync(root).isDirectory())
      throw new Error("Existing project root must be a directory");
    const file = join(root, fileName);
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error(`Unsafe project database: ${file}`);
    db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
    db.exec("BEGIN");
    try {
      validateDatabase(db);
      const result = synchronous(operation(db, root, file));
      signal?.throwIfAborted();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    const sqliteCode = Number((error as Error & { errcode?: number }).errcode) & 0xff;
    if (sqliteCode === 5 || sqliteCode === 6)
      throw new Error("Project store is busy; retry", { cause: error });
    throw error;
  } finally {
    db?.close();
  }
}
/** Ordinary store read; may initialize a fresh store. Use withExistingRead when creation is forbidden. */
export function withRead<T>(root: string, operation: (db: DatabaseSync, root: string) => T): T {
  return transaction(root, false, operation);
}
export function withWrite<T>(
  root: string,
  operation: (db: DatabaseSync, root: string) => T,
  signal?: AbortSignal,
): T {
  return transaction(root, true, operation, signal);
}
export function locator(root: string, id: string, parent?: string): string {
  if (parent) throw new Error("Parent placement is retired; use context_link associations");
  return join(root, id);
}
export function decodeOwner(db: DatabaseSync, root: string, row: Record<string, unknown>): Located {
  const document = JSON.parse(String(row.document));
  if (document.version !== 5) throw new Error("Invalid canonical owner version");
  const project = validate(document);
  if (project.id !== row.id) throw new Error("Invalid canonical owner");
  const documents = readDocuments(db, project.id);
  validateDocumentCatalog(project.id, documents);
  return { todo: project, documents, parent_id: undefined, directory: locator(root, project.id) };
}
export function readRows(db: DatabaseSync, root: string): Located[] {
  const rows = db
    .prepare("SELECT id,document FROM owners ORDER BY id")
    .all()
    .map((row) => decodeOwner(db, root, row));
  validateGraph(rows);
  validateReferences(rows);
  return rows;
}
export function validateReferences(rows: Located[]) {
  for (const row of rows) {
    validateDocumentCatalog(row.todo.id, row.documents);
    for (const id of row.todo.context_policy?.consult_on_demand_artifacts ?? []) {
      const document = row.documents.find((doc) => doc.id === id);
      if (!document || document.role !== "topic" || document.required)
        throw new Error("Context policy requires existing non-required topics");
    }
  }
  for (const row of rows)
    for (const ref of row.todo.context_refs) {
      const source = rows.find(
        (item) =>
          item.todo.id === (ref.kind === "artifact" ? ref.source_owner_id : ref.source_project_id),
      );
      if (!source) throw new Error(`Missing context source: ${ref.id}`);
      if (ref.kind === "artifact") {
        const document = source.documents.find((document) => document.id === ref.artifact_id);
        if (!document) throw new Error(`Missing source artifact: ${ref.artifact_id}`);
        if (document.role !== "topic")
          throw new Error(
            "Artifact references require a topic; use project-grounding for a Brief; archives are read on demand",
          );
      }
    }
}
export function insertOwner(db: DatabaseSync, todo: Todo, parent?: string) {
  if (parent) throw new Error("Parent placement is retired; use context_link associations");
  db.prepare("INSERT INTO owners(id,document) VALUES(?,?)").run(
    todo.id,
    JSON.stringify(validate(todo)),
  );
  const id = randomUUID();
  const version = `artifacts/${id}-${todo.revision}.md`;
  insertDocument(db, {
    owner_id: todo.id,
    id,
    ordinal: 0,
    role: "brief",
    kind: null,
    format: "markdown",
    title: "Project brief",
    description:
      "Concise current understanding, uncertainty and pointers to owning topic documents",
    lifecycle: "current",
    required: true,
    current_version: version,
    applies_to: [],
  });
  insertDocumentRevision(db, todo.id, id, version, Buffer.from("No preserved understanding yet\n"));
}
export function updateOwner(db: DatabaseSync, item: Located) {
  db.prepare("UPDATE owners SET document=? WHERE id=?").run(
    JSON.stringify(validate(item.todo)),
    item.todo.id,
  );
}
