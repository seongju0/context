#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  applyExternalLinksMigration,
  inspectExternalLinks,
  verifyExternalLinksMigration,
} from "../shared/migrations.ts";

export async function main(args: string[]) {
  const [command, ...rest] = args;
  if (!["inspect", "apply", "verify"].includes(command!))
    throw new Error(
      "Use inspect|apply|verify --root ROOT; apply requires --backup ABSENT_OUTSIDE_STORE_FILE --apply; verify requires --backup PREIMAGE_FILE",
    );
  const flags = new Map<string, string | boolean>();
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index]!;
    if (!["--root", "--backup", "--apply"].includes(flag) || flags.has(flag))
      throw new Error("Unknown or duplicate migration flag");
    if (flag === "--apply") flags.set(flag, true);
    else {
      const value = rest[++index];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
      flags.set(flag, value);
    }
  }
  const root = flags.get("--root");
  const preimage = flags.get("--backup");
  if (typeof root !== "string")
    throw new Error("Explicit --root is required; no default/live store discovery");
  if (command === "inspect") {
    if (flags.size !== 1) throw new Error("inspect accepts only --root");
    return inspectExternalLinks(root);
  }
  if (typeof preimage !== "string") throw new Error("--backup is required");
  if (command === "verify") {
    if (flags.has("--apply")) throw new Error("verify does not accept --apply");
    return verifyExternalLinksMigration(root, preimage);
  }
  if (flags.get("--apply") !== true) throw new Error("apply requires explicit --apply");
  return applyExternalLinksMigration(root, preimage);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error((error as Error).message);
      process.exitCode = 1;
    });
}
