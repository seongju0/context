import { mutate } from "./storage.ts";
import { rejectRetiredProject4Changes, validate, type ContextPolicy, requireId } from "./state.ts";
export type TighteningInput = {
  reason: string;
  consult_on_demand_artifacts?: string[];
  restore_artifacts?: string[];
  retire_artifacts?: string[];
};
export async function tighten(
  root: string,
  id: string,
  revision: number,
  input: TighteningInput,
  signal?: AbortSignal,
) {
  rejectRetiredProject4Changes(input);
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "reason",
          "consult_on_demand_artifacts",
          "restore_artifacts",
          "retire_artifacts",
        ].includes(key),
    )
  )
    throw new Error("Invalid tightening fields");
  if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 2000)
    throw new Error("A tightening reason is required");
  for (const values of [
    input.consult_on_demand_artifacts,
    input.restore_artifacts,
    input.retire_artifacts,
  ])
    if (values !== undefined) {
      if (!Array.isArray(values) || values.length > 200 || new Set(values).size !== values.length)
        throw new Error("Expected unique artifact IDs");
      values.forEach(requireId);
    }
  return mutate(
    root,
    id,
    revision,
    (todo, item, context) => {
      const {
        retire_artifacts = [],
        restore_artifacts = [],
        consult_on_demand_artifacts = [],
      } = input;
      for (const artifactId of [
        ...retire_artifacts,
        ...restore_artifacts,
        ...consult_on_demand_artifacts,
      ]) {
        const document = item.documents.find((doc) => doc.id === artifactId);
        if (!document || document.role !== "topic")
          throw new Error("Only existing topics can be hidden, restored or retired");
        if (retire_artifacts.includes(artifactId))
          context.updateDocument({ ...document, required: false, lifecycle: "reference" });
      }
      const policy: ContextPolicy = {
        reason: input.reason,
        consult_on_demand_artifacts: [
          ...new Set([
            ...(todo.context_policy?.consult_on_demand_artifacts ?? []),
            ...consult_on_demand_artifacts,
          ]),
        ].filter((id) => !restore_artifacts.includes(id)),
      };
      todo.context_policy = policy;
      return validate(todo);
    },
    signal,
  );
}
