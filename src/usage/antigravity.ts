import { evidence, fail, instant, object, operation, toolName } from "./evidence.ts";
import type { Fact, Native, Parsed, Snapshot } from "./evidence.ts";

export function truncation(
  record: Native,
  callIndex?: number,
): {
  content: boolean;
  calls: boolean;
  arguments: boolean;
  unknown: boolean;
} {
  const state = { content: false, calls: false, arguments: false, unknown: false };
  if (record.truncated_fields === undefined) return state;
  if (!Array.isArray(record.truncated_fields)) {
    state.unknown = true;
    return state;
  }
  for (const field of record.truncated_fields) {
    if (typeof field !== "string") {
      state.unknown = true;
      continue;
    }
    if (/^content(?:[.[]|$)/.test(field)) state.content = true;
    else if (field === "tool_calls") {
      state.calls = true;
      state.arguments = true;
    } else if (/^tool_calls[.[]/.test(field)) {
      const index = /^tool_calls(?:\[(\d+)\]|\.(\d+))(?:[.[]|$)/.exec(field);
      if (callIndex === undefined || !index || Number(index[1] ?? index[2]) === callIndex)
        state.arguments = true;
    } else if (/^(?:args|Arguments)(?:[.[]|$)/.test(field)) state.arguments = true;
    else state.unknown = true;
  }
  return state;
}
export function agyCall(call: Native): { tool?: string; args?: Native; wrapper: boolean } {
  if (call.name === "call_mcp_tool") {
    const a = object(call.args) ? call.args : undefined;
    if (
      !a ||
      !["context", "context_context"].includes(
        typeof a.ServerName === "string" ? a.ServerName.toLowerCase() : "",
      )
    )
      return { wrapper: true };
    return {
      tool: toolName(a.ToolName),
      args: object(a.Arguments) ? a.Arguments : undefined,
      wrapper: true,
    };
  }
  return {
    tool: toolName(call.name),
    args: object(call.args) ? call.args : undefined,
    wrapper: false,
  };
}
export function parseAgy(snapshot: Snapshot, project: string): Parsed {
  const events: Fact[] = [];
  const usage: Fact[] = [];
  const associations: Fact[] = [];
  const reasons = [...snapshot.reasons];
  const entries = [];
  const seen = new Set<number>();
  for (const r of snapshot.records) {
    const v = r.value;
    if (
      !Number.isSafeInteger(v.step_index) ||
      v.step_index < 0 ||
      ["SYSTEM", "THINK", "THINKING", "REASONING"].includes(v.source) ||
      !["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SUMMARY", "COMPACTION"].includes(v.type)
    ) {
      reasons.push("unsupported_agy_record");
      continue;
    }
    if (seen.has(v.step_index)) {
      reasons.push("duplicate_step_index");
      continue;
    }
    seen.add(v.step_index);
    entries.push(r);
    const timestamp = instant(v.created_at) === undefined ? null : v.created_at;
    if (timestamp === null) reasons.push("unknown_timestamp");
    const truncated = truncation(v);
    if (Object.values(truncated).some(Boolean))
      reasons.push(truncated.unknown ? "unrecognized_host_truncation" : "host_truncated");
    if (truncated.calls || truncated.arguments)
      reasons.push("operation_arguments_or_total_unknown");
    if (v.type === "GENERIC") {
      events.push({
        unit: "generic_result_step",
        timestamp,
        outcome: v.status === "ERROR" ? "error" : "unknown",
        evidence: evidence(snapshot, r),
      });
      continue;
    }
    if (v.type !== "PLANNER_RESPONSE") continue;
    const amounts: Native = {};
    for (const key of ["input_tokens", "cache_read_tokens", "output_tokens"])
      if (typeof v[key] === "number" && Number.isFinite(v[key]) && v[key] >= 0)
        amounts[key] = v[key];
    const usageFact: Fact = {
      category: "planner_recorded_columns",
      timestamp,
      model:
        typeof v.model === "string" && /^[\w./:-]{1,200}$/.test(v.model) ? v.model : "unavailable",
      amounts,
      cost: "unavailable",
      duration: "unavailable",
      cache_write: "unavailable",
      cache_inclusion_semantics: "unverified",
      evidence: evidence(snapshot, r),
    };
    usage.push(usageFact);
    events.push({ unit: "usage_record", ...usageFact });
    if (v.tool_calls !== undefined && !Array.isArray(v.tool_calls)) {
      reasons.push("unsupported_tool_calls");
      continue;
    }
    (v.tool_calls ?? []).forEach((call: unknown, index: number) => {
      if (!object(call)) {
        reasons.push("unsupported_tool_call");
        return;
      }
      const normalized = agyCall(call);
      const localTruncation = truncation(v, index);
      const ref = evidence(snapshot, r, "original_event", index);
      events.push({
        unit: "outer_native_call",
        context_operation: !!normalized.tool && !normalized.wrapper,
        timestamp,
        outcome: "unknown",
        ...(normalized.tool && !normalized.wrapper
          ? operation(
              normalized.tool,
              localTruncation.arguments ? undefined : normalized.args,
              undefined,
              project,
            )
          : {}),
        evidence: ref,
      });
      if (normalized.tool && normalized.wrapper)
        events.push({
          unit: "nested_context_attempt",
          context_operation: true,
          timestamp,
          outcome: "unknown",
          ...operation(
            normalized.tool,
            localTruncation.arguments ? undefined : normalized.args,
            undefined,
            project,
          ),
          evidence: ref,
        });
      if (
        normalized.tool &&
        operation(
          normalized.tool,
          localTruncation.arguments ? undefined : normalized.args,
          undefined,
          project,
        ).attribution === "explicit_project"
      )
        associations.push({ basis: "explicit_operation_request", timestamp, evidence: ref });
    });
  }
  return { snapshot, events, usage, associations, entries, reasons: [...new Set(reasons)] };
}
export function agyField(
  snapshot: Snapshot,
  entry: string,
  field: string,
  callIndex?: number,
): { value?: string; provenance: string; truncated_by_host: boolean } {
  if (!/^\d+$/.test(entry)) fail("unknown_entry");
  const matches = snapshot.records.filter((r) => r.value.step_index === Number(entry));
  if (matches.length !== 1) fail("unknown_or_ambiguous_entry");
  const v = matches[0].value;
  if (["SYSTEM", "THINK", "THINKING", "REASONING"].includes(v.source)) fail("unsupported_entry");
  if (!["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SUMMARY", "COMPACTION"].includes(v.type))
    fail("unsupported_entry");
  const t = truncation(v, callIndex);
  const provenance = ["SUMMARY", "COMPACTION"].includes(v.type)
    ? "derived_summary"
    : "original_event";
  if (field === "text")
    return {
      value: typeof v.content === "string" ? v.content : undefined,
      provenance,
      truncated_by_host: t.content || t.unknown,
    };
  if (v.type !== "PLANNER_RESPONSE") fail("unsupported_entry");
  const call = v.tool_calls?.[callIndex!];
  if (!object(call)) fail("unknown_call");
  return {
    value: object(call.args) ? JSON.stringify(call.args) : undefined,
    provenance,
    truncated_by_host: t.calls || t.arguments || t.unknown,
  };
}
