import type { Located } from "./storage.ts";
import { readRows, withRead } from "../shared/database.ts";
import { documentBytes, documentDescriptor } from "./documents.ts";
import { artifactProvenance } from "./records.ts";
import { projectLinks } from "../links/links.ts";
import { dependencyView, prerequisites, effects } from "./dependencies.ts";
import type { Todo } from "./state.ts";
export const selectionEntry = "context-selection-v1";
export function restoreSelection(entries: readonly any[]): string | undefined {
  let id: string | undefined;
  for (const entry of entries)
    if (entry.type === "custom" && entry.customType === selectionEntry)
      id = entry.data?.id ?? undefined;
  return id;
}
export const summary = (item: Located) => ({
  id: item.todo.id,
  title: item.todo.title,
  type: item.todo.type,
  status: item.todo.status,
  revision: item.todo.revision,
  parent_id: null,
  external_links: item.todo.external_links,
  depends_on: item.todo.depends_on,
});
export function compact(todo: Todo) {
  const { last_checkpoint: _retry, context_policy: _visibility, ...current } = todo;
  return { ...current, open_questions: todo.open_questions.filter((q) => !q.resolution) };
}
/** One SQL-derived projection shared by project get and unified project reads. No document bodies. */
export function projectReadView(
  rows: Located[],
  item: Located,
  view: "active" | "full" = "active",
) {
  return {
    ...effects(rows, item),
    todo: view === "full" ? item.todo : compact(item.todo),
    documents: item.documents
      .filter(
        (document) =>
          view === "full" ||
          document.role !== "topic" ||
          artifactProvenance(item.todo, document).in_active_context,
      )
      .map(documentDescriptor),
  };
}
function assembleOrientation(root: string, id: string) {
  return withRead(root, (db, root) => {
    const rows = readRows(db, root);
    const item = rows.find((row) => row.todo.id === id);
    if (!item) throw new Error("Project not found");
    const inlineBrief = (source: Located) => {
      const document = source.documents.find((doc) => doc.role === "brief")!;
      return {
        ...documentDescriptor(document),
        body: documentBytes(db, source.todo.id, document.id, document.current_version).toString(
          "utf8",
        ),
      };
    };
    const dependencyItems = prerequisites(rows, item);
    const watch = new Map([[item.todo.id, item.todo.revision]]);
    const grounding: Array<{
      reference_id: string;
      reason: string;
      origin?: { type: string; [key: string]: unknown };
      source_owner_id: string;
      source_revision: number;
      context: ReturnType<typeof compact>;
      brief: ReturnType<typeof inlineBrief>;
    }> = [];
    const document_index: Array<
      ReturnType<typeof documentDescriptor> & {
        reference_id?: string;
        reason?: string;
        origin?: { type: string; [key: string]: unknown };
      }
    > = [];
    for (const ref of item.todo.context_refs) {
      const source = rows.find(
        (row) =>
          row.todo.id === (ref.kind === "artifact" ? ref.source_owner_id : ref.source_project_id),
      )!;
      watch.set(source.todo.id, source.todo.revision);
      if (ref.kind === "project-grounding")
        grounding.push({
          reference_id: ref.id,
          reason: ref.reason,
          ...(ref.origin ? { origin: ref.origin } : {}),
          source_owner_id: source.todo.id,
          source_revision: source.todo.revision,
          context: compact(source.todo),
          brief: inlineBrief(source),
        });
      else {
        const document = source.documents.find((doc) => doc.id === ref.artifact_id)!;
        if (
          document.role !== "topic" ||
          !artifactProvenance(source.todo, document).in_active_context
        )
          continue;
        document_index.push({
          ...documentDescriptor(document),
          reference_id: ref.id,
          reason: ref.reason,
          ...(ref.origin ? { origin: ref.origin } : {}),
        });
      }
    }
    for (const document of item.documents)
      if (document.role === "archive") document_index.push(documentDescriptor(document));
    dependencyItems.forEach((row) => watch.set(row.todo.id, row.todo.revision));
    return {
      context_model: 3 as const,
      selected: item.todo.id,
      project: {
        directory: item.directory,
        context: compact(item.todo),
        dependency: dependencyView(rows, item),
      },
      brief: inlineBrief(item),
      document_index,
      grounding,
      prerequisites: dependencyItems.map((row) => ({
        ...summary(row),
        dependency: dependencyView(rows, row),
      })),
      links: projectLinks(db, item.todo.id),
      watch: [...watch].map(([id, revision]) => ({ id, revision })),
    };
  });
}
/** Only selected and direct-grounding Brief bodies are loaded, never topic/archive bodies. */
export async function orientationBundle(root: string, id: string) {
  return assembleOrientation(root, id);
}
export async function resumeBundle(root: string, id: string) {
  return assembleOrientation(root, id);
}
export type OrientationBundle = Awaited<ReturnType<typeof resumeBundle>>;
export { guidance, guidanceFor, type GuidanceHost } from "../shared/guidance.ts";
