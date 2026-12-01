import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { preservationType } from "./compaction.ts";

export const contextType = "context-brief-v1";
export const driftType = "context-drift-v1";
export const sizeType = "context-size-warning-v1";
export const usageType = "context-usage-warning-v1";
export const detachedType = "context-detached-v1";
export const anchorEntry = "context-anchor-v1";
export type ContextNote = {
  role: "custom";
  customType: string;
  content: string;
  display: boolean;
  details: {
    load_id: string;
    anchor_version?: number;
    context_model?: number;
    project_tool_api?: number;
    brief_format?: "markdown-v1" | "markdown-v2";
    warning_key?: string;
    drift_key?: string;
  };
  timestamp: number;
};
export type Anchor = { id: string; epoch: string; after: string | null };
const ownedTypes = new Set([
  contextType,
  driftType,
  sizeType,
  usageType,
  detachedType,
  preservationType,
]);
export const isContextNote = (message: any) => ownedTypes.has(message.customType);
// Identity only, never content: tool results can share timestamps but have distinct call IDs.
export const messageKey = (message: any) =>
  JSON.stringify([message.role, message.timestamp, message.toolCallId, message.responseId]);
export const ordinaryMessages = (messages: AgentMessage[]) =>
  messages.filter((message) => !isContextNote(message));

export function hasMissingAnchor(
  messages: AgentMessage[],
  notes: ContextNote[],
  anchors: Map<string, Anchor>,
): boolean {
  const keys = new Set(ordinaryMessages(messages).map(messageKey));
  return notes.some((note) => {
    const anchor = anchors.get(note.details.load_id);
    return !!anchor?.after && !keys.has(anchor.after);
  });
}

/** Replay each delivered note where the model first saw it, even when Pi persisted it after a tool turn. */
export function projectContext(
  messages: AgentMessage[],
  boundary: ContextNote,
  notes: ContextNote[],
  anchors: Map<string, Anchor>,
): AgentMessage[] {
  const ordinary = ordinaryMessages(messages);
  const buckets = new Map<number, ContextNote[]>();
  for (const note of [boundary, ...notes]) {
    const anchor = anchors.get(note.details.load_id)!;
    const index =
      anchor.after === null
        ? -1
        : ordinary.findIndex((message) => messageKey(message) === anchor.after);
    if (anchor.after !== null && index < 0)
      throw new Error(
        "Project context anchor is missing; refresh the project context before continuing",
      );
    const bucket = buckets.get(index) ?? [];
    bucket.push(note);
    buckets.set(index, bucket);
  }
  const projected: AgentMessage[] = [...(buckets.get(-1) ?? [])];
  ordinary.forEach((message, index) => {
    projected.push(message, ...(buckets.get(index) ?? []));
  });
  const resetIndex = projected.indexOf(boundary);
  return projected.map((message, index) =>
    index < resetIndex && message.role === "assistant" && message.api === "anthropic-messages"
      ? { ...message, content: message.content.filter((block) => block.type !== "thinking") }
      : message,
  );
}
