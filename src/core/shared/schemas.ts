import { statuses } from "../projects/state.ts";
import { PAGE_CHARS } from "./retrieval.ts";

export type JsonSchema = Record<string, unknown>;

const str = (maxLength = 2000, minLength = 1): JsonSchema => ({
  type: "string",
  minLength,
  maxLength,
});
const id: JsonSchema = { type: "string", pattern: "^[a-f0-9]{8}-[a-f0-9-]{27}$" };
const revision: JsonSchema = { type: "integer", minimum: 1 };
const enumOf = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values] });
const strings: JsonSchema = { type: "array", items: str(), maxItems: 30 };
const obj = (properties: Record<string, JsonSchema>, required?: string[]): JsonSchema => ({
  type: "object",
  properties,
  ...(required?.length ? { required } : {}),
  additionalProperties: false,
});

export const evidenceSchema = obj({
  add: strings,
  update: { type: "array", items: obj({ id, text: str() }, ["id", "text"]), maxItems: 30 },
  remove: { type: "array", items: id, maxItems: 30, uniqueItems: true },
});

export const retiredCurrentState: JsonSchema = {
  description: "RETIRED: always rejected; use evidence add/update/remove",
};

const observationSchema = {
  ...obj({
    status: { ...str(100), pattern: "\\S" },
    status_type: { ...str(100), pattern: "\\S" },
    observed_at: { type: "string", format: "date-time" },
  }),
  minProperties: 1,
};
const linkFields = {
  url: { ...str(), format: "uri" },
  label: { ...str(300), pattern: "\\S" },
  kind: enumOf(["tracking", "reference"]),
  coverage: enumOf(["whole", "partial"]),
  observation: observationSchema,
};
export const externalLinksSchema = obj({
  add: {
    type: "array",
    maxItems: 30,
    items: {
      anyOf: [
        obj({ ...linkFields, kind: enumOf(["tracking"]) }, ["url", "label", "kind", "coverage"]),
        obj(
          {
            url: linkFields.url,
            label: linkFields.label,
            kind: enumOf(["reference"]),
            observation: observationSchema,
          },
          ["url", "label", "kind"],
        ),
      ],
    },
  },
  update: {
    type: "array",
    maxItems: 30,
    items: {
      ...obj(
        {
          ...linkFields,
          id,
          coverage: { anyOf: [linkFields.coverage, { type: "null" }] },
          observation: { anyOf: [observationSchema, { type: "null" }] },
        },
        ["id"],
      ),
      minProperties: 2,
    },
  },
  remove: { type: "array", maxItems: 30, items: id, uniqueItems: true },
});

export const changesSchema = obj({
  title: str(300),
  outcome: str(3000),
  status: enumOf(statuses),
  evidence: evidenceSchema,
  current_state: retiredCurrentState,
  depends_on: { type: "array", items: id, maxItems: 100, uniqueItems: true },
  references: strings,
  decisions: {
    type: "array",
    items: obj(
      {
        id,
        summary: str(),
        rationale: str(),
        approval: enumOf(["draft", "approved"]),
        evidence: strings,
        supersedes: id,
      },
      ["summary", "rationale", "approval", "evidence"],
    ),
    maxItems: 80,
  },
  questions: {
    type: "array",
    items: obj({ id, text: str(), resolution: str() }, ["text"]),
    maxItems: 80,
  },
  external_links: externalLinksSchema,
  approval_evidence: str(1000),
});

const endpointSchema = obj({ kind: enumOf(["project", "knowledge"]), id }, ["kind", "id"]);
const referenceSchema = obj(
  {
    kind: enumOf(["project-grounding", "artifact"]),
    source_project_id: id,
    source_owner_id: id,
    artifact_id: id,
    follow: enumOf(["current"]),
    requirement: enumOf(["source"]),
    reason: str(),
  },
  ["kind", "reason"],
);

const sourceSchema = (withId: boolean) =>
  obj(
    {
      ...(withId ? { id } : {}),
      citation: str(),
      note: { type: "string", maxLength: 2000 },
      verified_at: { type: "string", format: "date-time" },
    },
    withId ? ["id", "citation"] : ["citation"],
  );

const knowledgeFieldsSchema = obj({
  title: str(300),
  summary: str(1000),
  scope: str(),
  explanation: str(100000),
  limits: { type: "string", maxLength: 10000 },
  sources: { type: "array", items: sourceSchema(false), maxItems: 100 },
});

export const toolSchemas = {
  context: obj(
    {
      action: enumOf(["status", "list", "search", "read", "attach", "refresh", "detach"]),
      kind: enumOf(["project", "knowledge", "all"]),
      include_closed: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 12000 },
      cursor: str(6000),
      query: str(),
      scope_project_id: id,
      view: enumOf(["active", "full"]),
      selector: str(),
      id: str(200),
      section: enumOf(["summary", "content"]),
      revision,
      offset: { type: "integer", minimum: 0 },
      expected_version: str(300),
    },
    ["action"],
  ),

  context_knowledge: obj(
    {
      action: enumOf(["create", "update", "review", "supersede", "history"]),
      id: str(200),
      expected_revision: revision,
      fields: knowledgeFieldsSchema,
      origin: obj({ project_id: id, artifact_id: id, artifact_version: str(300) }, ["project_id"]),
      explanation_edits: {
        type: "array",
        items: obj({ old_text: str(100000), new_text: { type: "string", maxLength: 100000 } }, [
          "old_text",
          "new_text",
        ]),
        minItems: 1,
        maxItems: 20,
      },
      sources: obj({
        add: { type: "array", items: sourceSchema(false), maxItems: 100 },
        update: { type: "array", items: sourceSchema(true), maxItems: 100 },
        remove: { type: "array", items: id, maxItems: 100, uniqueItems: true },
      }),
      checked: str(),
      replacement_id: id,
      change_note: str(),
      key: str(200),
      approval_evidence: str(),
      limit: { type: "integer", minimum: 1, maximum: 50 },
      cursor: str(6000),
    },
    ["action"],
  ),

  context_link: obj(
    {
      action: enumOf([
        "link",
        "unlink",
        "restore",
        "update_reason",
        "list",
        "history",
        "reference_add",
        "reference_remove",
      ]),
      from: endpointSchema,
      to: endpointSchema,
      endpoint: endpointSchema,
      relation: enumOf(["related", "contributes-to", "uses", "originated-in"]),
      reason: str(),
      id,
      expected_revision: revision,
      change_note: str(),
      direction: enumOf(["outgoing", "incoming", "both"]),
      include_inactive: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 50 },
      cursor: str(6000),
      project_id: id,
      reference: referenceSchema,
      reference_id: id,
      key: str(200),
      approval_evidence: str(),
    },
    ["action"],
  ),

  context_project: obj(
    {
      action: enumOf(["status", "list", "search", "get", "create", "resume", "refresh", "leave"]),
      query: str(),
      status: enumOf(statuses),
      selector: str(),
      view: enumOf(["active", "full"]),
      type: enumOf(["simple", "project"]),
      title: str(300),
      outcome: str(3000),
      parent: str(),
      include_done: { type: "boolean" },
      depends_on: { type: "array", items: id, maxItems: 100, uniqueItems: true },
    },
    ["action"],
  ),

  context_project_recap: obj({}),

  context_project_search: obj(
    {
      query: str(),
      selector: str(),
      view: enumOf(["active", "full"]),
      limit: { type: "integer", minimum: 1, maximum: 20 },
      cursor: str(6000),
    },
    ["query"],
  ),

  context_project_record: obj(
    {
      id,
      expected_revision: revision,
      source_kind: enumOf(["evidence", "reference", "decision", "question"]),
      index: { type: "integer", minimum: 0 },
      record_id: id,
      view: enumOf(["active", "full"]),
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: PAGE_CHARS },
    },
    ["id", "expected_revision", "source_kind"],
  ),

  context_project_checkpoint: obj(
    {
      id,
      revision,
      key: str(200),
      changes: changesSchema,
    },
    ["id", "revision", "key", "changes"],
  ),

  context_project_tighten: obj(
    {
      id,
      revision,
      reason: str(),
      consult_on_demand_decisions: { type: "array", items: id, maxItems: 80, uniqueItems: true },
      consult_on_demand_artifacts: { type: "array", items: id, maxItems: 200, uniqueItems: true },
      restore_decisions: { type: "array", items: id, maxItems: 80, uniqueItems: true },
      restore_artifacts: { type: "array", items: id, maxItems: 200, uniqueItems: true },
      evidence: evidenceSchema,
      current_state: retiredCurrentState,
      references: strings,
      retire_artifacts: { type: "array", items: id, maxItems: 200, uniqueItems: true },
    },
    ["id", "revision", "reason"],
  ),

  context_project_ack: obj(
    {
      id,
      reason: enumOf(["no_change", "needs_approval"]),
      explanation: str(1000),
    },
    ["id", "reason", "explanation"],
  ),

  context_project_artifact: obj(
    {
      action: enumOf(["read", "upsert"]),
      id,
      revision,
      artifact_id: id,
      title: str(300),
      kind: enumOf(["research", "design"]),
      description: str(1000),
      lifecycle: enumOf(["current", "reference", "superseded"]),
      required: { type: "boolean" },
      applies_to: { type: "array", items: id, maxItems: 100, uniqueItems: true },
      body: str(100000),
      body_edits: {
        type: "array",
        items: obj({ start: str(), end: str(), new_text: { type: "string", maxLength: 100000 } }, [
          "start",
          "new_text",
        ]),
        minItems: 1,
        maxItems: 20,
      },
      start_line: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      end_line: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: PAGE_CHARS },
      expected_version: str(),
    },
    ["action", "id"],
  ),
} as const;

/** Both hosts expose the same Context tools. */
export const mcpToolNames: ReadonlySet<string> = new Set(Object.keys(toolSchemas));

export function validateSchema(schema: JsonSchema, value: unknown, path = "input"): void {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new Error(`${path} must be one of: ${schema.enum.join(", ")}`);
  }
  if (Array.isArray(schema.anyOf)) {
    for (const option of schema.anyOf) {
      try {
        validateSchema(option as JsonSchema, value, path);
        return;
      } catch {
        /* Try the next alternative. */
      }
    }
    throw new Error(`${path} does not match an accepted shape`);
  }
  const type = schema.type;
  if (type === "null") {
    if (value !== null) throw new Error(`${path} must be null`);
    return;
  }
  if (type === "string") {
    if (typeof value !== "string") throw new Error(`${path} must be a string`);
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      throw new Error(`${path} must be at least ${schema.minLength} characters`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      throw new Error(`${path} must be at most ${schema.maxLength} characters`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value))
      throw new Error(`${path} has invalid format`);
    return;
  }
  if (type === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      throw new Error(`${path} must be an integer`);
    if (typeof schema.minimum === "number" && value < schema.minimum)
      throw new Error(`${path} must be >= ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum)
      throw new Error(`${path} must be <= ${schema.maximum}`);
    return;
  }
  if (type === "boolean") {
    if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
    return;
  }
  if (type === "array") {
    if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      throw new Error(`${path} must have at least ${schema.minItems} items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      throw new Error(`${path} must have at most ${schema.maxItems} items`);
    if (
      schema.uniqueItems &&
      new Set(value.map((item) => JSON.stringify(item))).size !== value.length
    )
      throw new Error(`${path} must not contain duplicate items`);
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, index) =>
        validateSchema(schema.items as JsonSchema, item, `${path}[${index}]`),
      );
    }
    return;
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`${path} must be an object`);
    const record = value as Record<string, unknown>;
    if (
      typeof schema.minProperties === "number" &&
      Object.keys(record).length < schema.minProperties
    )
      throw new Error(`${path} has too few fields`);
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required as string[]) {
        if (record[req] === undefined) throw new Error(`${path}.${req} is required`);
      }
    }
    for (const [key, propValue] of Object.entries(record)) {
      if (propValue === undefined) continue;
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === false) throw new Error(`Unknown field: ${path}.${key}`);
        continue;
      }
      validateSchema(properties[key], propValue, `${path}.${key}`);
    }
  }
}
