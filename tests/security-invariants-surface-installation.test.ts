import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginInstallRecords, runningProjectPluginPlatforms, PluginInstallService, PluginPackageStore, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, defineSubjectContextAction, type ActionCallContext, type ActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementAttachActions, type PlacementCreateRequest } from "@molis-ai/molis-work-contracts/services/placement";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { presentationCatalog, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { fixture, sandboxTimeout, person, ref } from "./fixtures/home-sandbox.js";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle, type PackageFiles } from "./fixtures/code-package.js";
import { openTestHome } from "./fixtures/test-home.js";
import { ISOLATED_OWNERS, listedPackage, ownersOf } from "./fixtures/isolated-host.js";

interface SurfaceOptions { pluginId?: string; dependency?: string; scope?: "home" | "project"; prefix?: string }

/** A code package presenting its notes: list, add, the presentation values reader and the subject context reader, under `prefix`. */
function presentNotes(files: PackageFiles, manifest: PluginManifest, options: SurfaceOptions): void {
  const prefix = options.prefix ?? "fixture.notes";
  const [list, add] = manifest.actions!;
  const values = definePresentationValuesAction(prefix + ".values", ["note"], "Read note values", []);
  const context = defineSubjectContextAction(prefix + ".context", "note", "Read note", []);
  manifest.actions = [{ ...list!, capability_id: prefix + ".list" }, { ...add!, capability_id: prefix + ".add" }, values, context] as typeof manifest.actions;
  manifest.presentation = { objects: [{ kind: "note", fields: [{ key: "title", role: "title" }], forms: { chip: { fields: ["title"] } },
    actions: options.dependency ? [{ ref: options.dependency }] : [] }] };
  files[PLUGIN_PACKAGE_FILES.entry] = `const P = ${JSON.stringify(prefix)};
export default {
  start(context) {
    const storage = context.services.storage;
    return { views: [], actions: [
      { capability_id: P + ".list", version: 1, handle: () => JSON.parse(storage.get("notes") ?? "[]") },
      { capability_id: P + ".add", version: 1, handle: () => true },
      { capability_id: P + ".values", version: 1, handle: () => ({ items: [] }) },
      { capability_id: P + ".context", version: 1, handle: (_caller, input) => ({ subject: { kind: "note", id: input.subject_id }, revision: "1", title: "Note", content: "", truncated: false }) },
    ] };
  },
};\n`;
}

function surfaceManifest(options: SurfaceOptions = {}): PluginManifest {
  let manifest: PluginManifest | undefined;
  codeBundle(packageAuthor(), (files, declared) => { presentNotes(files, declared, options); manifest = declared; }, options);
  return manifest!;
}

function surfacePackage(publisher = packageAuthor(), options: SurfaceOptions = {}): PluginPackageBundle {
  return codeBundle(publisher, (files, manifest) => presentNotes(files, manifest, options), options);
}

const previewOf = async (client: ActionClient, caller: ActionCallContext, bundle: PluginPackageBundle) =>
  (await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string }).preview_id;
const confirm = (client: Parameters<typeof previewOf>[0], caller: ActionCallContext, preview_id: string) =>
  client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true });

function watchConfirmation() {
  const entered = Promise.withResolvers<void>(), final = Promise.withResolvers<void>();
  let validations = 0;
  return { entered: entered.promise, final: final.promise, validate() {
    if (++validations === 2) entered.resolve();
    if (validations === 3) final.resolve();
  } };
}

function assertAbsent(home: string, pluginId: string, record: () => unknown) {
  assert.equal(record(), null);
  assert.equal(new PluginPackageStore(home).record(pluginId), null);
}

// Batch 109-3 retired the Home package runtime: a signed package is installed and run in a partition, and a Home-scope one is refused at
// preview (`plugin.home_scope_unavailable`). The SCS-16 cases about signed Home confirmations from several projects, their queue under
// cancellation and Home closure, their sampled system references, and the recovery and closure of a restored Home edition went with it.

test("S-surface-composition SCS-16 Placement can call into the project while its signed confirmation owns that project's line", sandboxTimeout, async t => {
  const h = await openTestHome(t), project = await h.createProject("Concurrent placement", [builtinPluginUuid("pages")]);
  const client = h.host.actionClient(project.reference), caller = person(project.project_id);
  const pendingPreview = await previewOf(client, caller, surfacePackage(packageAuthor(), { scope: "project" }));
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
  const bundle = surfacePackage(packageAuthor());
  const definition: PluginDefinition = { manifest: surfaceManifest(), execution: "sandbox", start: async () => ({}) };
  // A signed package is installed into a partition (batch 109-3): the refusal is asked of a partition's Runtime, which takes a package that names no scope.
  const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  assert.throws(() => runtime.install({ definition, grants: ["storage:private"], deployment: "local" }),
    { code: "plugin.declaration_invalid" });
  assert.deepEqual(repository.list(), []);
  const home = await mkdtemp(join(tmpdir(), "surface-catalog-unavailable-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(home),
    installInProject: async () => assert.fail("unadmitted project installation"),
    installed: async () => [], control: async () => assert.fail("unadmitted control") });
  await assert.rejects(service.preview({ bundle }, { project_id: "project", actor_id: "person" }), { code: "plugin.declaration_invalid" });
});

test("S-surface-composition SCS-16 moving onto the release's next package rechecks its references, and a refusal writes nothing", () => {
  const dependency = { capability_id: "surface.retained-source" };
  const manifest = { ...surfaceManifest({ dependency: dependency.capability_id }), publisher: { publisher_id: "build" } };
  const listed = listedPackage<PluginDefinition>({ manifest, start: async () => ({}) }, "a".repeat(64));
  const next = listedPackage<PluginDefinition>({ manifest: { ...manifest, name: `${manifest.name} (next)` }, start: async () => ({}) }, "b".repeat(64));
  const repository = new MemoryPluginRuntimeRepository();
  let sources = [dependency];
  const assertPresentation = (candidate: PluginManifest) => {
    const catalog = presentationCatalog([...(candidate.actions ?? []), ...sources], true);
    const problems = validatePresentationDeclaration(candidate, catalog);
    if (problems.length) throw new ActionError("plugin.declaration_invalid", problems.join(" "), { text_key: "" });
    return undefined;
  };
  const exact = new PluginRuntime(repository, undefined, { owners: ownersOf([listed]), assertPresentation }).installPreinstalled(listed).install;
  assert.ok(exact.grants.includes("storage:private"));
  // A row of the same package holding less than it declares (written straight into the table): the same package again changes nothing.
  const before = { ...exact, grants: exact.grants.filter(permission => permission !== "storage:private") };
  repository.save(before);
  sources = [];
  assert.equal(new PluginRuntime(repository, undefined, { owners: ownersOf([listed]), assertPresentation }).installPreinstalled(listed).replayed, true);
  assert.deepEqual(repository.get(exact.install_id), before);
  // The release's next package is checked against the references there are now; refused, the row stays as it was.
  assert.throws(() => new PluginRuntime(repository, undefined, { owners: ownersOf([next]), assertPresentation }).installPreinstalled(next), { code: "plugin.declaration_invalid" });
  assert.deepEqual(repository.get(exact.install_id), before);
});

// QEA-82: absence is not a wildcard; an installed edition also shadows a pending declaration of the same plugin.
test("QEA-82 SCS-16 an unreadable package installation only refuses its actual references, before durable confirmation", sandboxTimeout, async t => {
  const pending: PluginDefinition[] = [];
  const h = await fixture(t, { pluginFixtures: { project: pending } }), client = h.projectClient(), caller = person();
  await client.discover(caller);
  const { platform, records } = await h.host.withProject(h.reference, async runtime => ({
    platform: (await runningProjectPluginPlatforms(runtime.store, caller.project_id!))[0],
    records: pluginInstallRecords(runtime.store.db),
  }));
  assert.ok(platform);
  const recordOf = (id: string) => records.list().find(record => record.plugin_id === id && record.state !== "uninstalled") ?? null;
  const missingId = "2cf38870-fe33-45a0-9f4a-2754e44cdeb7";
  const missing = surfaceManifest({ pluginId: missingId, scope: "project", prefix: "missing.notes" });
  const unsigned = { ...missing, presentation: undefined, publisher: { publisher_id: "fixture" } };
  const definition: PluginDefinition = { manifest: unsigned, execution: "sandbox", start: async () => assert.fail("the retained installation is awaiting its declaration owner") };
  const retained = platform.runtime.install({ definition, deployment: "local", grants: ["storage:private"] }).install;
  const candidate = surfacePackage(packageAuthor(), { scope: "project" });
  await confirm(client, caller, await previewOf(client, caller, candidate));
  assert.equal(recordOf(PACKAGE_PLUGIN_ID)?.state, "running", "unrelated self-contained presentation is valid");
  const reference = "missing.notes.list";
  const deniedOwner = packageAuthor(), deniedId = "b608e1c2-3a1d-476a-a137-41ac79e07ebf";
  const denied = surfacePackage(deniedOwner, { pluginId: deniedId, dependency: reference, scope: "project", prefix: "denied.notes" });
  await assert.rejects(previewOf(client, caller, denied), { code: "plugin.declaration_invalid" });
  assertAbsent(h.home, deniedId, () => recordOf(deniedId));
  assert.deepEqual(platform.runtime.get(retained.install_id), retained, "validation does not rewrite the retained installation");

  const pendingAction: ActionDefinition = { capability_id: reference, operation: "query", action: {
    title: "Read restored notes", description: "The next pending edition", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [],
    subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "array" },
  } };
  pending.push({ manifest: { ...unsigned, actions: [pendingAction] },
    start: async () => assert.fail("the next edition has only been declared, not activated") });
  await assert.rejects(previewOf(client, caller, denied), { code: "plugin.declaration_invalid" }, "a future declaration cannot supply a missing installed edition");
  assertAbsent(h.home, deniedId, () => recordOf(deniedId));
});
