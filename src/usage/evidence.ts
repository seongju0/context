import { createHash } from "node:crypto";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { toolSchemas } from "../core/shared/schemas.ts";

// Read-only analytics vocabulary: never registers executable aliases or rewrites history.
const operations: Record<string, readonly string[]> = Object.fromEntries(
  Object.entries(toolSchemas).map(([name, schema]) => [
    name,
    (schema.properties as Native).action?.enum ?? [],
  ]),
);
const historical: Record<string, string[]> = {
  context: ["status", "list", "search", "read", "attach", "refresh", "detach"],
  context_project: ["status", "list", "search", "get", "create", "resume", "refresh", "leave"],
  context_project_record: [],
  context_project_checkpoint: [],
  context_project_tighten: [],
  context_project_ack: [],
  context_project_artifact: ["read", "upsert"],
  context_project_search: [],
  context_project_recap: [],
};
for (const [name, actions] of Object.entries(historical))
  operations[name] = [...new Set([...(operations[name] ?? []), ...actions])];
const evidenceToolNames = new Set(Object.keys(operations));

// Native records stay invocation-local; only whitelisted facts leave the readers.
export type Native = Record<string, any>;
export type SourceRef = {
  host: "pi" | "agy";
  path: string;
  snapshot_bytes: number;
  sha256: string;
  file_size_at_capture: number;
  session_id?: string;
  identity_basis: "pi_header" | "agy_registry_binding" | "explicit_locator";
};
export type RecordRef = { value: Native; line: number; byte_start: number; byte_end: number };
export type Snapshot = {
  source: SourceRef;
  records: RecordRef[];
  reasons: string[];
  skipped: { line: number; byte_start: number; byte_end: number; reason: string }[];
};
export type EvidenceRef = {
  source: SourceRef;
  entry: string | number;
  line: number;
  byte_start: number;
  byte_end: number;
  provenance: string;
  call_index?: number;
  call_id?: string;
  nested_id?: string;
  uri?: string;
};
export type Fact = Native & { evidence: EvidenceRef };
export type Parsed = {
  snapshot: Snapshot;
  events: Fact[];
  usage: Fact[];
  associations: Fact[];
  reasons: string[];
  header?: Native;
  entries: RecordRef[];
};
export const defaults = {
  "max-directory-entries": 2000,
  "max-files": 200,
  "max-bytes": 67108864,
  "max-file-bytes": 8388608,
  "max-line-bytes": 1048576,
  "max-records": 50000,
  "max-output-bytes": 65536,
};
export type Limits = typeof defaults;
export class SafeError extends Error {}
export function fail(code: string): never {
  throw new SafeError(code);
}
export function object(value: unknown): value is Native {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
  );
}
export function nativeId(value: unknown): value is string {
  return typeof value === "string" && /^[\w.-]{1,200}$/.test(value);
}
// Provider and recorder IDs are opaque (Responses uses `|`; nested calls append `/N`).
export function callId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 1024 &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}
export function instant(value: unknown): number | undefined {
  if (typeof value !== "string") return;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(Z|[+-](\d\d):(\d\d))$/.exec(
    value,
  );
  if (!match) return;
  const [, year, month, day, hour, minute, second, , zoneHour, zoneMinute] = match;
  if (
    +month < 1 ||
    +month > 12 ||
    +day < 1 ||
    +day > new Date(Date.UTC(+year, +month, 0)).getUTCDate() ||
    +hour > 23 ||
    +minute > 59 ||
    +second > 59 ||
    (zoneHour && (+zoneHour > 23 || +zoneMinute > 59))
  )
    return;
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : undefined;
}
export function sourceRef(raw: string): SourceRef {
  let s: Native;
  try {
    s = JSON.parse(raw);
  } catch {
    return fail("invalid_source");
  }
  if (
    !object(s) ||
    !["pi", "agy"].includes(s.host) ||
    typeof s.path !== "string" ||
    !isAbsolute(s.path) ||
    !["pi_header", "agy_registry_binding", "explicit_locator"].includes(s.identity_basis) ||
    !/^[a-f0-9]{64}$/.test(s.sha256) ||
    ![s.snapshot_bytes, s.file_size_at_capture].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    s.snapshot_bytes > s.file_size_at_capture ||
    (s.identity_basis === "pi_header" && (s.host !== "pi" || !nativeId(s.session_id))) ||
    (s.identity_basis === "agy_registry_binding" &&
      (s.host !== "agy" || !nativeId(s.session_id))) ||
    (s.session_id !== undefined && !nativeId(s.session_id)) ||
    Object.keys(s).some(
      (k) =>
        ![
          "host",
          "path",
          "snapshot_bytes",
          "sha256",
          "file_size_at_capture",
          "session_id",
          "identity_basis",
        ].includes(k),
    )
  )
    fail("invalid_source");
  return s as SourceRef;
}
export class Budget {
  limits: Limits;
  files = 0;
  bytes = 0;
  records = 0;
  directory_entries = 0;
  reasons: string[] = [];
  cache = new Map<string, Snapshot>();
  constructor(limits: Limits) {
    this.limits = limits;
  }
  reason(reason: string) {
    if (!this.reasons.includes(reason)) this.reasons.push(reason);
  }
  async snapshot(
    path: string,
    host: "pi" | "agy",
    pin?: SourceRef,
    registry = false,
  ): Promise<Snapshot> {
    let canonical: string;
    try {
      canonical = await realpath(path);
    } catch {
      return fail("source_unavailable");
    }
    if (pin && canonical !== pin.path) fail("invalid_source_locator");
    const cached = this.cache.get(canonical);
    if (cached) {
      if (
        pin &&
        (pin.sha256 !== cached.source.sha256 || pin.snapshot_bytes !== cached.source.snapshot_bytes)
      )
        fail("conflicting_pins");
      return cached;
    }
    if (this.files >= this.limits["max-files"]) fail("budget_insufficient");
    // Reject non-files before open (opening a FIFO could wait indefinitely).
    try {
      if (!(await stat(canonical)).isFile()) fail("unsupported_source");
    } catch (error) {
      if (error instanceof SafeError) throw error;
      fail("source_unavailable");
    }
    let file;
    try {
      file = await open(canonical, "r");
    } catch {
      return fail("source_unavailable");
    }
    this.files++;
    try {
      const stat = await file.stat();
      if (!stat.isFile()) fail("unsupported_source");
      const remaining = this.limits["max-bytes"] - this.bytes;
      const boundary =
        pin?.snapshot_bytes ?? Math.min(stat.size, remaining, this.limits["max-file-bytes"]);
      if (pin && (boundary > remaining || boundary > this.limits["max-file-bytes"]))
        fail("budget_insufficient");
      if (stat.size < boundary) fail("pin_mismatch");
      const reasons: string[] = [];
      if (!pin && boundary < stat.size) reasons.push("byte_limit");
      if (pin && boundary < pin.file_size_at_capture) reasons.push("captured_prefix_only");
      const skipped: Snapshot["skipped"] = [];
      const records: RecordRef[] = [];
      const hash = createHash("sha256");
      let position = 0;
      let start = 0;
      let line = 1;
      let pieces: Buffer[] = [];
      let length = 0;
      let oversized = false;
      const consume = (end: number, tail = false) => {
        const skip = (reason: string) => {
          reasons.push(reason);
          if (skipped.length < 20) skipped.push({ line, byte_start: start, byte_end: end, reason });
          else if (!reasons.includes("skipped_details_limit"))
            reasons.push("skipped_details_limit");
        };
        if (oversized) {
          if (this.records < this.limits["max-records"]) this.records++;
          else skip("record_limit");
          skip("line_limit");
        } else if (length) {
          const raw = Buffer.concat(pieces).toString("utf8");
          if (raw.trim()) {
            if (this.records >= this.limits["max-records"]) skip("record_limit");
            else {
              this.records++;
              try {
                const value = JSON.parse(raw);
                if (!object(value)) skip("unsupported_record");
                else records.push({ value, line, byte_start: start, byte_end: end });
              } catch {
                skip(tail ? "incomplete_tail" : "invalid_record");
              }
            }
          }
        }
        pieces = [];
        length = 0;
        oversized = false;
        start = end;
        line++;
      };
      while (position < boundary) {
        const chunk = Buffer.alloc(Math.min(65536, boundary - position));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
        if (!bytesRead) fail("pin_mismatch");
        const data = chunk.subarray(0, bytesRead);
        hash.update(data);
        this.bytes += bytesRead;
        if (registry) {
          length += bytesRead;
          if (length <= this.limits["max-file-bytes"]) pieces.push(data);
        } else {
          let cursor = 0;
          for (let i = 0; i < data.length; i++)
            if (data[i] === 10) {
              const part = data.subarray(cursor, i);
              length += part.length;
              if (length > this.limits["max-line-bytes"]) {
                oversized = true;
                pieces = [];
              } else if (!oversized) pieces.push(part);
              consume(position + i + 1);
              cursor = i + 1;
            }
          const part = data.subarray(cursor);
          length += part.length;
          if (length > this.limits["max-line-bytes"]) {
            oversized = true;
            pieces = [];
          } else if (!oversized) pieces.push(part);
        }
        position += bytesRead;
      }
      if (length || oversized) consume(boundary, true);
      const sha256 = hash.digest("hex");
      if (pin && sha256 !== pin.sha256) fail("pin_mismatch");
      const source: SourceRef = pin ?? {
        host,
        path: canonical,
        snapshot_bytes: boundary,
        sha256,
        file_size_at_capture: stat.size,
        identity_basis: "explicit_locator",
      };
      const snapshot = { source, records, reasons: [...new Set(reasons)], skipped };
      this.cache.set(canonical, snapshot);
      return snapshot;
    } finally {
      await file.close();
    }
  }
  async *directory(
    path: string,
  ): AsyncGenerator<{ path: string; directory: boolean; file: boolean }> {
    let dir;
    try {
      dir = await opendir(path);
    } catch {
      this.reason("root_unavailable");
      return;
    }
    try {
      while (this.directory_entries < this.limits["max-directory-entries"]) {
        const entry = await dir.read();
        if (!entry) return;
        this.directory_entries++;
        yield {
          path: resolve(path, entry.name),
          directory: entry.isDirectory(),
          file: entry.isFile(),
        };
      }
      // Do not peek one more entry to decide whether the directory was exhausted.
      this.reason("directory_limit");
    } finally {
      await dir.close();
    }
  }
}
export async function within(path: string, roots: string[]): Promise<string> {
  let p;
  try {
    p = await realpath(path);
  } catch {
    return fail("source_unavailable");
  }
  if (
    !roots.some((root) => {
      const r = relative(root, p);
      return r === "" || (!r.startsWith("..") && !isAbsolute(r));
    })
  )
    fail("out_of_root");
  return p;
}
export function evidence(
  snapshot: Snapshot,
  record: RecordRef,
  provenance = "original_event",
  call_index?: number,
  nested_id?: string,
): EvidenceRef {
  const entry = snapshot.source.host === "pi" ? record.value.id : record.value.step_index;
  const blocks = record.value.message?.content;
  const call =
    snapshot.source.host === "pi" && call_index !== undefined && Array.isArray(blocks)
      ? blocks.filter((b: unknown) => object(b) && b.type === "toolCall")[call_index]
      : undefined;
  return {
    source: snapshot.source,
    entry,
    line: record.line,
    byte_start: record.byte_start,
    byte_end: record.byte_end,
    provenance,
    ...(call_index !== undefined ? { call_index } : {}),
    ...(callId(call?.id) ? { call_id: call.id } : {}),
    ...(nested_id ? { nested_id } : {}),
    ...(snapshot.source.host === "pi"
      ? {
          uri: `pi-history:v1/${encodeURIComponent(snapshot.source.session_id ?? "unknown")}/${encodeURIComponent(entry)}`,
        }
      : {}),
  };
}
export function toolName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  if (evidenceToolNames.has(value)) return value;
  for (const base of evidenceToolNames)
    for (const namespace of ["context", "context_context"])
      for (const separator of ["_", "__", ":", "/"])
        if (
          value === namespace + separator + base ||
          value === `mcp${separator}${namespace}${separator}${base}`
        )
          return base;
}
export function operation(
  tool: string,
  args: unknown,
  selected: string | null | undefined,
  project: string,
): Native {
  const a = object(args) ? args : undefined;
  const owners: string[] = [];
  const add = (v: unknown) => {
    if (uuid(v) && !owners.includes(v)) owners.push(v);
  };
  if (a) {
    if (/^context_project_(record|checkpoint|artifact|tighten|ack)$/.test(tool)) add(a.id);
    if (tool === "context_project") {
      if (["get", "resume", "read"].includes(a.action)) add(a.selector);
      if (["update", "read_question"].includes(a.action)) add(a.id);
    }
    if (["context_project_search", "context_search"].includes(tool)) add(a.selector);
    if (tool === "context_document") add(a.id);
    if (tool === "context_session") {
      if (a.action === "attach") add(a.selector);
      if (a.action === "acknowledge") add(a.id);
    }
    if (tool === "context_discovery" && a.action === "search") add(a.scope_project_id);
    if (tool === "context") {
      if (a.action === "attach" || (a.action === "read" && a.kind === "project")) add(a.selector);
      if (a.action === "search") add(a.scope_project_id);
      // `id` identifies knowledge, never a project (see validateContextInput).
    }
    if (tool === "context_link") {
      add(a.project_id);
      for (const key of ["from", "to", "endpoint"]) if (a[key]?.kind === "project") add(a[key].id);
    }
  }
  const action =
    typeof a?.action === "string" && operations[tool]?.includes(a.action) ? a.action : undefined;
  return {
    tool,
    ...(action ? { action } : {}),
    arguments_available: !!a,
    ...(a ? { arguments_bytes: Buffer.byteLength(JSON.stringify(a)) } : {}),
    ...(typeof a?.expected_version === "string" &&
    /^artifacts\/[a-f0-9-]{36}-\d+\.md$/.test(a.expected_version)
      ? { expected_version: a.expected_version }
      : {}),
    ...(a && Number.isSafeInteger(a.expected_revision) && a.expected_revision >= 0
      ? { expected_revision: a.expected_revision }
      : {}),
    ...(a && Number.isSafeInteger(a.limit) && a.limit > 0 ? { limit: a.limit } : {}),
    selected_owner:
      selected === project ? project : selected ? "other" : selected === null ? null : "unknown",
    requested_owner: owners.includes(project) ? project : owners.length ? "other" : "unknown",
    attribution: !a
      ? "unknown"
      : owners.length
        ? owners.includes(project)
          ? "explicit_project"
          : "explicit_other"
        : selected === project
          ? "selected_project"
          : "unknown",
    ...(typeof a?.offset === "number" && Number.isSafeInteger(a.offset) && a.offset >= 0
      ? { offset: a.offset }
      : {}),
    ...(uuid(a?.artifact_id) ? { artifact_id: a.artifact_id } : {}),
    ...(a && Number.isSafeInteger(a.revision) ? { revision: a.revision } : {}),
  };
}
export function fingerprint(value: Native): string {
  const canonical = (v: any, root = false): any =>
    Array.isArray(v)
      ? v.map((x) => canonical(x))
      : object(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .filter(
                (k) =>
                  !(root && k === "parentId") &&
                  !(root && k === "firstKeptEntryId" && value.type === "compaction"),
              )
              .map((k) => [k, canonical(v[k])]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(canonical(value, true)))
    .digest("hex");
}
export function windowed(timestamp: unknown, since?: number, until?: number): boolean {
  const time = instant(timestamp);
  if (time === undefined && since === undefined && until === undefined) return true;
  return (
    time !== undefined &&
    (since === undefined || time >= since) &&
    (until === undefined || time < until)
  );
}
export function pageOutput(
  envelope: Native,
  key: string,
  rows: unknown[],
  offset: number,
  limit: number,
  max: number,
): string {
  envelope[key] = [];
  const discovery = key === "candidates";
  envelope.next_event_offset = null;
  const fits = () => Buffer.byteLength(JSON.stringify(envelope) + "\n") <= max;
  if (!fits()) fail("output_budget_insufficient");
  for (let i = offset; i < Math.min(rows.length, offset + limit); i++) {
    envelope[key].push(rows[i]);
    envelope.next_event_offset = !discovery && i + 1 < rows.length ? i + 1 : null;
    if (!fits()) {
      envelope[key].pop();
      if (!envelope[key].length) fail("output_budget_insufficient");
      envelope.next_event_offset = discovery ? null : i;
      envelope.coverage.reasons.push("output_limit");
      envelope.status = "partial";
      break;
    }
  }
  if (offset + envelope[key].length < rows.length) {
    envelope.next_event_offset = discovery ? null : offset + envelope[key].length;
    if (!envelope.coverage.reasons.includes("output_limit"))
      envelope.coverage.reasons.push("output_limit");
    envelope.status = "partial";
  }
  if (!fits()) fail("output_budget_insufficient");
  return JSON.stringify(envelope) + "\n";
}
