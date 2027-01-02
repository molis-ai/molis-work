import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEarlierKept, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PluginInstallService, PluginPackageStore, pluginTrialRenewalOf } from "@molis-ai/molis-work-app-local-host/testing";
import { ProjectRecycle } from "@molis-ai/molis-work-module-projects";
import { openSqliteConnection, readSqliteStore } from "@molis-ai/molis-work-storage";
import { pluginPermissionSettingsDoor } from "../apps/local-host/dist/board-permission.js";
import { beginAttempt } from "../apps/local-host/dist/plugin-attempts.js";
import { clearEarlier } from "../apps/local-host/dist/plugin-earlier.js";
import { BUILDER_PLUGIN_ID } from "@molis-ai/molis-work-plugin-studio";
import { dataDoor } from "./fixtures/data-out.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { library, type Money, money, moves, ONCE, SPENT, using, V1, V2 } from "./fixtures/studio-money.js";
import { studioHome } from "./fixtures/studio-home.js";
import { declaredAction } from "./fixtures/studio-manifest.js";

// S-plugin-earlier-version (docs/system/security-invariants/S-plugin-earlier-version.md): one package before the installed one is kept, the person alone goes back to it or
// clears what is left of it, and clearing takes nothing of what they still use.

const slow = { timeout: 240_000 };
/** The second version: its own table, and the rows of the first copied there once. */
const SECOND: Money = { schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves() };
const HOME = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust`;

async function inUse(t: TestContext, first: Money = {}) {
  const h = await using(t, first), id = h.draft.plugin_uuid, { f } = h;
  const post = async <T = unknown>(path: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T & { code?: string } }> => {
    const response = await f.request(HOME + path, { method: "POST", body, ...(headers ? { headers } : {}) });
    return { status: response.status, body: await response.json() as T & { code?: string } };
  };
  const row = async () => (await (await f.request(HOME + "/overview")).json() as { plugins: ProjectPluginInstalledView[] }).plugins.find(one => one.plugin_id === id)!;
  const named = async () => ({ plugin_id: id, target: (await row()).uninstall_target });
  /** A later version, made from the same draft, which the person agrees to on the sheet: what came of it. */
  const put = async (change: Money) => {
    const { code, manifest, prompts } = money(change);
    await h.built("Money", code, manifest, prompts, h.draft);
    const shown = await post<{ preview_id: string }>("/install/preview", { bundle: (await h.drafts.package(h.draft.build_uuid)).bundle });
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    return post("/install/confirm", { preview_id: shown.body.preview_id, consent: true });
  };
  const replace = async (change: Money) => { const done = await put(change); assert.equal(done.status, 200, JSON.stringify(done.body)); };
  const back = async () => {
    const shown = await post<{ preview_id: string; goes_back?: object; replacing: boolean }>("/install/preview", { previous: await named() });
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    const done = await post("/install/confirm", { preview_id: shown.body.preview_id, consent: true });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return shown.body;
  };
  return {
    ...h, id, post, row, named, put, replace, back,
    record: () => new PluginPackageStore(f.home).record(id)!,
    packages: () => readdirSync(join(f.home, "plugin-packages", id)).sort(),
    shown: async (space?: Parameters<typeof h.installed>[3]) => (await h.installed(id, "money.list", {}, space) as { items: { id: string }[] }).items.map(one => one.id),
    add: (entry: string, space?: Parameters<typeof h.installed>[3]) => h.installed(id, "money.add", { id: entry, title: entry, amount: 1 }, space),
    earlier: async () => (await post<PluginEarlierKept>("/installed/earlier", await named())).body,
    clear: async () => { const { previous, uninstall_target: target } = await row(), said = await post<PluginEarlierKept>("/installed/earlier/clear", { plugin_id: id, target, replaced_at: previous?.replaced_at ?? null }); assert.equal(said.status, 200, JSON.stringify(said.body)); return said.body; },
    rows: (table: string, space?: string) => readSqliteStore(library(f.home, id, space), db => db.prepare(`SELECT id FROM "${table}" ORDER BY id`).all().map(one => one.id)),
    sql: (statement: string, space?: string) => { const db = openSqliteConnection(library(f.home, id, space)); try { db.exec(statement); } finally { db.close(); } },
  };
}
const refusedCall = (error: unknown) => error instanceof ActionError && ["actions.forbidden", "actions.not_found", "actions.audience_denied", "host.plugin_caller_invalid"].includes(error.code);
const ALL = SPENT.map(([id]) => id);

test("S-plugin-earlier-version one package before is kept and no more, the record names it, and a version that is undone leaves it as it was", slow, async t => {
  const h = await inUse(t), first = h.record().package_digest!;
  assert.deepEqual([h.record().previous, h.packages()], [undefined, [first]]);
  await h.replace(SECOND);
  const second = h.record().package_digest!;
  assert.deepEqual([h.record().previous?.package_digest, h.record().went_back, h.packages()], [first, undefined, [first, second].sort()]);
  // It does not start: in place all the same (decision 70), with the one that worked to go back to and the one before that let go.
  assert.equal((await h.put({ ...SECOND, start: `throw new Error("no");` })).body.code, "actions.execution_failed");
  const third = h.record().package_digest!;
  assert.deepEqual([h.record().previous?.package_digest, h.packages()], [second, [second, third].sort()]);
  await h.back();
  assert.deepEqual([h.record().package_digest, h.record().previous?.package_digest, h.record().went_back], [second, third, "is"]);
  assert.deepEqual((await h.shown()).slice(0, 2), ALL.slice(0, 2));
});

test("S-plugin-earlier-version going back is the person's press on the sheet, for what they saw, with the very package that was kept", slow, async t => {
  const h = await inUse(t);
  await h.replace(SECOND);
  await h.add("r6");
  const previous = await h.named(), digest = h.record().previous!.package_digest, before = h.rows("entries");
  const forged = await h.post("/install/preview", { previous: { ...previous, target: { ...previous.target, installation_generation: "older" } } });
  assert.deepEqual([forged.status >= 400, forged.body.code], [true, "actions.provider_changed"]);
  assert.equal((await h.post("/install/preview", { previous }, { "x-molis-plugin-page": "page" })).status >= 400, true, "a plugin's own page");
  for (const audience of ["agent", "workflow", "mcp", "plugin"] as const) {
    await assert.rejects(h.f.host.actionClient((await h.f.personal()).reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write"], principal: simulatedPrincipal(audience), project_id: PERSONAL_SPACE_PROJECT_ID },
      { capability_id: "plugins.install.preview" }, { previous }), refusedCall, audience);
  }
  // What was kept is not what was agreed to any more.
  const file = join(h.f.home, "plugin-packages", h.id, digest, "bundle.json"), kept = readFileSync(file);
  chmodSync(file, 0o600);
  writeFileSync(file, kept.toString("utf8").replace("money.list", "money.lost"));
  assert.equal((await h.post("/install/preview", { previous })).status >= 400, true);
  assert.equal(h.record().previous?.package_digest, digest);
  writeFileSync(file, kept);
  const shown = await h.back();
  assert.deepEqual([shown.replacing, typeof shown.goes_back], [true, "object"]);
  assert.deepEqual([h.rows("entries"), h.rows("entries_2")], [before, [...ALL, "r6"]], "no table was changed for it");
  // And on again: what was added meanwhile comes along, and is not taken for going back.
  await h.add("r7");
  assert.equal((await h.back()).goes_back, undefined);
  assert.deepEqual([h.record().went_back, h.rows("entries_2")], ["was", [...ALL, "r6", "r7"]]);
});

test("S-plugin-earlier-version only the person clears what is left, through the settings entry, and then it is gone for good while what they use stays", slow, async t => {
  const h = await inUse(t);
  await h.replace(SECOND);
  await h.installed(h.id, "money.list");
  h.sql("DELETE FROM entries_2 WHERE id = 'r3'");
  const body = { ...await h.named(), ...(await h.row()).previous }, told = await h.earlier();
  assert.deepEqual([told.clears, told.held, told.spaces.map(({ project_id, state, tables }) => [project_id, state, tables])], [true, [], [[PERSONAL_SPACE_PROJECT_ID, "moved", [{ table: "entries", to: "entries_2", rows: 5, left: 0 }]]]]);
  const path = "/installed/earlier/clear", refusedAt = async (given: object, headers?: Record<string, string>) => (await h.post(path, given, headers)).status >= 400;
  assert.equal(await refusedAt(body, { "x-molis-plugin-page": "page" }), true, "a plugin's own page");
  assert.equal(await refusedAt({ ...body, target: { ...body.target, manifest_digest: "0".repeat(64) } }), true, "another version than the one they saw");
  assert.equal((await h.post(path, await h.named())).body.code, "actions.input_invalid", "without a word of which version before");
  assert.equal(await refusedAt({ ...body, replaced_at: null }), true, "as if none was kept");
  for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
    await assert.rejects(h.f.host.actionClient((await h.f.personal()).reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write"], principal: audience === "user" ? { kind: "human", entry: "workbench" } : simulatedPrincipal(audience), project_id: PERSONAL_SPACE_PROJECT_ID },
      { capability_id: "plugins.installed.earlier.clear" }, body), refusedCall, `${audience} without the settings entry`);
  }
  assert.deepEqual([h.rows("entries"), h.packages().length], [ALL, 2]);

  const open = await h.post<{ preview_id: string }>("/install/preview", { previous: await h.named() }), second = h.record().package_digest;
  const cleared = await h.clear(), left = ALL.filter(one => one !== "r3");
  assert.deepEqual([cleared.previous, cleared.spaces, cleared.clears, cleared.held], [undefined, [], false, []]);
  assert.deepEqual([h.rows("entries"), h.rows("entries_2"), h.packages(), h.record().previous], [[], left, [h.record().package_digest], undefined]);
  assert.equal(readFileSync(library(h.f.home, h.id)).includes("to Osaka"), true, "it is in the table they use");
  const named = await h.named();
  assert.equal((await h.post("/install/preview", { previous: named })).status >= 400, true, "nobody goes back any more");
  assert.equal((await h.post("/install/confirm", { preview_id: open.body.preview_id, consent: true })).body.code, "plugin.preview_unknown", "nor on a sheet that was open before");
  assert.deepEqual([h.record().package_digest, h.record().went_back, h.rows("entries_2")], [second, undefined, left]);
  // Started again it has nothing to copy, and what the person deleted stays deleted.
  await h.post("/installed/disable", { plugin_id: h.id });
  const { install_id, installation_generation, manifest_digest } = (await h.row()).uninstall_target!;
  await h.post("/installed/enable", { plugin_id: h.id, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
  await h.installed(h.id, "money.list");
  assert.deepEqual(h.rows("entries_2"), left);
});

test("S-plugin-earlier-version nothing is cleared while a space has rows that did not come along, in the recycle bin too, or cannot be read", slow, async t => {
  const h = await inUse(t), trip = await h.f.project("River night", [h.id]);
  await h.add("p1", trip);
  await h.f.host.closeProject(trip.reference);
  await h.replace(SECOND);
  const keeps = async (reason: string) => {
    const said = await h.clear();
    assert.deepEqual([said.clears, said.held.map(one => [one.reason, one.project_id])], [false, [[reason, trip.project_id]]], reason);
    assert.deepEqual([h.rows("entries"), h.rows("entries", trip.project_id), h.packages().length, h.record().previous !== undefined], [ALL, ["p1"], 2, true]);
    return said.spaces.find(({ project_id }) => project_id === trip.project_id)!;
  };
  assert.equal((await keeps("not_all_moved")).state, "waiting");
  // In the recycle bin, as a space kept in the cloud has it.
  const catalog = openSqliteConnection(join(h.f.home, "projects", "catalog.db"));
  try { new ProjectRecycle(catalog, () => new Date().toISOString(), join(h.f.home, "projects")).stageHidden(trip.project_id); } finally { catalog.close(); }
  assert.equal((await keeps("not_all_moved")).recycled, true);
  // Nobody can say what is in it.
  writeFileSync(library(h.f.home, h.id, trip.project_id), "no library");
  const said = await h.clear();
  assert.deepEqual([said.held, said.spaces.find(({ project_id }) => project_id === trip.project_id)!.state], [[{ reason: "unreadable", project_id: trip.project_id }], "unreadable"]);
  assert.deepEqual([h.rows("entries"), h.record().previous !== undefined], [ALL, true]);
});

test("S-plugin-earlier-version every space takes the one replacement with its own entries, what did not come along is told by its place, and clearing empties them all", slow, async t => {
  const h = await inUse(t), trip = await h.f.project("River night", [h.id]), id = trip.project_id;
  for (const entry of ["p1", "p2"]) await h.add(entry, trip);
  await h.f.host.closeProject(trip.reference);
  await h.replace(SECOND);
  // Opened again it copies what it has before it answers.
  assert.deepEqual(await h.shown(trip), ["p1", "p2"]);
  h.sql("INSERT INTO entries (id, title, amount) VALUES ('p3', 'Ferry', 3)", id);
  const told = (await h.earlier()).spaces.find(({ project_id }) => project_id === id)!;
  assert.deepEqual([told.state, told.tables], ["left", [{ table: "entries", to: "entries_2", rows: 3, left: 1, at: [3] }]]);
  assert.deepEqual((await h.clear()).held, [{ reason: "not_all_moved", project_id: id }]);
  h.sql("DELETE FROM entries WHERE id = 'p3'", id);
  assert.deepEqual([(await h.clear()).held, h.rows("entries"), h.rows("entries", id), h.rows("entries_2"), h.rows("entries_2", id)], [[], [], [], ALL, ["p1", "p2"]]);
});

test("S-plugin-earlier-version nothing is cleared that something else holds on to, that the version still uses, or that may be two entries by one number", slow, async t => {
  const h = await inUse(t);
  await h.replace(SECOND);
  await h.installed(h.id, "money.list");
  const keeps = async (reason: string, table: string | undefined, undo?: string) => {
    const said = await h.clear();
    assert.deepEqual([said.clears, said.held.map(one => [one.reason, one.table])], [false, [[reason, table]]], reason);
    assert.deepEqual([h.rows("entries"), h.record().previous !== undefined], [ALL, true]);
    if (undo) h.sql(undo);
  };
  h.sql("CREATE TABLE receipts (id TEXT PRIMARY KEY, entry TEXT REFERENCES entries (id) ON DELETE CASCADE)");
  await keeps("referred_to", "receipts", "DROP TABLE receipts");
  h.sql("CREATE TRIGGER gone AFTER DELETE ON entries BEGIN DELETE FROM entries_2 WHERE id = OLD.id; END");
  await keeps("referred_to", "entries", "DROP TRIGGER gone");
  // The one they went back to lives in these tables.
  await h.back();
  assert.deepEqual((await h.clear()).held, [{ reason: "went_back" }]);
  await h.back();
  assert.deepEqual(h.rows("entries_2"), ALL);
});

test("S-plugin-earlier-version what is copied from is closed to the version: no statement of its own gets there as it starts or later, and only the copying does", slow, async t => {
  const h = await inUse(t), note = 'db.get("SELECT note FROM entries WHERE id = ?", [id])', byId = { type: "object", properties: { id: { type: "string" } }, required: ["id"] };
  const closed = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden";
  // It would have gone on to say all its life what it read then, and lost it once the old table is emptied.
  for (const start of ['const notes = new Map(db.all("SELECT id, note FROM entries").map((row: any) => [row.id, row.note])); void notes;', 'db.get("SELECT count(*) AS count FROM entries");', 'await db.transaction((tx: any) => tx.run("DELETE FROM entries"));']) {
    assert.equal((await h.put({ ...SECOND, start: `${moves()} ${start}` })).body.code, "actions.execution_failed", start);
    assert.deepEqual(h.rows("entries"), ALL);
    await h.back();
  }
  const own = ([id, body, query]: readonly [string, string, boolean]) => { const one = declaredAction(id, query ? { query: true, permissions: ["money:read"] } : { permissions: ["money:write"] });
    return { declared: { ...one, action: { ...one.action, input_schema: byId } }, code: `{ capability_id: "${id}", ${body} },` }; };
  const actions = ([["money.note", `handle: (_caller: any, { id }: any) => ({ note: ${note}?.note ?? null })`, true], ["money.both", 'handle: () => ({ all: db.all("SELECT * FROM entries_2 JOIN Entries USING (id)") })', true],
    ["money.count", 'handle: () => ({ count: db.get("SELECT count(*) AS count FROM entries").count })', true],
    ["money.fix", 'async handle(_caller: any, { id }: any) { await db.transaction((tx: any) => tx.run("UPDATE entries SET title = title WHERE id = ?", [id])); return {}; }', false],
    ["money.put", 'async handle(_caller: any, { id }: any) { await db.transaction((tx: any) => tx.run("INSERT INTO entries (id, title, amount) VALUES (?, ?, 1)", [id + "x", id])); return {}; }', false]] as const).map(own);
  await h.replace({ ...SECOND, actions: actions.map(({ declared }) => declared), more: actions.map(({ code }) => code).join("\n") });
  assert.deepEqual([await h.shown(), h.rows("entries_2")], [ALL.slice(0, 2), ALL]);
  for (const { declared } of actions) await assert.rejects(h.installed(h.id, declared.capability_id, { id: "r1" }), closed, declared.capability_id);
  assert.deepEqual(h.rows("entries"), ALL);
  // So nothing it says is any other once they are gone.
  assert.deepEqual([(await h.clear()).held, h.rows("entries"), await h.shown(), h.rows("entries_2")], [[], [], ALL.slice(0, 2), ALL]);
});

test("S-plugin-earlier-version a copy may look up what it needs in any of the old tables, and a row that only got through later is no obstacle", slow, async t => {
  const kinds = "CREATE TABLE IF NOT EXISTS kinds (id TEXT PRIMARY KEY, name TEXT NOT NULL)", h = await inUse(t, { schema: `${V1}; ${kinds}` }), step = { from: "kinds", key: "id", to: "kinds_2", to_key: "id" };
  h.sql("INSERT INTO kinds (id, name) VALUES ('r1', 'Travel')");
  // Three entries have no note, and the table this version has does not take them.
  const second = (value: string): Money => ({ ...SECOND, schema: `${V2.replace("note TEXT, currency", "note TEXT NOT NULL, currency")}; ${kinds}; ${kinds.replace("kinds", "kinds_2")}`, partition: { moved: [step, ONCE] },
    start: `await moveRows(db, ${JSON.stringify(step)}, (row: any, tx: any) => { tx.run("INSERT INTO kinds_2 (id, name) VALUES (?, ?)", [row.id, row.name]); });
      await moveRows(db, ${JSON.stringify(ONCE)}, (row: any, tx: any) => { const kind = tx.get("SELECT name FROM kinds WHERE id = ?", [row.id]); tx.run("INSERT INTO entries_2 (id, title, amount, note) VALUES (?, ?, ?, ?)", [row.id, kind ? kind.name + " " + row.title : row.title, row.amount, ${value}]); });` });
  await h.replace(second("row.note"));
  await h.installed(h.id, "money.list");
  assert.deepEqual([(await h.earlier()).spaces[0]!.tables.map(({ table, left }) => [table, left]), (await h.clear()).held.map(({ reason }) => reason)], [[["kinds", 0], ["entries", 3]], ["not_all_moved"]]);
  await h.replace(second('row.note ?? ""'));
  assert.equal((await h.installed(h.id, "money.list") as { items: { title: string }[] }).items[0]!.title, "Travel Train");
  assert.deepEqual([(await h.clear()).held, h.rows("entries"), h.rows("kinds"), h.rows("entries_2")], [[], [], [], ALL]);
});

test("S-plugin-earlier-version what refers to an old row, or an old row refers to, goes on as before: SQLite looks that up, and not the version", slow, async t => {
  const trips = "CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, name TEXT NOT NULL)", under = (table: string) => `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT, trip TEXT REFERENCES trips (id) ON DELETE CASCADE)`;
  const acts = ([["trips.delete", "DELETE FROM trips WHERE id = ?"], ["trips.put", "INSERT OR REPLACE INTO trips (id, name) VALUES (?, 'again')"],
    ["trips.tidy", "DELETE FROM trips WHERE id NOT IN (SELECT trip FROM entries_2 WHERE trip IS NOT NULL) AND id <> ?"]] as const).map(([id, sql]) => ({ declared: declaredAction(id, { permissions: ["money:write"] }),
    code: `{ capability_id: "${id}", async handle(_caller: any, { id }: any) { await db.transaction((tx: any) => tx.run(${JSON.stringify(sql)}, [id])); return {}; } },` }));
  const kept: Money = { actions: acts.map(({ declared }) => declared), more: acts.map(({ code }) => code).join("\n") }, h = await inUse(t, { schema: `${trips}; ${under("entries")}`, ...kept });
  h.sql("INSERT INTO trips VALUES ('t1', 'Osaka'), ('t2', 'Kobe'); UPDATE entries SET trip = 't1' WHERE id = 'r1'");
  await h.replace({ ...SECOND, ...kept, schema: `${trips}; ${under("entries")}; ${under("entries_2")}`, start: moves().replace("(id, title, amount, note) VALUES (?, ?, ?, ?)", "(id, title, amount, note, trip) VALUES (?, ?, ?, ?, ?)").replace("row.note]", "row.note, row.trip]") });
  await h.installed(h.id, "money.list");
  await h.installed(h.id, "trips.put", { id: "t3" });
  // The new table's name has the old one's in it, and is another.
  await h.installed(h.id, "trips.tidy", { id: "t3" });
  assert.deepEqual([h.rows("trips"), h.rows("entries"), h.rows("entries_2")], [["t1", "t3"], ALL, ALL]);
  // With the trip goes what is of it, in the old table as in the new one.
  await h.installed(h.id, "trips.delete", { id: "t1" });
  assert.deepEqual([h.rows("trips"), h.rows("entries"), h.rows("entries_2")], [["t3"], ALL.slice(1), ALL.slice(1)]);
  assert.deepEqual([(await h.clear()).held, h.rows("entries"), h.rows("entries_2")], [[], [], ALL.slice(1)]);
});

test("S-plugin-earlier-version the version gone back to changes and deletes as it did, though the later one left rows that refer to the same; what it left is still none of its own", slow, async t => {
  const trips = "CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, name TEXT NOT NULL)", under = (table: string, on = " ON DELETE CASCADE") => `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT, trip TEXT REFERENCES trips (id)${on})`;
  const acts = ([["trips.delete", "DELETE FROM trips WHERE id = ?"], ["trips.put", "INSERT OR REPLACE INTO trips (id, name) VALUES (?, 'again')"], ["trips.peek", "DELETE FROM trips WHERE id = ? AND id IN (SELECT trip FROM entries_2)"]] as const).map(([id, sql]) => ({ declared: declaredAction(id, { permissions: ["money:write"] }),
    code: `{ capability_id: "${id}", async handle(_caller: any, { id }: any) { await db.transaction((tx: any) => tx.run(${JSON.stringify(sql)}, [id])); return {}; } },` }));
  const kept: Money = { actions: acts.map(({ declared }) => declared), more: acts.map(({ code }) => code).join("\n") }, h = await inUse(t, { schema: `${trips}; ${under("entries")}`, ...kept });
  h.sql("INSERT INTO trips VALUES ('t1', 'Osaka'), ('t2', 'Kobe'), ('t3', 'Nara'); UPDATE entries SET trip = 't1' WHERE id = 'r1'; UPDATE entries SET trip = 't2' WHERE id = 'r2'");
  const second = (on?: string): Money => ({ ...SECOND, ...kept, schema: `${trips}; ${under("entries")}; ${under("entries_2", on)}`, start: moves().replace("(id, title, amount, note) VALUES (?, ?, ?, ?)", "(id, title, amount, note, trip) VALUES (?, ?, ?, ?, ?)").replace("row.note]", "row.note, row.trip]") });
  // One that would hold on to what the old version deletes is told to have no way back before it goes in.
  const ways = async (change: Money) => { const { spaces } = await h.next(change); return spaces[0]!.findings.filter(({ code }) => code === "no-way-back" || code === "row-refused"); };
  assert.deepEqual([(await ways(second(""))).map(({ code, table }) => [code, table]), await ways(second())], [[["no-way-back", "trips"]], []]);
  await h.replace(second());
  await h.shown();
  await h.back();
  await h.installed(h.id, "trips.delete", { id: "t1" });
  await h.installed(h.id, "trips.put", { id: "t2" });
  assert.deepEqual([h.rows("trips"), h.rows("entries"), h.rows("entries_2")], [["t2", "t3"], ALL.slice(2), ALL.slice(2)]);
  await assert.rejects(h.installed(h.id, "trips.peek", { id: "t3" }), { code: "ERR_SQLITE_ERROR" });
  assert.deepEqual([h.rows("trips"), h.rows("entries_2")], [["t2", "t3"], ALL.slice(2)]);
  // So does another one that knows nothing of those tables, and the first again after that.
  h.sql("UPDATE entries_2 SET trip = 't2' WHERE id = 'r3'; UPDATE entries_2 SET trip = 't3' WHERE id = 'r4'");
  await h.replace({ schema: `${trips}; ${under("entries")}`, ...kept, size: 3 });
  await h.installed(h.id, "trips.delete", { id: "t2" });
  await h.back();
  await h.installed(h.id, "trips.delete", { id: "t3" });
  assert.deepEqual([h.rows("trips"), h.rows("entries_2")], [[], ["r5"]]);
});

test("S-plugin-earlier-version S-112 a version gone back to writes where the later one had the platform follow changes, and one that would not get through there is told before it goes in", slow, async t => {
  const h = await inUse(t), follows = { sync: { protocol_version: 1, collections: [{ id: "entries", title: "Entries", schema_version: 1, requires: [], aggregates: [{ kind: "entry", table: "entries", columns: ["id", "title", "amount", "note"], children: [] }] }] } };
  await h.replace({ declared: follows, size: 3 });
  await h.add("r6");
  await h.back();
  await h.add("r7");
  assert.deepEqual(h.rows("entries"), [...ALL, "r6", "r7"]);
  // Nobody vouches for what follows the changes once the version that declared it is no longer the one before.
  const { ok, alike, spaces } = await h.next({ size: 4 });
  assert.deepEqual([ok, alike, spaces[0]!.findings.filter(({ code }) => code === "row-refused").map(({ table }) => table)], [true, false, ["entries"]]);
});

/** The first version on trial, put in from the Studio's page, and a later one that goes in with nobody pressing. */
async function onTrial(t: TestContext) {
  const h = await studioHome(t), draft = await h.built("Money", money().code, money().manifest), { build_uuid, plugin_uuid } = draft, base = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/host`;
  const { page_id } = await (await h.f.request(`${base}/plugin-pages`, { method: "POST", body: { plugin_id: BUILDER_PLUGIN_ID } })).json() as { page_id: string };
  const sheet = async <T>(body: object): Promise<T> => { const response = await h.f.request(`${base}/plugin-page-install`, { method: "POST", headers: { "x-molis-context-page": page_id }, body }); assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T; };
  const bundle = async (change: Money = {}) => { const { code, manifest } = money(change); await h.built("Money", code, manifest, {}, draft); return (await h.drafts.package(build_uuid)).bundle; };
  const press = async (change?: Money) => { const { preview_id } = await sheet<{ preview_id: string }>({ operation: "preview", bundle: await bundle(change), trial: { ref: build_uuid } }); await sheet({ operation: "confirm", preview_id }); };
  const record = () => new PluginPackageStore(h.f.home).record(plugin_uuid)!, file = library(h.f.home, plugin_uuid);
  await press();
  for (const [id, title, amount, note] of SPENT) await h.installed(plugin_uuid, "money.add", { id, title, amount, ...(note ? { note } : {}) });
  return {
    ...h, id: plugin_uuid, press, record, file,
    renew: async (change: Money) => { const { installation_generation, package_digest } = record(); return pluginTrialRenewalOf(h.f.host)({ plugin_id: plugin_uuid, source: { plugin_id: BUILDER_PLUGIN_ID, ref: build_uuid }, bundle: await bundle(change), expected: { installation_generation, package_digest }, assertCurrent: () => {} }); },
    all: (sql: string) => readSqliteStore(file, db => db.prepare(sql).all().map(row => Object.values(row))),
    sql: (statement: string) => { const db = openSqliteConnection(file); try { db.exec(statement); } finally { db.close(); } },
  };
}

test("S-plugin-earlier-version what a version that was taken back copied goes with it, and what it put beside that; the next one brings what is there then", slow, async t => {
  const h = await onTrial(t), first = h.record().package_digest;
  // A label beside each entry, and a remark to each label.
  const labels = "CREATE TABLE IF NOT EXISTS labels_2 (id INTEGER PRIMARY KEY, entry TEXT NOT NULL REFERENCES entries_2 (id), label TEXT NOT NULL); CREATE TABLE IF NOT EXISTS remarks_2 (label INTEGER NOT NULL REFERENCES labels_2, text TEXT NOT NULL)";
  const labelled = (row = ""): Money => ({ ...SECOND, schema: `${V2}; ${labels}`, start: moves().replace("(row: any, tx: any) => {", `(row: any, tx: any) => { ${row}`).replace("; });", "; tx.run(\"INSERT INTO labels_2 (entry, label) VALUES (?, ?)\", [row.id, row.title]); tx.run(\"INSERT INTO remarks_2 (label, text) SELECT max(id), 'copied' FROM labels_2\"); });") });
  const kept = await h.renew(labelled("if (row.id === 'r4') throw new Error('no');"));
  assert.deepEqual([kept.status, h.record().package_digest], ["kept", first]);
  assert.deepEqual([h.all("SELECT * FROM entries_2"), h.all("SELECT * FROM labels_2"), h.all("SELECT * FROM remarks_2"), h.all("SELECT operation FROM idempotency_records WHERE operation LIKE '%moved%' OR operation LIKE 'platform:%'")], [[], [], [], []]);
  // The person goes on with what they have, and then puts a good one in.
  h.sql("UPDATE entries SET title = 'Ferry' WHERE id = 'r1'; DELETE FROM entries WHERE id = 'r3'");
  await h.installed(h.id, "money.add", { id: "r6", title: "Tea", amount: 3 });
  await h.press(labelled());
  await h.installed(h.id, "money.list");
  const there = [["r1", "Ferry"], ["r2", "Dinner"], ["r4", "Hotel"], ["r5", "Coffee"], ["r6", "Tea"]];
  assert.deepEqual([h.all("SELECT id, title FROM entries_2 ORDER BY id"), h.all("SELECT entry, label FROM labels_2 ORDER BY entry"), h.all("SELECT count(*) AS count FROM remarks_2")], [there, there, [[there.length]]]);
  assert.deepEqual(h.all("SELECT operation FROM idempotency_records WHERE operation LIKE 'platform:%'"), [], "what it copied is its own once it stays");
});

test("S-plugin-earlier-version where what was copied cannot be taken out, no version goes in and nothing is cleared in any space, until it is", slow, async t => {
  const h = await inUse(t), trip = await h.f.project("River night", [h.id]);
  await h.add("p1", trip);
  await h.replace(SECOND);
  for (const space of [undefined, trip]) await h.shown(space);
  const plugin = { plugin_uuid: h.id, install_id: h.record().install_id }, standing = h.record().package_digest!, third = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
  const next = { digest: "a version that did not stay", manifest: { databases: { partition: { ...money(SECOND).manifest.databases.partition, moved: [ONCE, third] } } } as never };
  beginAttempt(h.f.home, plugin, { digest: standing, manifest: money(SECOND).manifest as never }, next);
  const files = [library(h.f.home, h.id), library(h.f.home, h.id, trip.project_id)], mode = (bits: number) => { for (const part of ["", "-wal", "-shm"]) if (existsSync(files[1]! + part)) chmodSync(files[1]! + part, bits); }, marks = () => files.map(file => readSqliteStore(file, db => db.prepare("SELECT count(*) AS n FROM idempotency_records WHERE operation = 'platform:attempt'").get()!.n));
  assert.deepEqual(marks(), [1, 1]);
  await h.f.host.closeProject(trip.reference);
  mode(0o400);
  t.after(() => { mode(0o600); });
  assert.deepEqual([(await h.clear()).held.map(({ reason }) => reason), h.rows("entries").length], [["unreadable"], ALL.length]);
  assert.equal((await h.put({ ...SECOND, shown: "id, title, amount" })).body.code, "actions.service_unavailable");
  assert.deepEqual([h.record().package_digest, marks()], [standing, [0, 1]]);
  mode(0o600);
  await h.replace({ ...SECOND, shown: "id, title, amount" });
  assert.deepEqual([marks(), (await h.clear()).held, h.rows("entries"), h.rows("entries", trip.project_id), h.rows("entries_2").length], [[0, 0], [], [], [], ALL.length]);
});

test("S-plugin-earlier-version a clearing that could not finish goes on with the next press, and every space is looked at once more as it is cleared", slow, async t => {
  const h = await inUse(t);
  await h.replace(SECOND);
  await h.back();
  await h.add("r6");
  await h.back();
  assert.deepEqual([h.record().went_back, h.rows("entries_2")], ["was", [...ALL, "r6"]]);
  // A row comes in between the look and the clearing.
  const packages = new PluginPackageStore(h.f.home), record = h.record(), late = clearEarlier(h.f.home, record, packages.installedManifest(record)!, () => { h.sql("INSERT INTO entries (id, title, amount) VALUES ('r7', 'Late', 1)"); });
  assert.deepEqual([late.map(({ reason }) => reason), h.rows("entries")], [["not_all_moved"], [...ALL, "r6", "r7"]]);
  h.sql("DELETE FROM entries WHERE id = 'r7'");
  const held = openSqliteConnection(library(h.f.home, h.id));
  held.exec("BEGIN IMMEDIATE");
  try { assert.deepEqual((await h.clear()).held.map(({ reason }) => reason), ["unreadable"]); } finally { held.exec("ROLLBACK"); held.close(); }
  assert.deepEqual([h.record().previous, h.record().went_back, h.rows("entries")], [undefined, "was", [...ALL, "r6"]], "the way back is over, and nothing is cleared");
  assert.deepEqual([(await h.clear()).held, h.record().went_back, h.rows("entries"), h.rows("entries_2")], [[], undefined, [], [...ALL, "r6"]]);
});

test("S-plugin-earlier-version a press that is taken back, or that saw another version kept, clears nothing", async () => {
  let authorized = true;
  const done: string[] = [], manifest = { plugin_uuid: "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c11" }, target = { install_id: "i", installation_generation: "g", manifest_digest: "m" }, record = { ...target, plugin_id: manifest.plugin_uuid, state: "running", previous: { replaced_at: "now" } };
  const service = new PluginInstallService({ packages: { record: () => record, installedManifest: () => manifest, withInstallation: (_id: string, work: () => Promise<unknown>) => work(), sweep: () => { done.push("swept"); } },
    earlier: { kept: () => ({ spaces: [{ project_id: "p", name: "", state: "moved", tables: [] }], held: [], clears: true }), forget: async () => { done.push("forgot"); }, empty: () => { done.push("emptied"); return []; } } } as never);
  const press = (replaced_at: string, beforeEffect = async () => {}) => pluginPermissionSettingsDoor.enter({ ...person("p"), call_id: "c", beforeEffect, assert_authority_current: () => { if (!authorized) throw new ActionError("actions.forbidden", "Signed out", { text_key: "common.error.forbidden" }); } } as never, null,
    entry => service.clearEarlier({ plugin_id: manifest.plugin_uuid, target, replaced_at }, "p", entry as never));
  await assert.rejects(press("before"), { code: "actions.provider_changed" });
  await assert.rejects(press("now", async () => { authorized = false; }), { code: "actions.forbidden" });
  assert.deepEqual(done, []);
});

test("S-plugin-earlier-version three versions, and a space that never ran the second: all of it comes along, and both old tables are cleared", slow, async t => {
  const h = await inUse(t), trip = await h.f.project("River night", [h.id]), id = trip.project_id, twice = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
  await h.add("p1", trip);
  await h.f.host.closeProject(trip.reference);
  await h.replace(SECOND);
  await h.add("r6");
  // Switched off while the third comes: it stays off, and copies once it is on.
  await h.post("/installed/disable", { plugin_id: h.id });
  await h.replace({ schema: `${V2}; CREATE TABLE IF NOT EXISTS entries_3 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT)`, table: "entries_3", partition: { moved: [ONCE, twice] },
    start: moves(undefined, `await moveRows(db, ${JSON.stringify(twice)}, (row: any, tx: any) => { tx.run("INSERT INTO entries_3 (id, title, amount, note) VALUES (?, ?, ?, ?)", [row.id, row.title, row.amount, row.note]); });`) });
  assert.deepEqual([(await h.row()).state, (await h.earlier()).spaces.map(({ state }) => state).sort()], ["disabled", ["waiting", "waiting"]]);
  const { install_id, installation_generation, manifest_digest } = (await h.row()).uninstall_target!;
  await h.post("/installed/enable", { plugin_id: h.id, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
  await h.shown();
  await h.shown(trip);
  assert.deepEqual([(await h.clear()).held, h.rows("entries"), h.rows("entries_2"), h.rows("entries_3"), h.rows("entries_2", id), h.rows("entries_3", id)], [[], [], [], [...ALL, "r6"], [], ["p1"]]);
});

test("S-plugin-earlier-version rows that SQLite numbers are kept once the person has gone back", slow, async t => {
  const marks = "CREATE TABLE IF NOT EXISTS marks (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)", h = await inUse(t, { schema: `${V1}; ${marks}` }), step = { from: "marks", key: "id", to: "marks_2", to_key: "id" };
  h.sql("INSERT INTO marks (entry) VALUES ('r1'), ('r2')");
  await h.replace({ ...SECOND, schema: `${V2}; ${marks}; ${marks.replace("marks", "marks_2")}`, partition: { moved: [ONCE, step] },
    start: moves(undefined, `await moveRows(db, ${JSON.stringify(step)}, (row: any, tx: any) => { tx.run("INSERT INTO marks_2 (id, entry) VALUES (?, ?)", [row.id, row.entry]); });`) });
  await h.installed(h.id, "money.list");
  assert.equal((await h.earlier()).clears, true);
  await h.back();
  // The last one goes and another comes: SQLite gives it the same number, and by its number it has come along already.
  const again = "DELETE FROM marks WHERE id = 2; INSERT INTO marks (entry) VALUES ('r5')", keeps = async () => {
    const said = await h.clear();
    assert.deepEqual([said.clears, said.held.map(({ reason, table }) => [reason, table])], [false, [["numbered", "marks"]]]);
    assert.deepEqual(h.rows("marks"), [1, 2]);
    // What is not cleared for that is not left out of what they take out either.
    const { file } = await dataDoor(h.f).out({ plugin_id: h.id, spaces: [PERSONAL_SPACE_PROJECT_ID] }), [space] = file.about.spaces;
    assert.deepEqual([space!.tables.map(({ table }) => table), space!.left_out?.map(({ table }) => table)], [["entries_2", "marks", "marks_2"], ["entries"]]);
    assert.ok((file.rows(`${space!.folder}/data/marks.jsonl`) as { entry: string }[]).some(({ entry }) => entry === "r5"));
  };
  h.sql(again);
  const first = new PluginPackageStore(h.f.home).bundleOf(h.id, h.record().package_digest!);
  await h.back();
  await keeps();
  // Taken off with its data kept, and the first version installed over that: nobody presses 「换回」, and it is the same.
  const second = new PluginPackageStore(h.f.home).bundleOf(h.id, h.record().package_digest!), install = async (bundle: object) => {
    const shown = await h.post<{ preview_id: string }>("/install/preview", { bundle });
    assert.equal((await h.post("/install/confirm", { preview_id: shown.body.preview_id, consent: true })).status, 200);
  };
  for (const bundle of [second, first]) {
    assert.equal((await h.post("/installed/uninstall", { plugin_id: h.id, keep_data: true, target: (await h.row()).uninstall_target })).status, 200);
    await install(bundle);
  }
  h.sql(again);
  await install(second);
  await h.installed(h.id, "money.list");
  await keeps();
});

test("S-plugin-earlier-version rows that SQLite numbers are kept where the first version was installed once more over them, and nobody ever went back", slow, async t => {
  const marks = "CREATE TABLE IF NOT EXISTS marks (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)", h = await inUse(t, { schema: `${V1}; ${marks}` }), step = { from: "marks", key: "id", to: "marks_2", to_key: "id" };
  const packages = new PluginPackageStore(h.f.home), now = () => packages.bundleOf(h.id, h.record().package_digest!), first = now();
  h.sql("INSERT INTO marks (entry) VALUES ('r1'), ('r2')");
  await h.replace({ ...SECOND, schema: `${V2}; ${marks}; ${marks.replace("marks", "marks_2")}`, partition: { moved: [ONCE, step] },
    start: moves(undefined, `await moveRows(db, ${JSON.stringify(step)}, (row: any, tx: any) => { tx.run("INSERT INTO marks_2 (id, entry) VALUES (?, ?)", [row.id, row.entry]); });`) });
  await h.installed(h.id, "money.list");
  const second = now();
  assert.equal((await h.post("/installed/uninstall", { plugin_id: h.id, keep_data: true, target: (await h.row()).uninstall_target })).status, 200);
  for (const bundle of [first, second]) {
    const shown = await h.post<{ preview_id: string }>("/install/preview", { bundle });
    assert.equal((await h.post("/install/confirm", { preview_id: shown.body.preview_id, consent: true })).status, 200);
    // The second mark goes and another comes under its number, while the first version stands there.
    if (bundle === first) h.sql("DELETE FROM marks WHERE id = 2; INSERT INTO marks (entry) VALUES ('r5')");
  }
  await h.installed(h.id, "money.list");
  const said = await h.clear();
  assert.deepEqual([said.clears, said.held.map(({ reason, table }) => [reason, table]), h.rows("marks")], [false, [["numbered", "marks"]], [1, 2]]);
});

test("S-plugin-earlier-version a version that fails again and again is left only for the one before it, which has all that was there", slow, async t => {
  const h = await inUse(t), good = h.record().package_digest;
  assert.equal((await h.put({ start: `throw new Error("no");` })).body.code, "actions.execution_failed");
  for (let tries = 0; (await h.row()).state !== "quarantined"; tries += 1) {
    assert.ok(tries < 6, (await h.row()).state);
    await h.f.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/${h.id}/restart`, { method: "POST", body: {} });
  }
  assert.equal((await h.put(SECOND)).body.code, "plugin.quarantined");
  assert.deepEqual([(await h.row()).state, h.packages().length], ["quarantined", 2], "another version does not take its place in passing, and nothing of it is left");
  await h.back();
  assert.deepEqual([h.record().package_digest, (await h.row()).state, h.rows("entries")], [good, "running", ALL]);
});
