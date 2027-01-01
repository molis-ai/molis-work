import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEarlierKept, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { ProjectRecycle } from "@molis-ai/molis-work-module-projects";
import { openSqliteConnection, readSqliteStore } from "@molis-ai/molis-work-storage";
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
    clear: async () => { const said = await post<PluginEarlierKept>("/installed/earlier/clear", await named()); assert.equal(said.status, 200, JSON.stringify(said.body)); return said.body; },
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
  // A version that says it copied from a table and goes on reading it.
  await h.replace({ ...SECOND, actions: [declaredAction("money.old", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.old", handle: () => ({ items: db.all("SELECT id, title FROM entries ORDER BY id") }) },` });
  await h.installed(h.id, "money.old");
  await keeps("still_read", undefined);
  assert.deepEqual(h.rows("entries_2"), ALL);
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
  h.sql("DELETE FROM marks WHERE id = 2; INSERT INTO marks (entry) VALUES ('r5')");
  await h.back();
  const said = await h.clear();
  assert.deepEqual([said.clears, said.held.map(({ reason, table }) => [reason, table])], [false, [["numbered", "marks"]]]);
  assert.deepEqual(h.rows("marks"), [1, 2]);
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
