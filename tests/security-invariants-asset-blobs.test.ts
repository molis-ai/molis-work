// S-asset-bytes (batch 111-1): a fixed asset's bytes are written once, and from another space they are read only where they were published.
// Every case runs in its own isolated Home.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { forgetHomeProject, openAssetBlobStore, releaseHeldHomeSqlite, ASSET_BLOBS_HOME_TABLES, type AssetBlobInput } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createHomeSnapshot, createMolisWorkLocalHost, openAssetBlob, restoreHomeSnapshot, type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf, type CallPrincipal, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createPermissionService, memoryPermissionDatabase, spaceSubjectKey } from "@molis-ai/molis-work-service-permissions";

const PAGES = "11111111-1111-4111-8111-111111111111" as PluginUuid, OTHER = "22222222-2222-4222-8222-222222222222" as PluginUuid;
const V1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", V2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HUMAN: CallPrincipal = { kind: "human", entry: "workbench" }, ASSISTANT: CallPrincipal = { kind: "assistant" };
const plugin = (plugin_uuid: PluginUuid): CallPrincipal => ({ kind: "plugin", plugin_uuid });
const inSpace = (project_id: string | null, principal: CallPrincipal, extra: Partial<ActionCallContext> = {}): ActionCallContext =>
  ({ actor_id: "test", project_id, audience: principal.kind === "plugin" ? "plugin" : "user", principal, permissions: [], ...extra });
const partition = (partitionId: string): PermissionScope => ({ kind: "partition", partitionId });
const text = (value: string) => new TextEncoder().encode(value);
const REFUSED = { code: "actions.forbidden" };

async function rig(t: TestContext, enabled: (pluginUuid: string, space: string) => boolean = () => true) {
  const home = await mkdtemp(join(tmpdir(), "molis-assets-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {}, host: {
    // As the Host answers: an outside client is enabled only by the person's own switch, never by the Host.
    enabled: (subject, scope) => subject.kind !== "mcp_client" && subject.kind !== "plugin" ||
      subject.kind === "plugin" && scope.kind === "partition" && enabled(subject.pluginUuid, scope.partitionId),
    pathFloor: () => undefined, holdsPermission: () => false,
  } });
  const store = openAssetBlobStore(home);
  const keep = (asset_uuid: string, value: string, more: Partial<AssetBlobInput> = {}) => store.put({
    asset_uuid, owner: PAGES, object_id: "page-1", partition_id: PERSONAL_SPACE_PROJECT_ID, media_type: "application/json", content: text(value), ...more });
  const open = (caller: ActionCallContext, asset: string) => openAssetBlob({ homeDirectory: home, permissions: () => permissions }, caller, asset);
  const read = async (caller: ActionCallContext, asset: string) => new TextDecoder().decode(await open(caller, asset).bytes());
  const publish = (space: string, asset: string) => permissions.recordActionGrant(inSpace(PERSONAL_SPACE_PROJECT_ID, HUMAN),
    { scope: partition(space), subjectKey: spaceSubjectKey(space), capability: capability.assetRead(asset), source: "ui_toggle" });
  return { home, permissions, store, keep, open, read, publish, fileOf: (asset: string) => join(home, "blobs", asset.slice(0, 2), asset) };
}

test("S-asset-bytes AST-01 a kept asset never changes: the same bytes are the same write, other bytes and another owner are refused", async t => {
  const { keep, store, fileOf } = await rig(t);
  const first = await keep(V1, "第一版");
  assert.deepEqual(await keep(V1, "第一版"), first, "written again, it is the one kept the first time");
  await assert.rejects(keep(V1, "改过的内容"), { code: "storage.asset.immutable", text_key: "workbench.storage.error.fixed-version" });
  await assert.rejects(keep(V1, "第一版", { owner: OTHER }), { code: "storage.asset.foreign", text_key: "common.error.forbidden" });
  await assert.rejects(keep(V1, "第一版", { object_id: "page-2" }), { code: "storage.asset.foreign" });
  await assert.rejects(keep(V1, "第一版", { partition_id: "project-a" }), { code: "storage.asset.foreign" }, "never answered as if it were kept in the other space");
  await assert.rejects(keep(V1, "第一版", { media_type: "image/png" }), { code: "storage.asset.immutable" });
  assert.equal(await readFile(fileOf(V1), "utf8"), "第一版");
  assert.equal(store.release(OTHER, [V1]), 0, "only its owner lets it go");
  assert.ok(existsSync(fileOf(V1)));
  await assert.rejects(keep("../../escape", "x"), { code: "storage.asset.invalid" });
});

test("S-asset-bytes AST-02 another space reads an asset only once it was published there; the UUID alone opens nothing", async t => {
  const { keep, read, publish, permissions } = await rig(t, (id, space) => !(id === OTHER && space === "project-a"));
  await keep(V1, "个人空间的方案");
  await keep(V2, "还没发布的第二版");
  assert.equal(await read(inSpace(PERSONAL_SPACE_PROJECT_ID, plugin(PAGES)), V1), "个人空间的方案", "its own space reads it with no extra step");
  for (const who of [plugin(PAGES), ASSISTANT]) await assert.rejects(read(inSpace("project-a", who), V1), REFUSED);
  await publish("project-a", V1);
  for (const who of [plugin(PAGES), ASSISTANT]) assert.equal(await read(inSpace("project-a", who), V1), "个人空间的方案");
  await assert.rejects(read(inSpace("project-a", plugin(PAGES)), V2), REFUSED, "the next version was not published");
  await assert.rejects(read(inSpace("project-b", plugin(PAGES)), V1), REFUSED, "another project was not given it");
  await assert.rejects(read(inSpace("project-a", plugin(OTHER)), V1), REFUSED, "a plugin turned off there reads nothing (C-09)");
  await assert.rejects(read(inSpace(null, ASSISTANT), V1), REFUSED, "a caller in no space reads nothing");
  for (const space of ["project-b", null]) assert.equal(await read(inSpace(space, HUMAN), V1), "个人空间的方案", "the person reads their own from anywhere");
  const client = inSpace("project-a", { kind: "mcp_client", client_id: "client-1" });
  await assert.rejects(read(client, V1), REFUSED, "an outside client the person did not turn on here");
  await permissions.patchToggle(inSpace("project-a", HUMAN), { scope: partition("project-a"), subjectKey: "mcp_client:client-1", capability: capability.clientUse, enabled: true });
  assert.equal(await read(client, V1), "个人空间的方案");
  await permissions.recordGrant(inSpace("project-a", HUMAN), { scope: partition("project-a"), subjectKey: spaceSubjectKey("project-a"), capability: capability.assetRead(V1), effect: "deny", origin: "explicit_grant" });
  await assert.rejects(read(inSpace("project-a", ASSISTANT), V1), REFUSED, "the person's refusal for the space wins");
  // A caller that did not say where the asset lives is refused, not let through by the space's default.
  const unsaid = permissions.check({ scope: partition("project-b"), subject: permissionSubjectOf(ASSISTANT), caller: inSpace("project-b", ASSISTANT), capability: capability.assetRead(V1), effect: "read" });
  assert.deepEqual(unsaid, { verdict: "deny", floorId: "C-11", reasonKey: "permissions.deny.asset_not_published" });
});

test("S-asset-bytes AST-03 losing the right to read stops a read under way and every later one, whichever way it was lost", async t => {
  const long = "长".repeat(200_000);
  await t.test("the spaces are no longer shared", async t => {
    const { keep, open, permissions } = await rig(t), person = inSpace(PERSONAL_SPACE_PROJECT_ID, HUMAN);
    const toggle = (name: string, enabled: boolean) => permissions.patchToggle(person, { scope: partition(PERSONAL_SPACE_PROJECT_ID), subjectKey: spaceSubjectKey(PERSONAL_SPACE_PROJECT_ID), capability: name, enabled });
    await keep(V1, long, { partition_id: "project-a" });
    await toggle(capability.spaceCross, true);
    await toggle(capability.spaceUse("project-a"), true);
    const handle = open(inSpace(PERSONAL_SPACE_PROJECT_ID, ASSISTANT), V1);
    await assert.rejects(async () => { for await (const _ of handle.stream()) await toggle(capability.spaceCross, false); }, REFUSED);
  });
  await t.test("the plugin is turned off", async t => {
    let on = true;
    const { keep, open } = await rig(t, () => on);
    await keep(V1, long);
    const handle = open(inSpace(PERSONAL_SPACE_PROJECT_ID, plugin(PAGES)), V1);
    await assert.rejects(async () => { for await (const _ of handle.stream()) on = false; }, REFUSED);
  });
  await t.test("the call ends", async t => {
    const { keep, open } = await rig(t), call = new AbortController();
    await keep(V1, long);
    const handle = open(inSpace(PERSONAL_SPACE_PROJECT_ID, plugin(PAGES), { signal: call.signal }), V1);
    await assert.rejects(async () => { for await (const _ of handle.stream()) call.abort(); }, { name: "AbortError" });
  });
  const { keep, open, read, publish, permissions } = await rig(t);
  await keep(V1, long);
  const { grantId } = await publish("project-a", V1), caller = inSpace("project-a", plugin(PAGES)), handle = open(caller, V1);
  let seen = 0;
  await assert.rejects(async () => {
    for await (const chunk of handle.stream()) {
      seen += chunk.byteLength;
      await permissions.revoke(inSpace(PERSONAL_SPACE_PROJECT_ID, HUMAN), grantId);
    }
  }, REFUSED);
  assert.ok(seen > 0 && seen < handle.info.size, "it had started and did not finish");
  await assert.rejects(handle.bytes(), REFUSED, "a handle kept from before is asked again");
  await assert.rejects(read(caller, V1), REFUSED);
});

test("S-asset-bytes AST-04 a cancelled or refused write keeps nothing, and the same write again succeeds", async t => {
  const { home, keep, store } = await rig(t);
  const input = { asset_uuid: V1, owner: PAGES, object_id: "page-1", partition_id: PERSONAL_SPACE_PROJECT_ID, media_type: "text/plain", content: text("正文") };
  await assert.rejects(store.put(input, { beforeEffect: () => { throw new Error("revoked"); } }), /revoked/u);
  await assert.rejects(store.put(input, { signal: AbortSignal.abort() }), { name: "AbortError" });
  const broken = async function* () { yield text("一半"); throw new Error("source ended"); };
  await assert.rejects(store.put({ ...input, content: broken() }), /source ended/u);
  assert.equal(store.record(V1), null);
  assert.deepEqual(await readdir(join(home, "blobs", ".staging")), [], "nothing is left staged");
  assert.equal((await keep(V1, "正文")).local, true);
  // The file cannot be put in place (a directory stands there): no row is left naming bytes that never arrived.
  await mkdir(join(home, "blobs", V2.slice(0, 2), V2, "in-the-way"), { recursive: true });
  await assert.rejects(keep(V2, "放不进去"), { code: "EISDIR" });
  assert.equal(store.record(V2), null);
});

test("S-asset-bytes AST-05 changed, missing or linked files are reported, never shown as what was kept", async t => {
  const { home, keep, read, store, fileOf } = await rig(t), caller = inSpace(PERSONAL_SPACE_PROJECT_ID, plugin(PAGES));
  await keep(V1, "原文");
  await writeFile(fileOf(V1), "被改");
  await assert.rejects(read(caller, V1), { code: "storage.asset.damaged" });
  assert.throws(() => store.bytesSync(V1), { code: "storage.asset.damaged", text_key: "workbench.storage.error.asset-damaged" });
  await rm(fileOf(V1));
  assert.equal(store.record(V1)?.local, false);
  await assert.rejects(read(caller, V1), { code: "storage.asset.not_local" });
  assert.throws(() => store.bytesSync(V1), { code: "storage.asset.not_local", text_key: "workbench.storage.error.asset-not-local" });
  assert.equal((await keep(V1, "原文")).local, true, "the same write puts the file back");
  const outside = join(home, "outside");
  await writeFile(outside, "原文");
  await rm(fileOf(V1));
  await symlink(outside, fileOf(V1));
  await assert.rejects(read(caller, V1), { code: "storage.asset.foreign" });
  assert.throws(() => store.bytesSync(V1), { code: "storage.asset.foreign", text_key: "workbench.storage.error.linked-file" });
  await mkdir(join(home, "elsewhere"));
  await symlink(join(home, "elsewhere"), join(home, "blobs", V2.slice(0, 2)));
  await assert.rejects(keep(V2, "写到别处"), { code: "storage.asset.foreign" });
  assert.deepEqual(await readdir(join(home, "elsewhere")), []);
  // Nor does letting go of an asset reach through such a link.
  await rm(join(home, "blobs", V2.slice(0, 2)));
  await keep(V2, "第二份");
  await rm(join(home, "blobs", V2.slice(0, 2)), { recursive: true });
  await symlink(join(home, "elsewhere"), join(home, "blobs", V2.slice(0, 2)));
  await writeFile(join(home, "elsewhere", V2), "别人的文件");
  assert.throws(() => store.bytesSync(V2), { code: "storage.asset.foreign" });
  assert.equal(store.release(PAGES, [V2]), 1);
  assert.equal(await readFile(join(home, "elsewhere", V2), "utf8"), "别人的文件");
});

test("S-asset-bytes AST-06 deleting a project takes its own assets and leaves the others", async t => {
  const { home, keep, store, fileOf } = await rig(t);
  await keep(V1, "个人的");
  await keep(V2, "项目自己的", { partition_id: "project-a", object_id: "page-2" });
  forgetHomeProject(home, ASSET_BLOBS_HOME_TABLES, "project-a");
  assert.equal(store.record(V2), null);
  assert.equal(existsSync(fileOf(V2)), false);
  assert.equal(store.record(V1)?.local, true);
});

test("S-asset-bytes AST-09 a plugin taken off with its data takes its own assets in every partition and leaves other plugins' alone", async t => {
  const { home, keep, store, fileOf } = await rig(t);
  const V3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await keep(V1, "个人的");
  await keep(V2, "项目里的", { partition_id: "project-a", object_id: "page-2" });
  await keep(V3, "别的插件的", { owner: OTHER });
  assert.equal(store.releaseOwner(PAGES), 2);
  assert.deepEqual([V1, V2].map(id => [store.record(id), existsSync(fileOf(id))]), [[null, false], [null, false]]);
  assert.equal(openAssetBlobStore(home).record(V3)?.local, true);
  assert.equal(store.releaseOwner(PAGES), 0);
});

test("S-asset-bytes AST-07 a project the personal space ticked reads across as that switch already allows, and stops when it is turned off", async t => {
  const { keep, read, permissions } = await rig(t), person = inSpace(PERSONAL_SPACE_PROJECT_ID, HUMAN);
  await keep(V1, "项目里的版本", { partition_id: "project-a" });
  const toggle = (name: string, enabled: boolean) => permissions.patchToggle(person, { scope: partition(PERSONAL_SPACE_PROJECT_ID), subjectKey: spaceSubjectKey(PERSONAL_SPACE_PROJECT_ID), capability: name, enabled });
  await assert.rejects(read(inSpace(PERSONAL_SPACE_PROJECT_ID, ASSISTANT), V1), REFUSED);
  await toggle(capability.spaceCross, true);
  await toggle(capability.spaceUse("project-a"), true);
  assert.equal(await read(inSpace(PERSONAL_SPACE_PROJECT_ID, ASSISTANT), V1), "项目里的版本");
  await assert.rejects(read(inSpace("project-b", ASSISTANT), V1), REFUSED, "two ordinary projects stay apart");
  await toggle(capability.spaceCross, false);
  await assert.rejects(read(inSpace(PERSONAL_SPACE_PROJECT_ID, ASSISTANT), V1), REFUSED);
});

test("S-asset-bytes AST-08 a Home snapshot carries assets after the libraries that name them, leaves staged writes out, and a restore reads them again", async t => {
  const area = await realpath(await mkdtemp(join(tmpdir(), "molis-assets-backup-"))), home = join(area, "home"), snapshot = join(area, "snapshot");
  t.after(() => rm(area, { recursive: true, force: true }));
  await mkdir(home, { mode: 0o700 });
  await createMolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  (await openMolisWorkProjectCatalog({ homeDirectory: home })).close();
  const store = openAssetBlobStore(home);
  const input = { owner: PAGES, object_id: "page-1", partition_id: PERSONAL_SPACE_PROJECT_ID, media_type: "text/plain" };
  await store.put({ ...input, asset_uuid: V1, content: text("快照里的正文") });
  await writeFile(join(home, "blobs", ".staging", "half"), "写到一半");
  await mkdir(join(home, "projects", "personal", "libraries"), { recursive: true });
  const library = new DatabaseSync(join(home, "projects", "personal", "libraries", "pinned.db"));
  library.exec("CREATE TABLE fixed_versions (asset_uuid TEXT PRIMARY KEY)");
  library.close();
  releaseHeldHomeSqlite(home);
  await createHomeSnapshot({ homeDirectory: home, destination: snapshot });
  const paths = (JSON.parse(await readFile(join(snapshot, "manifest.json"), "utf8")) as HomeSnapshotManifest).entries.map(entry => entry.path);
  const asset = paths.indexOf(`blobs/${V1.slice(0, 2)}/${V1}`), rows = paths.indexOf("home/home.db"), named = paths.indexOf("projects/personal/libraries/pinned.db");
  assert.ok(named >= 0 && named < rows && rows < asset, "libraries, then the rows, then the bytes: a version a copied library names has both");
  assert.equal(paths.some(path => path.includes(".staging")), false);
  store.release(PAGES, [V1]);
  await store.put({ ...input, asset_uuid: V2, content: text("快照之后的") });
  releaseHeldHomeSqlite(home);
  await restoreHomeSnapshot({ homeDirectory: home, source: snapshot });
  const restored = openAssetBlobStore(home), chunks: Uint8Array[] = [];
  for await (const chunk of restored.stream(V1)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString("utf8"), "快照里的正文");
  assert.equal(restored.record(V2), null, "what came after the snapshot is gone with its bytes");
  assert.equal(existsSync(join(home, "blobs", V2.slice(0, 2), V2)), false);
  releaseHeldHomeSqlite(home);
});
