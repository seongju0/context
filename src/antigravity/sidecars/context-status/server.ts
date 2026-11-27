import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename } from "node:path";
import {
  listSessions,
  loadSession,
  resolveReadSessionsDir,
  type SelectedProjectMeta,
  type SessionState,
} from "../../../adapters/mcp/session-store.ts";

export type SidecarSessionView = {
  conversation_id: string;
  project_id: string;
  title: string;
  status: SelectedProjectMeta["status"];
  revision: number | null;
  brief_tokens: number | null;
  has_drift: boolean;
  acknowledged: boolean;
  workspace: string | null;
  updated_at: string;
};

export type SidecarStatusResponse = {
  conversation_id: string | null;
  session: SidecarSessionView | null;
  active_sessions: SidecarSessionView[];
};

function toSessionView(state: SessionState): SidecarSessionView | null {
  if (!state.selected) return null;
  const meta = state.selected_meta;
  return {
    conversation_id: state.session_id,
    project_id: state.selected,
    title: meta?.title ?? state.selected.slice(0, 8),
    status: meta?.status ?? "in_progress",
    revision: meta?.revision ?? null,
    brief_tokens: meta?.brief_tokens ?? null,
    has_drift: meta?.has_drift === true,
    acknowledged: state.acknowledged,
    workspace: state.cwd ? basename(state.cwd) : null,
    updated_at: state.updated_at,
  };
}

export function readSidecarStatus(
  conversationId: string | null,
  sessionsDir = resolveReadSessionsDir(),
): SidecarStatusResponse {
  const active_sessions = listSessions(sessionsDir)
    .map(toSessionView)
    .filter((item): item is SidecarSessionView => item !== null);

  const session = conversationId ? toSessionView(loadSession(conversationId, sessionsDir)) : null;

  return {
    conversation_id: conversationId,
    session,
    active_sessions,
  };
}

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Context</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --card: #f6f7f9;
    --border: rgba(127, 127, 127, 0.22);
    --text: #181a1f;
    --muted: #666c78;
    --accent: #0f766e;
    --accent-soft: rgba(15, 118, 110, 0.12);
    --success: #15803d;
    --success-soft: rgba(21, 128, 61, 0.12);
    --warn: #b45309;
    --warn-soft: rgba(180, 83, 9, 0.14);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: #14161a;
      --card: #1c1f26;
      --border: rgba(255, 255, 255, 0.1);
      --text: #eceff4;
      --muted: #98a2b3;
      --accent: #2dd4bf;
      --accent-soft: rgba(45, 212, 191, 0.14);
      --success: #4ade80;
      --success-soft: rgba(74, 222, 128, 0.14);
      --warn: #fbbf24;
      --warn-soft: rgba(251, 191, 36, 0.16);
    }
  }
  :root[data-theme="dark"] {
    --bg: #14161a;
    --card: #1c1f26;
    --border: rgba(255, 255, 255, 0.1);
    --text: #eceff4;
    --muted: #98a2b3;
    --accent: #2dd4bf;
    --accent-soft: rgba(45, 212, 191, 0.14);
    --success: #4ade80;
    --success-soft: rgba(74, 222, 128, 0.14);
    --warn: #fbbf24;
    --warn-soft: rgba(251, 191, 36, 0.16);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px;
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
  }
  .section-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0 0 8px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 10px;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pill.done { background: var(--success-soft); color: var(--success); }
  .pill.todo, .pill.canceled { background: var(--border); color: var(--muted); }
  .pill.warn { background: var(--warn-soft); color: var(--warn); }
  .title {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 6px;
    word-break: break-word;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    font-size: 12px;
    color: var(--muted);
  }
  .banner {
    margin-top: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--warn-soft);
    color: var(--warn);
  }
  .empty {
    color: var(--muted);
    font-size: 12px;
    padding: 8px 2px;
  }
  .other-list { margin-top: 14px; }
  .other-item {
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    margin-bottom: 6px;
  }
  .other-title { font-weight: 500; margin-bottom: 2px; }
</style>
</head>
<body>
  <div id="root"></div>
  <script>
    const params = new URLSearchParams(window.location.search);
    let activeConversationId =
      params.get("conversationId") ||
      params.get("cascadeId") ||
      (window.sidecar && (window.sidecar.conversationId || window.sidecar.cascadeId)) ||
      null;

    window.addEventListener("message", (event) => {
      const data = event && event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "theme-change" && (data.theme === "dark" || data.theme === "light")) {
        document.documentElement.dataset.theme = data.theme;
      }
      const nextId = data.conversationId || data.cascadeId;
      if (typeof nextId === "string" && nextId.trim() && nextId !== activeConversationId) {
        activeConversationId = nextId.trim();
        refresh();
      }
    });

    function fmtTokens(n) {
      if (typeof n !== "number" || n <= 0) return null;
      return n < 1000 ? "~" + n : "~" + (n / 1000).toFixed(1) + "k";
    }

    function fmtStatus(s) {
      return String(s || "in_progress").replaceAll("_", " ");
    }

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function renderPrimary(session) {
      const card = el("div", "card");
      const header = el("div", "header");
      header.appendChild(el("span", "pill " + session.status, "● " + fmtStatus(session.status)));
      if (session.revision !== null) {
        header.appendChild(el("span", "meta", "r" + session.revision));
      }
      card.appendChild(header);
      card.appendChild(el("div", "title", session.title));

      const meta = el("div", "meta");
      const tokens = fmtTokens(session.brief_tokens);
      if (tokens) meta.appendChild(el("span", "", "Brief " + tokens));
      if (session.workspace) meta.appendChild(el("span", "", session.workspace));
      meta.appendChild(
        el("span", "", session.acknowledged ? "Bookkeeping acknowledged" : "Bookkeeping pending"),
      );
      card.appendChild(meta);

      if (session.has_drift) {
        card.appendChild(
          el("div", "banner", "⚠ External changes detected — run context refresh before relying on stale state."),
        );
      }
      return card;
    }

    function render(data) {
      const root = document.getElementById("root");
      root.replaceChildren();

      if (data.session) {
        root.appendChild(el("div", "section-label", "Attached Context"));
        root.appendChild(renderPrimary(data.session));
      } else if (!data.conversation_id && data.active_sessions.length > 0) {
        root.appendChild(el("div", "section-label", "Active Context Sessions"));
        for (const item of data.active_sessions) {
          root.appendChild(renderPrimary(item));
        }
        return;
      } else {
        root.appendChild(el("div", "section-label", "Attached Context"));
        root.appendChild(el("div", "empty", "No Context project attached in this conversation."));
      }

      const others = data.active_sessions.filter(
        (item) => !data.session || item.conversation_id !== data.session.conversation_id,
      );
      if (others.length > 0) {
        const wrap = el("div", "other-list");
        wrap.appendChild(el("div", "section-label", "Other Attached Conversations"));
        for (const item of others.slice(0, 5)) {
          const row = el("div", "other-item");
          row.appendChild(el("div", "other-title", item.title));
          const info = [
            fmtStatus(item.status),
            item.revision !== null ? "r" + item.revision : null,
            item.workspace,
          ].filter(Boolean).join(" · ");
          row.appendChild(el("div", "meta", info));
          wrap.appendChild(row);
        }
        root.appendChild(wrap);
      }
    }

    async function refresh() {
      if (document.hidden) return;
      try {
        const query = activeConversationId
          ? "?conversationId=" + encodeURIComponent(activeConversationId)
          : "";
        const res = await fetch("/api/status" + query, { cache: "no-store" });
        if (!res.ok) return;
        render(await res.json());
      } catch {
        // Retry on next poll tick.
      }
    }

    refresh();
    setInterval(refresh, 2000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) refresh();
    });
  </script>
</body>
</html>
`;

export type SidecarHttpResponse = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function isLoopbackHostHeader(rawHost: string | string[] | undefined): boolean {
  const value = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return false;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function isAllowedOriginHeader(rawOrigin: string | string[] | undefined): boolean {
  if (rawOrigin === undefined) return true;
  const value = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function routeSidecarRequest(
  method: string | undefined,
  rawUrl: string | undefined,
  options: { sessionsDir?: string } = {},
  headers: IncomingMessage["headers"] = { host: "127.0.0.1" },
): SidecarHttpResponse {
  if (!isLoopbackHostHeader(headers.host) || !isAllowedOriginHeader(headers.origin)) {
    return {
      statusCode: 403,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: JSON.stringify({ error: "Forbidden: loopback Host/Origin required" }),
    };
  }

  const url = new URL(rawUrl ?? "/", "http://127.0.0.1");
  if (method !== "GET" && method !== "HEAD") {
    return {
      statusCode: 405,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  }

  if (url.pathname === "/health") {
    return {
      statusCode: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: JSON.stringify({ ok: true }),
    };
  }

  if (url.pathname === "/api/status") {
    const conversationId =
      url.searchParams.get("conversationId")?.trim() ||
      url.searchParams.get("cascadeId")?.trim() ||
      null;
    const dir = options.sessionsDir ?? resolveReadSessionsDir();
    return {
      statusCode: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: JSON.stringify(readSidecarStatus(conversationId, dir)),
    };
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    return {
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      body: method === "HEAD" ? "" : INDEX_HTML,
    };
  }

  return {
    statusCode: 404,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify({ error: "Not found" }),
  };
}

export function createSidecarServer(options: { sessionsDir?: string } = {}): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    try {
      const response = routeSidecarRequest(req.method, req.url, options, req.headers);
      res.writeHead(response.statusCode, response.headers);
      res.end(req.method === "HEAD" ? undefined : response.body);
    } catch {
      res.writeHead(500, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  });
}

if (import.meta.main) {
  const rawPort = process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || "0";
  const port = Number.parseInt(rawPort, 10);
  const listenPort = Number.isFinite(port) && port >= 0 ? port : 0;
  const server = createSidecarServer();
  server.listen(listenPort, "127.0.0.1");
}
