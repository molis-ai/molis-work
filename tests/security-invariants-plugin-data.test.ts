import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type ActionCallContext, ActionError, type ActionView, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_DATA_PROVIDER_ID, pluginDataActions } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { dataDoor, exporting } from "./fixtures/data-out.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { library, SPENT, using, V1 } from "./fixtures/studio-money.js";
import { teamHome } from "./fixtures/team-home.js";

// S-plugin-data (docs/system/security-invariants/S-plugin-data.md, user decision 2027-01-02): the person alone takes what a plugin keeps out to a file, from
// the spaces they name, and nothing else is in it. What the file holds and how it is written is tests/plugin-data-export.test.ts.

const slow = { timeout: 300_000 };
const ENTRIES = SPENT.length, SHELF = "system.shelf";
const sql = <T>(file: string, work: (db: ReturnType<typeof openSqliteConnection>) => T): T => { const db = openSqliteConnection(file); try { return work(db); } finally { db.close(); } };
const installRow = (home: string, id: string, change: (row: ReturnType<SqlitePluginRuntimeRepository["get"]> & object) => object) => sql(homeSqlitePath(home, "home"), db => { const installs = new SqlitePluginRuntimeRepository(db as never), row = installs.get(id)!; installs.save({ ...row, ...change(row) }); return row; });

test("S-plugin-data nobody but the person takes a plugin's data out or learns where it is: an Agent, a plugin and its page, a workflow, an outside tool and a delegated call are refused", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, client = f.host.homeActionClient(), door = dataDoor(f);
  const mine: ActionCallContext = { ...person(null), permissions: [PLUGIN_DATA_EXPORT_PERMISSION, "shelf:read", "shelf:write", "materials:read"] }, other = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";
  const calls: [string, Partial<ActionCallContext>][] = [
    ...(["agent", "workflow", "mcp", "plugin"] as const).map((audience): [string, Partial<ActionCallContext>] => [audience, { audience, principal: simulatedPrincipal(audience), user_action: undefined }]),
    ["a machine with the person's audience", { principal: { kind: "assistant" } }], ["delegated", { delegated_by: other }], ["calling plugin", { calling_plugin_uuid: other }], ["a judgment made for them", { judgment_use: { judgment: "j" } as never }],
    ["a forged Host plugin", { host_plugin: { plugin_id: other, install_id: `builtin:${other}`, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, declaration: { manifest: {} as never }, assertActive: () => {} } }],
  ];
  for (const [who, as] of calls) {
    const caller = { ...mine, ...as } as ActionCallContext, seen = await Promise.resolve(client.discover(caller)).catch((error: unknown): readonly ActionView[] => { assert.ok(error instanceof ActionError); return []; });
    for (const definition of [pluginDataActions.places, pluginDataActions.export]) {
      assert.ok(!seen.find(view => view.capability_id === definition.capability_id)?.availability.available, `${who} is not offered ${definition.capability_id}`);
      await assert.rejects(client.invoke(caller, { capability_id: definition.capability_id, provider_id: PLUGIN_DATA_PROVIDER_ID }, { plugin_id: id, ...(definition === pluginDataActions.export ? { spaces: [PERSONAL_SPACE_PROJECT_ID] } : {}) }), (error: unknown) => error instanceof ActionError && (error.kind === "forbidden" || error.code === "actions.missing"), who);
    }
  }
  const opened = await (await f.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: h.maker } })).json() as { page_id: string }, page = { headers: { "x-molis-plugin-page": opened.page_id } };
  for (const [path, body] of [["places", { plugin_id: id }], ["export", { plugin_id: id, spaces: [PERSONAL_SPACE_PROJECT_ID] }]] as const) assert.equal((await door.post(path, body, page)).status, 403, `a plugin's page: ${path}`);
  assert.equal((await f.request(`${door.door}/file/${other}`, page)).status, 403, "a plugin's page: a file that waits");
  assert.deepEqual(exporting(f.home), [], "and nothing was written for any of them");
  assert.equal((await door.places(id)).status, 200);
});

test("S-plugin-data the file holds what this plugin keeps in the spaces they named: one that is not theirs here refuses the whole, and nothing of another plugin, an account or a secret is in it", slow, async t => {
  const member = teamHome(t), h = await using(t, {}, member.home), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), trip = await f.project("River night", [id]), empty = await f.project("Empty");
  await h.installed(id, "money.add", { id: "t1", title: "Night boat", amount: 9 }, trip);
  const neighbour = await h.built("Neighbour", "export default { async start({ services }: any) { await services.database.transaction((tx: any) => tx.run(\"INSERT INTO own VALUES ('somebody-elses')\")); return { views: [], actions: [] }; } };",
    { permissions: ["storage:private", "own:read", "own:write"].map(permission => ({ permission, reason: "its own" })), databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS own (word TEXT)", read_permission: "own:read", write_permission: "own:write" } } });
  await h.install((await h.drafts.package(neighbour.build_uuid)).bundle);
  sql(homeSqlitePath(f.home, "home"), db => {
    const add = db.prepare("INSERT INTO person_settings (install_id, plugin_id, key, kind, portable, value_json, revision, updated_at) VALUES (?, ?, ?, ?, 0, ?, 1, '2027-01-02')");
    add.run(id, id, "currency", "preference", '"CNY"'); add.run(id, id, "key", "secret_ref", '"secret:the-key"'); add.run(id, id, "account", "connection_ref", '"connection:the-account"'); add.run(neighbour.plugin_uuid, neighbour.plugin_uuid, "theirs", "preference", '"somebody-elses"');
  });
  const refused = async (spaces: string[], why: string) => { const { made, code } = await door.take({ plugin_id: id, spaces }); assert.deepEqual([made, code], [undefined, "host.plugin_data_place_invalid"], why); };
  await refused([PERSONAL_SPACE_PROJECT_ID, empty.project_id], "a space it keeps nothing in");
  await refused([PERSONAL_SPACE_PROJECT_ID, "../../personal"], "a path");
  await refused([PERSONAL_SPACE_PROJECT_ID, "e09bb1cc-e709-492a-a1f8-b27ed89514c8"], "a space that is not there");
  assert.deepEqual((await door.take({ plugin_id: id, spaces: [] })).made, undefined);
  const all = await door.out({ plugin_id: id, spaces: [PERSONAL_SPACE_PROJECT_ID] }), everything = all.file.names.map(name => `${name}\n${all.file.text(name)}`).join("\n");
  assert.doesNotMatch(everything, /somebody-elses|the-key|the-account|Night boat|River night|own\.csv/u);
  assert.deepEqual([JSON.parse(all.file.text("settings.json")), all.file.about.settings_kept_back], [{ currency: "CNY" }, 2], "that two were kept back is said, and not which");
  member.takenOut(trip.project_id);
  const { body } = await door.places(id);
  assert.deepEqual([body.places.map(({ project_id }) => project_id), body.unopened], [[PERSONAL_SPACE_PROJECT_ID], 1], "a space they may not open now is counted, and not named");
  assert.doesNotMatch(JSON.stringify(body), /River night/u);
  await refused([PERSONAL_SPACE_PROJECT_ID, trip.project_id], "nor can it be named");
  for (const plugin_id of [SHELF, "../plugins", "05886b24-0ec3-48a5-b7c3-708cee407978"]) assert.notEqual((await door.places(plugin_id)).status, 200, plugin_id);
  assert.deepEqual(exporting(f.home), []);
});

test("S-plugin-data each space is asked about again as it is read: one they may no longer open, or that is deleted meanwhile, ends the whole, and no part of it is left", slow, async t => {
  const member = teamHome(t), h = await using(t, {}, member.home), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), there = await door.shelved();
  const trips = await Promise.all(["One", "Two", "Three"].map(name => f.project(name, [id])));
  for (const [index, trip] of trips.entries()) await h.installed(id, "money.add", { id: `t${index}`, title: "Night boat", amount: 9 }, trip);
  const [one, two, three] = trips.map(({ project_id }) => project_id) as [string, string, string];
  // The first word of how far it is comes while the first of the spaces is read.
  const taking = (spaces: string[], meanwhile: () => void) => { let told = false; return f.host.homeActionClient().invoke({ ...person(null), permissions: [PLUGIN_DATA_EXPORT_PERMISSION, "shelf:read", "shelf:write", "materials:read"], on_progress: () => { if (!told) meanwhile(); told = true; } },
    { capability_id: pluginDataActions.export.capability_id, provider_id: PLUGIN_DATA_PROVIDER_ID }, { plugin_id: id, spaces }); };
  const invalid = { code: "host.plugin_data_place_invalid" };
  await assert.rejects(taking([PERSONAL_SPACE_PROJECT_ID, one], () => member.takenOut(one)), invalid, "one that is still to be read");
  await assert.rejects(taking([two], () => member.takenOut(two)), invalid, "the one that is being read");
  await assert.rejects(taking([PERSONAL_SPACE_PROJECT_ID, three], () => rmSync(library(f.home, id, three))), invalid, "one in which it was deleted");
  await assert.rejects(taking([PERSONAL_SPACE_PROJECT_ID], () => installRow(f.home, id, () => ({ state: "uninstalled", retain_private_data: false }))), { code: "host.plugin_data_not_found" }, "the plugin and all it kept");
  assert.deepEqual([exporting(f.home), await door.shelved()], [[], there]);
});

test("S-plugin-data what does not open is taken out all the same, and none of its code runs for it: off, quarantined, its package gone, uninstalled with its data kept", slow, async t => {
  // It writes down each time it begins.
  const h = await using(t, { schema: `${V1}; CREATE TABLE IF NOT EXISTS began (at TEXT)`, start: "await db.transaction((tx: any) => tx.run(\"INSERT INTO began VALUES ('once')\"));" }), id = h.draft.plugin_uuid, { f } = h;
  const record = new PluginPackageStore(f.home).record(id)!, settings = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust`, spaces = [PERSONAL_SPACE_PROJECT_ID];
  const target = { install_id: record.install_id, installation_generation: record.installation_generation, manifest_digest: record.manifest_digest };
  assert.equal((await f.request(settings + "/installed/disable", { method: "POST", body: { plugin_id: id } })).status, 200);
  const taken = async (host: Parameters<typeof dataDoor>[0], why: string) => {
    const { file, made } = await dataDoor(host).out({ plugin_id: id, spaces }), [space] = file.about.spaces;
    assert.deepEqual([file.rows(`${space!.folder}/data/entries.jsonl`).length, made.unread], [ENTRIES, []], why);
  };
  const began = () => sql(library(f.home, id), db => (db.prepare("SELECT count(*) AS count FROM began").get() as { count: number }).count), times = began();
  assert.ok(times > 0);
  await taken(f, "off");
  installRow(f.home, id, () => ({ state: "quarantined" }));
  await taken(f, "quarantined");
  assert.equal(began(), times, "it began no more often for it");
  f.server.close(); f.server.closeAllConnections(); await f.host.close();
  rmSync(join(f.home, "plugin-packages", id), { recursive: true });
  mkdirSync(join(f.home, "cache", "plugin-data-export"), { recursive: true });
  writeFileSync(join(f.home, "cache", "plugin-data-export", "half.zip"), "half");
  // A Host that finds no package to run: whatever comes out is read from what is kept.
  const again = await serveHomeRuntime(t, { homeDirectory: f.home });
  assert.deepEqual(exporting(f.home), [], "what one that went down was writing is gone as the next one starts");
  await taken(again, "its package is gone");
  assert.equal(existsSync(join(f.home, "plugin-packages", id)), false);
  assert.equal((await again.request(settings + "/installed/uninstall", { method: "POST", body: { plugin_id: id, target, keep_data: true } })).status, 200);
  await taken(again, "uninstalled, its data kept");
  const listed = (await (await again.request(settings + "/overview")).json() as { kept?: { plugin_id: string }[] }).kept;
  assert.deepEqual(listed?.map(({ plugin_id }) => plugin_id), [id], "and the settings still name it");
  installRow(f.home, id, () => ({ retain_private_data: false }));
  assert.equal((await dataDoor(again).places(id)).body.code, "host.plugin_data_not_found", "what they did not keep is not there to take");
  installRow(f.home, id, () => ({ state: "running", execution: "host" }));
  assert.equal((await dataDoor(again).places(id)).body.code, "actions.forbidden", "nothing that runs in the Host's own process is a plugin's");
});

test("S-plugin-data C-03 C-11 a library that is a link, has another name or belongs to another Home is refused, and a link among the files is named and not followed", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), file = library(f.home, id), aside = join(f.home, "aside.db"), spaces = [PERSONAL_SPACE_PROJECT_ID], folder = join(f.home, "projects", PERSONAL_SPACE_PROJECT_ID, "plugin-files", id), trip = await f.project("Trip", [id]);
  await h.installed(id, "money.add", { id: "t1", title: "Ferry", amount: 9 }, trip);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(f.home, "outside.txt"), "not-the-plugins"); writeFileSync(join(folder, "own.txt"), "its own"); symlinkSync(join(f.home, "outside.txt"), join(folder, "link.txt")); linkSync(join(f.home, "outside.txt"), join(folder, "twin.txt"));
  const { made, file: zip } = await door.out({ plugin_id: id, spaces });
  assert.deepEqual([made.files, made.unread.map(({ kind, name }) => [kind, name])], [1, [["file", "link.txt"], ["file", "twin.txt"]]]);
  assert.doesNotMatch(zip.names.map(name => zip.text(name)).join(""), /not-the-plugins/u);
  const refused = async (why: string) => {
    const { places } = (await door.places(id)).body, of = (space: string) => places.filter(({ project_id }) => project_id === space).map(({ refused, rows }) => [refused, rows]);
    assert.deepEqual([of(PERSONAL_SPACE_PROJECT_ID), of(trip.project_id)], [[[true, 0]], [[undefined, 1]]], why);
    for (const named of [spaces, [trip.project_id, ...spaces]]) assert.equal((await door.take({ plugin_id: id, spaces: named })).code, "actions.forbidden", why);
    assert.equal((await door.take({ plugin_id: id, spaces: [trip.project_id] })).made?.rows, 1, `${why}: the other space is taken out all the same`);
  };
  linkSync(file, aside); await refused("a second name"); rmSync(aside);
  renameSync(file, aside); symlinkSync(aside, file); await refused("a link"); rmSync(file); renameSync(aside, file);
  const space = sql(file, db => db.prepare("SELECT space_id, descriptor FROM molis_storage_space").get() as { space_id: string; descriptor: string });
  sql(file, db => { db.prepare("UPDATE molis_storage_space SET space_id = 'space_elsewhere', descriptor = ?").run(JSON.stringify({ ...JSON.parse(space.descriptor) as object, spaceId: "space_elsewhere" })); });
  await refused("another Home's");
  sql(file, db => { db.prepare("UPDATE molis_storage_space SET descriptor = 'nothing that can be read'").run(); });
  await refused("one that does not say whose it is");
  sql(file, db => { db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ?").run(space.space_id, space.descriptor); });
  assert.equal((await door.take({ plugin_id: id, spaces })).made?.rows, ENTRIES);
  assert.deepEqual(exporting(f.home), [], "nothing of what was refused was left behind");
});

test("S-plugin-data on the Shelf it is the person's alone, and the records of the work keep neither what was asked nor the names of the spaces", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), trip = await f.project("River night", [id]);
  await h.installed(id, "money.add", { id: "t1", title: "Night boat", amount: 9 }, trip);
  const { made } = await door.out({ plugin_id: id, spaces: [trip.project_id] }), client = f.host.homeActionClient(), item = made.shelf_item_id!;
  for (const [audience, permissions] of [["agent", ["shelf:read"]], ["plugin", ["shelf:read"]]] as const) {
    const as = { ...person(null), audience, principal: simulatedPrincipal(audience), user_action: undefined, permissions } as unknown as ActionCallContext;
    await assert.rejects(client.invoke(as, { capability_id: "shelf.subject.read", provider_id: SHELF }, { subject_id: item }), (error: unknown) => error instanceof ActionError && error.kind === "forbidden", audience);
  }
  const recorded = () => sql(homeSqlitePath(f.home, "observation"), db => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).flatMap(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all().map(row => JSON.stringify(row))));
  const about = (rows: readonly string[]) => rows.filter(row => row.includes("plugins.data.export"));
  // The records are written behind the calls.
  let kept = recorded();
  for (let turn = 0; !about(kept).length && turn < 100; turn += 1) { await new Promise(resolve => setTimeout(resolve, 50)); kept = recorded(); }
  const ours = about(kept);
  assert.ok(ours.length, "that it was done is kept");
  for (const row of kept) assert.doesNotMatch(row, /River night|Night boat/u);
  for (const row of ours) assert.ok(!row.includes(trip.project_id), "nor which spaces were named");
});
