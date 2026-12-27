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
  // S11 moved the two production Modules (Goals and Governance) into their plugin; FI-5 merged four production packages (the Feed, Sources
  // and Signals Modules, the listener host) into the Feed plugin. PG-077 removes the Artifact plugin shell; its existing platform
  // Module remains production. Personal synchronization adds the slice module-sync-replication,
  // and WORK-01 adds the account service as a slice (2026-11-05). Batch 09 adds the production AI-kits aggregator horizontal/kit.
  // Batch 16 adds horizontal/appearance as a slice; batch 15 adds the composition service horizontal/surfaces as a slice.
  // Batch 06 retires the production Files plugin package. Batch 28 adds the observation service horizontal/observation as a slice.
  // Batch 17 adds the experimental plugins/native/risk.
  const counts: Record<string, number> = {};
  for (const item of WORKSPACE_PACKAGES) {
    assert.ok(PACKAGE_MATURITY.includes(item.maturity), `${item.path}: ${item.maturity}`);
    counts[item.maturity] = (counts[item.maturity] ?? 0) + 1;
  }
  // Batch 17 adds the experimental plugins/native/risk, batch 19 plugins/native/work-brief, batch 30 horizontal/evaluation; batch 32
  // the slices modules/acceptance and horizontal/mainline; batch 34 the slice horizontal/sessions; batch 39 the slices
  // horizontal/automation-recommender and horizontal/permissions. Batch 38 adds the horizontal/blueprints slice.
  // The quality audit retires the inactive experimental WebQuery integration package. #2243 retires the production reference plugin
  // plugins/native/text-stats. Batch 47 moves plugins/native/plugin-builder to horizontal/plugin-studio, a slice either way.
  // 44B retires the slice plugins/native/alchemist, folds the production integration-youtube into rss, and moves the slice
  // plugins/native/shelf into the platform part modules/shelf; batch 37 adds the horizontal/home slice. Batch 106 adds the slices
  // horizontal/evidence and horizontal/person-settings. Batch 113 X-2a retires the production packages/plugin-sandbox (every plugin runs
  // in the one ExtensionHost), BLIND-25 retires production packages/im-ui, and 4B-X2a retires slice horizontal/home (folded into
  // horizontal/surfaces). D5-07 folds the production integration-github, -gmail and -rss into the production integration-catalog.
  // Wave 4C-K (SLIM-05 / SLIM-09) retires slice horizontal/evidence (folded into packages/storage home.db) and production
  // horizontal/connector-host (stores moved into apps/local-host/src/connectors). Wave 4D-K (BLIND-28) folds the two single-consumer
  // slices horizontal/person-settings and horizontal/automation-recommender into apps/local-host (67 -> 65 packages).
  // Audit Wave A (BLIND-27) extracts the dev-only component board from packages/design-system/src/board into tooling/design-board (65 -> 66 packages).
  // 110-2 adds production packages/sync-journal (the change journal and person-config sync moved out of packages/storage).
  // 127-4c adds the shared translation checker to tooling.
  // 62-4B-2a adds production horizontal/code-intelligence (the language servers moved out of horizontal/agent-host).
  // Phase 2C B-01 folds 4 single-consumer packages (production horizontal/kit, slice modules/attention-resumption, production apps/cli
  // into apps/local-host; experimental apps/server into apps/desktop; 70 -> 66 packages).
  // 62-4B-2e adds production packages/host-base (what the Host's parts share below its services, moved out of apps/local-host).
  // 62-4B-2e also adds production horizontal/browser (the browser the Host drives, moved out of apps/local-host; 66 -> 68 packages).
  // 62-4B-2e also adds production horizontal/computer (computer use, moved out of apps/local-host; 68 -> 69 packages).
  // 62-4B-2e also adds production horizontal/materials (reading materials, moved out of apps/local-host; 69 -> 70 packages).
  // 62-4B-2e also adds production horizontal/installer (installing, connecting, uninstalling; moved out of apps/local-host; 70 -> 71 packages).
  // 62-4B-2f adds production horizontal/connectors (the service connections, moved out of apps/local-host; 71 -> 72 packages).
  // 2026-12-23 adds production horizontal/models (the models the person set up, moved out of apps/local-host; 73 -> 74 packages).
  // 125-3a adds slice horizontal/notifications (what the person is told; 74 -> 75 packages).
  // 2026-12-26 adds production horizontal/attention (what waits on the person, moved out of apps/local-host; 75 -> 76 packages).
  // B-4 folds slice modules/private-work-context into modules/projects/src/runtime-bindings (76 -> 75 packages).
  assert.deepEqual(counts, { production: 51, experimental: 2, slice: 22 });
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/permissions").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/sessions").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/observation").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/evaluation").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/account").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/appearance").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "horizontal/surfaces").map(item => item.maturity), ["slice"]);
  assert.deepEqual(WORKSPACE_PACKAGES.filter(item => item.path === "modules/artifacts").map(item => item.maturity), ["production"]);
  assert.equal(WORKSPACE_PACKAGES.some(item => item.path === "plugins/native/artifacts"), false, "only the retired shell disappears");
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
