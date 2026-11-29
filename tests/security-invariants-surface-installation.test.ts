import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HomeConsentLedger, runningProjectPlatform, PluginInstallService, SandboxPackageStore, pluginInstallActions, readSandboxIntegrationPackage, readSandboxPackage } from "@molis-ai/molis-work-app-local-host";
import { ActionError, defineSubjectContextAction, type ActionCallContext, type ActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementAttachActions, type PlacementCreateRequest } from "@molis-ai/molis-work-contracts/services/placement";
import { SANDBOX_PACKAGE_FILES, type PluginDefinition, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { HOST_BUILD_TRUST, MemoryPluginConsentLedger, MemoryPluginRuntimeRepository, PluginRuntime, signPluginPackage, verifyPluginPackageSignature } from "@molis-ai/molis-work-plugin-runtime";
import { sandboxActionId, sandboxPackageBuildId, sandboxPluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { presentationCatalog, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { fixture, mac, person, ref } from "./fixtures/home-sandbox.js";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { openTestHome } from "./fixtures/test-home.js";

const actionId = (pluginId: string, publisher: string, localId: string) => sandboxActionId(sandboxPackageBuildId(pluginId, publisher), localId);

function surfacePackage(publisher = newPublisher(), options: { pluginId?: string; version?: string; dependency?: string; writable?: boolean; listId?: string; startupDelay?: number; scope?: "home" | "project" } = {}): PluginPackageBundle {
  return signedPackage(publisher, (files, manifest) => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    const subject = { kind: "note", id: "n1" };
    const listId = options.listId ?? "notes.list";
    contract.operations[0]!.id = listId;
    contract.pages[0]!.regions[0]!.operationIds[0] = listId;
    files[SANDBOX_PACKAGE_FILES.interface] = files[SANDBOX_PACKAGE_FILES.interface]!.replaceAll("notes.list", listId);
    const context = defineSubjectContextAction(actionId(contract.pluginId, publisher.identity, "notes.context"), 1, "note", "Read note", []);
    const values = definePresentationValuesAction(actionId(contract.pluginId, publisher.identity, "notes.values"), 1, ["note"], "Read note values", []);
    contract.operations.push({ id: "notes.values", kind: "query", read_protocol: { kind: "presentation_values", subject_kinds: ["note"] },
      input: values.action.input_schema, output: values.action.output_schema!, effects: {}, errors: [], examples: [{ input: { subjects: [{ kind: "note", id: "n1" }], fields: [] }, output: { items: [] } }] });
    contract.operations.push({ id: "notes.context", kind: "query", read_protocol: { kind: "subject_context", subject_kind: "note" },
      input: context.action.input_schema, output: context.action.output_schema!, effects: {}, errors: [],
      examples: [{ input: { subject_id: subject.id }, output: { subject, revision: "1", title: "Note", content: "", truncated: false } }] });
    if (options.writable) contract.operations[1]!.effects.storage = ["read", "write"];
    else contract.operations[1]!.effects = {};
    contract.presentation = { objects: [{ kind: "note", fields: [{ key: "title", role: "title" }], forms: { chip: { fields: ["title"] } },
      actions: options.dependency ? [{ ref: options.dependency }] : [] }] };
    const runtime = options.scope === "project" ? undefined : { scope: "home" as const };
    Object.assign(manifest, sandboxPluginManifest({ pluginId: contract.pluginId, version: manifest.version, name: manifest.name,
      publisher: manifest.publisher, contract, runtime, presentation: false }));
    if (options.version) manifest.upgrade_compatibility = { compatible_from_versions: ["1.0.0"] };
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
    const wait = options.startupDelay ? `await new Promise(resolve => setTimeout(resolve, ${options.startupDelay}));\n` : "";
    files[SANDBOX_PACKAGE_FILES.entrypoint] = `${wait}export const operations = {
      '${listId}': async () => [],
      'notes.add': async (input, sdk) => {${options.writable ? "await sdk.storage.set('note', input.text);" : ""} return true;},
      'notes.values': async () => ({ items: [] }),
      'notes.context': async input => ({ subject: { kind: 'note', id: input.subject_id }, revision: '1', title: 'Note', content: '', truncated: false }),
    };`;
  }, options);
}

const previewOf = async (client: ActionClient, caller: ActionCallContext, bundle: PluginPackageBundle) =>
  (await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string }).preview_id;
const confirm = (client: Parameters<typeof previewOf>[0], caller: ActionCallContext, preview_id: string) =>
  client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true, pin_label: "Surface author" });

function watchConfirmation() {
  const entered = Promise.withResolvers<void>(), final = Promise.withResolvers<void>();
  let validations = 0;
  return { entered: entered.promise, final: final.promise, validate() {
    if (++validations === 2) entered.resolve();
    if (validations === 3) final.resolve();
  } };
}

function assertAbsent(home: string, pluginId: string, publisher: string, record: () => unknown) {
  assert.equal(record(), null);
  assert.equal(new HomeConsentLedger(home).publishers().some(pin => pin.key_id === publisher), false);
  assert.equal(new SandboxPackageStore(home).scopeOf(pluginId, publisher), undefined);
}

// Batch 109-3 retired the Home package runtime: a signed package is installed and run in a partition, and a Home-scope one is refused at
// preview (`plugin.home_scope_unavailable`). The SCS-16 cases about signed Home confirmations from several projects, their queue under
// cancellation and Home closure, their sampled system references, and the recovery and closure of a restored Home edition went with it.

test("S-surface-composition SCS-16 Placement can call into the project while its signed confirmation owns that project's line", mac, async t => {
  const h = await openTestHome(t), project = await h.createProject("Concurrent placement", ["pages"]);
  const client = h.host.actionClient(project.reference), caller = person(project.project_id);
  const pendingPreview = await previewOf(client, caller, surfacePackage(newPublisher(), { scope: "project" }));
  const homeEntered = Promise.withResolvers<void>(), releasePlacement = Promise.withResolvers<void>();
  const placement = h.host.homeActionClient().invoke({ ...person(null), permissions: [PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION],
    validate_authority: async () => { homeEntered.resolve(); await releasePlacement.promise; },
  }, ref(placementAttachActions.create), { station: "pages", project_id: project.project_id, title: "Placement during install",
    request_id: "place-during-surface-install" } satisfies PlacementCreateRequest) as Promise<{ object: { project_id: string } }>;
  try {
    await Promise.race([homeEntered.promise, placement.then(() => assert.fail("Placement did not enter the Home action line"))]);
    const waiting = watchConfirmation();
    const installing = confirm(client, { ...caller, validate_authority: waiting.validate }, pendingPreview);
    await Promise.race([waiting.entered, installing.then(() => assert.fail("confirmation did not enter the project action line"))]);
    releasePlacement.resolve();
    const [created] = await Promise.all([placement, installing]);
    assert.equal(created.object.project_id, project.project_id);
    const installed = await client.invoke(caller, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; state: string }> };
    assert.equal(installed.plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)?.state, "running");
  } finally { releasePlacement.resolve(); }
});

test("S-surface-composition SCS-16 the Runtime refuses a presented definition without its trusted catalog hook", async t => {
  const publisher = newPublisher(), bundle = surfacePackage(publisher);
  const definition: PluginDefinition = { manifest: readSandboxPackage(bundle.payload).manifest, execution: "sandbox", start: async () => ({ kind: "app" }) };
  // A signed package is installed into a partition (batch 109-3): the refusal is asked of a partition's Runtime, which takes a package that names no scope.
  const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { scope: "project", hostIds: new Set() });
  assert.throws(() => runtime.install({ definition, grants: ["storage:private"], deployment: "local", trust: { level: "pinned", publisher_key_id: publisher.identity } }),
    { code: "plugin.declaration_invalid" });
  assert.deepEqual(repository.list(), []);
  const home = await mkdtemp(join(tmpdir(), "surface-catalog-unavailable-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore(home),
    installInProject: async () => assert.fail("unadmitted project installation"), installInHome: async () => assert.fail("unadmitted Home installation"),
    installed: async () => [], control: async () => assert.fail("unadmitted control") });
  await assert.rejects(service.preview({ bundle }, { project_id: "project", actor_id: "person" }), { code: "plugin.declaration_invalid" });
});

test("S-surface-composition SCS-16 following the same host edition to repair required grants must recheck its references", () => {
  const dependency = { capability_id: "surface.retained-source", version: 1 };
  const bundle = surfacePackage(newPublisher(), { dependency: dependency.capability_id + "@1" });
  const manifest = { ...readSandboxPackage(bundle.payload).manifest, publisher: { publisher_id: "build", signature: "surface-follow-fixture" } };
  const definition: PluginDefinition = { manifest, start: async () => ({ kind: "app" }) };
  const repository = new MemoryPluginRuntimeRepository();
  let sources = [dependency];
  const runtime = new PluginRuntime(repository, undefined, { scope: "home", hostIds: new Set([definition.manifest.plugin_id]), assertPresentation: manifest => {
    const catalog = presentationCatalog([...(manifest.actions ?? []), ...sources], true);
    const problems = validatePresentationDeclaration(manifest, catalog);
    if (problems.length) throw new ActionError("plugin.declaration_invalid", problems.join(" "));
    return undefined;
  } });
  const install = () => runtime.install({ definition, deployment: "local", trust: HOST_BUILD_TRUST }).install;
  const exact = install();
  assert.ok(exact.grants.includes("storage:private"));
  // Retained record from before this required grant was repaired. Its version, digest and installation identity match.
  const before = { ...exact, grants: exact.grants.filter(permission => permission !== "storage:private") };
  repository.save(before);
  sources = [];
  assert.throws(install, { code: "plugin.declaration_invalid" });
  assert.deepEqual(repository.get(exact.install_id), before);
});

test("S-sandbox-presentation a signed integration cannot carry presentation, read protocols or external action metadata", () => {
  const publisher = newPublisher(), original = integrationPackage(publisher);
  assert.equal(readSandboxIntegrationPackage(original.payload).manifest.kind, "integration");
  for (const mutate of [
    (contract: SandboxPluginContract) => { contract.presentation = { objects: [] }; },
    (contract: SandboxPluginContract) => { contract.operations[0]!.external = true; },
    (contract: SandboxPluginContract) => {
      const overview = definePresentationOverviewAction("surface.overview", 1, "Overview", []);
      contract.operations[0] = { id: contract.operations[0]!.id, kind: "query", read_protocol: { kind: "presentation_overview" },
        input: overview.action.input_schema, output: overview.action.output_schema!, effects: {}, errors: [], examples: [{ input: {}, output: { summary: { literal: "Summary" }, subjects: [], start: [] } }] };
    },
  ]) {
    const { payload } = structuredClone(original);
    const file = payload.files.find(file => file.path === SANDBOX_PACKAGE_FILES.contract)!;
    const contract = JSON.parse(Buffer.from(file.content_base64, "base64").toString("utf8")) as SandboxPluginContract;
    mutate(contract);
    file.content_base64 = Buffer.from(JSON.stringify(contract)).toString("base64");
    const signed = verifyPluginPackageSignature(signPluginPackage({ payload, signature: null, publisher_key: null }, publisher.signer)).bundle;
    assert.throws(() => readSandboxIntegrationPackage(signed.payload), error => error instanceof ActionError && error.code === "plugin.declaration_invalid"
      && /集成包.*不能声明/u.test(error.message));
  }
});


// QEA-82: absence is not a wildcard; an installed edition also shadows a pending declaration of the same plugin.
test("QEA-82 SCS-16 an unreadable unsigned installation only refuses its actual references, before durable confirmation", mac, async t => {
  const pending: PluginDefinition[] = [];
  const h = await fixture(t, { pluginFixtures: { project: pending } }), client = h.projectClient(), caller = person();
  await client.discover(caller);
  const platform = await h.host.withProject(h.reference, runtime => runningProjectPlatform(runtime.store, caller.project_id!));
  assert.ok(platform);
  const recordOf = (id: string) => platform.runtime.list().find(record => record.plugin_id === id && record.state !== "uninstalled") ?? null;
  const owner = newPublisher(), missingId = "com.example.surface.restoring";
  const missing = readSandboxPackage(surfacePackage(owner, { pluginId: missingId, scope: "project" }).payload).manifest;
  const unsigned = { ...missing, presentation: undefined, publisher: { publisher_id: "fixture", signature: "fixture-surface-restoring" } };
  const definition: PluginDefinition = { manifest: unsigned, execution: "sandbox", start: async () => assert.fail("the retained installation is awaiting its declaration owner") };
  const retained = platform.runtime.install({ definition, deployment: "local", grants: ["storage:private"], trust: { level: "unsigned" } }).install;
  const candidate = surfacePackage(newPublisher(), { scope: "project" });
  await confirm(client, caller, await previewOf(client, caller, candidate));
  assert.equal(recordOf(PACKAGE_PLUGIN_ID)?.state, "running", "unrelated self-contained presentation is valid");
  const reference = actionId(missingId, owner.identity, "notes.list") + "@1";
  const deniedOwner = newPublisher(), deniedId = "com.example.surface.missing-ref";
  const denied = surfacePackage(deniedOwner, { pluginId: deniedId, dependency: reference, scope: "project" });
  await assert.rejects(previewOf(client, caller, denied), { code: "plugin.declaration_invalid" });
  assertAbsent(h.home, deniedId, deniedOwner.identity, () => recordOf(deniedId));
  assert.deepEqual(platform.runtime.get(retained.install_id), retained, "validation does not rewrite the retained installation");

  const pendingAction: ActionDefinition = { capability_id: reference.slice(0, -2), version: 1, operation: "query", action: {
    title: "Read restored notes", description: "The next pending edition", kind: "query", scope: "project", audiences: ["user"], permissions: [],
    subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "array" },
  } };
  pending.push({ manifest: { ...unsigned, version: "1.1.0", actions: [pendingAction] },
    start: async () => assert.fail("the next edition has only been declared, not activated") });
  await assert.rejects(previewOf(client, caller, denied), { code: "plugin.declaration_invalid" }, "a future declaration cannot supply a missing installed edition");
  assertAbsent(h.home, deniedId, deniedOwner.identity, () => recordOf(deniedId));
});
