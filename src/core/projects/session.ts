import type { Located } from "./storage.ts";
import { artifactBytes, readRows, withRead } from "../shared/database.ts";
import { projectLinks } from "../links/links.ts";
import { dependencyView, prerequisites } from "./dependencies.ts";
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
  const superseded = new Set(todo.decisions.flatMap((d) => (d.supersedes ? [d.supersedes] : [])));
  const policy = todo.context_policy;
  const { next_actions: _legacyActions, current_state, ...current } = todo;
  return {
    ...current,
    current_state: { evidence: current_state.evidence },
    context_policy: undefined,
    decisions: todo.decisions.filter(
      (d) => !superseded.has(d.id) && !policy?.consult_on_demand_decisions.includes(d.id),
    ),
    open_questions: todo.open_questions.filter((q) => !q.resolution),
    artifacts: todo.artifacts.filter(
      (a) => a.lifecycle === "current" && !policy?.consult_on_demand_artifacts.includes(a.id),
    ),
    last_checkpoint: undefined,
  };
}
function assembleOrientation(root: string, id: string, requiredBodies: boolean) {
  return withRead(root, (db, root) => {
    const rows = readRows(db, root);
    const item = rows.find((row) => row.todo.id === id);
    if (!item) throw new Error("Project not found");
    const dependencyItems = prerequisites(rows, item);
    const watch = new Map([[item.todo.id, item.todo.revision]]);
    const grounding: {
      reference_id: string;
      source_owner_id: string;
      source_revision: number;
      context: Pick<
        ReturnType<typeof compact>,
        "title" | "outcome" | "current_state" | "decisions" | "open_questions" | "references"
      >;
    }[] = [];
    const artifact_catalog: {
      reference_id: string;
      source_owner_id: string;
      artifact: Todo["artifacts"][number];
      read: Record<string, unknown>;
    }[] = [];
    const required_artifacts: {
      source_owner_id: string;
      artifact_id: string;
      title: string;
      kind: string;
      description: string;
      chars: number;
      version: string;
      read: Record<string, unknown>;
    }[] = [];
    for (const ref of item.todo.context_refs) {
      const source = rows.find(
        (row) =>
          row.todo.id === (ref.kind === "artifact" ? ref.source_owner_id : ref.source_project_id),
      )!;
      watch.set(source.todo.id, source.todo.revision);
      if (ref.kind === "project-grounding") {
        const active = compact(source.todo);
        const context = {
          title: active.title,
          outcome: active.outcome,
          current_state: active.current_state,
          decisions: active.decisions,
          open_questions: active.open_questions,
          references: active.references,
        };
        grounding.push({
          reference_id: ref.id,
          source_owner_id: source.todo.id,
          source_revision: source.todo.revision,
          context,
        });
      } else {
        const artifact = source.todo.artifacts.find((a) => a.id === ref.artifact_id)!;
        if (
          artifact.lifecycle !== "current" ||
          source.todo.context_policy?.consult_on_demand_artifacts.includes(artifact.id)
        )
          continue;
        const read = {
          tool: "context_project_artifact",
          action: "read",
          id: source.todo.id,
          artifact_id: artifact.id,
          expected_version: artifact.path,
        };
        artifact_catalog.push({
          reference_id: ref.id,
          source_owner_id: source.todo.id,
          artifact,
          read,
        });
        if (artifact.required && requiredBodies)
          required_artifacts.push({
            source_owner_id: source.todo.id,
            artifact_id: artifact.id,
            title: artifact.title,
            kind: artifact.kind,
            description: artifact.description,
            chars: artifactBytes(db, source.todo.id, artifact.path).toString("utf8").length,
            version: artifact.path,
            read,
          });
      }
    }
    dependencyItems.forEach((row) => watch.set(row.todo.id, row.todo.revision));
    const context = compact(item.todo);
    context.artifacts = artifact_catalog
      .filter((a) => a.source_owner_id === item.todo.id)
      .map((a) => a.artifact);
    return {
      context_model: 2 as const,
      selected: item.todo.id,
      project: { directory: item.directory, context, dependency: dependencyView(rows, item) },
      grounding,
      artifact_catalog,
      required_artifacts,
      prerequisites: dependencyItems.map((row) => ({
        ...summary(row),
        dependency: dependencyView(rows, row),
      })),
      links: projectLinks(db, item.todo.id),
      watch: [...watch].map(([id, revision]) => ({ id, revision })),
    };
  });
}
/** Snapshot of direct grounding and catalogs only; never recursively expands references. */
export async function orientationBundle(root: string, id: string) {
  return assembleOrientation(root, id, false);
}
export async function resumeBundle(root: string, id: string) {
  return assembleOrientation(root, id, true);
}
export type OrientationBundle = Awaited<ReturnType<typeof resumeBundle>>;
export { guidance, guidanceFor, type GuidanceHost } from "../shared/guidance.ts";
