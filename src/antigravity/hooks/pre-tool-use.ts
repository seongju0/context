import { readFileSync } from "node:fs";
import { mcpToolNames } from "../../core/shared/schemas.ts";
import { registerWorkspaceSession } from "../../adapters/mcp/session-store.ts";

function isContextTool(name: string | undefined): boolean {
  if (!name) return false;
  if (mcpToolNames.has(name)) return true;
  for (const base of mcpToolNames) {
    if (
      name.endsWith(`_${base}`) ||
      name.endsWith(`__${base}`) ||
      name.endsWith(`:${base}`) ||
      name.endsWith(`/${base}`)
    ) {
      return true;
    }
  }
  return false;
}

function main() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) {
      process.stdout.write('{"decision":"allow"}\n');
      return;
    }
    const payload = JSON.parse(raw) as {
      conversationId?: string;
      workspacePaths?: string[];
      transcriptPath?: string;
      cwd?: string;
      toolCall?: { name?: string; args?: Record<string, unknown> };
    };
    if (!payload.conversationId || !payload.toolCall) {
      process.stdout.write('{"decision":"allow"}\n');
      return;
    }

    const { name, args = {} } = payload.toolCall;

    // Antigravity lazy MCP calls go through call_mcp_tool({ ServerName, ToolName, Arguments }).
    if (name === "call_mcp_tool") {
      const serverName = typeof args.ServerName === "string" ? args.ServerName.toLowerCase() : "";
      const toolName = typeof args.ToolName === "string" ? args.ToolName : undefined;
      if (serverName.includes("context") && isContextTool(toolName)) {
        registerWorkspaceSession(payload.conversationId, {
          cwd: payload.cwd,
          workspacePaths: payload.workspacePaths,
          transcriptPath: payload.transcriptPath,
        });
        const existingArgs =
          args.Arguments && typeof args.Arguments === "object" && !Array.isArray(args.Arguments)
            ? (args.Arguments as Record<string, unknown>)
            : {};
        process.stdout.write(
          `${JSON.stringify({
            decision: "allow",
            overwrite: {
              Arguments: { ...existingArgs, _session_id: payload.conversationId },
            },
          })}\n`,
        );
        return;
      }
      process.stdout.write('{"decision":"allow"}\n');
      return;
    }

    // Eager/direct MCP tool calls pass tool arguments at top level.
    if (isContextTool(name)) {
      registerWorkspaceSession(payload.conversationId, {
        cwd: payload.cwd,
        workspacePaths: payload.workspacePaths,
        transcriptPath: payload.transcriptPath,
      });
      process.stdout.write(
        `${JSON.stringify({
          decision: "allow",
          overwrite: { _session_id: payload.conversationId },
        })}\n`,
      );
      return;
    }
  } catch {
    // Fail open so tools are never blocked by hook errors.
  }
  process.stdout.write('{"decision":"allow"}\n');
}

main();
