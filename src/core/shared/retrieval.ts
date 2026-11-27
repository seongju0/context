export const PAGE_CHARS = 12000;

export function textPage(text: string, offset = 0, limit = PAGE_CHARS) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length)
    throw new Error("Offset is past the end or invalid; restart at offset 0");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_CHARS)
    throw new Error(`limit must be between 1 and ${PAGE_CHARS}`);
  const end = Math.min(text.length, offset + limit);
  return {
    text: text.slice(offset, end),
    offset,
    next_offset: end < text.length ? end : null,
    total_chars: text.length,
    complete: end === text.length,
  };
}

/** Pages are plain text, not JSON-escaped and then truncated; structured callers see the same page. */
export function pageResult<T extends object>(data: T, text: string) {
  const metadata = { ...data } as Record<string, unknown>;
  delete metadata.body;
  delete metadata.text;
  return {
    content: [{ type: "text" as const, text: `${JSON.stringify(metadata)}\n\n${text}` }],
    details: data,
    structuredContent: data,
  };
}

export function excerpt(text: string, query: string, size = 240) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - Math.floor(size / 3));
  return `${start ? "…" : ""}${text.slice(start, start + size)}${start + size < text.length ? "…" : ""}`;
}

/** Stable live-result pagination: cursors bind semantic filters and require a surviving anchor. */
export function cursorPage<T>(
  rows: T[],
  input: { cursor?: string; limit?: number },
  binding: string,
  key: (row: T) => string,
  max: number,
  defaultLimit = 20,
) {
  const limit = input.limit ?? defaultLimit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > max)
    throw new Error(`limit must be 1–${max}`);
  let after: string | undefined;
  if (input.cursor !== undefined) {
    try {
      const cursor = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (cursor.v !== 1 || cursor.binding !== binding || typeof cursor.after !== "string")
        throw new Error();
      after = cursor.after;
    } catch {
      throw new Error("Cursor filters changed or invalid; restart without cursor");
    }
  }
  const index = after === undefined ? -1 : rows.findIndex((row) => key(row) === after);
  if (after !== undefined && index < 0)
    throw new Error("Cursor anchor removed; restart without cursor");
  const items = rows.slice(index + 1, index + 1 + limit);
  return {
    items,
    next_cursor:
      index + 1 + items.length < rows.length
        ? Buffer.from(JSON.stringify({ v: 1, binding, after: key(items.at(-1)!) })).toString(
            "base64url",
          )
        : null,
  };
}
