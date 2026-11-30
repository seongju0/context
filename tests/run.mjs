import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = new Set(process.argv.slice(2));
const runAll = args.size === 0;

const suites = [];
if (runAll || args.has("--core")) {
  suites.push("tests/core/storage.mjs", "tests/core/domain.mjs", "tests/core/library.mjs");
}
if (runAll || args.has("--mcp")) {
  suites.push("tests/mcp/server.mjs", "tests/mcp/hooks.mjs", "tests/mcp/antigravity-ui.mjs");
}
if (runAll || args.has("--pi")) {
  let piRoot = process.env.PI_TEST_PACKAGE_ROOT;
  if (!piRoot) {
    try {
      piRoot = join(
        execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(),
        "@earendil-works/pi-coding-agent",
      );
    } catch {
      piRoot = "";
    }
  }
  if (piRoot && existsSync(piRoot)) {
    suites.push("tests/pi/package.mjs", "tests/pi/projects.mjs");
  } else if (args.has("--pi")) {
    console.error(
      "Pi SDK not found; set PI_TEST_PACKAGE_ROOT or install @earendil-works/pi-coding-agent globally.",
    );
    process.exit(1);
  } else {
    console.log("Skipping Pi adapter tests (Pi SDK not installed).");
  }
}

if (runAll || args.has("--usage")) suites.push("tests/usage.mjs");

const failures = [];
for (const suite of suites) {
  console.log(`\n=== ${suite} ===`);
  const result = spawnSync(process.execPath, [join(root, suite)], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) failures.push(suite);
}

if (failures.length) {
  console.error(`\nFAILED suites:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`\nALL PASS (${suites.length} suites)`);
