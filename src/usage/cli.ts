import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import {
  Budget,
  callId,
  defaults,
  evidence,
  fail,
  instant,
  nativeId,
  object,
  pageOutput,
  SafeError,
  sourceRef,
  uuid,
  windowed,
  within,
} from "./evidence.ts";
import type { Fact, Limits, Native, Parsed, SourceRef } from "./evidence.ts";
import { origins, parsePi, piField } from "./pi.ts";
import { agyField, parseAgy } from "./antigravity.ts";

function argumentsFor(argv: string[]): {
  command: string;
  flags: Map<string, string[]>;
  limits: Limits;
} {
  const command = argv[0];
  if (!["discover", "analyze", "read"].includes(command)) fail("invalid_command");
  const common = Object.keys(defaults);
  const allowed =
    command === "discover"
      ? ["host", "project", "root", "transcript-root", "limit"]
      : command === "analyze"
        ? [
            "project",
            "source",
            "parent",
            "leaf",
            "all-branches",
            "since",
            "until",
            "event-offset",
            "limit",
          ]
        : ["source", "entry", "field", "call-index", "nested-id", "offset", "limit"];
  const flags = new Map<string, string[]>();
  for (let i = 1; i < argv.length; i++) {
    const key = argv[i].startsWith("--") ? argv[i].slice(2) : "";
    if (![...common, ...allowed].includes(key)) fail("invalid_flag");
    const value = key === "all-branches" ? "true" : argv[++i];
    if (value === undefined || value.startsWith("--")) fail("missing_flag_value");
    if (flags.has(key) && !["root", "transcript-root", "source", "parent"].includes(key))
      fail("duplicate_flag");
    flags.set(key, [...(flags.get(key) ?? []), value]);
  }
  const limits = { ...defaults };
  for (const key of common)
    if (flags.has(key)) limits[key as keyof Limits] = integer(flags.get(key)![0], 1);
  return { command, flags, limits };
}
function integer(value: string, min: number): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min)
    fail("invalid_integer");
  return Number(value);
}
async function rootsFor(values: string[]): Promise<string[]> {
  if (!values.length || values.some((v) => !isAbsolute(v))) fail("invalid_roots");
  const roots = [];
  for (const value of values) {
    try {
      roots.push(await realpath(value));
    } catch {
      fail("root_unavailable");
    }
  }
  return roots;
}
function parse(
  snapshot: Awaited<ReturnType<Budget["snapshot"]>>,
  project: string,
  options: { leaf?: string; allBranches?: boolean } = {},
): Parsed {
  return snapshot.source.host === "pi"
    ? parsePi(snapshot, project, options)
    : parseAgy(snapshot, project);
}
function tally(rows: Native[], field: string): Native {
  const counts: Native = {};
  for (const row of rows) {
    const key = row[field] ?? "unknown";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
function summarizeUsage(rows: Fact[]): Native[] {
  const groups = new Map<string, Native>();
  for (const row of rows) {
    const metadata = {
      host: row.evidence.source.host,
      category: row.category,
      provider: row.provider,
      model: row.model,
      selected_owner: row.selected_owner,
      cost_provenance: row.cost_provenance,
      component_cost_provenance: row.component_cost_provenance,
    };
    const key = JSON.stringify(metadata);
    const group = groups.get(key) ?? {
      ...metadata,
      records: 0,
      amounts: {},
      fields_recorded: {},
      duration_records: 0,
      ...(object(row.cost) ? { cost: {} } : { cost: "unavailable" }),
    };
    group.records++;
    for (const [k, v] of Object.entries(row.amounts ?? {})) {
      group.amounts[k] = (group.amounts[k] ?? 0) + Number(v);
      group.fields_recorded[k] = (group.fields_recorded[k] ?? 0) + 1;
    }
    if (row.duration_ms !== undefined) group.duration_records++;
    if (object(row.cost))
      for (const [k, v] of Object.entries(row.cost))
        group.cost[k] = (group.cost[k] ?? 0) + Number(v);
    groups.set(key, group);
  }
  return [...groups.values()];
}
export async function main(argv = process.argv.slice(2)): Promise<string> {
  const { command, flags, limits } = argumentsFor(argv);
  const one = (key: string) => flags.get(key)?.[0];
  const many = (key: string) => flags.get(key) ?? [];
  const budget = new Budget(limits);
  const project = one("project");
  if (command !== "read" && !uuid(project)) fail("invalid_project");
  const envelope: Native = {
    schema_version: 1,
    status: "complete",
    scope: { command, ...(project ? { project } : {}) },
    sources: [],
    coverage: { reasons: [], consumed: {} },
    counts: {},
    usage: [],
  };
  const finish = (key: string, rows: unknown[], offset: number, limit: number) => {
    envelope.coverage.reasons = [...new Set([...envelope.coverage.reasons, ...budget.reasons])];
    envelope.status = envelope.coverage.reasons.length ? "partial" : "complete";
    envelope.coverage.consumed = {
      directory_entries: budget.directory_entries,
      files: budget.files,
      bytes: budget.bytes,
      records: budget.records,
    };
    envelope.coverage.limits = limits;
    const skipped = [...budget.cache.values()].flatMap((snapshot) =>
      snapshot.skipped.map((row) => ({ path: snapshot.source.path, ...row })),
    );
    envelope.coverage.skipped = skipped.slice(0, 20);
    if (skipped.length > 20) {
      envelope.coverage.reasons.push("skipped_details_limit");
      envelope.status = "partial";
    }
    return pageOutput(envelope, key, rows, offset, limit, limits["max-output-bytes"]);
  };
  if (command === "discover") {
    const host = one("host");
    if (host !== "pi" && host !== "agy") fail("invalid_host");
    const roots = await rootsFor(many("root"));
    const transcriptRoots = host === "agy" ? await rootsFor(many("transcript-root")) : [];
    envelope.scope = {
      ...envelope.scope,
      host,
      roots,
      ...(host === "agy" ? { transcript_roots: transcriptRoots } : {}),
      branch: "all_stored_branches",
    };
    const candidates: Native[] = [];
    const visited = new Set<string>();
    const examine = async (path: string, binding?: Native) => {
      try {
        const canonical = await within(path, host === "pi" ? roots : transcriptRoots);
        if (visited.has(canonical)) {
          if (binding) budget.reason("duplicate_registry_locator");
          return;
        }
        visited.add(canonical);
        const snapshot = await budget.snapshot(canonical, host);
        if (binding) {
          snapshot.source.identity_basis = "agy_registry_binding";
          snapshot.source.session_id = binding.session_id;
        }
        const p = parse(snapshot, project!, { allBranches: true });
        envelope.coverage.reasons.push(...p.reasons);
        const current = binding?.selected === project;
        const bases = [...new Set(p.associations.map((a) => a.basis))];
        if (current) bases.push("current_registry_binding");
        // AGY registry rows are candidates even without a historic association.
        if (host === "agy" || bases.length)
          candidates.push({
            source: snapshot.source,
            association: bases,
            current_binding: binding
              ? current
                ? "project"
                : binding.selected === null
                  ? "detached"
                  : "other"
              : undefined,
            association_scope: "all_stored_branches",
            operations: p.events.filter((e) => e.context_operation).length,
            formats: [
              ...new Set(p.events.filter((e) => e.unit === "saved_load").map((e) => e.format)),
            ],
            coverage: { status: p.reasons.length ? "partial" : "complete", reasons: p.reasons },
          });
      } catch (error) {
        if (error instanceof SafeError) budget.reason(error.message);
        else budget.reason("source_unavailable");
      }
    };
    for (const root of roots)
      for await (const item of budget.directory(root)) {
        if (host === "pi") {
          if (item.file && item.path.endsWith(".jsonl")) await examine(item.path);
          else if (item.directory)
            for await (const child of budget.directory(item.path))
              if (child.file && child.path.endsWith(".jsonl")) await examine(child.path);
        } else if (
          item.file &&
          item.path.endsWith(".json") &&
          !item.path.split("/").at(-1)!.startsWith("_active_")
        ) {
          try {
            const path = await within(item.path, roots);
            const metadata = await budget.snapshot(path, "agy", undefined, true);
            envelope.coverage.reasons.push(...metadata.reasons);
            const binding = metadata.records[0]?.value;
            if (
              metadata.records.length !== 1 ||
              !binding ||
              binding.version !== 1 ||
              !nativeId(binding.session_id) ||
              !(binding.selected === null || uuid(binding.selected)) ||
              typeof binding.transcript_path !== "string" ||
              !isAbsolute(binding.transcript_path)
            ) {
              budget.reason("invalid_registry_record");
              continue;
            }
            await examine(binding.transcript_path, binding);
          } catch (error) {
            budget.reason(error instanceof SafeError ? error.message : "registry_unavailable");
          }
        }
      }
    envelope.counts = {
      candidates: candidates.length,
      associated_candidates: candidates.filter((c) => c.association.length).length,
    };
    return finish("candidates", candidates, 0, one("limit") ? integer(one("limit")!, 1) : 20);
  }
  const selected = many("source").map(sourceRef);
  const parents = many("parent").map(sourceRef);
  if (!selected.length || (command === "read" && selected.length !== 1)) fail("invalid_sources");
  // Validate the entire invocation's pins before any measurement can be returned.
  const pins = new Map<string, SourceRef>();
  for (const pin of [...selected, ...parents]) {
    const prior = pins.get(pin.path);
    if (
      prior &&
      [
        "host",
        "snapshot_bytes",
        "sha256",
        "file_size_at_capture",
        "identity_basis",
        "session_id",
      ].some((key) => (prior as Native)[key] !== (pin as Native)[key])
    )
      fail("conflicting_pins");
    pins.set(pin.path, pin);
  }
  for (const pin of pins.values()) await budget.snapshot(pin.path, pin.host, pin);
  const targets = [...new Map(selected.map((p) => [p.path, p])).values()];
  envelope.sources = targets;
  envelope.parent_sources = [...new Map(parents.map((p) => [p.path, p])).values()];
  envelope.scope.sources = targets.map((s) => ({ host: s.host, path: s.path }));
  if (command === "read") {
    const source = selected[0];
    const entry = one("entry");
    if (entry === undefined || !nativeId(entry)) fail("invalid_entry");
    const field = one("field") ?? "text";
    if (!["text", "arguments"].includes(field)) fail("invalid_field");
    const callIndex = one("call-index") === undefined ? undefined : integer(one("call-index")!, 0);
    const nestedId = one("nested-id");
    if (nestedId !== undefined && (!callId(nestedId) || source.host !== "pi"))
      fail("invalid_nested_id");
    if (
      field === "arguments"
        ? Number(callIndex !== undefined) + Number(nestedId !== undefined) !== 1
        : callIndex !== undefined || nestedId !== undefined
    )
      fail("invalid_call_selector");
    const offset = one("offset") ? integer(one("offset")!, 0) : 0;
    const limit = one("limit") ? integer(one("limit")!, 1) : 2000;
    if (limit > 12000) fail("invalid_limit");
    const snapshot = budget.cache.get(source.path)!;
    const page =
      source.host === "pi"
        ? piField(snapshot, entry, field, callIndex, nestedId)
        : agyField(snapshot, entry, field, callIndex);
    envelope.coverage.reasons.push(...snapshot.reasons);
    if (page.truncated_by_host) envelope.coverage.reasons.push("host_truncated");
    const text = page.value?.slice(offset, offset + limit);
    const record = snapshot.records.find((r) =>
      source.host === "pi" ? r.value.id === entry : r.value.step_index === Number(entry),
    );
    envelope.read = {
      evidence: record
        ? evidence(snapshot, record, page.provenance, callIndex, nestedId)
        : undefined,
      entry,
      field,
      ...(callIndex !== undefined ? { call_index: callIndex } : {}),
      ...(nestedId ? { nested_id: nestedId } : {}),
      status: page.value === undefined ? "unavailable" : "available",
      provenance: page.provenance,
      truncated_by_host: page.truncated_by_host,
      truncated_locally: page.value !== undefined && offset + limit < page.value.length,
      offset,
      next_offset:
        page.value !== undefined && offset + limit < page.value.length ? offset + limit : null,
      ...(text !== undefined ? { text } : {}),
    };
    return finish("events", [], 0, 1);
  }
  const leaf = one("leaf");
  if (
    leaf &&
    (!nativeId(leaf) ||
      targets.length !== 1 ||
      targets[0].host !== "pi" ||
      flags.has("all-branches"))
  )
    fail("invalid_leaf");
  if (flags.has("all-branches") && targets.some((s) => s.host !== "pi"))
    fail("invalid_branch_scope");
  const since = one("since") === undefined ? undefined : instant(one("since"));
  const until = one("until") === undefined ? undefined : instant(one("until"));
  if (
    (flags.has("since") && since === undefined) ||
    (flags.has("until") && until === undefined) ||
    (since !== undefined && until !== undefined && since >= until)
  )
    fail("invalid_window");
  envelope.scope = {
    ...envelope.scope,
    branch: leaf ?? (flags.has("all-branches") ? "all_stored_branches" : "default_snapshot_leaf"),
    since: one("since") ?? null,
    until: one("until") ?? null,
  };
  const parsed = [...pins.values()].map((pin) =>
    parse(budget.cache.get(pin.path)!, project!, {
      allBranches: !targets.some((s) => s.path === pin.path) || flags.has("all-branches"),
      ...(targets.some((s) => s.path === pin.path) && leaf ? { leaf } : {}),
    }),
  );
  const cohort = new Set(targets.map((s) => s.path));
  const originMap = origins(parsed, cohort);
  const events: Fact[] = [];
  const usage: Fact[] = [];
  const newly: Fact[] = [];
  const newUsage: Fact[] = [];
  const usedEvents = new Set<string>();
  const usedUsage = new Set<string>();
  const buckets: Native = {};
  let usable = 0;
  for (const p of parsed) {
    if (!cohort.has(p.snapshot.source.path)) continue;
    if (
      p.entries.length ||
      (p.snapshot.source.host === "pi" &&
        p.header?.type === "session" &&
        p.header?.version === 3 &&
        !p.reasons.includes("unsupported_pi_version"))
    )
      usable++;
    envelope.coverage.reasons.push(...p.reasons);
    const decorate = (fact: Fact): Fact => {
      const origin =
        p.snapshot.source.host === "pi"
          ? (originMap.get(`${p.snapshot.source.path}\0${fact.evidence.entry}`) ?? {
              bucket: "unresolved",
            })
          : { bucket: "unresolved" };
      return {
        ...fact,
        origin_bucket: origin.bucket,
        ...(origin.origin ? { origin: origin.origin } : {}),
      };
    };
    for (const r of p.entries) {
      const bucket =
        p.snapshot.source.host === "pi"
          ? (originMap.get(`${p.snapshot.source.path}\0${r.value.id}`)?.bucket ?? "unresolved")
          : "unresolved";
      buckets[bucket] = (buckets[bucket] ?? 0) + 1;
    }
    for (const fact of p.events)
      if (windowed(fact.timestamp, since, until)) {
        const row = decorate(fact);
        events.push(row);
        if (["local_no_parent_declared", "new_relative_to_parent"].includes(row.origin_bucket)) {
          const origin = originMap.get(`${p.snapshot.source.path}\0${fact.evidence.entry}`)!;
          const key = `${origin.identity}\0${fact.unit}\0${fact.evidence.call_index ?? ""}\0${fact.nested_index ?? ""}`;
          if (!usedEvents.has(key)) {
            usedEvents.add(key);
            newly.push(row);
          }
        }
      }
    for (const fact of p.usage)
      if (windowed(fact.timestamp, since, until)) {
        const row = decorate(fact);
        usage.push(row);
        if (["local_no_parent_declared", "new_relative_to_parent"].includes(row.origin_bucket)) {
          const origin = originMap.get(`${p.snapshot.source.path}\0${fact.evidence.entry}`)!;
          const key = `${origin.identity}\0${fact.category}`;
          if (!usedUsage.has(key)) {
            usedUsage.add(key);
            newUsage.push(row);
          }
        }
      }
  }
  if (!usable) fail("no_usable_source");
  if (buckets.unresolved) envelope.coverage.reasons.push("new_work_origin_unresolved");
  const operations = events.filter((e) => e.context_operation);
  envelope.counts = {
    by_unit: tally(events, "unit"),
    context_operations_by_unit: tally(operations, "unit"),
    operation_attribution: tally(operations, "attribution"),
    operation_outcomes: tally(operations, "outcome"),
    context_operation_totals_known: !envelope.coverage.reasons.some(
      (reason: string) =>
        [
          "nested_capture_incomplete",
          "historical_nested_coverage_unknown",
          "operation_arguments_or_total_unknown",
          "unrecognized_host_truncation",
          "record_limit",
          "line_limit",
          "byte_limit",
          "captured_prefix_only",
          "invalid_record",
          "incomplete_tail",
          "unsupported_agy_record",
          "unsupported_pi_version",
          "unsupported_record",
          "unsupported_entry",
          "unsupported_historical_signal",
          "unsupported_tool_calls",
          "unsupported_tool_call",
          "nested_capture_unsupported",
          "duplicate_step_index",
          "duplicate_entry_id",
          "missing_or_ambiguous_parent",
          "missing_parent",
          "cyclic_parent",
          "cyclic_or_ambiguous_parent",
        ].includes(reason) ||
        ((since !== undefined || until !== undefined) && reason === "unknown_timestamp"),
    ),
    newly_performed_context_by_unit: tally(
      newly.filter((e) => e.context_operation),
      "unit",
    ),
    newly_performed_by_unit: tally(newly, "unit"),
    entry_origin_buckets: buckets,
    associations_by_basis: tally(
      parsed
        .filter((p) => cohort.has(p.snapshot.source.path))
        .flatMap((p) => p.associations)
        .filter((a) => windowed(a.timestamp, since, until)),
      "basis",
    ),
    generic_result_step_outcomes: tally(
      events.filter((e) => e.unit === "generic_result_step"),
      "outcome",
    ),
    unknown_timestamp_usage_records: parsed
      .filter((p) => cohort.has(p.snapshot.source.path))
      .flatMap((p) => p.usage)
      .filter((e) => e.timestamp === null).length,
    unknown_timestamp_events: parsed
      .filter((p) => cohort.has(p.snapshot.source.path))
      .flatMap((p) => p.events)
      .filter((e) => e.timestamp === null).length,
  };
  envelope.usage = {
    whole_window_host_recorded: summarizeUsage(usage),
    selected_project_intervals_host_recorded: summarizeUsage(
      usage.filter((row) => row.selected_owner === project),
    ),
    selected_project_intervals_basis: "branch_local_saved_pi_selection_not_causal_allocation",
    agy_selected_intervals: "unavailable",
    agy_cache_inclusion_semantics: "unverified",
    agy_cost_duration_cache_write: "unavailable_in_supported_schema",
    newly_performed: summarizeUsage(newUsage),
    allocation_to_context: "not_available",
    reasoning_is_output_subset: true,
    cacheWrite1h_is_cacheWrite_subset: true,
    nested_usage_already_in_outer_result: true,
    provenance: "host_recorded_not_invoice_verified",
    durations_are_not_wall_clock_productivity: true,
  };
  return finish(
    "events",
    events,
    one("event-offset") ? integer(one("event-offset")!, 0) : 0,
    one("limit") ? integer(one("limit")!, 1) : 50,
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((output) => process.stdout.write(output))
    .catch((error) => {
      process.stderr.write(
        JSON.stringify({
          schema_version: 1,
          error: error instanceof SafeError ? error.message : "source_unavailable",
        }) + "\n",
      );
      process.exitCode = 1;
    });
}
