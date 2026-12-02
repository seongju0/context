import { toolSchemas, validateSchema, type JsonSchema } from "../shared/schemas.ts";

/** Add repair guidance only at the narrowed action boundary, never for domain failures. */
function validateActionShape(
  schema: JsonSchema,
  input: unknown,
  tool: string,
  action: string,
): void {
  try {
    validateSchema(schema, input);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const allowed = Object.keys(schema.properties as Record<string, JsonSchema>);
    const hint =
      allowed.length === 1
        ? "accepts only action."
        : `required fields: ${(schema.required as string[]).join(", ")}; allowed fields: ${allowed.join(", ")}.`;
    throw new Error(
      `${error.message} ${tool} action=${action}: ${hint} Remove fields not allowed for this action.`,
    );
  }
}

/** Shape checks only: consent, revision and accepted replay remain with domain owners. */
export function validateProjectInput(input: unknown): asserts input is Record<string, any> {
  validateSchema(toolSchemas.context_project, input);
  const value = input as Record<string, any>;
  const fields: Record<string, string[]> = {
    list: ["include_done"],
    search: ["query", "status", "type"],
    read: ["selector", "view"],
    create: ["type", "title", "outcome", "parent", "depends_on"],
    update: ["id", "revision", "key", "changes"],
    read_question: ["id", "expected_revision", "record_id", "view", "offset", "limit"],
  };
  const required: Record<string, string[]> = {
    list: [],
    search: ["query"],
    read: ["selector"],
    create: ["title", "outcome"],
    update: ["id", "revision", "key", "changes"],
    read_question: ["id", "expected_revision", "record_id"],
  };
  validateActionShape(
    {
      ...toolSchemas.context_project,
      properties: Object.fromEntries(
        ["action", ...fields[value.action]].map((key) => [
          key,
          (toolSchemas.context_project.properties as Record<string, JsonSchema>)[key],
        ]),
      ),
      required: ["action", ...required[value.action]],
    },
    input,
    "context_project",
    value.action,
  );
}

export function validateDocumentInput(input: unknown): asserts input is Record<string, any> {
  validateSchema(toolSchemas.context_document, input);
  const value = input as Record<string, any>;
  const fields: Record<string, string[]> = {
    read: ["id", "artifact_id", "expected_version", "offset", "limit", "start_line", "end_line"],
    save: [
      "id",
      "revision",
      "artifact_id",
      "title",
      "kind",
      "description",
      "lifecycle",
      "required",
      "applies_to",
      "body",
      "body_edits",
      "expected_version",
    ],
    set_context_state: ["id", "revision", "reason", "hide", "restore", "retire"],
  };
  validateActionShape(
    {
      ...toolSchemas.context_document,
      properties: Object.fromEntries(
        ["action", ...fields[value.action]].map((key) => [
          key,
          (toolSchemas.context_document.properties as Record<string, JsonSchema>)[key],
        ]),
      ),
      required: [
        "action",
        "id",
        ...(value.action === "read"
          ? ["artifact_id"]
          : value.action === "set_context_state"
            ? ["revision", "reason"]
            : ["revision"]),
      ],
    },
    input,
    "context_document",
    value.action,
  );
}

export function validateSessionInput(input: unknown): asserts input is Record<string, any> {
  validateSchema(toolSchemas.context_session, input);
  const value = input as Record<string, any>;
  const fields =
    value.action === "attach"
      ? ["selector"]
      : value.action === "acknowledge"
        ? ["id", "reason", "explanation"]
        : [];
  validateActionShape(
    {
      ...toolSchemas.context_session,
      properties: Object.fromEntries(
        ["action", ...fields].map((key) => [
          key,
          (toolSchemas.context_session.properties as Record<string, JsonSchema>)[key],
        ]),
      ),
      required: ["action", ...fields],
    },
    input,
    "context_session",
    value.action,
  );
  if (value.action === "acknowledge" && !value.explanation.trim())
    throw new Error("explanation must be nonblank");
}
