import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, PLATFORM_PLUGIN_REGISTRATIONS, createPluginPlatform, homeStores, openHomePluginStore, partitionPluginScope, projectDeletedHooksFor, seedDemoBoard, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { createFormPlugin } from "@molis-ai/molis-work-plugin-form";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { MemoryPluginConsentLedger, installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

// A plugin's own library in each partition (`databases.partition`, batch 107) lives in the project's directory: the project's deletion
// removes the file there and runs none of the plugin's code.

const catalog: readonly PluginRegistration[] = PLATFORM_PLUGIN_REGISTRATIONS;

function withHome(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "partition-library-deletion-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // A Home exists before its plugins start.
  const home = join(directory, "home");
  mkdirSync(home);
  return home;
}

function partitionPlatform(t: TestContext, home: string, manifest: PluginManifest) {
  const installs = openHomePluginStore(home);
  const platform = projectPlatform(t, home, homeStores(), { installDatabase: installs.db,
    partitionScope: partitionPluginScope(home, DEMO_PROJECT_ID, manifest.plugin_uuid, installIdentity(manifest)) });
  // Registered after the platform's own cleanup, which still reads the installs while it stops what runs.
  t.after(() => installs.db.close());
  return platform;
}

function projectPlatform(t: TestContext, home: string, stores = homeStores(), partition: Pick<Parameters<typeof createPluginPlatform>[0], "installDatabase" | "partitionScope"> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "partition-library-deletion-board-")), file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    // No step here takes the Home's storage owner; one that did would fail the test rather than run without it.
    home: { directory: home, completeText: () => undefined, stores, consents: new MemoryPluginConsentLedger(),
      assertStorageOwner: () => { throw new Error("this platform holds no Home storage owner"); }, storedServiceAllows: () => undefined }, ...partition });
  t.after(async () => {
    try {
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
      await platform.closeCoordination();
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  return platform;
}

test("RAC-562 an existing catalog project plugin with a declared deletion owner still starts through the real platform", async t => {
  const home = withHome(t), definition = createFormPlugin(), platform = partitionPlatform(t, home, definition.manifest);
  // Forms keeps a library in each partition (batch 107): its deletion step is declared on that library and runs for the partition.
  const schema = t.mock.method(DatabaseSync.prototype, "exec"), library = definition.manifest.databases!.partition!;
  assert.ok(catalog.some(entry => entry.manifest === definition.manifest), "the deletion owner reads this same Manifest object");
  assert.deepEqual((await platform.start([{ definition: registerHostCode(definition) }])).running, [definition.manifest.plugin_uuid]);
  assert.ok(schema.mock.calls.some(call => call.arguments[0] === library.schema), "a supported real startup exercises the observed schema exec");
  assert.ok(existsSync(partitionLibraryFile(home, DEMO_PROJECT_ID, library.store_name)));
  await platform.runtime.stop(platform.runtime.list()[0]!.install_id);
});

// Batch 107: a partition's own library needs no catalog owner to be found again. Whatever Manifest object starts it, the library is in
// the project's directory, and the deletion removes it there.
test("RAC-562 a copied catalog Manifest of a partition library keeps it in the partition, where the project's deletion removes it", async t => {
  const home = withHome(t), original = createFormPlugin(), calls: string[] = [], platform = partitionPlatform(t, home, original.manifest);
  const definition: PluginDefinition = { ...original, manifest: { ...original.manifest }, async start(context) { calls.push("start"); return original.start(context); } };
  const library = definition.manifest.databases!.partition!, file = partitionLibraryFile(home, DEMO_PROJECT_ID, library.store_name);
  assert.deepEqual((await platform.start([{ definition: registerHostCode(definition) }])).running, [definition.manifest.plugin_uuid]);
  assert.deepEqual(calls, ["start"]);
  assert.equal(existsSync(file), true, "its library is the partition's");
  assert.equal(existsSync(join(home, library.store_name)), false, "and none in the Home");
  await platform.runtime.stop(platform.runtime.list()[0]!.install_id);
  assert.equal(await projectDeletedHooksFor(home).clear("form", DEMO_PROJECT_ID), true);
  for (const suffix of ["", "-journal", "-wal", "-shm"]) assert.equal(existsSync(file + suffix), false);
});
