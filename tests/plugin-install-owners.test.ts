import { ISOLATED_OWNERS, listedDigest, listedPackage, ownersOf } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginRuntimeRepository, PluginRuntime, assertConsentsDeclared, resolveActionProviderId, consentSubject, declarationsNeedingConsent, preinstallConsents } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";

// RAC-380 (batch 113 X-1a, 129-6 ②): whether an install is the release's own package of its UUID is answered only by the release's list
// (`PluginOwners.preinstalled`): its (UUID, package digest), run in the extension process. Nothing a plugin writes, and nothing a stored
// record says, makes it so.
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const ID = "926d014c-f0b6-4b0a-94dd-69424f8ff463", SOURCE = "94020ba8-1177-4976-a21a-f2ee58b702e2";

function manifest(extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: ID, name: "Owner fixture",
    publisher: { publisher_id: "someone" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    ...extra,
  };
}
const definition = (value: PluginManifest, execution?: "sandbox"): PluginDefinition =>
  ({ manifest: value, ...(execution ? { execution } : {}), async start() { return { views: [] }; }, async stop() {} }) as PluginDefinition;

test("RAC-380 nothing a plugin writes makes it the release's package", () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS });
  const claimed = definition(Object.assign(manifest(), { bundled: true }));
  // A field outside the Manifest contract is refused by name (decision 92 ③), so the claim cannot even install.
  assert.throws(() => runtime.install({ definition: claimed, deployment: "local", grants: [] }), { code: "plugin.manifest_invalid" });
  assert.throws(() => runtime.installPreinstalled(listedPackage(definition(manifest()))), code("plugin.id_namespace_conflict"), "a list that does not name it");
  assert.equal(runtime.list().length, 0, "the refusals leave no record");
});

test("RAC-380 a UUID the release preinstalls runs only the package its list names, in the extension process", () => {
  const listed = listedPackage(definition(manifest())), owners = ownersOf([listed]);
  // Each refused with its one code: not the listed package of the UUID, or a package claimed in the Host's process.
  const refused: readonly [unknown, string][] = [
    [definition(manifest()), "plugin.id_namespace_conflict"], // the same Manifest, in the Host's process
    [definition(manifest(), "sandbox"), "plugin.id_namespace_conflict"], // in the extension process with no package
    [{ ...definition(manifest(), "sandbox"), package_digest: "a".repeat(64) }, "plugin.id_namespace_conflict"], // another package of the UUID
    [{ ...listed, execution: undefined }, "plugin.in_process_denied"], // the listed digest, in the Host's process
  ];
  for (const [candidate, refusal] of refused) {
    const runtime = new PluginRuntime(undefined, undefined, { owners });
    assert.throws(() => runtime.install({ definition: candidate as PluginDefinition, deployment: "local", grants: [] }), code(refusal));
    assert.throws(() => runtime.installPreinstalled(candidate as PluginDefinition), code("plugin.id_namespace_conflict"));
    assert.equal(runtime.list().length, 0, "the refusal leaves no record");
  }
  // The listed (UUID, digest) installs, by the person or by the release, whichever object carries it: the list decides, not who made it.
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).install({ definition: { ...listed }, deployment: "local" }).install.package_digest, listedDigest(ID));
  assert.equal(new PluginRuntime(undefined, undefined, { owners }).installPreinstalled({ ...listed }).install.execution, "sandbox");
});

test("RAC-380 a stored record decides nothing: an install over it gains no grant and keeps the bare plugin UUID as its provider", () => {
  const value = manifest({ permissions: [{ permission: "fixture:read", reason: "Pinned by the test" }] });
  for (const execution of [undefined, "sandbox"] as const) {
    const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const plugin = definition(value, execution);
    const installed = runtime.install({ definition: plugin, deployment: "local", grants: [] }).install;
    repository.save({ ...installed, package_digest: listedDigest(ID) } as never);
    assert.throws(() => runtime.install({ definition: plugin, deployment: "local", grants: [] }), code("plugin.upgrade_required"),
      "a digest written into the row is other content, never the release's package");
    assert.equal(resolveActionProviderId(installed), value.plugin_uuid, "the provider is the bare plugin UUID wherever the code runs");
  }
});

const wiredManifest = () => manifest({ permissions: [{ permission: "artifact:read", reason: "Pinned by the test" }], artifacts: { produces: [], consumes: [{ artifact_type_id: "doc", schema_version: 1 }] },
    ports: { inputs: [{ port: "docs", artifact_type_id: "doc", schema_version: 1, default_source: { plugin_id: SOURCE, port: "doc" } }],
      input_groups: [{ group_id: "ask", title: "问一问", ports: ["docs"], default: true }], outputs: [] } } as Partial<PluginManifest>);

test("RAC-385 a preinstalled package's install holds what it declares and the consents installing the app gives; any other install the person's", () => {
  const wired = wiredManifest();
  const listed = listedPackage(definition(wired)), source = listedPackage(definition({ ...manifest(), plugin_uuid: SOURCE }));
  const consents = new MemoryPluginConsentLedger(), repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: ownersOf([listed, source]), consents });
  const installed = runtime.installPreinstalled(listed).install;
  assert.deepEqual(installed.grants, ["artifact:read"]);
  assert.deepEqual(consents.consents(ID).map(row => [row.kind, row.granted_by]).sort(), [["default_group", "host_build"], ["default_wiring", "host_build"]]);
  assert.equal(runtime.installPreinstalled(listed).replayed, true, "the same package again changes nothing");
  // Another release's package of the same UUID: the same installation, holding what the new Manifest declares.
  const next = listedPackage(definition({ ...wired, permissions: [...wired.permissions, { permission: "fixture:write", reason: "Pinned by the test" }] }), "b".repeat(64));
  const replaced = new PluginRuntime(repository, undefined, { owners: ownersOf([next, source]), consents }).installPreinstalled(next).install;
  assert.deepEqual([replaced.install_id, replaced.installation_generation, replaced.installed_at, replaced.state], [installed.install_id, installed.installation_generation, installed.installed_at, installed.state]);
  assert.deepEqual([replaced.package_digest, replaced.grants], ["b".repeat(64), ["artifact:read", "fixture:write"]]);
  // A person's install records the person's consents, whatever it installs.
  const person = new MemoryPluginConsentLedger();
  new PluginRuntime(undefined, undefined, { owners: ownersOf([listed]), consents: person }).install({ definition: listed, deployment: "local", consents: [{ kind: "default_group", subject: "ask" }] });
  assert.deepEqual(person.consents(ID).map(row => row.granted_by), ["user"]);
});

test("129-6 a replacement interrupted after the ledger committed cannot undo a later revocation", () => {
  const previous = listedPackage(definition(manifest()));
  const listed = listedPackage(definition(wiredManifest()), "c".repeat(64)), source = listedPackage(definition({ ...manifest(), plugin_uuid: SOURCE }));
  const consents = new MemoryPluginConsentLedger(), repository = new MemoryPluginRuntimeRepository();
  const original = new PluginRuntime(repository, undefined, { owners: ownersOf([previous]), consents }).installPreinstalled(previous).install;
  const options = { owners: ownersOf([listed, source]), consents };
  const write = consents.record.bind(consents);
  const interrupted = new Error("Interrupted after commit");
  consents.record = entry => { write(entry); throw interrupted; };
  assert.throws(() => new PluginRuntime(repository, undefined, options).installPreinstalled(listed), interrupted);
  consents.record = write;
  const records = consents.consents(ID);
  assert.equal(records.length, 2);
  const revoked = consents.revoke(records[0]!.consent_id, new Date().toISOString());
  assert.ok(revoked?.revoked_at);
  const replay = new PluginRuntime(repository, undefined, options).installPreinstalled(listed);
  assert.equal(replay.install.installation_generation, original.installation_generation);
  assert.equal(replay.install.package_digest, listed.package_digest);
  assert.deepEqual(consents.consents(ID), [revoked, records[1]]);
});

test("129-6 a manual reinstall does not inherit an interrupted release's default consents", async () => {
  const listed = listedPackage(definition(wiredManifest())), source = listedPackage(definition({ ...manifest(), plugin_uuid: SOURCE }));
  const consents = new MemoryPluginConsentLedger(), repository = new MemoryPluginRuntimeRepository();
  const options = { owners: ownersOf([listed, source]), consents };
  const runtime = new PluginRuntime(repository, undefined, options);
  const write = consents.record.bind(consents);
  const unavailable = new Error("Ledger unavailable");
  consents.record = () => { throw unavailable; };
  assert.throws(() => runtime.installPreinstalled(listed), unavailable);
  const first = runtime.get(ID);
  consents.record = write;
  await runtime.uninstall(ID, { retain_private_data: true });
  const restored = runtime.install({ definition: listed, deployment: "local" }).install;
  assert.notEqual(restored.installation_generation, first.installation_generation);
  assert.equal(new PluginRuntime(repository, undefined, options).installPreinstalled(listed).replayed, true);
  assert.deepEqual(consents.consents(ID), [], "only the person can agree to this installation's default");
});

test("RAC-385 an uninstalled preinstalled plugin stays uninstalled: only the person installs it again", async () => {
  const listed = listedPackage(definition(manifest())), runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf([listed]) });
  const { install } = runtime.installPreinstalled(listed);
  await runtime.uninstall(install.install_id, { retain_private_data: true });
  assert.throws(() => runtime.installPreinstalled(listed), code("plugin.state_invalid"));
  assert.equal(runtime.get(install.install_id).state, "uninstalled");
  assert.equal(runtime.install({ definition: listed, deployment: "local" }).install.state, "installed", "the person's install brings it back");
});

test("RAC-384 the declarations that ask for consent are written one way, and a changed declaration is another subject", () => {
  const value = manifest({
    ports: { inputs: [{ port: "docs", artifact_type_id: "doc", schema_version: 1, default_source: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", port: "doc" } }],
      input_groups: [{ group_id: "ask", title: "问一问", ports: ["docs"], default: true }, { group_id: "other", title: "别的", ports: ["docs"] }], outputs: [] },
  } as Partial<PluginManifest>);
  const listed = (pluginId: string) => pluginId === "94020ba8-1177-4976-a21a-f2ee58b702e2";
  assert.deepEqual(declarationsNeedingConsent(value).map(({ kind, subject }) => [kind, subject]), [
    ["default_wiring", "docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc"],
    ["default_group", "ask"],
  ]);
  assert.equal(consentSubject.defaultWiring("docs", { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", port: "doc" }), "docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc");
  assert.deepEqual(preinstallConsents(value, () => false).map(item => item.kind), ["default_group"], "a wiring to a source the release does not preinstall waits for the person");
  assert.deepEqual(declarationsNeedingConsent(manifest()), []);
  assert.deepEqual(preinstallConsents(value, listed).map(item => item.subject), ["docs<-94020ba8-1177-4976-a21a-f2ee58b702e2:doc", "ask"]);
});

test("RAC-384 a consent is accepted only for a declaration of this Manifest, exactly as written", () => {
  const value = manifest();
  for (const grant of [{ kind: "always_on", subject: "always_on" }, { kind: "default_group", subject: "always_on" }, { kind: "default_wiring", subject: "docs<-x:y@z" },
    { kind: "local_directory", subject: "always_on" }]) {
    assert.throws(() => assertConsentsDeclared(value, [grant as never]), code("plugin.declaration_invalid"), JSON.stringify(grant));
  }
});

