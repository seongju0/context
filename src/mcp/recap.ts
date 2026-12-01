import { existsSync, readFileSync } from "node:fs";
import { orientationBundle } from "../core/projects/session.ts";
import type { RecapMarkdownInput } from "../core/projects/brief.ts";
import { recapFormat } from "../core/shared/guidance.ts";

export { recapFormat };

export type TranscriptExcerpt = {
  index: number;
  step_index?: number;
  timestamp?: string;
  kind: string;
  provenance: "historical_original" | "derived_summary";
  tool_calls?: string[];
  excerpt: string;
  truncated: boolean;
};

function unwrapUserRequest(content: string): string {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return match ? match[1].trim() : content.trim();
}

function extractGenericText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          if (obj.type === "text" && typeof obj.text === "string") return obj.text;
          if (typeof obj.content === "string") return obj.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
  }
  return "";
}

function normalizeAntigravityStep(
  parsed: Record<string, unknown>,
  lineIndex: number,
  excerptLimit: number,
): TranscriptExcerpt | undefined {
  const type = String(parsed.type);
  const source = typeof parsed.source === "string" ? parsed.source : "";
  // Never leak system prompts, injected hidden messages, or private thinking blocks.
  if (type === "SYSTEM_MESSAGE" || source === "SYSTEM") return undefined;

  const stepIndex = typeof parsed.step_index === "number" ? parsed.step_index : undefined;
  const timestamp = typeof parsed.created_at === "string" ? parsed.created_at : undefined;
  const truncatedByTranscript =
    Array.isArray(parsed.truncated_fields) && parsed.truncated_fields.includes("content");

  if (type === "USER_INPUT") {
    const text = typeof parsed.content === "string" ? unwrapUserRequest(parsed.content) : "";
    if (!text) return undefined;
    return {
      index: lineIndex,
      ...(stepIndex !== undefined ? { step_index: stepIndex } : {}),
      ...(timestamp ? { timestamp } : {}),
      kind: "user",
      provenance: "historical_original",
      excerpt: text.slice(0, excerptLimit),
      truncated: truncatedByTranscript || text.length > excerptLimit,
    };
  }

  if (type === "PLANNER_RESPONSE") {
    const content = typeof parsed.content === "string" ? parsed.content.trim() : "";
    const toolCalls = Array.isArray(parsed.tool_calls)
      ? parsed.tool_calls
          .map((call) =>
            call &&
            typeof call === "object" &&
            typeof (call as Record<string, unknown>).name === "string"
              ? String((call as Record<string, unknown>).name)
              : "",
          )
          .filter(Boolean)
      : [];
    const text = content || (toolCalls.length ? `Tool calls: ${toolCalls.join(", ")}` : "");
    if (!text) return undefined;
    return {
      index: lineIndex,
      ...(stepIndex !== undefined ? { step_index: stepIndex } : {}),
      ...(timestamp ? { timestamp } : {}),
      kind: toolCalls.length && !content ? "assistant_tool_call" : "assistant",
      provenance: "historical_original",
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      excerpt: text.slice(0, excerptLimit),
      truncated: truncatedByTranscript || text.length > excerptLimit,
    };
  }

  if (type === "GENERIC") {
    const content = typeof parsed.content === "string" ? parsed.content.trim() : "";
    if (!content) return undefined;
    return {
      index: lineIndex,
      ...(stepIndex !== undefined ? { step_index: stepIndex } : {}),
      ...(timestamp ? { timestamp } : {}),
      kind: "tool_result",
      provenance: "historical_original",
      excerpt: content.slice(0, excerptLimit),
      truncated: truncatedByTranscript || content.length > excerptLimit,
    };
  }

  if (type.includes("SUMMARY") || type.includes("COMPACT")) {
    const text = extractGenericText(parsed.summary ?? parsed.content).trim();
    if (!text) return undefined;
    return {
      index: lineIndex,
      ...(stepIndex !== undefined ? { step_index: stepIndex } : {}),
      ...(timestamp ? { timestamp } : {}),
      kind: type.toLowerCase(),
      provenance: "derived_summary",
      excerpt: text.slice(0, excerptLimit),
      truncated: truncatedByTranscript || text.length > excerptLimit,
    };
  }

  return undefined;
}

/** Best-effort bounded excerpts from Antigravity's transcript.jsonl (with generic JSONL fallback). */
export function readTranscriptExcerpts(
  transcriptPath?: string,
  entryLimit = 12,
  excerptLimit = 1000,
): TranscriptExcerpt[] {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  let lines: string[];
  try {
    lines = readFileSync(transcriptPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
  } catch {
    return [];
  }
  const results: TranscriptExcerpt[] = [];
  for (let i = lines.length - 1; i >= 0 && results.length < entryLimit; i--) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (typeof parsed.type === "string" && typeof parsed.step_index === "number") {
      const normalized = normalizeAntigravityStep(parsed, i, excerptLimit);
      if (normalized) results.push(normalized);
      continue;
    }
    const role =
      typeof parsed.role === "string"
        ? parsed.role
        : typeof parsed.type === "string"
          ? parsed.type
          : "";
    if (!role || role === "system" || role === "thinking") continue;
    const text = extractGenericText(
      parsed.content ?? parsed.message ?? parsed.text ?? parsed.summary,
    ).trim();
    if (!text) continue;
    results.push({
      index: i,
      kind: role,
      provenance:
        role.includes("summary") || role.includes("compaction")
          ? "derived_summary"
          : "historical_original",
      excerpt: text.slice(0, excerptLimit),
      truncated: text.length > excerptLimit,
    });
  }
  results.reverse();
  return results;
}

export async function mcpRecap(
  root: string,
  selected: string | null | undefined,
  sessionId: string,
  transcriptPath?: string,
): Promise<RecapMarkdownInput> {
  if (!selected) {
    return {
      attached: false,
      selected: null,
      message: "No project attached. Recap does not search, create or attach an owner.",
    };
  }
  const orientation = await orientationBundle(root, selected);
  const entryLimit = 12;
  const excerptLimit = 1000;
  const entries = readTranscriptExcerpts(transcriptPath, entryLimit, excerptLimit);
  const { selected: selectedId, ...restOrientation } = orientation;
  return {
    attached: true,
    selected: selectedId,
    session_evidence: {
      session_id: sessionId,
      transcript_available: Boolean(transcriptPath && existsSync(transcriptPath)),
      entry_limit: entryLimit,
      excerpt_chars: excerptLimit,
      coverage: entries.length
        ? "Bounded sample from recent conversation transcript. Thinking, system messages and image bytes are excluded. Combine with current conversation."
        : "No conversation transcript excerpts were loaded; rely on current conversation alongside saved project context.",
      entries,
    },
    synthesis_contract: recapFormat,
    grounding_note:
      "Current saved active context: selected and direct-grounding Brief bodies are included; topic/archive bodies were not read. Document descriptors are metadata and pinned read targets, not evidence that their bodies were consulted. Reading this result does not refresh the loaded brief, acknowledge bookkeeping or clear drift. Saved snapshots are evidence, not current external verification or proof of completion.",
    ...restOrientation,
  };
}
