/**
 * Project store root resolution (`CONTEXT_STORE_PATH` -> `~/.local/share/context`)
 * and transactional project CRUD (`create`, `list`, `locate`, `mutate`, `checkpoint`).
 */
import { createHash } from "node:crypto";
import { externalUrl, rejectRetiredLinear } from "./external-links.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  readDocuments,
  insertDocument,
  updateDocument,
  insertDocumentRevision,
  documentBytes,
  nextDocumentOrdinal,
  type ProjectDocument,
  type DocumentMetadata,
} from "./documents.ts";
import {
  applyChanges,
  createTodo,
  rejectRetiredProject4Changes,
  needsApproval,
  type OutcomeConsent,
  validate,
  type Changes,
  type Todo,
} from "./state.ts";
import { effects, validateGraph, validateTransition } from "./dependencies.ts";
import {
  canonicalRoot,
  decodeOwner,
  insertOwner,
  locator,
  readRows,
  synchronous,
  updateOwner,
  validateReferences,
  withRead,
  withWrite,
} from "../shared/database.ts";

/** directory is a deprecated legacy locator, not a physical document directory. */
export type Located = {
  directory: string;
  todo: Todo;
  documents: ProjectDocument[];
  parent_id?: string;
};
export function configuredRoot(): string {
  const configured = process.env.CONTEXT_STORE_PATH?.trim();
  return resolve(configured || join(homedir(), ".local", "share", "context"));
}
export async function rootPath(root: string): Promise<string> {
  return canonicalRoot(root);
}
export async function readKnown(root: string, item: Located): Promise<Located> {
  return withRead(root, (db, root) => {
    const row = db.prepare("SELECT id,document FROM owners WHERE id=?").get(item.todo.id);
    if (!row) throw new Error(`Project not found: ${item.todo.id}`);
    return decodeOwner(db, root, row);
  });
}
export async function list(root: string): Promise<Located[]> {
  return withRead(root, readRows);
}
function select(rows: Located[], selector: string): Located {
  let url: string | undefined;
  try {
    url = externalUrl(selector);
  } catch {
    /* Not a URL selector. */
  }
  const exact = rows.filter(
    (row) =>
      row.todo.id === selector ||
      row.todo.title === selector ||
      row.todo.external_links.some((link) => externalUrl(link.url) === url),
  );
  const candidates = exact.length ? exact : rows.filter((row) => row.todo.id.startsWith(selector));
  if (candidates.length !== 1)
    throw new Error(
      candidates.length
        ? "Ambiguous project selector; use the full ID"
        : `Project not found: ${selector}`,
    );
  return candidates[0];
}
export async function locate(root: string, selector: string): Promise<Located> {
  return withRead(root, (db, root) => select(readRows(db, root), selector));
}
export async function create(
  root: string,
  type: "simple" | "project",
  title: string,
  outcome: string,
  parent?: string,
  signal?: AbortSignal,
  depends_on: string[] = [],
) {
  return withWrite(
    root,
    (db, root) => {
      if (parent)
        throw new Error(
          "Parent placement is retired; use context_link contributes-to or related associations",
        );
      const project = createTodo(type, title, outcome);
      const rows = readRows(db, root);
      const parent_id = undefined;
      project.depends_on = depends_on;
      validate(project);
      insertOwner(db, project, parent_id);
      const item = {
        todo: project,
        documents: readDocuments(db, project.id),
        parent_id,
        directory: locator(root, project.id, parent_id),
      };
      rows.push(item);
      validateGraph(rows);
      return effects(rows, item);
    },
    signal,
  );
}
export type MoveInput = { id: string; parent: string; revision: number };
export async function prepareMove(_root: string, _input: MoveInput): Promise<never> {
  throw new Error(
    "Project nesting/move is retired; use context_link to associate independent projects",
  );
}
export async function move(
  _root: string,
  _input: MoveInput,
  _signal?: AbortSignal,
): Promise<never> {
  throw new Error(
    "Project nesting/move is retired; use context_link to associate independent projects",
  );
}
function saveUpdate(db: DatabaseSync, rows: Located[], item: Located, _activity: boolean) {
  updateOwner(db, item);
  return { ...effects(rows, item), updated_parent: undefined };
}
export type MutationContext = {
  rows: Located[];
  readArtifact: (documentId: string, version: string) => Buffer;
  writeArtifact: (documentId: string, version: string, bytes: Uint8Array) => void;
  insertDocument: (document: DocumentMetadata) => void;
  updateDocument: (document: DocumentMetadata) => void;
  nextOrdinal: () => number;
};
/**
 * Transform synchronously inside one write transaction: artifact bytes and the owner
 * update commit together, or roll back together if transformation or validation fails.
 */
export async function mutate(
  root: string,
  id: string,
  revision: number,
  transform: (todo: Todo, item: Located, context: MutationContext) => Todo,
  signal?: AbortSignal,
  activity = false,
) {
  return withWrite(
    root,
    (db, root) => {
      const rows = readRows(db, root);
      const item = select(rows, id);
      if (item.todo.revision !== revision)
        throw new Error(
          `Stale revision: expected ${revision}, current ${item.todo.revision}. Read again before retrying.`,
        );
      const proposed = synchronous(
        transform(structuredClone(item.todo), item, {
          rows,
          readArtifact: (documentId, version) =>
            documentBytes(db, item.todo.id, documentId, version),
          writeArtifact: (documentId, version, bytes) =>
            insertDocumentRevision(db, item.todo.id, documentId, version, bytes),
          insertDocument: (document) => {
            if (document.owner_id !== item.todo.id) throw new Error("Document owner mismatch");
            insertDocument(db, document);
          },
          updateDocument: (document) => {
            if (document.owner_id !== item.todo.id) throw new Error("Document owner mismatch");
            updateDocument(db, document);
          },
          nextOrdinal: () => nextDocumentOrdinal(db, item.todo.id),
        }),
      );
      if ("blockers" in proposed || (proposed.status as string) === "blocked")
        throw new Error("Use depends_on instead of legacy blockers/blocked status");
      const next = validate(proposed);
      if (
        next.outcome !== item.todo.outcome ||
        JSON.stringify(next.outcome_approval) !== JSON.stringify(item.todo.outcome_approval)
      )
        throw new Error("Outcome and approval changes must use checkpoint so consent is checked");
      if (activity && next.status === "todo") next.status = "in_progress";
      if (next.id !== item.todo.id || next.type !== item.todo.type)
        throw new Error("Cannot change identity/type");
      const updated = { ...item, todo: next, documents: readDocuments(db, item.todo.id) };
      const nextRows = rows.map((row) => (row.todo.id === item.todo.id ? updated : row));
      validateReferences(nextRows);
      validateTransition(item, updated, nextRows);
      next.revision++;
      next.updated_at = new Date().toISOString();
      return saveUpdate(db, nextRows, updated, activity);
    },
    signal,
  );
}
export function digest(changes: Changes): string {
  return createHash("sha256").update(JSON.stringify(changes)).digest("hex");
}
export async function checkpoint(
  root: string,
  id: string,
  revision: number,
  changes: Changes,
  key: string,
  session_id: string,
  signal?: AbortSignal,
  nativeConfirmation?: { session_id: string },
) {
  rejectRetiredLinear(changes);
  rejectRetiredProject4Changes(changes);
  return withWrite(
    root,
    (db, root) => {
      const rows = readRows(db, root);
      const item = select(rows, id);
      const hash = digest(changes);
      if (item.todo.last_checkpoint?.key === key) {
        if (
          item.todo.last_checkpoint.digest !== hash ||
          item.todo.last_checkpoint.session_id !== session_id
        )
          throw new Error("Checkpoint key reused with different content/owner");
        return effects(rows, item);
      }
      if (item.todo.revision !== revision)
        throw new Error("Stale revision; read the project before checkpointing");
      let consent: OutcomeConsent | undefined;
      if (nativeConfirmation !== undefined) {
        if (
          typeof nativeConfirmation.session_id !== "string" ||
          !nativeConfirmation.session_id.trim() ||
          nativeConfirmation.session_id !== session_id
        )
          throw new Error("Native confirmation must match the checkpoint session_id");
        consent = { source: "native_confirmation", session_id };
      }
      if (needsApproval(item.todo, changes) && !consent)
        throw new Error(
          "Outcome change requires explicit approval_evidence or native confirmation",
        );
      if (changes.approval_evidence)
        consent = { source: "user_evidence", evidence: changes.approval_evidence };
      const next = applyChanges(item.todo, changes, consent);
      const now = new Date().toISOString();
      const activity =
        Object.keys(changes).some((key) => !["status", "approval_evidence"].includes(key)) ||
        changes.status === "in_progress" ||
        changes.status === "done";
      if (activity && changes.status === undefined && next.status === "todo")
        next.status = "in_progress";
      const updated = { ...item, todo: next };
      const nextRows = rows.map((row) => (row.todo.id === item.todo.id ? updated : row));
      validateReferences(nextRows);
      validateTransition(item, updated, nextRows, changes.status !== undefined);
      next.revision++;
      next.updated_at = now;
      next.last_checkpoint = {
        key,
        digest: hash,
        session_id,
        at: now,
        base_revision: item.todo.revision,
      };
      validate(next);
      return saveUpdate(db, nextRows, updated, activity);
    },
    signal,
  );
}
