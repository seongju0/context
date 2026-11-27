/**
 * Per-conversation JSON session state (`selected`, `acknowledged`, `watch`, `transcript_path`)
 * shared between the MCP server and Antigravity hooks. Generic MCP never reads workspace pointers.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type WatchRevision = { id: string; revision: number };

export type SelectedProjectMeta = {
  title: string;
  status: "todo" | "in_progress" | "done" | "canceled";
  revision: number;
  brief_tokens?: number;
  has_drift?: boolean;
};

export type SessionState = {
  version: 1;
  session_id: string;
  selected: string | null;
  selected_meta?: SelectedProjectMeta;
  acknowledged: boolean;
  watch: WatchRevision[];
  load_id: string | null;
  last_drift_key: string;
  transcript_path?: string;
  workspace_paths?: string[];
  cwd?: string;
  updated_at: string;
};

export function sessionsDir(): string {
  const explicit = process.env.CONTEXT_SESSION_DIR?.trim();
  if (explicit) return resolve(explicit);
  const pluginData = process.env.PLUGIN_DATA?.trim();
  if (pluginData) return join(resolve(pluginData), "sessions");
  return join(homedir(), ".local", "state", "context", "sessions");
}

function sessionsPointerFile(): string {
  const explicit = process.env.CONTEXT_SESSIONS_POINTER_FILE?.trim();
  if (explicit) return resolve(explicit);
  return join(homedir(), ".local", "state", "context", "antigravity-sessions-dir.txt");
}

function recordPluginSessionsPointer(dir: string) {
  if (process.env.CONTEXT_SESSION_DIR?.trim() || !process.env.PLUGIN_DATA?.trim()) return;
  try {
    const pointer = sessionsPointerFile();
    mkdirSync(dirname(pointer), { recursive: true, mode: 0o700 });
    const temp = `${pointer}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temp, `${dir}\n`, { mode: 0o600 });
    renameSync(temp, pointer);
  } catch {
    // Fail open if state pointer cannot be written (e.g., restricted sandbox).
  }
}

/** Resolves the sessions directory for external UI readers (CLI statusLine, Desktop sidecar) that may not inherit PLUGIN_DATA. */
export function resolveReadSessionsDir(): string {
  const explicit = process.env.CONTEXT_SESSION_DIR?.trim();
  if (explicit) return resolve(explicit);
  const pluginData = process.env.PLUGIN_DATA?.trim();
  if (pluginData) return join(resolve(pluginData), "sessions");
  try {
    const pointer = sessionsPointerFile();
    if (existsSync(pointer)) {
      const target = readFileSync(pointer, "utf8").trim();
      if (target && existsSync(target)) return resolve(target);
    }
  } catch {
    // Fall through to default state directory.
  }
  return join(homedir(), ".local", "state", "context", "sessions");
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128);
}

function workspaceKey(cwd: string): string {
  return createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16);
}

function atomicWriteJson(file: string, data: unknown) {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

export function sessionFile(sessionId: string, dir = sessionsDir()): string {
  return join(dir, `${safeId(sessionId)}.json`);
}

export function emptySession(sessionId: string): SessionState {
  return {
    version: 1,
    session_id: sessionId,
    selected: null,
    acknowledged: false,
    watch: [],
    load_id: null,
    last_drift_key: "",
    updated_at: new Date().toISOString(),
  };
}

export function loadSession(sessionId: string, dir = sessionsDir()): SessionState {
  const file = sessionFile(sessionId, dir);
  if (!existsSync(file)) return emptySession(sessionId);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<SessionState>;
    return {
      ...emptySession(sessionId),
      ...parsed,
      session_id: sessionId,
      watch: Array.isArray(parsed.watch) ? parsed.watch : [],
    };
  } catch {
    return emptySession(sessionId);
  }
}

export function listSessions(dir = resolveReadSessionsDir()): SessionState[] {
  if (!existsSync(dir)) return [];
  const sessions: SessionState[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".json") || entry.startsWith("_active_")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8")) as Partial<SessionState>;
        if (typeof parsed.session_id !== "string" || !parsed.session_id.trim()) continue;
        sessions.push({
          ...emptySession(parsed.session_id),
          ...parsed,
          session_id: parsed.session_id,
          watch: Array.isArray(parsed.watch) ? parsed.watch : [],
        });
      } catch {
        // Ignore corrupt or in-flight files.
      }
    }
  } catch {
    return [];
  }
  return sessions.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

export function saveSession(state: SessionState): SessionState {
  const dir = sessionsDir();
  const next: SessionState = { ...state, version: 1, updated_at: new Date().toISOString() };
  atomicWriteJson(sessionFile(state.session_id, dir), next);
  recordPluginSessionsPointer(dir);
  return next;
}

/** Called by host hooks (e.g., Antigravity SessionStart) to bind conversation metadata to a workspace. */
export function registerWorkspaceSession(
  sessionId: string,
  meta: { cwd?: string; workspacePaths?: string[]; transcriptPath?: string },
): SessionState {
  const current = loadSession(sessionId);
  const next = saveSession({
    ...current,
    ...(meta.transcriptPath ? { transcript_path: meta.transcriptPath } : {}),
    ...(meta.workspacePaths?.length ? { workspace_paths: meta.workspacePaths } : {}),
    ...(meta.cwd ? { cwd: meta.cwd } : {}),
  });
  const roots = new Set<string>();
  if (meta.cwd) roots.add(meta.cwd);
  for (const path of meta.workspacePaths ?? []) roots.add(path);
  for (const root of roots) {
    atomicWriteJson(join(sessionsDir(), `_active_${workspaceKey(root)}.json`), {
      session_id: sessionId,
      updated_at: next.updated_at,
    });
  }
  return next;
}

/** Resolves the active session ID for an MCP server process.
 *  Workspace pointer discovery is Antigravity-only; generic MCP uses CONTEXT_SESSION_ID or its own process-local ID. */
export function resolveActiveSessionId(
  fallbackId: string,
  cwd = process.cwd(),
  allowWorkspacePointer = false,
): string {
  const explicit = process.env.CONTEXT_SESSION_ID?.trim();
  if (explicit) return explicit;
  if (allowWorkspacePointer) {
    const pointer = join(sessionsDir(), `_active_${workspaceKey(cwd)}.json`);
    if (existsSync(pointer)) {
      try {
        const parsed = JSON.parse(readFileSync(pointer, "utf8")) as { session_id?: string };
        if (typeof parsed.session_id === "string" && parsed.session_id.trim())
          return parsed.session_id;
      } catch {
        // Fall through to process-local session ID
      }
    }
  }
  return fallbackId;
}
