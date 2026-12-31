// W5-15-01 W5-15-02 W5-15-03: the maturity vocabulary (production/experimental/slice) is the only vocabulary the workspace registry
// may carry; the retired migration-era words are not accepted anywhere.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PACKAGE_MATURITY, WORKSPACE_PACKAGES, maturityWordError } from "../scripts/workspace-packages.mjs";

test("W5-15-01 the registry's maturity vocabulary is production, experimental, slice", () => {
  assert.deepEqual(PACKAGE_MATURITY, ["production", "experimental", "slice"]);
});

test("W5-15-03 the registry rejects any maturity word outside the vocabulary, with the package path", () => {
  for (const word of ["production", "experimental", "slice"]) {
    assert.equal(maturityWordError("apps/desktop", word), undefined, word);
  }
  for (const retired of ["absent", "partial", "contract-only", "implemented", undefined, ""]) {
    assert.match(String(maturityWordError("apps/desktop", retired)),
      /^apps\/desktop: package maturity must be one of production\/experimental\/slice, got /u);
  }
  for (const item of WORKSPACE_PACKAGES) assert.ok(PACKAGE_MATURITY.includes(item.maturity), `${item.path}: ${item.maturity}`);
});

const manifestOf = (packagePath: string) =>
  JSON.parse(fs.readFileSync(new URL(`../${packagePath}/package.json`, import.meta.url), "utf8")) as {
    name: string;
    "molis-work"?: Record<string, unknown>;
  };

/** The keys a built-in plugin may declare in its own "molis-work" block (W5-15); the registry derives the rest. */
const PLUGIN_BLOCK_KEYS = ["maturity", "capabilities", "registration", "extraWorkspaceDependencies", "extraDependencies"];

test("W5-15-04 W5-15-05 a built-in plugin declares a narrow block; every other package declares none, and the registry derives the rest", () => {
  for (const item of WORKSPACE_PACKAGES) {
    const manifest = manifestOf(item.path);
    const block = manifest["molis-work"];
    if (item.path.startsWith("plugins/")) {
      assert.deepEqual(typeof block, "object", `${item.path}: built-in plugins declare their own block`);
      for (const key of Object.keys(block ?? {})) assert.ok(PLUGIN_BLOCK_KEYS.includes(key), `${item.path}: ${key} has a single writer elsewhere`);
      assert.ok(PACKAGE_MATURITY.includes(String(block?.maturity)), `${item.path}: ${String(block?.maturity)}`);
      assert.equal(block?.registration, "./registration", `${item.path}: registration`);
      assert.equal(item.contract, "@molis-ai/molis-work-contracts/platform/plugin", `${item.path}: plugin contract is fixed by the layer`);
    } else {
      assert.equal(block, undefined, `${item.path}: scripts/workspace-packages.mjs is the only writer of its metadata`);
    }
    // The name comes from its own package.json, the kind from the path; neither is copied into a second file.
    assert.equal(item.name, manifest.name, item.path);
    const expectedKind = item.path.startsWith("apps/") ? "app"
      : item.path.startsWith("packages/") ? "foundation"
      : item.path.startsWith("modules/") ? "module"
      : item.path.startsWith("horizontal/") ? "horizontal"
      : item.path.startsWith("plugins/") ? "plugin" : "tooling";
    assert.equal(item.kind, expectedKind, `${item.path}: layer from the path`);
  }
});

test("W5-15-07 package manifests no longer carry the retired metadata copies", () => {
  for (const item of WORKSPACE_PACKAGES) {
    const manifest = JSON.stringify(manifestOf(item.path));
    assert.ok(!manifest.includes("migrationGoals"), `${item.path}/package.json still carries migrationGoals`);
    assert.ok(!manifest.includes("legacySources"), `${item.path}/package.json still carries legacySources`);
  }
});

// RAC-2434: examples/ is not a workspace package — its probe becomes a built-in only in a test's copy of the repository — so W5-15's
// cleanup skipped it. Every directory under examples/ that has a package.json is held to the same vocabulary and block shape; reading
// the directory (not a fixed list) also covers a second example.
const EXAMPLE_DIRECTORY = new URL("../examples/", import.meta.url);
const EXAMPLE_PACKAGES = fs.readdirSync(EXAMPLE_DIRECTORY, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(new URL(`${entry.name}/package.json`, EXAMPLE_DIRECTORY)))
  .map((entry) => `examples/${entry.name}`);

test("RAC-2434 examples packages carry no retired package metadata, and their built-in block stays narrow", () => {
  assert.ok(EXAMPLE_PACKAGES.length > 0, "examples/ has at least one package to read");
  for (const packagePath of EXAMPLE_PACKAGES) {
    const manifest = manifestOf(packagePath);
    const serialized = JSON.stringify(manifest);
    for (const retired of ["migrationGoals", "legacySources"]) {
      assert.ok(!serialized.includes(retired), `${packagePath}/package.json still carries ${retired}`);
    }
    const block = manifest["molis-work"];
    if (block !== undefined) {
      for (const key of Object.keys(block)) assert.ok(PLUGIN_BLOCK_KEYS.includes(key), `${packagePath}: ${key} is not a built-in block key`);
      assert.ok(PACKAGE_MATURITY.includes(String(block.maturity)), `${packagePath}: ${String(block.maturity)} is not a maturity word`);
      assert.equal(block.registration, "./registration", `${packagePath}: registration`);
    }
  }
});

test("W5-15-09 capability names have exactly one writer each", () => {
  const byPath = new Map(WORKSPACE_PACKAGES.map((item) => [item.path, item]));
  const capabilities = (packagePath: string) => byPath.get(packagePath)?.capabilities ?? [];
  // The orphan that only lived in workbench's package.json is gone.
  assert.ok(
    !JSON.stringify(manifestOf("apps/workbench")).includes("workbench.goals-proposal-composition.v1"),
    "the workbench orphan capability is deleted",
  );
  // The name that only lived in a deleted descriptor does not sneak back.
  const allCapabilities = JSON.stringify(WORKSPACE_PACKAGES.map((item) => item.capabilities));
  assert.ok(!allCapabilities.includes("workflows.actions.v1"), "the descriptor-only name disappears with the descriptor");
  // Names the plugins already declared in their own block stay there, in one place.
  for (const packagePath of ["plugins/native/schedule"]) {
    const block = manifestOf(packagePath)["molis-work"];
    assert.deepEqual(block?.capabilities, capabilities(packagePath), `${packagePath}: the plugin block is the only writer`);
  }
  assert.ok(capabilities("plugins/native/schedule").includes("schedule.actions.v1"));
  assert.ok(capabilities("plugins/native/schedule").includes("schedule.conversation-tasks.v1"));
  assert.ok(capabilities("modules/shelf").includes("shelf.actions.v1"));
  // Modules keep their capability names in the registry; no package block carries them.
  assert.ok(capabilities("modules/characters").includes("characters.actions.v1"));
  assert.equal(manifestOf("modules/characters")["molis-work"], undefined, "modules/characters: the registry is the only writer");
});
