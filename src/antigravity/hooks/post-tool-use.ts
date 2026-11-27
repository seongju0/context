import { readFileSync } from "node:fs";
import { loadSession, saveSession } from "../../adapters/mcp/session-store.ts";

function main() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) {
      process.stdout.write("{}\n");
      return;
    }
    const payload = JSON.parse(raw) as { conversationId?: string; error?: string };
    if (payload.conversationId && !payload.error) {
      const state = loadSession(payload.conversationId);
      if (state.selected && state.acknowledged) {
        saveSession({ ...state, acknowledged: false });
      }
    }
  } catch {
    // Never block tool completion.
  }
  process.stdout.write("{}\n");
}

main();
