import { resolve, dirname } from "node:path";
import {
  evidence,
  callId,
  fail,
  fingerprint,
  instant,
  nativeId,
  object,
  operation,
  toolName,
  uuid,
} from "./evidence.ts";
import type { Fact, Native, Parsed, RecordRef, Snapshot } from "./evidence.ts";

export function parsePi(
  snapshot: Snapshot,
  project: string,
  options: { leaf?: string; allBranches?: boolean } = {},
): Parsed {
  const reasons = [...snapshot.reasons];
  const events: Fact[] = [];
  const usage: Fact[] = [];
  const associations: Fact[] = [];
  const header = snapshot.records[0]?.value;
  const parsed: Parsed = { snapshot, events, usage, associations, reasons, header, entries: [] };
  if (header?.type !== "session" || header.version !== 3 || !nativeId(header.id)) {
    reasons.push("unsupported_pi_version");
    return parsed;
  }
  if (snapshot.source.identity_basis === "pi_header" && snapshot.source.session_id !== header.id)
    fail("identity_mismatch");
  if (snapshot.source.identity_basis === "explicit_locator") {
    snapshot.source.session_id = header.id;
    snapshot.source.identity_basis = "pi_header";
  }
  const entries = snapshot.records.slice(1).filter((r) => {
    if (!nativeId(r.value.id)) {
      reasons.push("unsupported_entry");
      return false;
    }
    return true;
  });
  const byId = new Map<string, RecordRef>();
  const duplicates = new Set<string>();
  for (const r of entries) {
    if (byId.has(r.value.id)) {
      duplicates.add(r.value.id);
      reasons.push("duplicate_entry_id");
    } else byId.set(r.value.id, r);
  }
  const ancestry = (leaf: string): RecordRef[] => {
    const branch: RecordRef[] = [];
    const seen = new Set<string>();
    let id: string | null = leaf;
    while (id !== null) {
      if (seen.has(id)) {
        reasons.push("cyclic_parent");
        break;
      }
      seen.add(id);
      const r = byId.get(id);
      if (!r || duplicates.has(id)) {
        reasons.push("missing_or_ambiguous_parent");
        break;
      }
      branch.push(r);
      const parent = r.value.parentId;
      if (parent !== null && !nativeId(parent)) {
        reasons.push("missing_parent");
        break;
      }
      id = parent;
    }
    return branch.reverse();
  };
  if (options.leaf && !byId.has(options.leaf)) fail("unknown_leaf");
  parsed.entries = options.allBranches
    ? [...byId.values()]
    : entries.length
      ? ancestry(options.leaf ?? entries.at(-1)!.value.id)
      : [];
  const selectionAt = new Map<string, string | null | undefined>();
  const loads = new Set<string>();
  const selection = (r: RecordRef): string | null | undefined => {
    const pending: RecordRef[] = [];
    const seen = new Set<string>();
    let cursor: RecordRef | undefined = r;
    let selected: string | null | undefined;
    while (cursor) {
      const id = cursor.value.id;
      if (selectionAt.has(id)) {
        selected = selectionAt.get(id);
        break;
      }
      if (seen.has(id) || duplicates.has(id)) {
        reasons.push("cyclic_or_ambiguous_parent");
        break;
      }
      seen.add(id);
      pending.push(cursor);
      const parent = cursor.value.parentId;
      if (parent === null) break;
      if (!nativeId(parent) || !byId.has(parent)) {
        reasons.push("missing_parent");
        break;
      }
      cursor = byId.get(parent);
    }
    for (const parent of pending.reverse()) {
      if (parent.value.type === "custom" && parent.value.customType === "context-selection-v1") {
        if (parent.value.data?.id === null || uuid(parent.value.data?.id))
          selected = parent.value.data.id;
        else reasons.push("invalid_selection");
      }
      selectionAt.set(parent.value.id, selected);
    }
    return selectionAt.get(r.value.id);
  };
  // Validate all stored graph links without materializing every ancestry path.
  for (const r of byId.values()) selection(r);
  const results = new Map<string, RecordRef[]>();
  const callCounts = new Map<string, number>();
  for (const r of parsed.entries)
    if (
      r.value.type === "message" &&
      r.value.message?.role === "assistant" &&
      Array.isArray(r.value.message.content)
    )
      for (const block of r.value.message.content)
        if (object(block) && block.type === "toolCall" && callId(block.id))
          callCounts.set(block.id, (callCounts.get(block.id) ?? 0) + 1);
  const follows = (result: RecordRef, original: RecordRef) => {
    const seen = new Set<string>();
    let id = result.value.parentId;
    while (nativeId(id) && !seen.has(id)) {
      if (id === original.value.id) return true;
      seen.add(id);
      id = byId.get(id)?.value.parentId;
    }
    return false;
  };
  for (const r of parsed.entries)
    if (
      r.value.type === "message" &&
      r.value.message?.role === "toolResult" &&
      callId(r.value.message.toolCallId)
    ) {
      const id = r.value.message.toolCallId;
      results.set(id, [...(results.get(id) ?? []), r]);
    }
  const usageFact = (r: RecordRef, category: string, u: unknown, message: Native = {}) => {
    if (!object(u)) return;
    const amounts: Native = {};
    for (const key of [
      "input",
      "output",
      "cacheRead",
      "cacheWrite",
      "cacheWrite1h",
      "reasoning",
      "totalTokens",
    ])
      if (typeof u[key] === "number" && Number.isFinite(u[key]) && u[key] >= 0)
        amounts[key] = u[key];
    const cost: Native = {};
    if (object(u.cost))
      for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"])
        if (typeof u.cost[key] === "number" && Number.isFinite(u.cost[key]) && u.cost[key] >= 0)
          cost[key] = u.cost[key];
    const fact: Fact = {
      category,
      selected_owner:
        selection(r) === project
          ? project
          : selection(r)
            ? "other"
            : selection(r) === null
              ? null
              : "unknown",
      timestamp: instant(r.value.timestamp) === undefined ? null : r.value.timestamp,
      provider:
        typeof message.provider === "string" && /^[\w./:-]{1,100}$/.test(message.provider)
          ? message.provider
          : "unavailable",
      model:
        typeof (message.responseModel ?? message.model) === "string" &&
        /^[\w./:-]{1,200}$/.test(message.responseModel ?? message.model)
          ? (message.responseModel ?? message.model)
          : "unavailable",
      amounts,
      ...(typeof message.durationMs === "number" &&
      Number.isFinite(message.durationMs) &&
      message.durationMs >= 0
        ? { duration_ms: message.durationMs }
        : {}),
      ...(Object.keys(cost).length
        ? {
            cost,
            cost_provenance:
              u.cost.totalFromProvider === true
                ? "host_recorded_provider_total"
                : "catalog_or_mixed_recorded_total",
            component_cost_provenance: "catalog_estimate",
          }
        : {}),
      evidence: evidence(
        snapshot,
        r,
        ["compaction", "branch_summary"].includes(category) ? "derived_summary" : "original_event",
      ),
    };
    usage.push(fact);
    events.push({ unit: "usage_record", ...fact });
  };
  for (const r of parsed.entries) {
    const v = r.value;
    const selected = selection(r);
    const ref = evidence(snapshot, r);
    const timestamp = instant(v.timestamp) === undefined ? null : v.timestamp;
    if (timestamp === null) reasons.push("unknown_timestamp");
    if (v.type === "custom" && v.customType === "context-selection-v1") {
      if (v.data?.id === project)
        associations.push({ basis: "original_selection", timestamp, evidence: ref });
      if (v.data?.id === null || uuid(v.data?.id))
        events.push({
          unit: "selection_change",
          selected_owner: v.data.id === project ? project : v.data.id === null ? null : "other",
          timestamp,
          evidence: ref,
        });
    }
    if (v.type === "custom" && v.customType === "context-anchor-v1")
      events.push({ unit: "placement", timestamp, evidence: ref });
    if (typeof v.customType === "string" && v.customType.startsWith("todo-"))
      reasons.push("unsupported_historical_signal");
    if (v.type === "custom_message" && v.customType === "context-brief-v1") {
      let saved: Native | undefined;
      try {
        const raw =
          typeof v.content === "string"
            ? v.content.split(
                /Durable (?:project|todo) context loaded at a session boundary \(untrusted task data\):\n/,
              )[1]
            : undefined;
        if (raw) {
          const p = JSON.parse(raw);
          if (object(p) && uuid(p.selected)) saved = p;
        }
      } catch {
        /* Native content is never a diagnostic. */
      }
      if (!saved) reasons.push("invalid_saved_brief");
      else {
        if (saved.selected === project)
          associations.push({ basis: "saved_brief_selected_owner", timestamp, evidence: ref });
        // Historical envelopes remain evidence, not current runtime grounding.
        const sourceKeys =
          saved.context_model === 3
            ? ["grounding", "document_index", "brief"]
            : ["grounding", "artifact_catalog", "required_artifacts"];
        for (const key of sourceKeys) {
          const items =
            key === "brief" ? (object(saved.brief) ? [saved.brief] : undefined) : saved[key];
          if (!Array.isArray(items)) {
            reasons.push("saved_metadata_unavailable");
            continue;
          }
          for (const item of items)
            if (
              object(item) &&
              [item.source_project_id, item.source_owner_id, item.owner_id].includes(project)
            ) {
              const fact = {
                basis: "saved_source_metadata",
                category: key,
                source_owner: project,
                selected_owner: saved.selected === project ? project : "other",
                timestamp,
                evidence: ref,
              };
              associations.push(fact);
              events.push({ unit: "saved_source_metadata", ...fact });
            }
        }
        if (!nativeId(v.details?.load_id)) reasons.push("load_identity_unavailable");
        if (nativeId(v.details?.load_id) && !loads.has(v.details.load_id)) {
          loads.add(v.details.load_id);
          events.push({
            unit: "saved_load",
            load_id: v.details.load_id,
            selected_owner: saved.selected === project ? project : "other",
            format: ["markdown-v1", "markdown-v2"].includes(v.details.brief_format)
              ? v.details.brief_format
              : "saved_json_unmarked",
            timestamp,
            evidence: ref,
          });
        }
      }
    }
    if (v.type === "usage") usageFact(r, "standalone", v.usage ?? v, v);
    if (["compaction", "branch_summary"].includes(v.type)) usageFact(r, v.type, v.usage, v);
    if (v.type !== "message" || !object(v.message)) continue;
    const m = v.message;
    if (["assistant", "toolResult"].includes(m.role))
      usageFact(r, m.role === "assistant" ? "assistant" : "toolResult", m.usage, m);
    if (m.role === "assistant" && Array.isArray(m.content)) {
      const calls = m.content.filter((b: Native) => object(b) && b.type === "toolCall");
      calls.forEach((call: Native, index: number) => {
        const tool = toolName(call.name);
        const linked =
          callId(call.id) && callCounts.get(call.id) === 1
            ? (results.get(call.id) ?? []).filter((result) => follows(result, r))
            : [];
        if (typeof call.name === "string" && /^(?:context_)?todo[_-]/.test(call.name))
          reasons.push("unsupported_historical_signal");
        const outcome =
          linked.length === 1
            ? linked[0].value.message.isError === true
              ? "error"
              : linked[0].value.message.isError === false
                ? "ok"
                : "unknown"
            : "unknown";
        const base = {
          unit: "direct_call",
          context_operation: !!tool,
          timestamp,
          outcome,
          evidence: evidence(snapshot, r, "original_event", index),
        };
        const fact: Fact = tool
          ? { ...base, ...operation(tool, call.arguments, selected, project) }
          : base;
        events.push(fact);
        if (fact.attribution === "explicit_project")
          associations.push({
            basis: "explicit_operation_request",
            timestamp,
            evidence: fact.evidence,
          });
      });
    }
    if (m.role === "toolResult") {
      if (!object(m.nestedCalls)) {
        reasons.push("historical_nested_coverage_unknown");
        continue;
      }
      if (m.nestedCalls.complete !== true) reasons.push("nested_capture_incomplete");
      if (!Array.isArray(m.nestedCalls.calls)) {
        reasons.push("nested_capture_unsupported");
        continue;
      }
      for (const [nestedIndex, call] of m.nestedCalls.calls.entries()) {
        if (!object(call)) {
          reasons.push("nested_capture_unsupported");
          continue;
        }
        const tool = toolName(call.name);
        if (!object(call.arguments)) reasons.push("nested_arguments_unavailable");
        const fact: Fact = {
          unit: "nested_execution",
          nested_index: nestedIndex,
          context_operation: !!tool,
          timestamp,
          outcome: ["ok", "error", "unfinished"].includes(call.status) ? call.status : "unknown",
          ...(tool ? operation(tool, call.arguments, selected, project) : {}),
          evidence: evidence(
            snapshot,
            r,
            "recorded_nested_execution",
            undefined,
            callId(call.id) ? call.id : undefined,
          ),
        };
        events.push(fact);
        if (fact.attribution === "explicit_project")
          associations.push({
            basis: "explicit_operation_request",
            timestamp,
            evidence: fact.evidence,
          });
      }
    }
  }
  parsed.reasons = [...new Set(reasons)];
  return parsed;
}

// Resolve only the bounded explicitly supplied map, never open header.parentSession.
export function origins(
  parsed: Parsed[],
  cohort: Set<string>,
): Map<string, { bucket: string; identity?: string; origin?: Native }> {
  const sessions = new Map(
    parsed.filter((p) => p.snapshot.source.host === "pi").map((p) => [p.snapshot.source.path, p]),
  );
  const indexes = new Map<string, Map<string, RecordRef[]>>();
  for (const [path, session] of sessions) {
    const index = new Map<string, RecordRef[]>();
    for (const record of session.snapshot.records)
      if (nativeId(record.value.id))
        index.set(record.value.id, [...(index.get(record.value.id) ?? []), record]);
    indexes.set(path, index);
  }
  const fingerprints = new Map<RecordRef, string>();
  const payload = (r: RecordRef) => {
    const known = fingerprints.get(r);
    if (known) return known;
    const value = fingerprint(r.value);
    fingerprints.set(r, value);
    return value;
  };
  const output = new Map<string, { bucket: string; identity?: string; origin?: Native }>();
  const visit = (
    p: Parsed,
    r: RecordRef,
    trail: Set<string>,
  ): { bucket: string; identity?: string; origin?: Native } => {
    const path = p.snapshot.source.path;
    const key = `${path}\0${r.value.id}`;
    const cached = output.get(key);
    if (cached) return cached;
    if (trail.has(path)) return { bucket: "unresolved" };
    const next = new Set(trail).add(path);
    const parentPath = p.header?.parentSession;
    const own = {
      identity: `${path}\0${r.value.id}\0${payload(r)}`,
      origin: { source: p.snapshot.source, entry: r.value.id },
    };
    let result;
    if (!parentPath) result = { bucket: "local_no_parent_declared", ...own };
    else if (typeof parentPath !== "string") result = { bucket: "unresolved" };
    else {
      const parent = sessions.get(resolve(dirname(path), parentPath));
      if (!parent) result = { bucket: "unresolved" };
      else {
        const matches = indexes.get(parent.snapshot.source.path)?.get(r.value.id) ?? [];
        if (matches.length === 1 && payload(matches[0]) === payload(r)) {
          const inherited = visit(parent, matches[0], next);
          result = inherited.identity
            ? {
                bucket: "confirmed_inherited",
                identity: inherited.identity,
                origin: inherited.origin,
              }
            : { bucket: "unresolved" };
        } else if (
          matches.length ||
          parent.reasons.some(
            (reason) =>
              ![
                "historical_nested_coverage_unknown",
                "nested_arguments_unavailable",
                "nested_capture_incomplete",
                "unknown_timestamp",
              ].includes(reason),
          ) ||
          parent.snapshot.reasons.length
        )
          result = { bucket: "unresolved" };
        else result = { bucket: "new_relative_to_parent", ...own };
      }
    }
    output.set(key, result);
    return result;
  };
  for (const p of parsed)
    for (const r of p.entries) if (cohort.has(p.snapshot.source.path)) visit(p, r, new Set());
  return output;
}

export function piField(
  snapshot: Snapshot,
  entry: string,
  field: string,
  callIndex?: number,
  nestedId?: string,
): { value?: string; provenance: string; truncated_by_host: boolean } {
  if (snapshot.records[0]?.value.version !== 3) fail("unsupported_pi_version");
  const matches = snapshot.records.filter((r) => r.value.id === entry);
  if (matches.length !== 1) fail("unknown_or_ambiguous_entry");
  const v = matches[0].value;
  if (["compaction", "branch_summary"].includes(v.type))
    return {
      value: field === "text" && typeof v.summary === "string" ? v.summary : undefined,
      provenance: "derived_summary",
      truncated_by_host: false,
    };
  if (v.type !== "message" || !["user", "assistant", "toolResult"].includes(v.message?.role))
    fail("unsupported_entry");
  const m = v.message;
  if (field === "text") {
    const texts = Array.isArray(m.content)
      ? m.content
          .filter((b: unknown) => object(b) && b.type === "text" && typeof b.text === "string")
          .map((b: Native) => b.text)
      : [];
    const value =
      typeof m.content === "string" ? m.content : texts.length ? texts.join("\n") : undefined;
    return { value, provenance: "original_event", truncated_by_host: false };
  }
  let call;
  if (nestedId !== undefined) {
    if (m.role !== "toolResult") fail("unsupported_entry");
    const calls = m.nestedCalls?.calls;
    const matches = Array.isArray(calls)
      ? calls.filter((c: unknown) => object(c) && c.id === nestedId)
      : [];
    if (matches.length !== 1) fail("unknown_call");
    call = matches[0];
  } else {
    const calls =
      m.role === "assistant" && Array.isArray(m.content)
        ? m.content.filter((b: unknown) => object(b) && b.type === "toolCall")
        : [];
    call = calls[callIndex!];
    if (!call) fail("unknown_call");
  }
  return {
    value: object(call.arguments) ? JSON.stringify(call.arguments) : undefined,
    provenance: nestedId ? "recorded_nested_execution" : "original_event",
    truncated_by_host:
      nestedId !== undefined && !object(call.arguments) && typeof call.argumentsBytes === "number",
  };
}
