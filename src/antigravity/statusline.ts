import { readFileSync } from "node:fs";
import {
  loadSession,
  resolveReadSessionsDir,
  type SelectedProjectMeta,
  type SessionState,
} from "../adapters/mcp/session-store.ts";

export type StatusLinePayload = {
  conversation_id?: string;
  conversationId?: string;
  session_id?: string;
  context_window?: {
    context_window_size?: number;
  };
};

export type FormatOptions = {
  color?: boolean;
  maxTitleLength?: number;
};

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
} as const;

const STATUS_STYLE: Record<
  SelectedProjectMeta["status"],
  { glyph: string; label: string; color: keyof typeof ANSI }
> = {
  todo: { glyph: "○", label: "todo", color: "dim" },
  in_progress: { glyph: "▶", label: "in progress", color: "cyan" },
  done: { glyph: "✓", label: "done", color: "green" },
  canceled: { glyph: "×", label: "canceled", color: "dim" },
};

export function cleanLabel(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function formatBrief(tokens: number, contextWindowSize?: number): string {
  const formatted = tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`;
  const share =
    typeof contextWindowSize === "number" &&
    Number.isFinite(contextWindowSize) &&
    contextWindowSize > 0
      ? ` (${((tokens / contextWindowSize) * 100).toFixed(1)}%)`
      : "";
  return `brief ~${formatted}${share}`;
}

function paint(text: string, color: keyof typeof ANSI | null, enabled: boolean): string {
  if (!enabled || !color) return text;
  return `${ANSI[color]}${text}${ANSI.reset}`;
}

/**
 * Formats a single-line Antigravity CLI status bar for an attached Context project.
 * Returns "" when no project is attached so `stack_with_default: true` stays clean.
 */
export function formatStatusLine(
  state: SessionState,
  contextWindowSize?: number,
  options: FormatOptions = {},
): string {
  if (!state.selected) return "";

  const color = options.color ?? process.env.NO_COLOR === undefined;
  const maxTitleLength = options.maxTitleLength ?? 60;
  const sep = paint(" · ", "dim", color);
  const badge = paint("● context", "cyan", color);
  const meta = state.selected_meta;

  if (!meta) {
    return `${badge}${sep}${paint(cleanLabel(state.selected).slice(0, 8), "dim", color)}`;
  }

  const style = STATUS_STYLE[meta.status] ?? STATUS_STYLE.in_progress;
  const parts: string[] = [
    badge,
    paint(`${style.glyph} ${style.label}`, style.color, color),
    paint(`r${meta.revision}`, "dim", color),
  ];

  if (meta.has_drift) {
    parts.push(paint("⚠ drift", "yellow", color));
  }

  if (typeof meta.brief_tokens === "number" && meta.brief_tokens > 0) {
    parts.push(paint(formatBrief(meta.brief_tokens, contextWindowSize), "dim", color));
  }

  const title = truncate(cleanLabel(meta.title), maxTitleLength);
  if (title) {
    parts.push(paint(title, "bold", color));
  }

  return parts.join(sep);
}

function main() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) return;
    const payload = JSON.parse(raw) as StatusLinePayload;
    const conversationId =
      payload.conversation_id?.trim() ||
      payload.session_id?.trim() ||
      payload.conversationId?.trim();
    if (!conversationId) return;

    const state = loadSession(conversationId, resolveReadSessionsDir());
    const line = formatStatusLine(state, payload.context_window?.context_window_size);
    if (line) {
      process.stdout.write(`${line}\n`);
    }
  } catch {
    // Fail open: never emit errors or non-zero exit codes that could disable the statusLine.
  }
}

if (import.meta.main) {
  main();
}
