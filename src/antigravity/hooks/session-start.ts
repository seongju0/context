import { readFileSync } from "node:fs";
import { registerWorkspaceSession } from "../../adapters/mcp/session-store.ts";

function main() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) {
      process.stdout.write("{}\n");
      return;
    }
    const payload = JSON.parse(raw) as {
      conversationId?: string;
      workspacePaths?: string[];
      transcriptPath?: string;
      cwd?: string;
    };
    if (payload.conversationId) {
      registerWorkspaceSession(payload.conversationId, {
        cwd: payload.cwd,
        workspacePaths: payload.workspacePaths,
        transcriptPath: payload.transcriptPath,
      });
    }
  } catch {
    // Hooks must fail open and never block session startup.
  }
  process.stdout.write("{}\n");
}

main();
