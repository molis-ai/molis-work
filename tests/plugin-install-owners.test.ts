import { ISOLATED_OWNERS, ownersOf } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginRuntimeRepository, PluginRuntime, assertConsentsDeclared, resolveActionProviderId, consentGranter, consentSubject, declarationsNeedingConsent, ownerBuildConsents } from "@molis-ai/molis-work-plugin-runtime";

// RAC-380 (batch 113 X-1a): whether the Host's build owns an install is answered only by the definition objects the Host registered
// (`PluginOwners.owns`). Nothing a plugin writes, and nothing a stored record says, makes it owned.
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

function manifest(extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: "926d014c-f0b6-4b0a-94dd-69424f8ff463", name: "Owner fixture", kind: "app",
    publisher: { publisher_id: "someone" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    ...extra,
  };
}
const definition = (value: PluginManifest, execution?: "sandbox"): PluginDefinition =>
  ({ manifest: value, ...(execution ? { execution } : {}), async start() { return { kind: "app", views: [] }; }, async stop() {} }) as PluginDefinition;

test("RAC-380 nothing a plugin writes makes it owned", () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS });
  const claimed = definition(Object.assign(manifest(), { bundled: true }));
  assert.equal(runtime.owns(claimed), false);
  // A field outside the Manifest contract is refused by name (decision 92 ③), so the claim cannot even install.
  assert.throws(() => runtime.install({ definition: claimed, deployment: "local", grants: [] }), { code: "plugin.manifest_invalid" });
  assert.equal(runtime.list().length, 0, "the refusal leaves no record");
  // A copy of an owned definition is not the object the Host registered.
  const owned = definition(manifest()), owners = ownersOf([owned]);
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).owns(definition(manifest())), false);
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).install({ definition: owned, deployment: "local" }).install.state, "installed");
});

test("RAC-380 code the Host does not own cannot take an owned id", () => {
  const owned = definition(manifest()), runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf([owned]) });
  assert.throws(() => runtime.install({ definition: definition(manifest()), deployment: "local", grants: [] }), code("plugin.id_namespace_conflict"));
  assert.equal(runtime.list().length, 0, "the refusal leaves no record");
});

test("RAC-380 a stored record's publisher_trust decides nothing: forged to \"host\", an install gains no grant, ownership or owner's provider id", () => {
  // Batch 113 X-1a: the field stays in the contract until W1-f deletes it, and no authorization decision reads it.
  const value = manifest({ permissions: [{ permission: "fixture:read", reason: "Pinned by the test" }] });
  for (const execution of [undefined, "sandbox"] as const) {
    const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const code = definition(value, execution);
    const installed = runtime.install({ definition: code, deployment: "local", grants: [] }).install;
    repository.save({ ...installed });
    const again = runtime.install({ definition: code, deployment: "local", grants: [] }).install;
    assert.deepEqual(again.grants, [], "installing again does not follow it as the Host's build, which would hold every declared permission");
    assert.equal(runtime.owns(code), false);
    assert.equal(resolveActionProviderId(again), value.plugin_uuid, "the provider is the bare plugin UUID wherever the code runs");
  }
});

test("RAC-383 an owned definition never runs as an installed code package", () => {
  const packaged = { ...definition(manifest(), "sandbox"), package_digest: "a".repeat(64) }, runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf([packaged]) });
  assert.throws(() => runtime.install({ definition: packaged, deployment: "local" }), code("plugin.grant_denied"));
  assert.equal(runtime.list().length, 0);
  // Shipped built-ins run in the same confined ExtensionHost (`execution: "sandbox"`, without `package_digest`, 113-5 ② / C-10).
  const shipped = definition(manifest(), "sandbox");
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ownersOf([shipped]) }).install({ definition: shipped, deployment: "local" }).install.execution, "sandbox");
  assert.equal(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }).install({ definition: definition(manifest(), "sandbox"), deployment: "local", grants: [] }).install.execution, "sandbox");
});

test("RAC-385 the Host agrees for its own build and a person for every other install", () => {
  assert.equal(consentGranter(true), "host_build");
  assert.equal(consentGranter(false), "user");
});

test("RAC-384 the declarations that ask for consent are written one way, and a changed declaration is another subject", () => {
  const value = manifest({
    ports: { inputs: [{ port: "docs", artifact_type_id: "doc", schema_version: 1, default_source: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", port: "doc" } }],
      input_groups: [{ group_id: "ask", title: "问一问", ports: ["docs"], default: true }, { group_id: "other", title: "别的", ports: ["docs"] }], outputs: [] },
  } as Partial<PluginManifest>);
  const ownsSource = (pluginId: string) => pluginId === "94020ba8-1177-4976-a21a-f2ee58b702e2" ;
  assert.deepEqual(declarationsNeedingConsent(value).map(({ kind, subject }) => [kind, subject]), [
    ["default_wiring", "docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc"],
    ["default_group", "ask"],
  ]);
  assert.equal(consentSubject.defaultWiring("docs", { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", port: "doc" }), "docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc");
  assert.deepEqual(ownerBuildConsents(value, () => false).map(item => item.kind), ["default_group"], "a wiring whose source cannot be named cannot be agreed to");
  assert.deepEqual(declarationsNeedingConsent(manifest()), []);
  assert.deepEqual(ownerBuildConsents(value, ownsSource).map(item => item.subject), ["docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc", "ask"]);
});

test("RAC-384 a consent is accepted only for a declaration of this Manifest, exactly as written", () => {
  const value = manifest();
  for (const grant of [{ kind: "always_on", subject: "always_on" }, { kind: "default_group", subject: "always_on" }, { kind: "default_wiring", subject: "docs<-x:y@z" },
    { kind: "local_directory", subject: "always_on" }]) {
    assert.throws(() => assertConsentsDeclared(value, [grant as never]), code("plugin.declaration_invalid"), JSON.stringify(grant));
  }
});

