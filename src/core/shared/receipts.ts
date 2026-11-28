/**
 * Tool-receipt formatting, artifact-upsert validation, and DB-backed link metadata
 * enrichment shared by Pi and MCP adapters to prevent response-shape drift.
 */
import { externalLinkId } from "../projects/external-links.ts";
import { withRead } from "./database.ts";
import { projectLinks, projectLinkSummary } from "../links/links.ts";
import { evidenceId, type Changes, type Todo } from "../projects/state.ts";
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
  const createdDecisions = changes.decisions?.filter((row) => !row.id).length ?? 0;
  const createdQuestions = changes.questions?.filter((row) => !row.id).length ?? 0;
  const decisionIds = createdDecisions
    ? updated.todo.decisions.slice(-createdDecisions).map((row) => row.id)
    : [];
  const questionIds = createdQuestions
    ? updated.todo.open_questions.slice(-createdQuestions).map((row) => row.id)
    : [];
  const changedDependencies =
    updated.todo.status !== beforeTodo.status ||
    JSON.stringify(updated.todo.depends_on) !== JSON.stringify(beforeTodo.depends_on);
  const baseRevision = updated.todo.last_checkpoint?.base_revision;
  const evidenceIds =
    baseRevision === undefined
      ? []
      : (changes.evidence?.add ?? []).map((_, ordinal) => evidenceId(id, baseRevision, ordinal));
  const externalLinkIds =
    baseRevision === undefined
      ? []
      : (changes.external_links?.add ?? []).map((_, ordinal) =>
          externalLinkId(id, baseRevision, ordinal),
        );
  const evidenceReceipt = {
    ...(evidenceIds.length ? { evidence_ids: evidenceIds } : {}),
    ...(externalLinkIds.length ? { external_link_ids: externalLinkIds } : {}),
  };
  const full = { ...updated, ...evidenceReceipt };
  const display = {
    saved: true,
    revision: updated.todo.revision,
    ...evidenceReceipt,
    ...(decisionIds.length ? { decision_ids: decisionIds } : {}),
    ...(questionIds.length ? { question_ids: questionIds } : {}),
    ...(updated.todo.status !== beforeTodo.status ? { status: updated.todo.status } : {}),
    ...(updated.updated_parent ? { updated_parent: updated.updated_parent } : {}),
    ...(changedDependencies &&
    (updated.todo.depends_on.length ||
      updated.affected_dependents.length ||
      changes.depends_on !== undefined)
      ? { dependency: updated.dependency, affected_dependents: updated.affected_dependents }
      : {}),
  };
  return { full, display };
}

export function tightenReceipt<T extends Located & { dependency: unknown }>(
  id: string,
  expectedRevision: number,
  updated: T,
  input: TighteningInput,
) {
  const evidenceIds = (input.evidence?.add ?? []).map((_, ordinal) =>
    evidenceId(id, expectedRevision, ordinal),
  );
  return {
    id,
    revision: updated.todo.revision,
    ...(evidenceIds.length ? { evidence_ids: evidenceIds } : {}),
    context_policy: updated.todo.context_policy,
    dependency: updated.dependency,
    context_refreshed: false,
  };
}

export function validateArtifactUpsertParams(params: Record<string, any>): void {
  if (params.start_line !== undefined || params.end_line !== undefined) {
    throw new Error("Line read fields are not valid on upsert");
  }
  if (
    params.revision === undefined ||
    !params.title ||
    !params.kind ||
    !params.description ||
    !params.lifecycle ||
    params.required === undefined ||
    !params.applies_to
  ) {
    const missing = Object.entries({
      revision: params.revision === undefined,
      title: !params.title,
      kind: !params.kind,
      description: !params.description,
      lifecycle: !params.lifecycle,
      required: params.required === undefined,
      applies_to: !params.applies_to,
    })
      .filter(([, absent]) => absent)
      .map(([field]) => field);
    throw new Error(`upsert requires complete catalog metadata; missing: ${missing.join(", ")}`);
  }
}

export function artifactUpsertReceipt<T extends Located & { updated_parent?: unknown }>(
  params: Record<string, any>,
  updated: T,
  beforeTodo?: Todo,
) {
  const artifact = params.artifact_id
    ? updated.todo.artifacts.find((row) => row.id === params.artifact_id)!
    : updated.todo.artifacts.at(-1)!;
  return {
    saved: true,
    revision: updated.todo.revision,
    ...(!params.artifact_id ? { artifact_id: artifact.id } : {}),
    ...(params.body !== undefined || params.body_edits !== undefined
      ? { path: artifact.path }
      : {}),
    ...(beforeTodo &&
    updated.todo.status === "in_progress" &&
    (beforeTodo.revision !== params.revision || beforeTodo.status === "todo")
      ? { status: updated.todo.status }
      : {}),
    ...(updated.updated_parent ? { updated_parent: updated.updated_parent } : {}),
  };
}
