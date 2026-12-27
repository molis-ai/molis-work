// 设置 › 存储占用 (batch 111-3a): every file under the Home is in one number, and a place that could not be read never looks empty.
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { attachConversationFile } from "@molis-ai/molis-work-service-materials";
import { createMolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import type { WebPartitionStorageUse, WebStorageUse } from "@molis-ai/molis-work-app-workbench";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureStorageSpace, openAssetBlobStore, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { installTestRelease } from "./fixtures/plugin-installations.js";
import { measureStorageUse } from "../apps/local-host/dist/web-runtime-settings.js";

const TODO = builtinPluginUuid("todo"), PAGES = builtinPluginUuid("pages"), GONE = "99999999-9999-4999-8999-999999999999";
const nameOf = (id: string) => PREINSTALLED_LIST.find(({ manifest }) => manifest.plugin_uuid === id)!.manifest.name;
const partition = (project_id: string, recycled = false) => ({ project_id, display_name: `${project_id} title`, database_path: "", recycled });
const PERSONAL = partition(PERSONAL_SPACE_PROJECT_ID), PROJECT = partition("project-a");

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-storage-use-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  installTestRelease(home);
  /** A file of that many bytes. What is in it is nothing SQLite could open, so a measurement that opened a library would fail. */
  const file = async (path: string, bytes: number) => {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), "x".repeat(bytes));
  };
  const fixed = (owner: string, partition_id: string, bytes: number) => openAssetBlobStore(home).put({
    asset_uuid: randomUUID(), owner: owner as PluginUuid, object_id: "object-1", partition_id, media_type: "text/plain", content: Buffer.alloc(bytes) });
  const measure = (...partitions: ReturnType<typeof partition>[]): Promise<WebStorageUse> => measureStorageUse(home, partitions);
  return { home, file, fixed, measure };
}

test("every file is in one number: its plugin's, its partition's platform part, the person's outputs or the shared rest", async t => {
  const { home, file, fixed, measure } = await fixture(t);
  await file(`projects/personal/libraries/${PAGES}.db`, 100);
  await file(`projects/personal/libraries/${PAGES}.db-wal`, 20);
  await file(`projects/personal/plugin-files/${PAGES}/images/one.png`, 7);
  await file("projects/project-a/molis-work.db", 50);
  await file("projects/project-a/molis-work.db-shm", 6);
  await file("projects/project-a/plugin-files/plugin-studio/draft.ts", 5);
  await file(`projects/project-a/libraries/${TODO}.db`, 30);
  await file("outputs/project-a/report/final.md", 11);
  // An imported file the 成果库 keeps (its body, or an original over 6 MB) is an asset of the platform's in its project (batch 111-3b).
  await fixed("system.artifacts", "project-a", 400);
  // The published version is kept once, where its original is; the project only refers to it.
  await fixed(PAGES, PERSONAL_SPACE_PROJECT_ID, 1000);
  await fixed(PAGES, PERSONAL_SPACE_PROJECT_ID, 1);

  const before = await measure(PERSONAL, PROJECT);
  assert.deepEqual(before.partitions, [
    { partition_id: "personal", title: "personal title", personal: true, recycled: false, platform: 0, outputs: 0,
      plugins: [{ plugin_id: PAGES, title: nameOf(PAGES), data: 120, files: 7, fixed: 1001 }] },
    { partition_id: "project-a", title: "project-a title", personal: false, recycled: false, platform: 461, outputs: 11,
      plugins: [{ plugin_id: TODO, title: nameOf(TODO), data: 30, files: 0, fixed: 0 }] },
  ] satisfies WebPartitionStorageUse[]);

  // What no listed partition has is shared: the Home's own files and a deletion's leftovers, but never another account's Home.
  await file("logs/host.log", 9);
  await file("projects/.deleting-project-b/molis-work.db", 4);
  await file("spaces/other-account/home/home.db", 5000);
  assert.equal((await measure(PERSONAL, PROJECT)).shared, before.shared! + 13);
  assert.equal((await measure(PERSONAL)).shared, before.shared! + 13 + 461 + 30 + 11, "a partition that is not listed is still on the disk");
  assert.deepEqual(await readdir(join(home, "projects/project-a/libraries")), [`${TODO}.db`], "no library was opened");
});

test("an attachment counts with the plugin it was brought to, and in the shared part when several keep the same bytes", async t => {
  const { home, file, measure } = await fixture(t);
  const attach = (plugin_id: string, project_id: string | null, text: string, install_id = plugin_id) =>
    attachConversationFile(home, { plugin_id, install_id, project_id }, { file_name: "note.txt", data_base64: Buffer.from(text).toString("base64") });
  await file(`projects/project-a/plugin-files/${TODO}/one.png`, 7);
  await attach(TODO, "project-a", "a".repeat(100));
  await attach(TODO, "project-a", "a".repeat(100), "installed-again");
  await attach(PAGES, "project-a", "b".repeat(20));
  await attach(PAGES, null, "c".repeat(3));
  await attach(ASSISTANT_PLUGIN_ID, null, "d".repeat(50), ASSISTANT_INSTALL_ID);
  await attach(TODO, "project-a", "e".repeat(1000));
  await attach(PAGES, "project-a", "e".repeat(1000));
  await attach(TODO, "project-b", "f".repeat(4000));
  await file("blobs/.staging/half-written", 600);

  const { partitions, shared } = await measure(PERSONAL, PROJECT);
  assert.deepEqual(partitions, [
    { partition_id: "personal", title: "personal title", personal: true, recycled: false, platform: 50, outputs: 0,
      plugins: [{ plugin_id: PAGES, title: nameOf(PAGES), data: 0, files: 3, fixed: 0 }] },
    { partition_id: "project-a", title: "project-a title", personal: false, recycled: false, platform: 0, outputs: 0,
      plugins: [PAGES, TODO].sort().map(plugin_id => ({ plugin_id, title: nameOf(plugin_id), data: 0, files: plugin_id === TODO ? 107 : 20, fixed: 0 })) },
  ] satisfies WebPartitionStorageUse[]);

  // The rest is in the shared part once: the bytes two plugins keep together, project-b's, the half-written version and the Home's own files.
  let onDisk = 0;
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) if (entry.isFile()) onDisk += (await lstat(join(entry.parentPath, entry.name))).size;
  assert.equal(shared, onDisk - 50 - 3 - 107 - 20);
});

test("what a removed plugin left stays listed, without a name when nothing here says it", async t => {
  const { file, fixed, measure } = await fixture(t);
  await file(`projects/project-a/libraries/${GONE}.db`, 8);
  await fixed(GONE, PERSONAL_SPACE_PROJECT_ID, 3);
  const { partitions: [personal, project] } = await measure(PERSONAL, partition("project-a", true));
  assert.deepEqual(personal!.plugins, [{ plugin_id: GONE, title: null, data: 0, files: 0, fixed: 3 }]);
  assert.deepEqual(project!.plugins, [{ plugin_id: GONE, title: null, data: 8, files: 0, fixed: 0 }]);
  assert.equal(project!.recycled, true);
});

test("a place that cannot be read is null, an absent one is 0, and neither changes the other numbers", async t => {
  const { home, file, measure } = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "molis-storage-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "big"), "x".repeat(10_000));
  await file("projects/project-a/molis-work.db", 50);
  await file(`projects/project-a/libraries/${TODO}.db`, 30);
  await file(`projects/project-a/plugin-files/${TODO}/note.txt`, 2);
  const only = async () => (await measure(PROJECT)).partitions[0]!;

  // Inside a folder a link is an entry like another: it takes its own few bytes, not what it leads to.
  const link = join(home, "projects/project-a/plugin-files", TODO, "elsewhere");
  await symlink(outside, link);
  assert.equal((await only()).plugins[0]!.files, 2 + outside.length);

  // In place of a folder the Home keeps, it is one that cannot be read.
  assert.equal((await only()).outputs, 0);
  await mkdir(join(home, "outputs"));
  await symlink(outside, join(home, "outputs/project-a"));
  assert.deepEqual(await only(), { partition_id: "project-a", title: "project-a title", personal: false, recycled: false, platform: 50, outputs: null,
    plugins: [{ plugin_id: TODO, title: nameOf(TODO), data: 30, files: 2 + outside.length, fixed: 0 }] });

  // Without the list of libraries nobody can say what is a plugin's and what is the platform's.
  await rm(join(home, "projects/project-a/libraries"), { recursive: true });
  await writeFile(join(home, "projects/project-a/libraries"), "not a folder");
  const unlisted = await only();
  assert.equal(unlisted.platform, null);
  assert.deepEqual(unlisted.plugins, [{ plugin_id: TODO, title: nameOf(TODO), data: null, files: 2 + outside.length, fixed: 0 }]);
});

test("a library another connection has locked is measured all the same", async t => {
  const { home, measure } = await fixture(t);
  const library = join(home, "projects/project-a/libraries", `${TODO}.db`);
  await mkdir(dirname(library), { recursive: true });
  const db = new DatabaseSync(library);
  t.after(() => db.close());
  db.exec("CREATE TABLE kept (value TEXT); BEGIN EXCLUSIVE");
  assert.ok((await measure(PROJECT)).partitions[0]!.plugins[0]!.data! > 0);
});

test("measuring stops when nobody waits for it any more", async t => {
  const { home, file } = await fixture(t);
  await file("projects/project-a/molis-work.db", 50);
  await assert.rejects(measureStorageUse(home, [PROJECT], AbortSignal.abort(new Error("left"))), /left/u);
});

test("GET /api/settings/storage answers the person with every partition, the recycle bin included but no copy still being made, and wakes no project", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-storage-route-")), homeDirectory = join(directory, "home");
  ensureStorageSpace(homeDirectory, personalStorageSpace("test-issuer", "test-app", "test-account"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const kept = await catalog.createProject({ display_name: "在用的项目", actor_id: LOCAL_PERSON_ACTOR_ID });
  const binned = await catalog.createProject({ display_name: "回收站里的项目", actor_id: LOCAL_PERSON_ACTOR_ID });
  catalog.recycle.change({ project_id: binned.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, operation_id: "recycle-once", recycled: true }, () => {});
  const copying = await catalog.stageHiddenProject({ project_id: `project-${randomUUID()}`, display_name: "正在复制的项目", actor_id: LOCAL_PERSON_ACTOR_ID, plugins: [] }, () => {});
  catalog.close();
  const localHost = createMolisWorkLocalHost({ homeDirectory });
  const server = createSingleHomeTestWebServer({ homeDirectory, controlToken: "storage-use-route-test-0123456789", localHost });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const read = async () => {
    const answer = await fetch(`http://127.0.0.1:${address.port}/api/settings/storage`);
    assert.equal(answer.status, 200);
    return await answer.json() as WebStorageUse;
  };
  const use = await read();
  assert.deepEqual(use.partitions.map(({ partition_id, title, personal, recycled }) => ({ partition_id, title, personal, recycled })).slice(1), [
    { partition_id: kept.project_id, title: "在用的项目", personal: false, recycled: false },
    { partition_id: binned.project_id, title: "回收站里的项目", personal: false, recycled: true },
  ]);
  assert.ok(use.partitions[0]!.personal);
  for (const { platform, outputs } of use.partitions) assert.ok(platform! > 0 && outputs === 0);
  assert.ok(use.shared! > 0);
  await writeFile(join(homeDirectory, "projects", copying.project_id, "arriving"), "x".repeat(1_000_000));
  assert.ok((await read()).shared! - use.shared! >= 1_000_000, "what the copy takes so far is in the shared part");
  assert.equal(localHost.status().projects.some(project => project.project_id === kept.project_id), false);
});
