import { textPage } from "../shared/retrieval.ts";
import { requireId, type Todo } from "./state.ts";
import type { ProjectDocument } from "./documents.ts";
import { locate } from "./storage.ts";
export type RecordKind = "question";
export type RecordInput = {
  id: string;
  expected_revision: number;
  source_kind: RecordKind;
  record_id?: string;
  index?: number;
  view?: "active" | "full";
  offset?: number;
  limit?: number;
};
export type Provenance = {
  in_active_context: boolean;
  inactive_reasons: string[];
  hidden?: boolean;
  resolved?: boolean;
};
export function recordTexts(todo: Todo) {
  return todo.open_questions.map((question) => ({
    source_kind: "question" as const,
    record_id: question.id,
    text: [question.text, question.resolution ?? ""].join("\n"),
    resolved: !!question.resolution,
    in_active_context: !question.resolution,
    inactive_reasons: question.resolution ? ["resolved"] : [],
  }));
}
export function artifactProvenance(todo: Todo, document: ProjectDocument): Provenance {
  const hidden = todo.context_policy?.consult_on_demand_artifacts.includes(document.id) ?? false;
  const inactive_reasons = [
    ...(hidden ? ["hidden"] : []),
    ...(document.role === "archive"
      ? ["historical_archive"]
      : document.lifecycle !== "current"
        ? [document.lifecycle]
        : []),
  ];
  return { hidden, in_active_context: !inactive_reasons.length, inactive_reasons };
}
export function recordTarget(
  todo: Todo,
  record: { source_kind: RecordKind; record_id?: string },
  view: "active" | "full",
  offset: number,
  limit?: number,
) {
  return {
    tool: "context_project_record",
    id: todo.id,
    expected_revision: todo.revision,
    source_kind: record.source_kind,
    record_id: record.record_id,
    view,
    offset,
    ...(limit !== undefined ? { limit } : {}),
  };
}
export async function readRecordPage(root: string, input: RecordInput, signal?: AbortSignal) {
  signal?.throwIfAborted();
  requireId(input.id);
  if (input.source_kind !== "question")
    throw new Error(
      "Record reads are question-only; read the Brief, owning topic or historical source archive with context_project_artifact",
    );
  if (!Number.isSafeInteger(input.expected_revision) || input.expected_revision < 1)
    throw new Error("expected_revision is required and must be a positive integer");
  if (input.index !== undefined || input.record_id === undefined)
    throw new Error("question requires record_id and no index");
  requireId(input.record_id);
  const view = input.view ?? "active";
  if (!["active", "full"].includes(view)) throw new Error("Invalid view");
  const { todo } = await locate(root, input.id);
  signal?.throwIfAborted();
  if (todo.revision !== input.expected_revision)
    throw new Error("Owner revision changed; search again with the current expected_revision");
  const record = recordTexts(todo).find((row) => row.record_id === input.record_id);
  if (!record) throw new Error("Record not found");
  if (view === "active" && !record.in_active_context)
    throw new Error("Record is not in active context; use view full to read retained content");
  const { text, ...metadata } = record;
  const { text: body, ...page } = textPage(text, input.offset, input.limit);
  return {
    owner_id: todo.id,
    owner_revision: todo.revision,
    ...metadata,
    view,
    ...page,
    body,
    ...(page.next_offset !== null
      ? { read: recordTarget(todo, record, view, page.next_offset, input.limit) }
      : {}),
  };
}
