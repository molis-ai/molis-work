import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEarlierKept, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PluginInstallService, PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { ProjectRecycle } from "@molis-ai/molis-work-module-projects";
import { openSqliteConnection, readSqliteStore } from "@molis-ai/molis-work-storage";
import { pluginPermissionSettingsDoor } from "../apps/local-host/dist/board-permission.js";
import { clearEarlier } from "../apps/local-host/dist/plugin-earlier.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { library, type Money, money, moves, ONCE, SPENT, using, V1, V2 } from "./fixtures/studio-money.js";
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
    clear: async (despite?: readonly string[]) => { const said = await post<PluginEarlierKept>("/installed/earlier/clear", { ...await named(), ...(despite ? { despite } : {}) }); assert.equal(said.status, 200, JSON.stringify(said.body)); return said.body; },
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
  const body = await h.named(), told = await h.earlier();
  assert.deepEqual([told.clears, told.held, told.spaces.map(({ project_id, state, tables }) => [project_id, state, tables])], [true, [], [[PERSONAL_SPACE_PROJECT_ID, "moved", [{ table: "entries", to: "entries_2", rows: 5, left: 0 }]]]]);
  const path = "/installed/earlier/clear", refusedAt = async (given: object, headers?: Record<string, string>) => (await h.post(path, given, headers)).status >= 400;
  assert.equal(await refusedAt(body, { "x-molis-plugin-page": "page" }), true, "a plugin's own page");
  assert.equal(await refusedAt({ ...body, target: { ...body.target, manifest_digest: "0".repeat(64) } }), true, "another version than the one they saw");
  for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
    await assert.rejects(h.f.host.actionClient((await h.f.personal()).reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write"], principal: audience === "user" ? { kind: "human", entry: "workbench" } : simulatedPrincipal(audience), project_id: PERSONAL_SPACE_PROJECT_ID },
      { capability_id: "plugins.installed.earlier.clear" }, body), refusedCall, `${audience} without the settings entry`);
  }
  assert.deepEqual([h.rows("entries"), h.packages().length], [ALL, 2]);

  const cleared = await h.clear(), left = ALL.filter(one => one !== "r3");
  assert.deepEqual([cleared.previous, cleared.spaces, cleared.clears, cleared.held], [undefined, [], false, []]);
  assert.deepEqual([h.rows("entries"), h.rows("entries_2"), h.packages(), h.record().previous], [[], left, [h.record().package_digest], undefined]);
  assert.equal(readFileSync(library(h.f.home, h.id)).includes("to Osaka"), true, "it is in the table they use");
  const named = await h.named();
  assert.equal((await h.post("/install/preview", { previous: named })).status >= 400, true, "nobody goes back any more");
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

/** One action more of the version's own. */
const more = (id: string, body: string, input: object = {}, given: Parameters<typeof declaredAction>[1] = { query: true, permissions: ["money:read"] }): Money => {
  const one = declaredAction(id, given);
  return { actions: [{ ...one, action: { ...one.action, input_schema: { type: "object", ...input } } }], more: `{ capability_id: ${JSON.stringify(id)}, ${body} },` };
};
const WRITES = { permissions: ["money:write"] }, MONTH = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}$" }, byId = { properties: { id: { type: "string" } }, required: ["id"] };
/** What the old table alone has of an entry: its note, which this version does not copy. */
const NOTE = 'db.get("SELECT note FROM entries WHERE id = ?", [id])?.note ?? null', LEAVES = { columns: "id, title, amount" };

test("S-plugin-earlier-version nothing is cleared that the version still goes to, by whatever action and whatever it has to be told", slow, async t => {
  const h = await inUse(t);
  const keeps = async (change: Money, capability_id: string | undefined) => {
    await h.replace({ ...SECOND, ...change });
    await h.installed(h.id, "money.list");
    // Nobody can want it in spite of this.
    const said = await h.clear([...capability_id ? [capability_id] : [], "background"]);
    assert.deepEqual([said.clears, said.held.map(one => [one.reason, one.capability_id])], [false, [["still_read", capability_id]]], capability_id);
    assert.deepEqual([h.rows("entries"), h.record().previous !== undefined], [ALL, true]);
  };
  // The list is the new table's, and the page of one entry takes its note from the old one.
  await keeps({ ...LEAVES, ...more("money.detail", `handle(_caller: any, { id }: any) { const row = db.get("SELECT id, title FROM entries_2 WHERE id = ?", [id]); return row ? { ...row, note: ${NOTE} } : null; }`, byId) }, "money.detail");
  // Only for one of the parts it may be asked for.
  await keeps({ ...LEAVES, ...more("money.part", `handle: (_caller: any, { id, part }: any) => ({ text: part === "note" ? ${NOTE} : id })`, { properties: { ...byId.properties, part: { enum: ["title", "note"] } }, required: ["id", "part"] }) }, "money.part");
  // Only for an entry together with a month.
  await keeps({ ...LEAVES, ...more("money.month", `handle(_caller: any, { id, month }: any) { if (!/^[0-9]{4}-[0-9]{2}$/.test(month)) throw new Error("no month"); if (!db.get("SELECT id FROM entries_2 WHERE id = ?", [id])) return { note: null }; return { note: ${NOTE} }; }`,
    { properties: { ...byId.properties, month: MONTH }, required: ["id", "month"] }) }, "money.month");
  // Its entries have no id and say another time each time, so that two answers cannot be held against each other.
  await keeps(more("money.old", `handle: () => ({ items: db.all("SELECT title FROM entries").map((row: any) => ({ ...row, at: Math.random() })) })`), "money.old");
  await keeps(more("money.fix", `async handle(_caller: any, { id }: any) { await db.transaction((tx: any) => tx.run("UPDATE entries SET title = title WHERE id = ?", [id])); return {}; }`, byId, WRITES), "money.fix");
  // It took the notes along as it started, or as it was first asked anything, and goes nowhere afterwards.
  const kept = more("money.detail", "handle: (_caller: any, { id }: any) => ({ note: notes?.get(id) ?? null })", byId), take = 'notes = new Map(db.all("SELECT id, note FROM entries").map((row: any) => [row.id, row.note]));';
  await keeps({ ...LEAVES, ...kept, start: `let notes: any; ${take} ${moves()}` }, undefined);
  await keeps({ ...LEAVES, start: `let notes: any; ${moves()}`, actions: [...kept.actions!, ...more("money.size", "").actions!], more: `${kept.more} { capability_id: "money.size", handle() { if (!notes) { ${take} } return { size: 1 }; } },` }, undefined);
});

test("S-plugin-earlier-version what nothing tells is named, and nothing is cleared until the person names it back", slow, async t => {
  const h = await inUse(t, { schema: `${V1}; CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, name TEXT NOT NULL)`, partition: {} }), own = `${V2}; CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, name TEXT NOT NULL)`;
  h.sql("INSERT INTO tags (id, name) VALUES ('food', 'Food')");
  const all = (...changes: Money[]): Money => ({ ...SECOND, schema: own, actions: changes.flatMap(({ actions = [] }) => actions), more: changes.map(one => one.more).join("\n") });
  const found = (table: string) => `handle(_caller: any, { id }: any) { const row = db.get("SELECT * FROM ${table} WHERE id = ?", [id]); if (!row) throw new ActionError("actions.missing", "None", { text_key: "common.error.not-found" }); return row; }`;
  await h.replace(all(more("money.secret", `handle() { throw new Error("not for you"); }`, byId), more("money.send", "handle: () => ({})", byId, { ...WRITES, effect: "external_send" }), more("money.none", "handle: () => ({ items: [], note: null })", byId)));
  await h.installed(h.id, "money.list");
  const names = ["money.secret", "money.none", "money.send"], keeps = async (despite?: readonly string[]) => {
    const said = await h.clear(despite);
    assert.deepEqual([said.clears, said.held.map(one => [one.reason, one.capability_id]), said.spaces.length], [false, names.map(name => ["untold", name]), 1]);
    assert.deepEqual([h.rows("entries"), h.record().previous !== undefined], [ALL, true]);
  };
  await keeps();
  await keeps(names.slice(1));
  // Entries of two kinds, each found by an id of its own, of which the person deleted all that an old row names first: these tell.
  await h.replace(all(more("money.detail", found("entries_2"), byId), more("money.tag", found("tags"), byId), more("money.secret", `handle() { throw new Error("not for you"); }`, byId)));
  await h.installed(h.id, "money.list");
  h.sql("DELETE FROM entries_2 WHERE id IN ('r1', 'r3', 'r5')");
  assert.deepEqual((await h.clear()).held.map(one => one.capability_id), ["money.secret"]);
  assert.deepEqual([(await h.clear(["money.secret"])).held, h.rows("entries"), h.rows("entries_2"), h.record().previous], [[], [], ["r2", "r4"], undefined]);
});

test("S-plugin-earlier-version what it does without being asked counts: a reminder is tried, and of the rest nothing is taken for granted", slow, async t => {
  const h = await inUse(t), reminds = `${moves()} services.due.register({ entry_key: "r1", due_at: "2031-01-06T09:00:00.000Z" });`, says = (table: string) => `, onDue: ({ entry_key }: any) => ({ reminder: db.get("SELECT title FROM ${table} WHERE id = ?", [entry_key]) ?? null })`;
  const held = async (change: Money, ...said: object[]) => {
    await h.replace({ ...SECOND, ...change });
    await h.installed(h.id, "money.list");
    assert.deepEqual((await h.clear()).held, said.map(one => ({ ...one, project_id: PERSONAL_SPACE_PROJECT_ID })));
    assert.deepEqual(h.rows("entries"), said.length ? ALL : []);
  };
  await held({ beside: says("entries_2") }, { reason: "untold", background: true });
  await held({ start: reminds, beside: says("entries") }, { reason: "still_read" });
  await held({ start: reminds, beside: says("entries_2"), declared: { background: { jobs: [{ job_id: "tidy", reason: "tidies up", permissions: ["money:read"] }] } } }, { reason: "untold", background: true });
  assert.deepEqual([(await h.clear(["background"])).held, h.rows("entries"), h.rows("entries_2")], [[], [], ALL]);
});

test("S-plugin-earlier-version a version that puts new entries in the old table still uses it, and one that only got a row through later does not", slow, async t => {
  const h = await inUse(t), started = async () => {
    await h.post("/installed/disable", { plugin_id: h.id });
    const { install_id, installation_generation, manifest_digest } = (await h.row()).uninstall_target!;
    await h.post("/installed/enable", { plugin_id: h.id, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
    await h.installed(h.id, "money.list");
  };
  // Three entries have no note, and the table this version has does not take them.
  const strict = V2.replace("note TEXT, currency", "note TEXT NOT NULL, currency");
  await h.replace({ ...SECOND, schema: strict });
  await h.installed(h.id, "money.list");
  assert.deepEqual((await h.earlier()).spaces[0]!.tables.map(({ left }) => left), [3]);
  await h.replace({ ...SECOND, schema: strict, start: moves('[row.id, row.title, row.amount, row.note ?? ""]') });
  await h.installed(h.id, "money.list");
  const told = await h.earlier();
  assert.deepEqual([told.spaces[0]!.state, told.held, told.clears], ["moved", [], true]);
  h.sql("INSERT INTO entries (id, title, amount, note) VALUES ('s1', 'Written since', 1, 'kept')");
  await started();
  assert.deepEqual([(await h.earlier()).held.map(({ reason, table }) => [reason, table]), h.rows("entries_2").includes("s1")], [[["still_read", "entries"]], true]);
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

test("S-plugin-earlier-version a press that is taken back while the copies are tried clears nothing", async () => {
  let authorized = true;
  const done: string[] = [], manifest = { plugin_uuid: "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c11" }, target = { install_id: "i", installation_generation: "g", manifest_digest: "m" }, record = { ...target, plugin_id: manifest.plugin_uuid, state: "running" };
  const service = new PluginInstallService({ packages: { record: () => record, installedManifest: () => manifest, withInstallation: (_id: string, work: () => Promise<unknown>) => work(), sweep: () => { done.push("swept"); } },
    earlier: { kept: () => ({ spaces: [{ project_id: "p", name: "", state: "moved", tables: [] }], held: [], clears: true }), stillNeeded: async () => { authorized = false; return new Map(); }, forget: async () => { done.push("forgot"); }, empty: () => { done.push("emptied"); return []; } } } as never);
  const caller = { ...person("p"), call_id: "c", beforeEffect: async () => {}, assert_authority_current: () => { if (!authorized) throw new ActionError("actions.forbidden", "Signed out", { text_key: "common.error.forbidden" }); } };
  await assert.rejects(pluginPermissionSettingsDoor.enter(caller as never, null, entry => service.clearEarlier({ plugin_id: manifest.plugin_uuid, target }, "p", entry as never)), { code: "actions.forbidden" });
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
