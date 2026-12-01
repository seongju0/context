import { createHash, randomUUID } from "node:crypto";
import { mutate, type Located } from "./storage.ts";
import { requireId } from "./state.ts";
import { withRead, decodeOwner } from "../shared/database.ts";
import { documentBytes, type ProjectDocument } from "./documents.ts";
import { PAGE_CHARS, textPage } from "../shared/retrieval.ts";
export type ArtifactEdit = { start: string; end?: string; new_text: string };
export type ArtifactInput = Partial<
  Pick<ProjectDocument, "title" | "kind" | "description" | "lifecycle" | "required" | "applies_to">
> & {
  id?: string;
  body?: string;
  body_edits?: ArtifactEdit[];
  expected_version?: string;
};
type Line = { start: number; end: number; ending: string; text: string; hash: string };
function sourceLines(bytes: Uint8Array) {
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(
      "Line reads and edits require valid UTF-8 source; use legacy character/full-body maintenance",
    );
  }
  const lines: Line[] = [];
  for (let start = 0; start < body.length;) {
    const lf = body.indexOf("\n", start);
    const end = lf < 0 ? body.length : lf + 1;
    const span = body.slice(start, end);
    const ending = span.endsWith("\r\n") ? "\r\n" : span.endsWith("\n") ? "\n" : "";
    lines.push({
      start,
      end,
      ending,
      text: span.slice(0, span.length - ending.length),
      hash: createHash("sha256").update(span, "utf8").digest("hex").slice(0, 16),
    });
    start = end;
  }
  return { body, lines };
}
function anchor(value: unknown) {
  if (typeof value !== "string" || !/^[1-9][0-9]*:[a-f0-9]{16}$/.test(value))
    throw new Error("Anchor must be a positive safe line number:16 lowercase hex digits");
  const [number, hash] = value.split(":");
  const line = Number(number);
  if (!Number.isSafeInteger(line)) throw new Error("Anchor line must be a positive safe integer");
  return { line, hash };
}
function validateEdits(input: ArtifactInput) {
  if (input.body !== undefined) throw new Error("body and body_edits cannot be combined");
  if (
    typeof input.id !== "string" ||
    !input.id ||
    typeof input.expected_version !== "string" ||
    !input.expected_version.trim()
  )
    throw new Error("body_edits requires existing artifact id and expected_version");
  if (
    !Array.isArray(input.body_edits) ||
    input.body_edits.length < 1 ||
    input.body_edits.length > 20
  )
    throw new Error("body_edits must contain 1–20 edits");
  for (const edit of input.body_edits) {
    if (
      !edit ||
      typeof edit !== "object" ||
      Array.isArray(edit) ||
      Object.keys(edit).some((key) => !["start", "end", "new_text"].includes(key))
    )
      throw new Error("Invalid body_edits object keys");
    anchor(edit.start);
    if (edit.end !== undefined) anchor(edit.end);
    if (typeof edit.new_text !== "string" || edit.new_text.length > 100000)
      throw new Error("new_text must be a string of at most 100000 characters (empty deletes)");
  }
}
function editBody(bytes: Uint8Array, edits: ArtifactEdit[]) {
  const { body, lines } = sourceLines(bytes);
  const ranges = edits
    .map((edit) => {
      const start = anchor(edit.start),
        end = anchor(edit.end ?? edit.start);
      if (end.line < start.line || !lines[start.line - 1] || !lines[end.line - 1])
        throw new Error("Anchor range is reversed or outside the source");
      const first = lines[start.line - 1],
        last = lines[end.line - 1];
      if (first.hash !== start.hash || last.hash !== end.hash)
        throw new Error("Anchor hash mismatch; read the pinned source again");
      const text =
        edit.new_text +
        (edit.new_text && last.ending && !edit.new_text.endsWith("\n") ? last.ending : "");
      return { start: first.start, end: last.end, text };
    })
    .sort((a, b) => a.start - b.start);
  let cursor = 0,
    result = "";
  for (const range of ranges) {
    if (range.start < cursor) throw new Error("body_edits ranges overlap");
    result += body.slice(cursor, range.start) + range.text;
    cursor = range.end;
  }
  result += body.slice(cursor);
  if (!result.trim() || result.length - (result.endsWith("\n") ? 1 : 0) > 100000)
    throw new Error("Edited artifact body must contain 1–100000 characters excluding one final LF");
  return result;
}

function currentSource(root: string, owner: string, id: string, version?: string) {
  return withRead(root, (db, root) => {
    const row = db.prepare("SELECT id,document FROM owners WHERE id=?").get(owner);
    if (!row) throw new Error("Artifact owner not found");
    const document = decodeOwner(db, root, row).documents.find((document) => document.id === id);
    if (!document) throw new Error("Artifact not found");
    if (version !== undefined && version !== document.current_version)
      throw new Error("Artifact changed; obtain the current version and read again");
    return { document, bytes: documentBytes(db, owner, id, document.current_version) };
  });
}
export async function readArtifactLines(
  root: string,
  item: Located,
  artifactId: string,
  input: {
    start_line?: number;
    end_line?: number;
    expected_version?: string;
    offset?: number;
    limit?: number;
    body_edits?: ArtifactEdit[];
  },
) {
  const { start_line: start, end_line: end, expected_version: version } = input;
  if (
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 1 ||
    typeof end !== "number" ||
    !Number.isSafeInteger(end) ||
    end < start
  )
    throw new Error("start_line and end_line must be positive safe integers in forward order");
  if (input.offset !== undefined || input.limit !== undefined || input.body_edits !== undefined)
    throw new Error("Line reads cannot combine character paging or body_edits");
  if (typeof version !== "string" || !version.trim())
    throw new Error("Every line read requires expected_version");
  const { document: artifact, bytes } = currentSource(root, item.todo.id, artifactId, version);
  const { lines } = sourceLines(bytes);
  if (start > lines.length) throw new Error("start_line is past the end");
  const stop = Math.min(end, lines.length);
  let body = "",
    last = start - 1;
  for (let n = start; n <= stop; n++) {
    const line = lines[n - 1],
      rendered = `${n}:${line.hash}|${line.text}\n`;
    if (body.length + rendered.length > PAGE_CHARS) {
      if (!body)
        throw new Error(
          "Annotated line exceeds 12000 characters; use existing character paging/full-body maintenance",
        );
      break;
    }
    body += rendered;
    last = n;
  }
  return {
    id: item.todo.id,
    artifact_id: artifactId,
    version: artifact.current_version,
    role: artifact.role,
    format: artifact.format,
    read_only: artifact.role === "archive",
    start_line: start,
    end_line: last,
    next_line: last < stop ? last + 1 : null,
    total_lines: lines.length,
    body,
  };
}

export async function saveArtifact(
  root: string,
  id: string,
  revision: number,
  input: ArtifactInput,
  signal?: AbortSignal,
) {
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "id",
          "title",
          "kind",
          "description",
          "lifecycle",
          "required",
          "applies_to",
          "body",
          "body_edits",
          "expected_version",
        ].includes(key),
    )
  )
    throw new Error("Read or unknown fields are not valid on upsert");
  if (input.id !== undefined) requireId(input.id);
  if (input.body !== undefined && input.body_edits !== undefined)
    throw new Error("body and body_edits cannot be combined");
  if (input.body_edits !== undefined) validateEdits(input);
  let artifact_id: string = "";
  const updated = await mutate(
    root,
    id,
    revision,
    (todo, item, context) => {
      const existing = item.documents.find((row) => row.id === input.id);
      if (input.id && !existing) throw new Error("Artifact ID not found; omit id to create");
      if (existing?.role === "archive")
        throw new Error("The source archive is read-only and cannot be updated");
      if (
        existing &&
        (!input.expected_version || input.expected_version !== existing.current_version)
      )
        throw new Error(
          "Existing updates require the current expected_version; artifact changed or pin missing",
        );
      if (!existing) {
        const missing = ["title", "kind", "description", "lifecycle", "required", "body"].filter(
          (key) => (input as any)[key] === undefined,
        );
        if (missing.length) throw new Error("New artifacts require fields: " + missing.join(", "));
        if (input.expected_version !== undefined)
          throw new Error("expected_version requires an existing artifact");
        if (item.documents.filter((d) => d.role === "topic").length >= 200)
          throw new Error("A project holds at most 200 authored topics");
      }
      if (existing?.role === "brief" && input.kind !== undefined)
        throw new Error("The Brief has no kind");
      if (input.kind !== undefined && !["research", "design"].includes(input.kind as string))
        throw new Error("Artifact kind must be research or design");
      if (
        input.body !== undefined &&
        (typeof input.body !== "string" || !input.body.trim() || input.body.length > 100000)
      )
        throw new Error("Artifact body must contain 1–100000 characters");
      if (
        input.applies_to !== undefined &&
        (!Array.isArray(input.applies_to) ||
          JSON.stringify(input.applies_to) !== JSON.stringify(existing?.applies_to ?? []))
      )
        throw new Error(
          "applies_to is immutable imported provenance; edit explicit context references",
        );
      artifact_id = existing?.id ?? randomUUID();
      const bodyChanged = input.body !== undefined || input.body_edits !== undefined;
      const version = bodyChanged
        ? `artifacts/${artifact_id}-${todo.revision + 1}.md`
        : existing!.current_version;
      const document = {
        ...(existing ?? {
          owner_id: todo.id,
          id: artifact_id,
          ordinal: context.nextOrdinal(),
          role: "topic" as const,
          format: "markdown" as const,
          applies_to: [],
        }),
        ...Object.fromEntries(
          Object.entries(input).filter(
            ([key, value]) =>
              ["title", "kind", "description", "lifecycle", "required"].includes(key) &&
              value !== undefined,
          ),
        ),
        current_version: version,
      } as ProjectDocument;
      if (existing) context.updateDocument(document);
      else {
        context.insertDocument(document);
        todo.context_refs.push({
          id: randomUUID(),
          kind: "artifact",
          source_owner_id: todo.id,
          artifact_id,
          follow: "current",
          requirement: "source",
          reason: "Owner artifact",
        });
      }
      if (bodyChanged) {
        const bytes = input.body_edits
          ? Buffer.from(
              editBody(
                context.readArtifact(artifact_id, existing!.current_version),
                input.body_edits,
              ),
            )
          : Buffer.from(input.body!.trim() + "\n");
        context.writeArtifact(artifact_id, version, bytes);
      }
      if (todo.context_policy && (bodyChanged || document.required))
        todo.context_policy.consult_on_demand_artifacts =
          todo.context_policy.consult_on_demand_artifacts.filter(
            (hidden) => hidden !== artifact_id,
          );
      return todo;
    },
    signal,
    true,
  );
  return { ...updated, artifact_id };
}
export async function readArtifactPage(
  root: string,
  item: Located,
  artifactId: string,
  offset = 0,
  limit = PAGE_CHARS,
  expectedVersion?: string,
) {
  if (offset > 0 && !expectedVersion)
    throw new Error("Continuation requires expected_version from the first page");
  const { document, bytes } = currentSource(root, item.todo.id, artifactId, expectedVersion);
  const { text, ...page } = textPage(bytes.toString("utf8"), offset, limit);
  return {
    id: item.todo.id,
    artifact_id: artifactId,
    version: document.current_version,
    role: document.role,
    format: document.format,
    read_only: document.role === "archive",
    body: text,
    ...page,
  };
}
export async function readArtifact(
  root: string,
  item: Located,
  artifactId: string,
  expectedVersion?: string,
): Promise<string> {
  return currentSource(root, item.todo.id, artifactId, expectedVersion).bytes.toString("utf8");
}
