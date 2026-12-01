/**
 * Tool-receipt formatting, artifact-upsert validation, and DB-backed link metadata
 * enrichment shared by Pi and MCP adapters to prevent response-shape drift.
 */
import { externalLinkId } from "../projects/external-links.ts";
import { withRead } from "./database.ts";
import { projectLinks, projectLinkSummary } from "../links/links.ts";
import type { Changes, Todo } from "../projects/state.ts";
import type { Located } from "../projects/storage.ts";
import type { TighteningInput } from "../projects/tightening.ts";

export function projectMetadata<T extends { todo: Todo }>(root: string, data: T) {
  return { ...data, links: withRead(root, (db) => projectLinks(db, data.todo.id)) };
}

export function discoveryMetadata<T extends { id: string }>(root: string, rows: T[]) {
  return withRead(root, (db) =>
    rows.map((row) => ({ ...row, links: projectLinkSummary(db, row.id) })),
  );
}

export function checkpointReceipt<
  T extends Located & {
    affected_dependents: unknown[];
    dependency: unknown;
    updated_parent?: unknown;
  },
>(id: string, beforeTodo: Todo, updated: T, changes: Changes) {
  const base = updated.todo.last_checkpoint?.base_revision;
  const createdQuestions = changes.questions?.filter((question) => !question.id).length ?? 0;
  const questionIds = createdQuestions
    ? updated.todo.open_questions.slice(-createdQuestions).map((question) => question.id)
    : [];
  const linkIds =
    base === undefined
      ? []
      : (changes.external_links?.add ?? []).map((_, ordinal) => externalLinkId(id, base, ordinal));
  const ids = {
    ...(questionIds.length ? { question_ids: questionIds } : {}),
    ...(linkIds.length ? { external_link_ids: linkIds } : {}),
  };
  const changedDependencies =
    updated.todo.status !== beforeTodo.status ||
    JSON.stringify(updated.todo.depends_on) !== JSON.stringify(beforeTodo.depends_on);
  return {
    full: { ...updated, ...ids },
    display: {
      saved: true,
      revision: updated.todo.revision,
      ...ids,
      ...(updated.todo.status !== beforeTodo.status ? { status: updated.todo.status } : {}),
      ...(changedDependencies &&
      (updated.todo.depends_on.length ||
        updated.affected_dependents.length ||
        changes.depends_on !== undefined)
        ? { dependency: updated.dependency, affected_dependents: updated.affected_dependents }
        : {}),
    },
  };
}
export function tightenReceipt<T extends Located & { dependency: unknown }>(
  id: string,
  _expectedRevision: number,
  updated: T,
  _input: TighteningInput,
) {
  return {
    id,
    revision: updated.todo.revision,
    context_policy: updated.todo.context_policy,
    dependency: updated.dependency,
    context_refreshed: false,
  };
}
export function validateArtifactUpsertParams(params: Record<string, any>): void {
  if (["start_line", "end_line", "offset", "limit"].some((key) => params[key] !== undefined))
    throw new Error("Read fields are not valid on document save");
  if (params.body !== undefined && params.body_edits !== undefined)
    throw new Error("body and body_edits cannot be combined");
  const required = params.artifact_id
    ? ["revision", "expected_version"]
    : ["revision", "title", "kind", "description", "lifecycle", "required", "body"];
  const missing = required.filter((field) => params[field] === undefined);
  if (missing.length)
    throw new Error("document save missing required fields: " + missing.join(", "));
  if (!params.artifact_id && params.body_edits !== undefined)
    throw new Error("body_edits requires an existing artifact_id");
}
export function artifactUpsertReceipt<T extends Located & { artifact_id: string }>(
  params: Record<string, any>,
  updated: T,
  beforeTodo?: Todo,
) {
  const document = updated.documents.find((row) => row.id === updated.artifact_id);
  if (!document) throw new Error("Updated artifact is missing from the committed catalog");
  return {
    saved: true,
    revision: updated.todo.revision,
    artifact_id: updated.artifact_id,
    version: document.current_version,
    ...(beforeTodo && beforeTodo.status !== updated.todo.status
      ? { status: updated.todo.status }
      : {}),
  };
}
