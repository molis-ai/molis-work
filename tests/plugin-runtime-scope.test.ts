import { ISOLATED_OWNERS, ownersOf } from "./fixtures/isolated-host.js";
import { contentPackageParts } from "./fixtures/content-package.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { catalogProblems } from "@molis-ai/molis-work-app-local-host";

// specs/archive/repository-anti-corruption/slices/platform-local-tools-home-scope.md, PG-011: where a plugin runs is its Manifest's `runtime`,
// and only code the Host's build owns runs in the Home with the Host's powers. BL-628 (S-80, the person decided 2026-10-26) opens one more
// way in: a package that runs in the sandbox. Batch 113 X-1a: decided by what the Host owns, not by a trust level.

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

const manifest = (runtime: unknown, extra: Partial<PluginManifest> = {}): PluginManifest => ({
  plugin_uuid: "c31b50fa-ea2f-488e-83f9-dc50b38ab9bc", name: "Scope fixture", kind: "app",
  publisher: { publisher_id: "someone" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  ...(runtime === undefined ? {} : { runtime }), ...extra,
} as PluginManifest);
const definition = (value: PluginManifest): PluginDefinition =>
  ({ manifest: value, async start() { return { kind: "app", views: [] }; }, async stop() {} }) as PluginDefinition;
const sandboxed = (value: PluginManifest): PluginDefinition => ({ ...definition(value), execution: "sandbox" }) as PluginDefinition;
const runtimeOf = (scope?: "home" | "project") => new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS, ...(scope ? { scope } : {}) });

test("RAC-739 a Manifest says it runs in the Home with runtime.scope alone; the dual-instance mark is gone (batch 109-3, S-80)", () => {
  assert.equal(parsePluginManifest(manifest(undefined)).runtime, undefined, "a project plugin writes nothing");
  assert.deepEqual(parsePluginManifest(manifest({ scope: "home" })).runtime, { scope: "home" });
  for (const [runtime, mentions] of [
    ["home", /runtime 必须为对象/u],
    [[], /runtime 必须为对象/u],
    [{}, /runtime\.scope 只能写 "home"/u],
    [{ scope: "project" }, /runtime\.scope 只能写 "home"/u],
    [{ scope: "platform" }, /runtime\.scope 只能写 "home"/u],
    [{ scope: "home", dual_instance: true }, /runtime 不认这些字段：dual_instance/u],
    [{ dual_instance: true }, /runtime\.scope 只能写 "home"/u],
    [{ scope: "home", trust: "host" }, /runtime 不认这些字段：trust/u],
  ] as const) {
    assert.throws(() => parsePluginManifest(manifest(runtime)), (error: unknown) => error instanceof ActionError && mentions.test(error.message), JSON.stringify(runtime));
  }
});

test("RAC-740 the Home plugins the Host ships say so in their Manifests, and the Host's code for a Home instance goes with exactly those", () => {
  const home = BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.runtime?.scope === "home").map(entry => entry.project_plugin_id).sort();
  // Goals left this list in batch 41 (41-2): its Home half was the method library, which is a system Skill pack now. Shelf left it in
  // batch 44B (PR2b): it is a platform part the runtime hosts (`system.shelf`, `modules/shelf/src/surface`), not a catalog plugin.
  // Jelly left it in batch 108: it keeps a library in each partition. Feed and Work Brief left it in batch 109 (109-1): Feed's evidence
  // holds are the platform's (`horizontal/evidence`), and Work Brief keeps a library in each partition.
  assert.deepEqual(home, []);
  // Batch 109-3: a catalog plugin runs in each partition; no registration names Home code, and none may (`catalogProblems`).
  for (const entry of BUILTIN_PLUGIN_CATALOG) assert.equal("runtime" in entry, false, `${entry.project_plugin_id}: a catalog registration names no Home code`);
  const work = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "work-brief")!;
  assert.match(catalogProblems([...BUILTIN_PLUGIN_CATALOG.filter(entry => entry !== work), { ...work, manifest: { ...work.manifest, runtime: { scope: "home" } } }]).join("\n"),
    /work-brief: a catalog plugin runs in each partition, never in the Home/u);
  for (const entry of BUILTIN_PLUGIN_CATALOG) parsePluginManifest(entry.manifest);
});

test("RAC-741 runtime.scope home is installed only for the Host's own build: code the Host does not own that would run in its process is refused", () => {
  const home = definition(manifest({ scope: "home" }));
  for (const scope of [undefined, "home", "project"] as const) {
    const refused = runtimeOf(scope);
    assert.throws(() => refused.install({ definition: home, deployment: "local", grants: [] }), code("plugin.home_scope_unavailable"), `in a ${scope ?? "silent"} Runtime`);
    assert.deepEqual(refused.list(), [], "nothing is recorded for a refused install");
  }
  // A copy of an owned definition is not the owned one.
  const owners = ownersOf([home]);
  assert.throws(() => new PluginRuntime(undefined, undefined, { owners }).install({ definition: { ...home }, deployment: "local", grants: [] }), code("plugin.id_namespace_conflict"));
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).install({ definition: home, deployment: "local" }).install.state, "installed");
  // A project plugin is not asked: it writes no runtime.
  assert.equal(runtimeOf().install({ definition: definition(manifest(undefined)), deployment: "local", grants: [] }).install.state, "installed");
});

test("RAC-960 a sandboxed package may write runtime.scope home, and a packaged sandboxed definition never installs as host-owned", () => {
  const home = sandboxed(manifest({ scope: "home" }));
  assert.equal(runtimeOf("home").install({ definition: home, deployment: "local", grants: [] }).install.state, "installed");
  // Shipped built-ins run in the confined ExtensionHost with no `package_digest` (113-5 ②), while an installed code package carrying
  // `package_digest` is still refused as host-owned (S-34), leaving no record.
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ownersOf([home]), scope: "home" }).install({ definition: home, deployment: "local" }).install.state, "installed");
  const packaged = { ...home, package_digest: "0".repeat(64) } as PluginDefinition;
  const owned = new PluginRuntime(undefined, undefined, { owners: ownersOf([packaged]), scope: "home" });
  assert.throws(() => owned.install({ definition: packaged, deployment: "local", grants: [] }), code("plugin.grant_denied"));
  assert.deepEqual(owned.list(), []);
});

test("RAC-961 a partition accepts sandboxed personal-space packages and a Home-only runtime refuses project-only packages", () => {
  const home = sandboxed(manifest({ scope: "home" })), project = sandboxed(manifest(undefined));
  const projectRuntime = runtimeOf("project"), homeRuntime = runtimeOf("home");
  // Project-only sandboxed packages cannot cross into a Home-only runtime.
  assert.throws(() => homeRuntime.install({ definition: project, deployment: "local", grants: [] }), code("plugin.home_scope_unavailable"));
  assert.deepEqual(homeRuntime.list(), [], "a refused install leaves no record");
  // User A5-1 (#74): external sandboxed personal-space (`scope: "home"`) code packages run in partitions alongside personal Skill packs.
  assert.equal(projectRuntime.install({ definition: home, deployment: "local", grants: [] }).install.plugin_id, home.manifest.plugin_uuid);
  assert.equal(runtimeOf("project").install({ definition: project, deployment: "local", grants: [] }).install.plugin_id, project.manifest.plugin_uuid);
  assert.equal(homeRuntime.install({ definition: home, deployment: "local", grants: [] }).install.plugin_id, home.manifest.plugin_uuid);
  // A personal Skill pack (content, no code) is a member of every partition (user decision 2026-11-28): its Home scope runs in a partition.
  const content = sandboxed(contentPackageParts("scope-fixture", { scope: "home" }).manifest);
  assert.equal(runtimeOf("project").install({ definition: content, deployment: "local", grants: [] }).install.plugin_id, content.manifest.plugin_uuid);
  // The Host's own build is placed by the Host and not asked; the Host's in-process fixtures are not asked about the Home's Runtime.
  const ownedHome = definition(manifest({ scope: "home" }));
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ownersOf([ownedHome]), scope: "project" }).install({ definition: ownedHome, deployment: "local" }).install.state, "installed");
  assert.equal(runtimeOf("home").install({ definition: definition(manifest(undefined)), deployment: "local", grants: [] }).install.state, "installed");
  // A Runtime that says nothing about where it is (the Host's own tests) asks nothing.
  assert.equal(runtimeOf().install({ definition: project, deployment: "local", grants: [] }).install.plugin_id, project.manifest.plugin_uuid);
});

test("RAC-742 local_tools installs the same way whoever built the plugin: the Host's own build, and code it does not own in either runtime, with the grant installing gives", () => {
  // 总规范 §5.9 item 69: one declaration, one consent on the sheet, one check in the service; no list of plugins that may not declare it.
  const declares = { permissions: [{ permission: "local-tools:read", reason: "Look for the tools it can use" }], local_tools: { tools: [{ tool_id: "probe", binaries: ["probe"] }] } } as Partial<PluginManifest>;
  const inHost = definition(manifest(undefined, declares)), inSandbox = sandboxed(manifest(undefined, declares));
  for (const declared of [inHost, inSandbox]) {
    const { install } = runtimeOf().install({ definition: declared, deployment: "local", grants: ["local-tools:read"] });
    assert.deepEqual([install.plugin_id, install.grants], [declared.manifest.plugin_uuid, ["local-tools:read"]], declared.execution ?? "host");
  }
  // The Host's own build is asked nothing, and a plugin that declares none is not asked either.
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ownersOf([inHost]) }).install({ definition: inHost, deployment: "local" }).install.state, "installed");
  assert.equal(runtimeOf().install({ definition: definition(manifest(undefined)), deployment: "local", grants: [] }).install.state, "installed");
});
