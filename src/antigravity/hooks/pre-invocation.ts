import { readFileSync } from "node:fs";
import { decodeOwner, withExistingRead } from "../../core/shared/database.ts";
import { configuredRoot } from "../../core/projects/storage.ts";
import { loadSession, saveSession } from "../../mcp/session-store.ts";

function main() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) {
      process.stdout.write("{}\n");
      return;
    }
    const payload = JSON.parse(raw) as { conversationId?: string };
    if (!payload.conversationId) {
      process.stdout.write("{}\n");
      return;
    }
    const state = loadSession(payload.conversationId);
    if (!state.selected || !state.watch.length) {
      process.stdout.write("{}\n");
      return;
    }
    const root = configuredRoot();
    const changed = withExistingRead(root, (db, resolvedRoot) => {
      const diffs: { id: string; revision: number }[] = [];
      for (const watched of state.watch) {
        const row = db.prepare("SELECT id,document FROM owners WHERE id=?").get(watched.id);
        if (!row) continue;
        const current = decodeOwner(db, resolvedRoot, row);
        if (current.todo.revision !== watched.revision) {
          diffs.push({ id: current.todo.id, revision: current.todo.revision });
        }
      }
      return diffs;
    });
    const hasDrift = changed.length > 0;
    const prevDrift = state.selected_meta?.has_drift === true;
    const nextMeta = state.selected_meta
      ? hasDrift
        ? { ...state.selected_meta, has_drift: true }
        : (() => {
            const { has_drift: _cleared, ...rest } = state.selected_meta;
            return rest;
          })()
      : undefined;

    if (!hasDrift) {
      if (prevDrift || state.last_drift_key) {
        saveSession({
          ...state,
          last_drift_key: "",
          ...(nextMeta ? { selected_meta: nextMeta } : {}),
        });
      }
      process.stdout.write("{}\n");
      return;
    }
    const driftKey = JSON.stringify(changed);
    if (driftKey === state.last_drift_key) {
      if (!prevDrift && nextMeta) {
        saveSession({ ...state, selected_meta: nextMeta });
      }
      process.stdout.write("{}\n");
      return;
    }
    saveSession({
      ...state,
      last_drift_key: driftKey,
      ...(nextMeta ? { selected_meta: nextMeta } : {}),
    });
    const notice = `Saved project context changed outside this session's known reads/writes: ${JSON.stringify(changed)}. Read those items with context_project read view active (full for history), or call context_session refresh, before relying on stale grounding. Do not overwrite external changes blindly.`;
    process.stdout.write(
      `${JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: notice } }],
      })}\n`,
    );
  } catch {
    // Fail open if store does not exist yet or is busy.
    process.stdout.write("{}\n");
  }
}

main();
