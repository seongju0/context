/** SQL document identity and immutable revisions, bound to the caller's connection/transaction.
 * No store opening, host authorization, workflow policy or independent transaction lives here.
 */
import type { DatabaseSync } from "node:sqlite";
import { artifactPathPattern, requireId } from "./state.ts";

export type ProjectDocument = {
  owner_id: string;
  id: string;
  ordinal: number;
  role: "brief" | "topic" | "archive";
  kind: string | null;
  format: "markdown" | "json";
  title: string;
  description: string;
  lifecycle: "current" | "reference" | "superseded";
  required: boolean;
  current_version: string;
  applies_to: string[];
  chars: number;
};
export type DocumentMetadata = Omit<ProjectDocument, "chars">;

/** Document DDL for schema4, to be composed by the database owner. The FK includes document identity. */
export const documentSchema = `CREATE TABLE project_documents(owner_id TEXT NOT NULL REFERENCES owners(id), id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal>=0), role TEXT NOT NULL CHECK(role IN ('brief','topic','archive')), kind TEXT, format TEXT NOT NULL CHECK(format IN ('markdown','json')), title TEXT NOT NULL, description TEXT NOT NULL, lifecycle TEXT NOT NULL CHECK(lifecycle IN ('current','reference','superseded')), required INTEGER NOT NULL CHECK(required IN (0,1)), current_version TEXT NOT NULL, applies_to_json TEXT NOT NULL CHECK(json_valid(applies_to_json)), PRIMARY KEY(owner_id,id), UNIQUE(owner_id,ordinal), FOREIGN KEY(owner_id,id,current_version) REFERENCES project_document_revisions(owner_id,document_id,version) DEFERRABLE INITIALLY DEFERRED);
CREATE UNIQUE INDEX project_documents_brief ON project_documents(owner_id) WHERE role='brief';
CREATE TABLE project_document_revisions(owner_id TEXT NOT NULL, document_id TEXT NOT NULL, version TEXT NOT NULL, body BLOB NOT NULL, chars INTEGER NOT NULL CHECK(chars>=0), PRIMARY KEY(owner_id,document_id,version), FOREIGN KEY(owner_id,document_id) REFERENCES project_documents(owner_id,id) DEFERRABLE INITIALLY DEFERRED);
`;

function text(value: unknown, max: number): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`Expected nonempty document text, at most ${max} characters`);
}
export function validateDocument(document: DocumentMetadata): DocumentMetadata {
  requireId(document.owner_id);
  requireId(document.id);
  if (!Number.isSafeInteger(document.ordinal) || document.ordinal < 0)
    throw new Error("Invalid document ordinal");
  text(document.title, 300);
  text(document.description, 1000);
  if (
    !["brief", "topic", "archive"].includes(document.role) ||
    !["markdown", "json"].includes(document.format) ||
    !["current", "reference", "superseded"].includes(document.lifecycle) ||
    typeof document.required !== "boolean" ||
    !artifactPathPattern.test(document.current_version)
  )
    throw new Error("Invalid document metadata");
  if (!Array.isArray(document.applies_to) || document.applies_to.length > 100)
    throw new Error("Expected at most 100 imported document audience IDs");
  document.applies_to.forEach(requireId);
  if (document.lifecycle !== "current" && document.required)
    throw new Error("Only current documents can be required");
  if (document.role === "topic") {
    text(document.kind, 60);
    if (document.format !== "markdown" || document.ordinal === 0)
      throw new Error("Topics must be Markdown with a positive ordinal");
  } else {
    if (document.kind !== null || document.applies_to.length)
      throw new Error("Intrinsic documents cannot have a kind or imported audiences");
    if (document.role === "brief") {
      if (
        document.ordinal !== 0 ||
        document.format !== "markdown" ||
        document.lifecycle !== "current" ||
        !document.required
      )
        throw new Error("The Brief must be ordinal 0, current, required Markdown");
    } else if (
      document.ordinal === 0 ||
      document.format !== "json" ||
      document.lifecycle !== "reference" ||
      document.required
    )
      throw new Error("The archive must be a non-required historical JSON source");
  }
  return document;
}
export function readDocuments(db: DatabaseSync, owner: string): ProjectDocument[] {
  return db
    .prepare(
      `SELECT d.*,r.chars FROM project_documents d LEFT JOIN project_document_revisions r
       ON r.owner_id=d.owner_id AND r.document_id=d.id AND r.version=d.current_version
       WHERE d.owner_id=? ORDER BY d.ordinal`,
    )
    .all(owner)
    .map((row) => {
      if (typeof row.chars !== "number" || !Number.isSafeInteger(row.chars) || row.chars < 0)
        throw new Error("Missing current document revision or invalid character count");
      const metadata = validateDocument({
        owner_id: String(row.owner_id),
        id: String(row.id),
        ordinal: Number(row.ordinal),
        role: row.role as ProjectDocument["role"],
        kind: row.kind === null ? null : String(row.kind),
        format: row.format as ProjectDocument["format"],
        title: String(row.title),
        description: String(row.description),
        lifecycle: row.lifecycle as ProjectDocument["lifecycle"],
        required: row.required === 1,
        current_version: String(row.current_version),
        applies_to: JSON.parse(String(row.applies_to_json)),
      });
      return { ...metadata, chars: row.chars };
    });
}
export function validateDocumentCatalog(owner: string, documents: ProjectDocument[]) {
  if (documents.some((document) => document.owner_id !== owner))
    throw new Error("Document catalog owner mismatch");
  documents.forEach(validateDocument);
  if (documents.filter((document) => document.role === "brief").length !== 1)
    throw new Error("A project must have exactly one Brief");
  if (documents.filter((document) => document.role === "archive").length > 1)
    throw new Error("A project has at most one pre-cutover source archive");
  if (documents.filter((document) => document.role === "topic").length > 200)
    throw new Error("A project holds at most 200 authored topics");
  if (
    new Set(documents.map((document) => document.id)).size !== documents.length ||
    new Set(documents.map((document) => document.ordinal)).size !== documents.length
  )
    throw new Error("Duplicate document identity or ordinal");
}
export function nextDocumentOrdinal(db: DatabaseSync, owner: string): number {
  return Number(
    db
      .prepare(
        "SELECT COALESCE(MAX(ordinal),-1)+1 AS ordinal FROM project_documents WHERE owner_id=?",
      )
      .get(owner)!.ordinal,
  );
}
export function insertDocument(db: DatabaseSync, document: DocumentMetadata) {
  validateDocument(document);
  db.prepare(
    `INSERT INTO project_documents(owner_id,id,ordinal,role,kind,format,title,description,lifecycle,required,current_version,applies_to_json)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    document.owner_id,
    document.id,
    document.ordinal,
    document.role,
    document.kind,
    document.format,
    document.title,
    document.description,
    document.lifecycle,
    document.required ? 1 : 0,
    document.current_version,
    JSON.stringify(document.applies_to),
  );
}
export function updateDocument(db: DatabaseSync, document: DocumentMetadata) {
  validateDocument(document);
  const result = db
    .prepare(
      `UPDATE project_documents SET title=?,kind=?,description=?,lifecycle=?,required=?,current_version=?
     WHERE owner_id=? AND id=? AND ordinal=? AND role=? AND format=? AND applies_to_json=?`,
    )
    .run(
      document.title,
      document.kind,
      document.description,
      document.lifecycle,
      document.required ? 1 : 0,
      document.current_version,
      document.owner_id,
      document.id,
      document.ordinal,
      document.role,
      document.format,
      JSON.stringify(document.applies_to),
    );
  if (result.changes !== 1) throw new Error("Document identity or imported provenance changed");
}
/** INSERT only: aliases may use identical opaque tokens on different document identities. */
export function insertDocumentRevision(
  db: DatabaseSync,
  owner: string,
  document: string,
  version: string,
  bytes: Uint8Array,
) {
  requireId(owner);
  requireId(document);
  // Historical committed revisions may use opaque tokens outside the generated-token grammar.
  // New authoring allocates its token at the save operation; current pointers validate separately.
  if (typeof version !== "string" || !version.trim()) throw new Error("Invalid document version");
  db.prepare(
    "INSERT INTO project_document_revisions(owner_id,document_id,version,body,chars) VALUES(?,?,?,?,?)",
  ).run(owner, document, version, bytes, Buffer.from(bytes).toString("utf8").length);
}
export function documentBytes(
  db: DatabaseSync,
  owner: string,
  document: string,
  version: string,
): Buffer {
  const row = db
    .prepare(
      "SELECT body FROM project_document_revisions WHERE owner_id=? AND document_id=? AND version=?",
    )
    .get(owner, document, version);
  if (!row) throw new Error(`Missing document revision: ${owner}/${document}/${version}`);
  return Buffer.from(row.body as Uint8Array);
}
export function documentDescriptor(document: ProjectDocument) {
  return {
    source_owner_id: document.owner_id,
    artifact_id: document.id,
    role: document.role,
    kind: document.kind,
    format: document.format,
    title: document.title,
    description: document.description,
    lifecycle: document.lifecycle,
    required: document.required,
    version: document.current_version,
    chars: document.chars,
    applies_to: document.applies_to,
    read_only: document.role === "archive",
    read: {
      tool: "context_project_artifact",
      action: "read",
      id: document.owner_id,
      artifact_id: document.id,
      expected_version: document.current_version,
    },
  };
}
