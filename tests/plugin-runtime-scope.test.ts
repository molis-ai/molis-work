import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { codeBundle, PACKAGE_PLUGIN_ID, packageAuthor } from "./fixtures/code-package.js";
import { ISOLATED_OWNERS, listedPackage, ownersOf } from "./fixtures/isolated-host.js";
import { contentPackageParts } from "./fixtures/content-package.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { catalogProblems, PLATFORM_PLUGIN_REGISTRATIONS } from "@molis-ai/molis-work-app-local-host";

// specs/archive/repository-anti-corruption/slices/platform-local-tools-home-scope.md, PG-011: where a plugin runs is its Manifest's `runtime`,
// and only code the Host's build owns runs in the Home with the Host's powers. BL-628 (S-80, the person decided 2026-10-26) opens one more
// way in: a package that runs in the sandbox. Batch 113 X-1a: decided by what the Host owns, not by a trust level.

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

const manifest = (runtime: unknown, extra: Partial<PluginManifest> = {}): PluginManifest => ({
  plugin_uuid: "c31b50fa-ea2f-488e-83f9-dc50b38ab9bc", name: "Scope fixture",
  publisher: { publisher_id: "someone" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  ...(runtime === undefined ? {} : { runtime }), ...extra,
} as PluginManifest);
const definition = (value: PluginManifest): PluginDefinition =>
  ({ manifest: value, async start() { return { views: [] }; }, async stop() {} }) as PluginDefinition;
const sandboxed = (value: PluginManifest): PluginDefinition => ({ ...definition(value), execution: "sandbox" }) as PluginDefinition;
const runtimeOf = () => new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });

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
    assert.throws(() => parsePluginManifest(manifest(runtime)), declarationRefusal(mentions, "plugin.manifest_invalid"), JSON.stringify(runtime));
  }
});

test("RAC-740 the Home plugins the Host ships declare personal scope only in their Manifests", () => {
  assert.ok(PLATFORM_PLUGIN_REGISTRATIONS.some(entry => entry.manifest.runtime?.scope === "home"));
  assert.deepEqual(catalogProblems(PLATFORM_PLUGIN_REGISTRATIONS), []);
  for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) {
    assert.equal("runtime" in entry, false, entry.manifest.plugin_uuid);
    parsePluginManifest(entry.manifest);
  }
});

test("RAC-741 S-80 runtime.scope home never runs in the Host's process, a preinstalled package's included; in the extension process it installs", () => {
  const home = definition(manifest({ scope: "home" }));
  const refused = runtimeOf();
  assert.throws(() => refused.install({ definition: home, deployment: "local", grants: [] }), code("plugin.home_scope_unavailable"));
  assert.deepEqual(refused.list(), []);
  // 129-6 ②: the release's own package of a personal-space plugin runs in the extension process like any other; nothing runs it in the Host.
  const listed = listedPackage(definition(manifest({ scope: "home" }))), owners = ownersOf([listed]);
  assert.throws(() => new PluginRuntime(undefined, undefined, { owners }).install({ definition: { ...listed, execution: "host" }, deployment: "local", grants: [] }),
    (error: unknown) => error instanceof ActionError && (error.code === "plugin.in_process_denied" || error.code === "plugin.id_namespace_conflict"));
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).installPreinstalled(listed).install.state, "installed");
  // A project plugin is not asked: it writes no runtime.
  assert.equal(runtimeOf().install({ definition: definition(manifest(undefined)), deployment: "local", grants: [] }).install.state, "installed");
});

test("RAC-960 S-34 a sandboxed package may write runtime.scope home; on a preinstalled UUID only the listed package installs, and nothing makes another one the release's", () => {
  const home = sandboxed(manifest({ scope: "home" }));
  assert.equal(runtimeOf().install({ definition: home, deployment: "local", grants: [] }).install.state, "installed");
  const listed = listedPackage(sandboxed(manifest({ scope: "home" }))), owners = ownersOf([listed]);
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).installPreinstalled(listed).install.package_digest, listed.package_digest);
  // Another package of the UUID, or the listed digest claimed in the Host's process, is not the release's (S-34), leaving no record.
  for (const other of [{ ...listed, package_digest: "0".repeat(64) }, { ...listed, execution: undefined }] as PluginDefinition[]) {
    const runtime = new PluginRuntime(undefined, undefined, { owners });
    assert.throws(() => runtime.install({ definition: other, deployment: "local", grants: [] }),
      (error: unknown) => error instanceof ActionError && (error.code === "plugin.id_namespace_conflict" || error.code === "plugin.in_process_denied"));
    assert.throws(() => runtime.installPreinstalled(other), code("plugin.id_namespace_conflict"));
    assert.deepEqual(runtime.list(), []);
  }
});

test("a partition runs both an external personal skill pack and a project-only package", () => {
  const content = sandboxed(contentPackageParts("scope-fixture", { scope: "home" }).manifest);
  for (const candidate of [content, sandboxed(manifest({ scope: "home" })), sandboxed(manifest(undefined))]) {
    assert.equal(runtimeOf().install({ definition: candidate, deployment: "local" }).install.plugin_id, candidate.manifest.plugin_uuid);
  }
});

test("RAC-961 a partition accepts sandboxed personal-space packages only after confirmation, while a project-only install stays in its selected partition", async t => {
  const host = await openTestHome(t);
  const selected = await createPackageProject(host, "Selected project");
  const other = await createPackageProject(host, "Other project");
  const author = packageAuthor();
  const listed = async (partition: typeof selected) => (await partition.overview()).some(row => row.plugin_id === PACKAGE_PLUGIN_ID);
  await selected.install(codeBundle(author));
  assert.equal(await listed(selected), true);
  assert.equal(await listed(other), false);
  const base = `/projects/${selected.project_id}/api/plugin-trust/install`;
  const preview = await host.web.post<{ preview_id: string; runtime_scope: string }>(base + "/preview", { bundle: codeBundle(author, undefined, { scope: "home" }) });
  assert.equal(preview.runtime_scope, "home");
  await assert.rejects(host.web.post(`/projects/${other.project_id}/api/plugin-trust/install/confirm`, { preview_id: preview.preview_id, consent: true }),
    { code: "plugin.preview_unknown" }, "a different partition cannot confirm the global install");
  assert.equal(await listed(other), false, "a global preview does not extend the project installation");
  await host.web.post(base + "/confirm", { preview_id: preview.preview_id, consent: true });
  assert.equal(await listed(other), true);
});

test("RAC-742 local_tools installs the same way whoever built the plugin: the Host's own build, and code it does not own in either runtime, with the grant installing gives", () => {
  // 总规范 §5.9 item 69: one declaration, one consent on the sheet, one check in the service; no list of plugins that may not declare it.
  const declares = { permissions: [{ permission: "local-tools:read", reason: "Look for the tools it can use" }], local_tools: { tools: [{ tool_id: "probe", binaries: ["probe"] }] } } as Partial<PluginManifest>;
  const inHost = definition(manifest(undefined, declares)), inSandbox = sandboxed(manifest(undefined, declares));
  for (const declared of [inHost, inSandbox]) {
    const { install } = runtimeOf().install({ definition: declared, deployment: "local", grants: ["local-tools:read"] });
    assert.deepEqual([install.plugin_id, install.grants], [declared.manifest.plugin_uuid, ["local-tools:read"]], declared.execution ?? "host");
  }
  // The release's own package holds what it declares, and a plugin that declares none is not asked either.
  const listed = listedPackage(definition(manifest(undefined, declares)));
  assert.deepEqual(new PluginRuntime(undefined, undefined, { owners: ownersOf([listed]) }).installPreinstalled(listed).install.grants, ["local-tools:read"]);
  assert.equal(runtimeOf().install({ definition: definition(manifest(undefined)), deployment: "local", grants: [] }).install.state, "installed");
});
