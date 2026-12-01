// Frozen schema3 / Project4 source codec for explicit offline migrations only.
// Never import the current owner codec or current schema here.
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { validateExternalLinks } from "./external-links.ts";
import { validateGraph } from "./dependencies.ts";
import type { ExternalLink } from "./external-links.ts";

export type { ExternalLink } from "./external-links.ts";

export const statuses = ["todo", "in_progress", "done", "canceled"] as const;
export type Status = (typeof statuses)[number];
export type Decision = {
  id: string;
  summary: string;
  rationale: string;
  approval: "draft" | "approved";
  evidence: string[];
  supersedes?: string;
};
export type Question = { id: string; text: string; resolution?: string };
export type Artifact = {
  id: string;
  title: string;
  kind: string;
  path: string;
  description: string;
  lifecycle: "current" | "reference" | "superseded";
  required: boolean;
  applies_to: string[];
};
export type ContextPolicy = {
  consult_on_demand_decisions: string[];
  consult_on_demand_artifacts: string[];
  reason: string;
};
export type Evidence = { id: string; text: string };
export type Project4 = {
  version: 4;
  id: string;
  type: "project";
  title: string;
  outcome: string;
  context_refs: ContextReference[];
  legacy?: { type: "simple" | "project"; parent_id?: string };
  status: Status;
  revision: number;
  created_at: string;
  updated_at: string;
  current_state: { evidence: Evidence[]; summary?: string }; // Legacy summary is read-only.
  decisions: Decision[];
  open_questions: Question[];
  depends_on: string[];
  next_actions?: string[]; // Legacy actions are read-only.
  references: string[];
  artifacts: Artifact[];
  context_policy?: ContextPolicy;
  external_links: ExternalLink[];
  last_checkpoint?: {
    key: string;
    digest: string;
    session_id: string;
    at: string;
    base_revision?: number;
  };
};
export type ContextReference = {
  id: string;
  reason: string;
  origin?: { type: string; [key: string]: unknown };
} & (
  | { kind: "project-grounding"; source_project_id: string }
  | {
      kind: "artifact";
      source_owner_id: string;
      artifact_id: string;
      follow: "current";
      requirement: "source";
    }
);
export function validateReference(ref: ContextReference) {
  const common = ["id", "kind", "reason", "origin"];
  requireId(ref.id);
  text(ref.reason);
  if (ref.kind === "project-grounding") {
    keys(ref, [...common, "source_project_id"]);
    requireId(ref.source_project_id);
  } else if (ref.kind === "artifact") {
    keys(ref, [...common, "source_owner_id", "artifact_id", "follow", "requirement"]);
    requireId(ref.source_owner_id);
    requireId(ref.artifact_id);
    if (ref.follow !== "current" || ref.requirement !== "source")
      throw new Error("Invalid artifact reference policy");
  } else throw new Error("Invalid context reference kind");
  if (
    ref.origin !== undefined &&
    (!ref.origin ||
      typeof ref.origin !== "object" ||
      Array.isArray(ref.origin) ||
      typeof ref.origin.type !== "string" ||
      !ref.origin.type.trim())
  )
    throw new Error("Invalid reference origin");
}
export function referenceIdentity(ref: ContextReference): string {
  return ref.kind === "project-grounding"
    ? `grounding/${ref.source_project_id}`
    : `artifact/${ref.source_owner_id}/${ref.artifact_id}`;
}
export const artifactPathPattern = /^artifacts\/[a-f0-9-]+-\d+\.md$/;
export const idPattern = /^[a-f0-9]{8}-[a-f0-9-]{27}$/;
export function requireId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !idPattern.test(id)) throw new Error("Invalid todo/record ID");
}
function text(value: unknown, max = 2000, empty = false): asserts value is string {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim()))
    throw new Error(`Expected ${empty ? "" : "nonempty "}text, at most ${max} characters`);
}
function strings(value: unknown, max = 30): asserts value is string[] {
  if (!Array.isArray(value) || value.length > max)
    throw new Error(`Expected at most ${max} strings`);
  value.forEach((item) => text(item));
}
function keys(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new Error("Invalid or unknown fields");
}
function validateEvidence(rows: unknown): asserts rows is Evidence[] {
  if (!Array.isArray(rows)) throw new Error("Expected evidence records");
  if (rows.length > 30)
    throw new Error(
      `Evidence holds at most 30 records; this change leaves ${rows.length}. Update an existing changed finding by ID instead of adding a correction (record count unchanged); if new understanding needs room, remove or consolidate entries by ID in the same change.`,
    );
  for (const row of rows) {
    keys(row, ["id", "text"]);
    requireId(row.id);
    text(row.text);
  }
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("Duplicate evidence IDs");
}
export function validateProject4(source: Project4): Project4 {
  if (source.version !== 4)
    throw new Error("Unsupported project model; historical inputs are retired");
  requireId(source.id);
  const todo = source;
  keys(todo, [
    "version",
    "id",
    "type",
    "title",
    "outcome",
    "status",
    "revision",
    "created_at",
    "updated_at",
    "current_state",
    "decisions",
    "open_questions",
    "depends_on",
    "next_actions",
    "references",
    "artifacts",
    "context_policy",
    "external_links",
    "last_checkpoint",
    "context_refs",
    "legacy",
  ]);
  if (todo.type !== "project" || !statuses.includes(todo.status))
    throw new Error("Invalid todo type/status");
  if (!Array.isArray(todo.context_refs) || todo.context_refs.length > 500)
    throw new Error("Expected at most 500 context references");
  todo.context_refs.forEach(validateReference);
  if (
    new Set(todo.context_refs.map((ref) => ref.id)).size !== todo.context_refs.length ||
    new Set(todo.context_refs.map(referenceIdentity)).size !== todo.context_refs.length
  )
    throw new Error("Duplicate context reference");
  if (
    todo.context_refs.some(
      (ref) => ref.kind === "project-grounding" && ref.source_project_id === todo.id,
    )
  )
    throw new Error("Self grounding is not allowed");
  if (todo.legacy) {
    keys(todo.legacy, ["type", "parent_id"]);
    if (!["simple", "project"].includes(todo.legacy.type)) throw new Error("Invalid legacy type");
    if (todo.legacy.parent_id !== undefined) requireId(todo.legacy.parent_id);
  }
  text(todo.title, 300);
  text(todo.outcome, 3000);
  if (!Number.isSafeInteger(todo.revision) || todo.revision < 1)
    throw new Error("Invalid revision");
  for (const value of [todo.created_at, todo.updated_at])
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
      throw new Error("Invalid timestamp");
  keys(todo.current_state, ["summary", "evidence"]);
  if (todo.current_state.summary !== undefined) text(todo.current_state.summary, 3000, true);
  validateEvidence(todo.current_state.evidence);
  if (todo.next_actions !== undefined) strings(todo.next_actions);
  strings(todo.references);
  strings(todo.depends_on, 100);
  todo.depends_on.forEach(requireId);
  if (new Set(todo.depends_on).size !== todo.depends_on.length)
    throw new Error("Duplicate dependencies");
  if (
    !Array.isArray(todo.decisions) ||
    todo.decisions.length > 80 ||
    !Array.isArray(todo.open_questions) ||
    todo.open_questions.length > 80 ||
    !Array.isArray(todo.artifacts) ||
    todo.artifacts.length > 200
  )
    throw new Error("Context list limit exceeded");
  const unique = (rows: { id: string }[]) => {
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
      throw new Error("Duplicate record IDs");
  };
  for (const d of todo.decisions) {
    keys(d, ["id", "summary", "rationale", "approval", "evidence", "supersedes"]);
    requireId(d.id);
    text(d.summary);
    text(d.rationale);
    strings(d.evidence);
    if (!["draft", "approved"].includes(d.approval)) throw new Error("Invalid approval");
    if (d.supersedes !== undefined) {
      requireId(d.supersedes);
      if (d.supersedes === d.id || !todo.decisions.some((row) => row.id === d.supersedes))
        throw new Error("Superseded decision must exist");
    }
  }
  for (const q of todo.open_questions) {
    keys(q, ["id", "text", "resolution"]);
    requireId(q.id);
    text(q.text);
    if (q.resolution !== undefined) text(q.resolution);
  }
  for (const a of todo.artifacts) {
    keys(a, ["id", "title", "kind", "path", "description", "lifecycle", "required", "applies_to"]);
    requireId(a.id);
    text(a.title, 300);
    text(a.kind, 60);
    text(a.description, 1000);
    if (
      !artifactPathPattern.test(a.path) ||
      !["current", "reference", "superseded"].includes(a.lifecycle) ||
      typeof a.required !== "boolean"
    )
      throw new Error("Invalid artifact metadata");
    strings(a.applies_to, 100);
    a.applies_to.forEach(requireId);
    if (a.lifecycle !== "current" && a.required)
      throw new Error("Only current artifacts can be required");
  }
  unique(todo.decisions);
  unique(todo.open_questions);
  unique(todo.artifacts);
  if (todo.context_policy) {
    const policy = todo.context_policy;
    keys(policy, ["consult_on_demand_decisions", "consult_on_demand_artifacts", "reason"]);
    text(policy.reason);
    for (const [ids, records, max] of [
      [policy.consult_on_demand_decisions, todo.decisions, 80],
      [policy.consult_on_demand_artifacts, todo.artifacts, 200],
    ] as const) {
      strings(ids, max);
      ids.forEach(requireId);
      if (
        new Set(ids).size !== ids.length ||
        ids.some((id) => !records.some((row) => row.id === id))
      )
        throw new Error("Context policy must contain unique existing record IDs");
    }
    if (todo.artifacts.some((a) => a.required && policy.consult_on_demand_artifacts.includes(a.id)))
      throw new Error("Required artifacts cannot be made consult-on-demand");
  }
  // Supersession is a chain, not a cycle or competing replacements.
  const replaced = todo.decisions.flatMap((d) => (d.supersedes ? [d.supersedes] : []));
  if (new Set(replaced).size !== replaced.length) throw new Error("Decision already superseded");
  for (const d of todo.decisions) {
    const seen = new Set<string>();
    let cursor: Decision | undefined = d;
    while (cursor) {
      if (seen.has(cursor.id)) throw new Error("Decision supersession cycle");
      seen.add(cursor.id);
      cursor = todo.decisions.find((row) => row.id === cursor?.supersedes);
    }
  }
  validateExternalLinks(todo.external_links);
  if (todo.last_checkpoint) {
    keys(todo.last_checkpoint, ["key", "digest", "session_id", "at", "base_revision"]);
    if (
      todo.last_checkpoint.base_revision !== undefined &&
      (!Number.isSafeInteger(todo.last_checkpoint.base_revision) ||
        todo.last_checkpoint.base_revision < 1)
    )
      throw new Error("Invalid checkpoint base revision");
    text(todo.last_checkpoint.key, 200);
    text(todo.last_checkpoint.digest, 64);
    text(todo.last_checkpoint.session_id, 200);
    if (!Number.isFinite(Date.parse(todo.last_checkpoint.at)))
      throw new Error("Invalid checkpoint timestamp");
  }
  return todo;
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
export const schema3 = `
CREATE TABLE "owners"(id TEXT PRIMARY KEY, document TEXT NOT NULL CHECK(json_valid(document)) CHECK(json_extract(document,'$.id')=id) CHECK(json_extract(document,'$.version')=4) CHECK(json_extract(document,'$.type')='project'));
CREATE TABLE artifact_revisions(owner_id TEXT NOT NULL REFERENCES owners(id), version TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(owner_id,version));
CREATE TABLE retained_legacy_files(owner_id TEXT NOT NULL REFERENCES owners(id), relative_path TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(owner_id,relative_path));
CREATE TABLE store_metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
${contextSchema}`;

export type LocatedProject4 = { todo: Project4; directory: string; parent_id?: string };

export function validateProject4Database(db: DatabaseSync) {
  if (db.prepare("PRAGMA user_version").get()?.user_version !== 3)
    throw new Error(
      "Expected exact schema3 / Project4; this frozen offline codec does not accept other schemas. Schema2 requires migrate-external-links first; for schema4 use migrate-project-memory inspect/verify. Do not reset or reapply.",
    );
  const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");
  const expected = schema3.split(";").map(normalize).filter(Boolean).sort();
  const actual = db
    .prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
    .all()
    .map((row) => normalize(String(row.sql)))
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error("Unsupported project database schema objects");
  if (
    db.prepare("SELECT value FROM store_metadata WHERE key='application'").get()?.value !==
    "pi-todo"
  )
    throw new Error("Not a supported project database");
  if (db.prepare("SELECT value FROM store_metadata WHERE key='context_model'").get()?.value !== "4")
    throw new Error("Unsupported Context project model metadata");
  if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal")
    throw new Error("Unsupported project database journal mode; expected WAL");
}
export function validateProject4References(rows: LocatedProject4[]) {
  for (const row of rows)
    for (const ref of row.todo.context_refs) {
      const source = rows.find(
        (item) =>
          item.todo.id === (ref.kind === "artifact" ? ref.source_owner_id : ref.source_project_id),
      );
      if (!source) throw new Error(`Missing context source: ${ref.id}`);
      if (ref.kind === "artifact" && !source.todo.artifacts.some((a) => a.id === ref.artifact_id))
        throw new Error(`Missing source artifact: ${ref.artifact_id}`);
    }
}
export function readProject4Rows(db: DatabaseSync, root: string): LocatedProject4[] {
  const rows = db
    .prepare("SELECT id,document FROM owners ORDER BY id")
    .all()
    .map((row) => {
      const todo = validateProject4(JSON.parse(String(row.document)));
      if (todo.id !== row.id) throw new Error("Invalid canonical owner");
      return { todo, directory: join(root, todo.id) };
    });
  validateGraph(rows);
  validateProject4References(rows);
  return rows;
}
export function project4ArtifactBytes(db: DatabaseSync, owner: string, version: string): Buffer {
  const row = db
    .prepare("SELECT body FROM artifact_revisions WHERE owner_id=? AND version=?")
    .get(owner, version);
  if (!row) throw new Error(`Missing current artifact body: ${owner}/${version}`);
  return Buffer.from(row.body as Uint8Array);
}
