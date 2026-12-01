import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { normalize, historyRef } from "./journal.ts";
import { orientationBundle } from "../core/projects/session.ts";
import { recapFormat } from "../core/shared/guidance.ts";
import type { RecapMarkdownInput } from "../core/projects/brief.ts";

export { recapFormat };

export const recapRequest = `Call context_project_recap for the attached project, then synthesize its evidence with relevant conversation into the shared status card. This is read-only: do not save, refresh, acknowledge, change progress or begin implementation. Retrieve missing evidence only as needed through existing read/search tools.\n\n${recapFormat}`;

export async function recap(
  root: string,
  selected: string | undefined,
  ctx: ExtensionToolContext,
): Promise<RecapMarkdownInput> {
  if (!selected)
    return {
      attached: false,
      selected: null,
      message: "No project attached. Recap does not search, create or attach an owner.",
    };
  const orientation = await orientationBundle(root, selected);
  const branch = ctx.sessionManager.getBranch();
  const session = ctx.sessionManager.getSessionId();
  const historyAvailable = ctx.tools?.some((tool) => tool.name === "session_history") ?? false;
  const evidence = [];
  const entryLimit = 12;
  const excerptLimit = 1000;
  // Reuse journal visibility/provenance rules; hidden notes and thinking never enter the sample.
  for (let index = branch.length - 1; index >= 0 && evidence.length < entryLimit; index--) {
    const entry = branch[index];
    const normalized = normalize(entry);
    if (!normalized?.text || !entry.id) continue;
    const { text, ...metadata } = normalized;
    const ref = historyRef(session, entry.id);
    evidence.push({
      ref,
      session_id: session,
      entry_id: entry.id,
      timestamp: entry.timestamp,
      ...metadata,
      excerpt: text.slice(0, excerptLimit),
      truncated: text.length > excerptLimit,
      ...(historyAvailable
        ? { read: { tool: "session_history", arguments: { action: "read", ref } } }
        : {}),
    });
  }
  evidence.reverse();
  return {
    attached: true,
    ...orientation,

    session_evidence: {
      retrieval: { tool: "session_history", available: historyAvailable },
      session_id: session,
      source: "recent active-branch journal evidence (not a generated progress summary)",
      entry_limit: entryLimit,
      excerpt_chars: excerptLimit,
      compaction_present: branch.some((entry) => entry.type === "compaction"),
      coverage:
        "Bounded sample, not full-session coverage. Compaction/branch summaries are derived, and branch history may be partial or inherited; do not attribute all ancestry to this session's work. Thinking, hidden notes and image bytes are excluded. No archived sessions or external services were inspected. " +
        (historyAvailable
          ? "Use session_history search on current ancestry and read exact refs for missing evidence."
          : "Full journal retrieval is not callable through this integration. Enable a callable session_history capability, or use the separate tool directly if available to the caller."),
      entries: evidence,
    },
    synthesis_contract: recapFormat,
    grounding_note:
      "Current saved active context: selected and direct-grounding Brief bodies are included; topic/archive bodies were not read. Document descriptors are metadata and pinned read targets, not evidence that their bodies were consulted. Reading this result does not refresh the loaded brief, acknowledge bookkeeping or clear drift. Saved snapshots and journal results are evidence, not current external verification or proof of completion. The ordinary main agent must synthesize the card with relevant conversation.",
  };
}
