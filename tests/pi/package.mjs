import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const packageRoot =
  process.env.PI_TEST_PACKAGE_ROOT ??
  join(
    execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(),
    "@earendil-works/pi-coding-agent",
  );
const scratch = await mkdtemp(join(tmpdir(), "context-pi-package-"));
const store = join(scratch, "store");
const prevStore = process.env.CONTEXT_STORE_PATH;
process.env.CONTEXT_STORE_PATH = store;

const expectedTools = [
  "context",
  "context_knowledge",
  "context_link",
  "context_project",
  "context_project_ack",
  "context_project_artifact",
  "context_project_checkpoint",
  "context_project_recap",
  "context_project_record",
  "context_project_search",
  "context_project_tighten",
].sort();

try {
  const { discoverAndLoadExtensions } = await import(
    pathToFileURL(join(packageRoot, "dist/core/extensions/loader.js"))
  );
  const expectedEntry = await realpath(join(repoRoot, "src/pi/index.ts"));

  // The portable usage skill is loaded explicitly, not installed as another tool.
  const { loadSkills } = await import(pathToFileURL(join(packageRoot, "dist/core/skills.js")));
  const usageSkillDir = join(repoRoot, "src/antigravity/skills/context-usage-analyze");
  const linkedSkill = join(scratch, "usage-skill");
  await symlink(usageSkillDir, linkedSkill);
  const skillResult = loadSkills({
    cwd: scratch,
    agentDir: scratch,
    skillPaths: [linkedSkill],
    includeDefaults: false,
  });
  assert.deepEqual(skillResult.diagnostics, []);
  assert.equal(skillResult.skills.length, 1);
  const skill = skillResult.skills[0];
  assert.equal(skill.name, "context-usage-analyze");
  assert.match(skill.description, /Context/);
  assert.equal(skill.disableModelInvocation, false);
  assert.equal(await realpath(skill.filePath), await realpath(join(usageSkillDir, "SKILL.md")));
  assert.equal(
    await realpath(join(dirname(await realpath(skill.filePath)), "../../../usage/cli.ts")),
    await realpath(join(repoRoot, "src/usage/cli.ts")),
  );

  // 1. Discover via repository-root symlink (uses package.json pi.extensions)
  const agentRepoLink = join(scratch, "agent-repo-link");
  await mkdir(join(agentRepoLink, "extensions"), { recursive: true });
  await symlink(repoRoot, join(agentRepoLink, "extensions", "context"));
  const loadedFromRepo = await discoverAndLoadExtensions([], scratch, agentRepoLink);
  assert.deepEqual(loadedFromRepo.errors, []);
  assert.equal(loadedFromRepo.extensions.length, 1);
  assert.equal(await realpath(loadedFromRepo.extensions[0].path), expectedEntry);
  assert.deepEqual([...loadedFromRepo.extensions[0].tools.keys()].sort(), expectedTools);
  assert.deepEqual([...loadedFromRepo.extensions[0].commands.keys()].sort(), ["context"]);

  // 2. Discover via src/pi symlink (direct index.ts + adjacent delegation.ts & reader.ts)
  const agentAdapterLink = join(scratch, "agent-adapter-link");
  await mkdir(join(agentAdapterLink, "extensions"), { recursive: true });
  const linkedAdapter = join(agentAdapterLink, "extensions", "context");
  await symlink(join(repoRoot, "src/pi"), linkedAdapter);
  const loadedFromAdapter = await discoverAndLoadExtensions([], scratch, agentAdapterLink);
  assert.deepEqual(loadedFromAdapter.errors, []);
  assert.equal(loadedFromAdapter.extensions.length, 1);
  assert.equal(await realpath(loadedFromAdapter.extensions[0].path), expectedEntry);
  const extension = loadedFromAdapter.extensions[0];
  assert.deepEqual([...extension.tools.keys()].sort(), expectedTools);
  assert.deepEqual([...extension.commands.keys()].sort(), ["context"]);
  assert.equal(extension.tools.has("task"), false, "session tasks must be decoupled from context");
  assert.equal(
    extension.commands.has("task"),
    false,
    "/task command must be decoupled from context",
  );
  for (const name of ["context", "context_knowledge", "context_link"]) {
    const schema = extension.tools.get(name).definition.parameters;
    assert.equal(schema.type, "object");
    const check = (value) => {
      if (!value || typeof value !== "object") return;
      assert.ok(!value.anyOf && !value.oneOf && !value.allOf, `${name} schema must not use unions`);
      Object.values(value).forEach(check);
    };
    check(schema);
  }
  await assert.rejects(stat(join(store, "context.sqlite")), { code: "ENOENT" });

  // 3. Adjacent delegation.ts + reader.ts work end-to-end through the symlinked Pi adapter directory
  await stat(join(linkedAdapter, "delegation.ts"));
  await stat(join(linkedAdapter, "reader.ts"));
  const { prepareArtifactDelegation } = await import(
    pathToFileURL(join(linkedAdapter, "delegation.ts")).href
  );
  const { create } = await import(
    pathToFileURL(join(repoRoot, "src/core/projects/storage.ts")).href
  );
  const { saveArtifact } = await import(
    pathToFileURL(join(repoRoot, "src/core/projects/artifacts.ts")).href
  );
  const explicitDb = join(scratch, "explicit-subagent", "custom.sqlite");
  process.env.CONTEXT_STORE_PATH = explicitDb;
  const owner = await create(
    explicitDb,
    "project",
    "Delegated owner",
    "Verify reader wrapper via symlinked adapter",
  );
  const saved = await saveArtifact(explicitDb, owner.todo.id, 1, {
    title: "Scoped doc",
    kind: "design",
    description: "Wrapper test",
    lifecycle: "current",
    required: true,
    applies_to: [],
    body: "Scoped wrapper body\n",
  });
  const art = saved.todo.artifacts[0];
  const delegation = prepareArtifactDelegation([
    { id: owner.todo.id, artifact_id: art.id, expected_version: art.path },
  ]);
  const wrapper = join(scratch, "context-reader.ts");
  await writeFile(
    wrapper,
    `import { scopedArtifactReader } from ${JSON.stringify(await realpath(join(linkedAdapter, "reader.ts")))};\nexport default scopedArtifactReader(${JSON.stringify(delegation)});\n`,
  );
  const { loadExtensions, createExtensionRuntime } = await import(
    pathToFileURL(join(packageRoot, "dist/core/extensions/loader.js"))
  );
  const loadedReader = await loadExtensions(
    [wrapper],
    scratch,
    undefined,
    createExtensionRuntime(),
  );
  assert.deepEqual(loadedReader.errors, []);
  const readerTool = loadedReader.extensions[0].tools.get("context_project_artifact");
  assert.ok(readerTool);
  const page = await readerTool.definition.execute("c1", {
    action: "read",
    id: owner.todo.id,
    artifact_id: art.id,
    expected_version: art.path,
  });
  assert.equal(page.structuredContent.body, "Scoped wrapper body\n");

  console.log(
    "PASS: Pi Context discovery works for both repo-root and adapter-dir symlinks, exposes delegation/reader (verified end-to-end on explicit .sqlite file), has zero task tools/commands, and never initializes SQLite.",
  );
} finally {
  if (prevStore === undefined) delete process.env.CONTEXT_STORE_PATH;
  else process.env.CONTEXT_STORE_PATH = prevStore;
  await rm(scratch, { recursive: true, force: true });
}
