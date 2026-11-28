import { createHash } from "node:crypto";

export type ExternalLink = {
  id: string;
  url: string;
  label: string;
  kind: "tracking" | "reference";
  coverage?: "whole" | "partial";
  observation?: { status?: string; status_type?: string; observed_at?: string };
};
export type ExternalLinkChanges = {
  add?: Omit<ExternalLink, "id">[];
  update?: (Partial<Omit<ExternalLink, "id" | "coverage" | "observation">> & {
    id: string;
    coverage?: ExternalLink["coverage"] | null;
    observation?: ExternalLink["observation"] | null;
  })[];
  remove?: string[];
};
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function id(value: unknown) {
  if (typeof value !== "string" || !idPattern.test(value))
    throw new Error("Invalid external link ID");
}
function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`Expected nonblank text, at most ${max} characters`);
}
function keys(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new Error("Invalid or unknown external link fields");
}
export function externalUrl(value: string): string {
  text(value, 2000);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("External links require an absolute HTTP(S) URL without credentials");
  return url.href;
}
export function externalLinkId(projectId: string, baseRevision: number, ordinal: number): string {
  return stableLinkId("external-link-add", projectId, baseRevision, ordinal);
}
export function stableLinkId(...parts: (string | number)[]): string {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function validateExternalLink(link: ExternalLink) {
  keys(link, ["id", "url", "label", "kind", "coverage", "observation"]);
  id(link.id);
  externalUrl(link.url);
  text(link.label, 300);
  if (link.kind === "tracking") {
    if (!["whole", "partial"].includes(link.coverage!))
      throw new Error("Tracking links require coverage");
  } else if (link.kind !== "reference" || link.coverage !== undefined) {
    throw new Error("Reference links forbid coverage");
  }
  if (link.observation !== undefined) {
    const observation = link.observation;
    keys(observation, ["status", "status_type", "observed_at"]);
    if (!Object.values(observation).some((value) => value !== undefined))
      throw new Error("Observation must be nonempty");
    for (const key of ["status", "status_type"] as const)
      if (observation[key] !== undefined) text(observation[key], 100);
    if (
      observation.observed_at !== undefined &&
      (typeof observation.observed_at !== "string" ||
        !Number.isFinite(Date.parse(observation.observed_at)))
    )
      throw new Error("Invalid observation timestamp");
  }
}
export function validateExternalLinks(links: ExternalLink[]) {
  if (!Array.isArray(links) || links.length > 30)
    throw new Error("Expected at most 30 external links");
  links.forEach(validateExternalLink);
  if (new Set(links.map((link) => link.id)).size !== links.length)
    throw new Error("Duplicate external link IDs");
  if (new Set(links.map((link) => externalUrl(link.url))).size !== links.length)
    throw new Error("Duplicate external link URLs");
}
// New writes require a complete timestamp; canonical validation above preserves legal old snapshots.
function validateNewObservation(observation: ExternalLink["observation"] | null | undefined) {
  const timestamp = observation?.observed_at;
  if (
    timestamp !== undefined &&
    (typeof timestamp !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
        timestamp,
      ) ||
      !Number.isFinite(Date.parse(timestamp)) ||
      new Date(`${timestamp.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !==
        timestamp.slice(0, 10))
  )
    throw new Error("Observation timestamp must be a complete date-time with a timezone");
}
export function applyExternalLinks(
  links: ExternalLink[],
  edit: ExternalLinkChanges,
  projectId: string,
  revision: number,
): ExternalLink[] {
  keys(edit, ["add", "update", "remove"]);
  for (const rows of [edit.add, edit.update, edit.remove])
    if (rows !== undefined && (!Array.isArray(rows) || rows.length > 30))
      throw new Error("Expected at most 30 external link operations");
  const targets = [...(edit.update ?? []).map((patch) => patch.id), ...(edit.remove ?? [])];
  targets.forEach(id);
  if (new Set(targets).size !== targets.length)
    throw new Error("Each external link ID may be targeted once");
  for (const target of targets)
    if (!links.some((link) => link.id === target))
      throw new Error(`External link ID not found: ${target}; read the project again`);
  const next = structuredClone(links).filter((link) => !edit.remove?.includes(link.id));
  for (const patch of edit.update ?? []) {
    keys(patch, ["id", "url", "label", "kind", "coverage", "observation"]);
    if (Object.keys(patch).length < 2)
      throw new Error("External link patch requires a changed field");
    validateNewObservation(patch.observation);
    const link = next.find((link) => link.id === patch.id)!;
    if (
      patch.url !== undefined &&
      externalUrl(patch.url) !== externalUrl(link.url) &&
      patch.observation === undefined
    )
      delete link.observation;
    if (patch.kind === "tracking" && link.kind === "reference" && patch.coverage === undefined)
      throw new Error("Changing to tracking requires coverage in the patch");
    Object.assign(link, patch);
    if ((patch.kind === "reference" && patch.coverage === undefined) || patch.coverage === null)
      delete link.coverage;
    if (patch.observation === null) delete link.observation;
  }
  for (const [ordinal, record] of (edit.add ?? []).entries()) {
    keys(record, ["url", "label", "kind", "coverage", "observation"]);
    validateNewObservation(record.observation);
    next.push({ ...record, id: externalLinkId(projectId, revision, ordinal) });
  }
  validateExternalLinks(next);
  return next;
}
export function rejectRetiredLinear(changes: unknown) {
  if (changes && typeof changes === "object" && Object.hasOwn(changes, "linear"))
    throw new Error(
      "changes.linear is retired, including retries; read the project and use external_links",
    );
}
