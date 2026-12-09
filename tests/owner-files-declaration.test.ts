import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_OWNER_FILES, imagesActions, imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesClient, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openShelfStore } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES, shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { openTestShelfFiles } from "./shelf-direct-actions.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { ownerFilesProbe } from "./fixtures/plugin-owner-files.js";
import { grantPartitionFixture, partitionOwnerFilesProbe } from "./fixtures/partition-plugin-fixture-b.js";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";

// specs/archive/repository-anti-corruption/slices/pg022-manifest-declarations.md, P2a: a plugin's files in the Home are declared in its
// Manifest (`owner_files`) and nowhere else.

const FILES = { entries: [{ name: "catalog.json", kind: "file" }, { name: "documents", kind: "directory" }], read_permission: "notes:read", write_permission: "notes:write" };
const manifest = (owner_files: unknown, permissions = ["storage:private", "notes:read", "notes:write"]) => ({
  plugin_uuid: "ba005197-6034-4ec1-8827-22ab8150325d", version: "0.1.0", name: "Notes", kind: "native",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: permissions.map(permission => ({ permission, reason: "自己的文件" })),
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  ...(owner_files === undefined ? {} : { owner_files }),
});

test("RAC-309 the Manifest's owner_files declare top-level entries that are single names, and permissions the Manifest holds", () => {
  assert.deepEqual(parsePluginManifest(manifest(FILES)).owner_files, FILES);
  assert.equal(parsePluginManifest(manifest(undefined)).owner_files, undefined);
  for (const [declared, mentions, permissions] of [
    [[], /owner_files 必须为对象/u],
    [{ ...FILES, quota: 1 }, /owner_files 不认这些字段：quota/u],
    [{ ...FILES, entries: [] }, /至少要有一个顶层条目/u],
    [{ ...FILES, entries: "documents" }, /至少要有一个顶层条目/u],
    [{ ...FILES, entries: [{ name: "a/b", kind: "file" }] }, /单段名字/u],
    [{ ...FILES, entries: [{ name: "..", kind: "directory" }] }, /单段名字/u],
    [{ ...FILES, entries: [{ name: "same", kind: "file" }, { name: "same", kind: "directory" }] }, /互不相同/u],
    [{ ...FILES, entries: [{ name: "socket", kind: "socket" }] }, /kind 只能是 file 或 directory/u],
    [{ ...FILES, entries: [{ name: "x", kind: "file", mode: 0o777 }] }, /只能有 name 和 kind/u],
    [{ ...FILES, read_permission: "notes:elsewhere" }, /owner_files\.read_permission/u],
    [{ ...FILES, write_permission: undefined }, /owner_files\.write_permission/u],
    [FILES, /需要这份 Manifest 在 permissions 里声明 storage:private/u, ["notes:read", "notes:write"]],
  ] as const) assert.throws(() => parsePluginManifest(manifest(declared, permissions as string[] | undefined)), mentions, JSON.stringify(declared));
});

test("RAC-310 Shelf's and Images' files are their Manifests' owner_files: their registrations name none, and Images is the only catalog plugin that declares any", () => {
  // Shelf is a platform part the runtime hosts (44B), not in the plugin catalog; its Manifest still declares its files.
  const shelf = shelfSurface;
  assert.equal(shelf.manifest.owner_files, SHELF_OWNER_FILES);
  assert.equal("owner_files" in shelf, false, "the registration carries no files of its own");
  const images = BUILTIN_PLUGIN_CATALOG.find(entry => entry.manifest.plugin_uuid === "9be7b865-e8f0-45b5-9a69-56d79237ad94")!;
  assert.equal(images.manifest.owner_files, IMAGES_OWNER_FILES);
  assert.equal("files" in (images.project_runtime ?? {}), false, "and no start entry of its own either");
  assert.deepEqual(BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.owner_files).map(entry => entry.manifest.plugin_uuid).sort(), ["9be7b865-e8f0-45b5-9a69-56d79237ad94"]);
  assert.equal(readFileSync(new URL("../apps/local-host/src/plugin-owner-files-entries.ts", import.meta.url), "utf8").includes("readonly owner_files?"), false,
    "the start entry type does not either");
});

test("RAC-308 a definition that declares owner_files and is not on the Host's start list is refused to start with its own code, and reads and writes nothing", async t => {
  // Batch 109-3: fixtures run in each partition, and a partition's files are given to the per-partition instances on its start list
  // (`databases.partition`). A definition installed beside them by hand that declares files is given none and does not start.
  const listed = partitionOwnerFilesProbe("listedowner"), beside = ownerFilesProbe("besideowner", "project"), installed = new Set([beside.definition]);
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [listed.definition], installed } });
  const space = await f.project("Owner files");
  const { platform } = await grantPartitionFixture(f.host, space, listed.id);
  const { install } = platform.runtime.install({ definition: beside.definition, deployment: "local", grants: beside.permissions });
  await assert.rejects(platform.runtime.start(install.install_id), /启动失败/u);
  assert.equal(beside.contexts.length, 0, "its code never ran");
  assert.equal(platform.runtime.get(install.install_id).last_error_code, "plugin.declaration_invalid", "not the Runtime's generic executor failure");
  assert.equal(existsSync(join(partitionRoot(f.home, space.project_id), "plugin-files", beside.definition.manifest.plugin_uuid)), false, "no files of its own in the partition");
  assert.equal(existsSync(join(f.home, "plugin-files", beside.definition.manifest.plugin_uuid)), false, "nor in the Home");
});

test("RAC-322 on a project's platform with no Home, a project plugin that declares owner_files is refused", async () => {
  const directory = mkdtempSync(join(tmpdir(), "owner-files-no-home-"));
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const platformWithoutHome = () => createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: null });
  try {
    const imposter = ownerFilesProbe("noHomeOwner");
    await assert.rejects(platformWithoutHome().start([{ definition: imposter.definition }]), /不能声明.*主人文件服务/u);
    assert.equal(imposter.contexts.length, 0, "it never ran");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("RAC-327 there is no host start hook for initial files: Shelf puts its sample on a new shelf in its own start, and no registration, entry type or contract names the hook", async () => {
  const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  for (const file of ["apps/local-host/src/plugin-owner-files-entries.ts", "apps/local-host/src/plugin-platform.ts", "apps/local-host/src/shelf-part.ts",
    "packages/contracts/src/platform/plugin-registration.ts", "packages/plugin-runtime/src/owner-files-service.ts",
    "modules/shelf/src/surface/surface.ts"]) {
    assert.doesNotMatch(source(file), /initialize_owner_files|initializeTrusted/u, file);
  }
  assert.match(source("modules/shelf/src/surface/part.ts"), /await store\(\)\.initialize\(\)/u, "Shelf's own start initializes its owner store");
  // Behavioral proof: `ShelfStore.initialize()` writes the initial sample and catalog strictly through `files.write(...)` and refuses when unauthorized.
  const directory = mkdtempSync(join(tmpdir(), "shelf-init-owner-files-"));
  try {
    const base = openTestShelfFiles(directory);
    let writeCalls = 0;
    let authorized = false;
    const tracked: PluginOwnerFilesClient = {
      rootPath: () => base.rootPath(),
      stat: (relative) => base.stat(relative),
      read: (relative) => base.read(relative),
      list: (relative) => base.list(relative),
      write: <Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>) => {
        writeCalls += 1;
        if (!authorized) return Promise.reject(new ActionError("actions.forbidden", "ungranted ownerFiles.write"));
        return base.write(run);
      },
    };
    const store = openShelfStore(base.rootPath(), tracked);
    await assert.rejects(() => store.initialize(), { code: "actions.forbidden" });
    assert.equal(writeCalls, 1);
    assert.equal(existsSync(join(base.rootPath(), "catalog.json")), false, "unauthorized initialize must not write");
    authorized = true;
    await store.initialize();
    assert.equal(writeCalls, 2);
    assert.equal(existsSync(join(base.rootPath(), "catalog.json")), true, "authorized initialize writes through ownerFiles.write");
    assert.equal(store.snapshot().materials.length, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  // The sample appears on the first start and not again after the person removed it: tests/shelf-owner-files.test.ts, "the first start writes the sample".
});

test("RAC-328 Images' generated images are written through ownerFiles under a declared images:files:write: jobs.start and jobs.delete use the reset version 1, both carry it, and no second files service is left", () => {
  const permission = imagesManifest.permissions.find(item => item.permission === "images:files:write");
  assert.ok(permission, "the Manifest declares it, so installing grants it");
  assert.deepEqual(imagesManifest.owner_files, { entries: [{ name: "assets", kind: "directory" }], read_permission: "images:read", write_permission: "images:files:write" });
  assert.equal(imagesActions.start.capability_id, "images.jobs.start"); assert.equal(imagesActions.delete.capability_id, "images.jobs.delete");
  for (const action of [imagesActions.start, imagesActions.delete]) assert.ok(action.action.permissions.includes("images:files:write"), action.capability_id);
  for (const [name, action] of Object.entries(imagesActions)) {
    if (action !== imagesActions.start && action !== imagesActions.delete) assert.equal(action.action.permissions.includes("images:files:write"), false, `${name} writes no files`);
  }
  const contract = readFileSync(new URL("../packages/contracts/src/platform/plugin-host-services.ts", import.meta.url), "utf8");
  assert.doesNotMatch(contract, /PluginFilesClient|\bfiles\?:/u, "the services a plugin is given have one files service");
  assert.equal(existsSync(new URL("../apps/local-host/src/plugin-files.ts", import.meta.url)), false);
  assert.equal(existsSync(new URL("../packages/contracts/src/platform/plugin-files.ts", import.meta.url)), false);
});
