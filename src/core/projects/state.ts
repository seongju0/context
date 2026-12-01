import { randomUUID } from "node:crypto";
import {
  applyExternalLinks,
  validateExternalLinks,
  rejectRetiredLinear,
  type ExternalLink,
  type ExternalLinkChanges,
} from "./external-links.ts";
export type { ExternalLink, ExternalLinkChanges } from "./external-links.ts";
export const statuses = ["todo", "in_progress", "done", "canceled"] as const;
export type Status = (typeof statuses)[number];
export type Question = { id: string; text: string; resolution?: string };
export type ContextPolicy = { consult_on_demand_artifacts: string[]; reason: string };
export type OutcomeApproval = {
  recorded_at_revision: number;
  source: "user_evidence" | "native_confirmation";
  evidence?: string;
  session_id?: string;
};
export type Todo = {
  version: 5;
  id: string;
  type: "project";
  title: string;
  outcome: string;
  status: Status;
  revision: number;
  created_at: string;
  updated_at: string;
  depends_on: string[];
  external_links: ExternalLink[];
  context_refs: ContextReference[];
  legacy?: { type: "simple" | "project"; parent_id?: string };
  open_questions: Question[];
  context_policy?: ContextPolicy;
  outcome_approval?: OutcomeApproval;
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

export type Changes = Partial<Pick<Todo, "title" | "outcome" | "status" | "depends_on">> & {
  questions?: Array<{ id?: string; text: string; resolution?: string }>;
  external_links?: ExternalLinkChanges;
  approval_evidence?: string;
};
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
export function rejectRetiredProject4Changes(input: unknown) {
  if (
    input &&
    typeof input === "object" &&
    [
      "current_state",
      "evidence",
      "decisions",
      "references",
      "consult_on_demand_decisions",
      "restore_decisions",
    ].some((key) => Object.hasOwn(input, key))
  )
    throw new Error(
      "Project4 findings, decisions and references are retired; read and update the Brief or owning topic with context_project_artifact. Read the source archive for historical provenance; use questions for unresolved approval needs.",
    );
}
export function validate(source: Todo): Todo {
  if (source.version !== 5)
    throw new Error("Unsupported project model; use explicit migrate-project-memory inspect/apply");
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
    "depends_on",
    "external_links",
    "context_refs",
    "legacy",
    "open_questions",
    "context_policy",
    "outcome_approval",
    "last_checkpoint",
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

  strings(todo.depends_on, 100);
  todo.depends_on.forEach(requireId);
  if (new Set(todo.depends_on).size !== todo.depends_on.length)
    throw new Error("Duplicate dependencies");
  if (!Array.isArray(todo.open_questions) || todo.open_questions.length > 80)
    throw new Error("Context list limit exceeded");
  for (const q of todo.open_questions) {
    keys(q, ["id", "text", "resolution"]);
    requireId(q.id);
    text(q.text);
    if (q.resolution !== undefined) text(q.resolution);
  }
  if (new Set(todo.open_questions.map((q) => q.id)).size !== todo.open_questions.length)
    throw new Error("Duplicate record IDs");
  if (todo.context_policy) {
    keys(todo.context_policy, ["consult_on_demand_artifacts", "reason"]);
    text(todo.context_policy.reason);
    strings(todo.context_policy.consult_on_demand_artifacts, 200);
    todo.context_policy.consult_on_demand_artifacts.forEach(requireId);
    if (
      new Set(todo.context_policy.consult_on_demand_artifacts).size !==
      todo.context_policy.consult_on_demand_artifacts.length
    )
      throw new Error("Duplicate context policy IDs");
  }
  if (todo.outcome_approval) {
    const approval = todo.outcome_approval;
    keys(approval, ["recorded_at_revision", "source", "evidence", "session_id"]);
    if (
      !Number.isSafeInteger(approval.recorded_at_revision) ||
      approval.recorded_at_revision < 1 ||
      approval.recorded_at_revision > todo.revision
    )
      throw new Error("Invalid outcome approval revision");
    if (approval.source === "user_evidence") {
      text(approval.evidence, 1000);
      if (approval.session_id !== undefined) throw new Error("Invalid outcome approval source");
    } else if (approval.source === "native_confirmation") {
      text(approval.session_id, 200);
      if (approval.evidence !== undefined) throw new Error("Invalid outcome approval source");
    } else throw new Error("Invalid outcome approval source");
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

export function createTodo(type: "simple" | "project", title: string, outcome: string): Todo {
  if (!["simple", "project"].includes(type)) throw new Error("Invalid project type");
  const now = new Date().toISOString();
  return validate({
    version: 5,
    id: randomUUID(),
    type: "project",
    title,
    outcome,
    status: "todo",
    revision: 1,
    created_at: now,
    updated_at: now,
    depends_on: [],
    external_links: [],
    context_refs: [],
    open_questions: [],
  });
}
export function needsApproval(todo: Todo, changes: Changes): boolean {
  return (
    changes.outcome !== undefined &&
    changes.outcome !== todo.outcome &&
    !changes.approval_evidence?.trim()
  );
}
export type OutcomeConsent =
  | { source: "user_evidence"; evidence: string }
  | { source: "native_confirmation"; session_id: string };
/** Preview is pure and may omit consent. Only checkpoint authorizes persisted outcome changes. */
export function applyChanges(todo: Todo, changes: Changes, consent?: OutcomeConsent): Todo {
  rejectRetiredLinear(changes);
  rejectRetiredProject4Changes(changes);
  keys(changes, [
    "title",
    "outcome",
    "status",
    "depends_on",
    "questions",
    "external_links",
    "approval_evidence",
  ]);
  if (changes.approval_evidence !== undefined) text(changes.approval_evidence, 1000);
  if (changes.status !== undefined && !statuses.includes(changes.status))
    throw new Error("Invalid status; waiting is derived from depends_on");
  if (
    changes.questions !== undefined &&
    (!Array.isArray(changes.questions) || changes.questions.length > 80)
  )
    throw new Error("Expected at most 80 questions");
  const next = structuredClone(todo);
  for (const key of ["title", "outcome", "status", "depends_on"] as const)
    if (changes[key] !== undefined) (next as any)[key] = structuredClone(changes[key]);
  if (changes.external_links !== undefined)
    next.external_links = applyExternalLinks(
      todo.external_links,
      changes.external_links,
      todo.id,
      todo.revision,
    );
  for (const patch of changes.questions ?? []) {
    keys(patch, ["id", "text", "resolution"]);
    const id = patch.id ?? randomUUID();
    const index = next.open_questions.findIndex((q) => q.id === id);
    if (patch.id && index < 0) throw new Error("Question ID does not exist; omit id to create");
    const question = { ...next.open_questions[index], ...patch, id };
    if (index < 0) next.open_questions.push(question);
    else next.open_questions[index] = question;
  }
  const changedOutcome = next.outcome !== todo.outcome;
  if (changedOutcome) delete next.outcome_approval;
  validate(next);
  // Preview keeps the base revision. Checkpoint validates this stamp after advancing the owner.
  if (changedOutcome && consent)
    next.outcome_approval = { ...consent, recorded_at_revision: todo.revision + 1 };
  return next;
}
