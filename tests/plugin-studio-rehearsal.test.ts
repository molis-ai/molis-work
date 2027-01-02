import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { closePluginStudioSandbox, PluginPackageStore, pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { StudioQa, type StudioQaState, studioQaVerdict, type StudioRehearsalView, type StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { openSqliteConnection, ownerFilesBase } from "@molis-ai/molis-work-storage";
import type { StudioSandboxPreviewHandle } from "../apps/local-host/dist/plugin-studio/sandbox.js";
import { SandboxSpace } from "../apps/local-host/dist/plugin-studio/sandbox-space.js";
import { person } from "./fixtures/home-sandbox.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { every, found, library, money, type Money, moves, ONCE, rowsIn, SPENT, using, V1, V2 } from "./fixtures/studio-money.js";
import { sandboxRuns } from "./fixtures/studio-space.js";
import { teamHome } from "./fixtures/team-home.js";

// Batch 114-4 (decision 150): what trying a version on a copy tells of what it does to the data that is there.
const BOAT = `db.get("SELECT 1 FROM entries WHERE title = 'Boat'")`, NO_BOATS = `if (${BOAT}) throw new Error("No boats");`;

/** Put there by the version at every start, whatever the person took out. */
const again = `await db.transaction((tx: any) => { for (const id of ${JSON.stringify(SPENT.map(([id]) => id))}) tx.run("INSERT OR IGNORE INTO entries_2 (id, title, amount) VALUES (?, 'Again', 1)", [id]); });`;

test("what a version does wrong to what is there is told by its kind and its place", { timeout: 300_000 }, async t => {
  const h = await using(t), wrong = async (change: Money) => found(await h.next(change)), read = "money.list";
  assert.deepEqual(await wrong({ shown: "id, title, amount * 2 AS amount, note" }), [{ code: "entries-changed", capability_id: read, count: 5, at: [1, 2, 3, 4, 5], fields: ["amount"] }]);
  assert.deepEqual(await wrong({ after: `.filter((row: any) => row.id !== "r3")` }), [{ code: "entries-gone", capability_id: read, count: 1, at: [3] }]);
  // One gone and one more is as many as there were.
  assert.deepEqual(await wrong({ after: `.map((row: any) => row.id === "r3" ? { ...row, id: "r9", title: "Else" } : row)` }), [{ code: "entries-gone", capability_id: read, count: 1, at: [3] }, { code: "entries-added", capability_id: read, count: 1 }]);
  assert.deepEqual(await wrong({ after: ".map((row: any) => { throw new Error(row.title); })" }), [{ code: "read-failed", capability_id: read, kind: "internal" }]);
  // Copied again at every start, with nothing that says where from: what the person deletes is back at the next one.
  const again = await h.next({ schema: V2, table: "entries_2", start: every });
  assert.deepEqual([again.ok, again.alike, found(again)], [true, false, [{ code: "entry-came-back", table: "entries_2" }]]);
  assert.deepEqual(await wrong({ schema: `${V1}; CREATE TABLE IF NOT EXISTS opened (id TEXT PRIMARY KEY)`, start: `await db.transaction((tx: any) => tx.run("INSERT INTO entries (id, title, amount) VALUES ('s' || (SELECT count(*) FROM entries), 'Opened', 0)"));` }),
    [{ code: "entries-added", capability_id: read, count: 1 }, { code: "restart-changed", capability_id: read }, { code: "no-way-back", capability_id: read }]);
  assert.deepEqual(await wrong({ schema: V1.replace("note TEXT", "note TEXT, currency TEXT"), shown: "id, title, amount, note, currency" }), [{ code: "read-failed", capability_id: read, kind: "internal" }, { code: "columns-undone", table: "entries", fields: ["currency"] }]);
  const stopped = await h.next({ start: `const [bare] = db.all("SELECT title FROM entries WHERE note IS NULL ORDER BY id"); if (bare) throw new Error(bare.title + " has no note");` });
  assert.deepEqual([stopped.ok, found(stopped)], [false, [{ code: "start-failed", kind: "internal" }]]);
  assert.doesNotMatch(JSON.stringify(stopped), /Dinner/, "why is the plugin's own to word, and it words it with what is in there");
});

test("the platform counts for itself which rows came along, step by step, whatever the version says of it", { timeout: 300_000 }, async t => {
  const h = await using(t), v2 = { schema: V2, table: "entries_2", partition: { moved: [ONCE] } }, left = { code: "rows-left", table: "entries", to: "entries_2" };
  const wrong = async (change: Money) => { const tried = await h.next({ ...v2, ...change }); assert.equal(tried.ok, false); return found(tried).filter(({ code }) => code === "rows-left"); };
  assert.partialDeepStrictEqual(await h.next({ ...v2, start: moves() }), { ok: true, alike: true });
  // It goes on without them and says so to nobody: which rows, and what is empty in all of them, tell its makers where to look.
  assert.deepEqual(await wrong({ schema: V2.replace("note TEXT, currency", "note TEXT NOT NULL, currency"), start: moves() }), [{ ...left, count: 3, at: [2, 4, 5], fields: ["note"] }]);
  assert.deepEqual(await wrong({ start: moves(undefined, `await db.transaction((tx: any) => tx.run("DELETE FROM entries_2 WHERE id = 'r1'"));`) }), [{ ...left, count: 1, at: [1] }], "it is said to be there and is not");
  assert.deepEqual(await wrong({ start: "" }), [{ ...left, count: 5, at: [1, 2, 3, 4, 5] }], "a step that is only declared");
  assert.deepEqual(await wrong({ start: "", partition: { moved: [{ ...ONCE, from: "ENTRIES" }] } }), [{ ...left, table: "ENTRIES", count: 5, at: [1, 2, 3, 4, 5] }], "for SQLite that is the same table");
  assert.partialDeepStrictEqual(await h.next({ ...v2, partition: { moved: [{ ...ONCE, from: "ENTRIES", to: "Entries_2" }] }, start: moves() }), { ok: true, alike: true });
  // By a declared step too, what comes twice is known: it copies what has a record already.
  assert.deepEqual(found(await h.next({ ...v2, start: moves(undefined, again) })), [{ code: "row-came-back", table: "entries_2" }]);
  // Beside the copying it gets to nothing of the old table, so it cannot do that from there.
  assert.deepEqual(found(await h.next({ ...v2, start: moves(undefined, every) })), [{ code: "start-failed", kind: "forbidden" }]);
  assert.partialDeepStrictEqual(found(await h.next({ ...v2, start: moves().replace("=> { tx.run(", `=> { tx.run("UPDATE entries SET amount = 0 WHERE id = 'r2'"); tx.run(`) })), [{ code: "old-table-written", table: "entries", count: 2 }, { code: "no-way-back", capability_id: "money.list" }]);
  assert.deepEqual(found(await h.next({ ...v2, schema: V2.replace("currency TEXT", "currency TEXT, CHECK (id LIKE 'r%')"), start: moves() })), [{ code: "row-refused", table: "entries_2" }]);

  // The second version in use, and a row of the first that has not come along yet, as in a space nobody opened since. The third has to know both steps.
  await h.install((await (await h.next({ ...v2, start: moves() }), h.drafts.package(h.draft.build_uuid))).bundle);
  await h.installed(h.draft.plugin_uuid, "money.list");
  const db = openSqliteConnection(library(h.f.home, h.draft.plugin_uuid));
  db.exec("INSERT INTO entries (id, title, amount) VALUES ('a0', 'Ferry', 12)");
  db.close();
  const thirdSchema = V2 + "; CREATE TABLE IF NOT EXISTS entries_3 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT)", twice = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
  const on = `await moveRows(db, ${JSON.stringify(twice)}, (row: any, tx: any) => { tx.run("INSERT INTO entries_3 (id, title, amount, note) VALUES (?, ?, ?, ?)", [row.id, row.title, row.amount, row.note]); });`;
  assert.deepEqual(await wrong({ schema: thirdSchema, table: "entries_3", partition: { moved: [twice] }, start: on }), [{ ...left, count: 1, at: [1], fields: ["note"] }]);
  assert.partialDeepStrictEqual(await h.next({ schema: thirdSchema, table: "entries_3", partition: { moved: [ONCE, twice] }, start: moves() + on }), { ok: true });
});

test("a reminder the installed version still speaks for and the new one does not is named", { timeout: 120_000 }, async t => {
  const reminds = { actions: [declaredAction("money.remind", { permissions: ["money:write"] })], more: `{ capability_id: "money.remind", handle(_caller: any, { id }: any) { services.due.register({ entry_key: id, due_at: "2031-01-06T09:00:00.000Z" }); return {}; } },` };
  const speaks = (of: string) => `, onDue: ({ entry_key }: any) => ({ reminder: db.get("SELECT title FROM entries WHERE ${of} = ?", [entry_key]) ?? null })`;
  const h = await using(t, { ...reminds, beside: speaks("id") });
  for (const id of ["r1", "r4", "gone"]) await h.installed(h.draft.plugin_uuid, "money.remind", { id });
  assert.deepEqual(found(await h.next({ ...reminds, beside: speaks("id") })), []);
  const tried = await h.next({ ...reminds, beside: speaks("title") });
  assert.deepEqual([tried.ok, found(tried).map(({ code, count }) => [code, count])], [true, [["reminder-refused", 2]]]);
});

const THREE = `${V2}; CREATE TABLE IF NOT EXISTS entries_3 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT)`, TWICE = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
const third = { schema: THREE, table: "entries_3", partition: { moved: [ONCE, TWICE] }, start: `${moves()} await moveRows(db, ${JSON.stringify(TWICE)}, (row: any, tx: any) => { tx.run("INSERT INTO entries_3 (id, title, amount, note) VALUES (?, ?, ?, ?)", [row.id, row.title, row.amount, row.note]); });` };

test("a space that never ran the second version takes the third all the same, and can go back to what it has", { timeout: 180_000 }, async t => {
  const h = await using(t), trip = await h.f.project("River night", [h.draft.plugin_uuid]);
  await h.installed(h.draft.plugin_uuid, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  assert.partialDeepStrictEqual(await h.next(third), { ok: true, alike: true }, "both steps from the first version");
  // The project is closed as the second goes in, and has the first one's table alone when the third is tried.
  await h.f.host.closeProject(trip.reference);
  await h.next({ schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves() });
  await h.install((await h.drafts.package(h.draft.build_uuid)).bundle);
  const tried = await h.next(third);
  assert.deepEqual([tried.ok, tried.alike, tried.spaces.length, found(tried)], [true, true, 2, []]);
});

test("what a version would meet in a project once the plugin is kept is told while the person only tries it, and holds up nothing", { timeout: 300_000 }, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, trip = await h.f.project("River night", [id]);
  await h.installed(id, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  // Taken off with its data kept and made again, it is on trial: the version the person tries would not start on what the project has either.
  const { install_id, installation_generation, manifest_digest } = new PluginPackageStore(h.f.home).record(id)!, sinks = { start: NO_BOATS };
  assert.equal((await h.f.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust/installed/uninstall`, { method: "POST", body: { plugin_id: id, keep_data: true, target: { install_id, installation_generation, manifest_digest } } })).status, 200);
  await h.built("Money", money(sinks).code, money(sinks).manifest, {}, h.draft);
  await h.install((await h.drafts.package(h.draft.build_uuid)).bundle, { ref: h.draft.build_uuid });
  const more = { ...sinks, beside: ", onDue: () => ({})" }, tried = await h.next(more), there = tried.spaces.find(({ held_back }) => held_back)!;
  assert.deepEqual([tried.ok, tried.alike, tried.spaces.length, tried.problems.map(({ code, held_back }) => [code, held_back])], [true, true, 2, [["start-failed", true]]]);
  assert.deepEqual([tried.spaces.find(({ held_back }) => !held_back)!.findings, there.findings.map(({ code }) => code)], [[], ["installed-does-not-start", "start-failed"]]);
  const { told: view } = await h.studio<{ told: StudioRehearsalView }>("update.told", { build_uuid: h.draft.build_uuid });
  assert.equal(view.spaces.find(({ held_back }) => held_back)!.name, "River night", "to the person, by its name");
  // What is wrong where it runs comes first, and that alone keeps it out.
  const worse = await h.next({ ...more, shown: "id, title, amount * 2 AS amount, note" });
  assert.deepEqual([worse.ok, worse.alike, worse.problems.map(({ held_back }) => held_back)], [true, false, [undefined, true]]);
  const wants = await h.next({ permissions: ["agent:run"], start: `if (${BOAT} && !services.agents) throw new Error("Nobody to ask");` });
  assert.deepEqual([wants.ok, wants.alike, wants.spaces.find(({ held_back }) => held_back)!.findings.map(({ code }) => code)], [true, true, ["installed-does-not-start", "start-untold"]], "nobody is sent to mend what may start there");
});

test("a version is not said to fail where the copy may be why it did not start, and the person decides", { timeout: 300_000 }, async t => {
  const h = await using(t), THERE = `db.get("SELECT 1 FROM entries")`, FAILS = `if (${THERE}) throw new Error("Not with these");`, said = async (change: Money) => { const tried = await h.next(change); return [tried.ok, tried.alike, ...found(tried).map(({ code }) => code)]; };
  const untold = [true, false, "start-untold"], agents = (where: string) => ({ permissions: ["agent:run"], start: `if (${where} && !services.agents) throw new Error("Nobody to ask");` });
  assert.deepEqual(await said(agents(THERE)), untold, "the assistant, wanted for what is in there alone");
  assert.deepEqual(await said(agents("true")), untold, "or at every start");
  assert.deepEqual(await said({ permissions: ["actions:invoke"], declared: { requires: [{ capability_id: "todo.items.list", optional: true, reason: "the rest" }] },
    start: `if (${THERE} && !services.actions.availability({ capability_id: "todo.items.list" }).available) throw new Error("No list");` }), untold, "another plugin");
  assert.deepEqual(await said({ declared: { local_access: { files: true, reason_text: { literal: "Reads receipts" } } }, start: FAILS }), untold, "nothing says whether its own code wanted a file");
  // It takes the model up at every start and starts without it where there is nothing: what is in there is why.
  assert.deepEqual(await said({ permissions: ["model:invoke"], start: `const { model } = services; void model; ${FAILS}` }), [false, false, "start-failed"]);
  const files = ownerFilesBase(join(h.f.home, "projects", PERSONAL_SPACE_PROJECT_ID), h.draft.plugin_uuid), real = fs.statfsSync;
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(join(files, "map.png"), Buffer.alloc(8_000_000));
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, "statfsSync", ((path: string) => ({ ...real(path), bavail: 5_000, bsize: 4_096 })) as never);
  syncBuiltinESMExports();
  assert.deepEqual(await said({ start: FAILS }), [true, false, "files-left-out", "start-untold"], "its files had no room on the copy");
});

/** What they only try, with projects that hold something from before they did: the title of the one entry in each, by its name. */
async function trying(t: TestContext, projects: Readonly<Record<string, string>>, home?: string) {
  // What is found is not to hang on how busy this computer is: nothing of the sheet's own time runs out here.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms * 20));
  const h = await using(t, {}, home), id = h.draft.plugin_uuid, spaces: Awaited<ReturnType<typeof h.f.project>>[] = [];
  for (const [name, title] of Object.entries(projects)) {
    const space = await h.f.project(name, [id]);
    await h.installed(id, "money.add", { id: "p1", title, amount: 9 }, space);
    spaces.push(space);
  }
  const target = () => { const { install_id, installation_generation, manifest_digest } = new PluginPackageStore(h.f.home).record(id)!; return { install_id, installation_generation, manifest_digest }; };
  return { h, id, spaces, asks: async () => (await h.opened())<{ target: object; shut_out?: string[] }>({ operation: "trial", plugin_id: id }),
    again: async (change: Money) => {
      assert.equal((await h.f.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust/installed/uninstall`, { method: "POST", body: { plugin_id: id, keep_data: true, target: target() } })).status, 200);
      const { code, manifest } = money(change);
      await h.built("Money", code, manifest, {}, h.draft);
      await h.install((await h.drafts.package(h.draft.build_uuid)).bundle, { ref: h.draft.build_uuid });
    } };
}

test("before the person keeps what they try, its sheet names the projects whose earlier content it does not start on, and no other", { timeout: 300_000 }, async t => {
  const { h, id, spaces: [trip, camp, left], asks, again } = await trying(t, { "River night": "Boat", Camp: "Tent", Left: "Boat" });
  await h.f.host.actionClient(left!.reference).invoke({ ...person(left!.project_id), permissions: partitionPluginActions.set.action.permissions }, { capability_id: partitionPluginActions.set.capability_id }, { changes: [{ plugin_id: id, enabled: false }] });
  const kept = () => [trip!, camp!].map(({ project_id }) => rowsIn(library(h.f.home, id, project_id)));
  await again({ start: NO_BOATS });
  const before = kept(), sheet = await asks();
  assert.deepEqual(sheet.shut_out, ["River night"], "not the one it starts on, nor the one that no longer has it");
  assert.deepEqual(kept(), before, "what is there is only looked at on a copy");
  // Told, and no more than that: it is theirs to keep all the same.
  await (await h.opened())({ operation: "keep", plugin_id: id, target: sheet.target });
  assert.equal(new PluginPackageStore(h.f.home).record(id)!.trial, undefined);
  // One that wants what no copy has starts on none of them, and that says nothing of what is there.
  await again({ permissions: ["agent:run"], start: `if (!services.agents) throw new Error("Nobody to ask");` });
  assert.equal((await asks()).shut_out, undefined);
});

test("a team project they were taken out of is neither copied nor named, though its files are still on this computer", { timeout: 300_000 }, async t => {
  const member = teamHome(t), { h, id, spaces: [trip], asks, again } = await trying(t, { "River night": "Boat", "Night train": "Boat" }, member.home);
  await again({ start: NO_BOATS });
  assert.deepEqual([...(await asks()).shut_out!].sort(), ["Night train", "River night"]);
  const started: unknown[] = [], start = SandboxSpace.prototype.start;
  t.mock.method(SandboxSpace.prototype, "start", function (this: SandboxSpace, ...given: Parameters<typeof start>) { started.push(given[0]); return start.apply(this, given); });
  member.takenOut(trip!.project_id);
  assert.deepEqual((await asks()).shut_out, ["Night train"]);
  assert.equal(started.length, 2, "on the one that is left, and on the space it runs in");
  assert.equal(fs.existsSync(library(h.f.home, id, trip!.project_id)), true);
});

test("a team project they are taken out of while the sheet is made is not copied after that, nor named where it was found out before", { timeout: 300_000 }, async t => {
  const names = ["River night", "Night train", "Boat show"], member = teamHome(t), { spaces, asks, again } = await trying(t, Object.fromEntries(names.map(name => [name, "Boat"])), member.home);
  await again({ start: NO_BOATS });
  const copied: string[] = [], start = SandboxSpace.prototype.start, ids = spaces.map(({ project_id }) => project_id);
  t.mock.method(SandboxSpace.prototype, "start", function (this: SandboxSpace, ...given: Parameters<typeof start>) {
    const there = sandboxRuns(member.home).flatMap(run => fs.readdirSync(run, { recursive: true }) as string[]), come = ids.find(id => !copied.includes(id) && there.some(path => path.includes(id)));
    if (come) {
      copied.push(come);
      // With the first, one that is still to come; with the next, the first.
      member.takenOut(copied.length === 1 ? ids.find(id => id !== come)! : copied[0]!);
    }
    return start.apply(this, given);
  });
  const { shut_out } = await asks();
  assert.equal(copied.length, 2);
  assert.deepEqual(shut_out, [names[ids.indexOf(copied[1]!)]]);
});

test("a project is not named where the copy may be why it did not start there", { timeout: 300_000 }, async t => {
  const { h, id, spaces: [trip], asks, again } = await trying(t, { "River night": "Boat" }), named = async (change: Money) => { await again(change); return (await asks()).shut_out; };
  const todo = { permissions: ["actions:invoke"], declared: { requires: [{ capability_id: "todo.items.list", optional: true, reason: "the rest" }] } };
  assert.equal(await named({ permissions: ["agent:run"], start: `if (${BOAT} && !services.agents) throw new Error("Nobody to ask");` }), undefined, "the assistant, wanted for what is in there alone");
  assert.equal(await named({ ...todo, start: `if (${BOAT} && !services.actions.availability({ capability_id: "todo.items.list" }).available) throw new Error("No list");` }), undefined, "another plugin");
  assert.equal(await named({ declared: { local_access: { files: true, reason_text: { literal: "Reads receipts" } } }, start: NO_BOATS }), undefined, "nothing says whether its own code wanted a file");
  // Taken up at every start and named where it is used, as the handbook has it: that the model is not there is no reason.
  assert.deepEqual(await named({ permissions: ["model:invoke"], start: `const { model } = services; void model; ${NO_BOATS}` }), ["River night"]);
  const files = ownerFilesBase(join(h.f.home, "projects", trip!.project_id), id), real = fs.statfsSync;
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(join(files, "map.png"), Buffer.alloc(8_000_000));
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, "statfsSync", ((path: string) => ({ ...real(path), bavail: 5_000, bsize: 4_096 })) as never);
  syncBuiltinESMExports();
  assert.equal((await asks()).shut_out, undefined, "its files had no room on the copy");
});

test("the sheet hears in time what was found, and what is still going behind it is ended and waited for before the sandbox goes", { timeout: 120_000 }, async t => {
  const { h, id, again } = await trying(t, { "River night": "Boat" });
  await again({});
  const sandbox = pluginStudioSandboxFor(h.f.home) as ReturnType<typeof pluginStudioSandboxFor> & StudioSandboxPreviewHandle, close = SandboxSpace.prototype.close, limits: number[] = [];
  let time = new AbortController(), begun!: () => void, letGo!: () => void, ended = 0;
  const stuck = new Promise<void>(resolve => { letGo = resolve; });
  t.mock.method(SandboxSpace.prototype, "start", () => { begun(); return new Promise(() => {}); });
  t.mock.method(SandboxSpace.prototype, "close", async function (this: SandboxSpace) { await stuck; await close.call(this); ended += 1; });
  t.mock.method(AbortSignal, "timeout", (ms: number) => { limits.push(ms); return time.signal; });
  const asks = async (signal: AbortSignal) => { time = new AbortController(); const started = new Promise<void>(resolve => { begun = resolve; }), said = sandbox.shutOut(id, signal); said.catch(() => undefined); await started; return { said }; };
  const waits = new AbortController().signal, late = await asks(waits);
  time.abort();
  assert.deepEqual(await late.said, [], "it does not stop, and nobody waits for that");
  assert.ok(limits.length && Math.max(...limits) <= 5_000);
  const person = new AbortController(), gone = await asks(person.signal);
  person.abort();
  await assert.rejects(gone.said, { name: "AbortError" });
  const last = await asks(waits);
  let down = false;
  const closing = closePluginStudioSandbox(h.f.home).then(() => { down = true; });
  assert.deepEqual(await last.said, [], "ended with the sandbox, with time left");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual([down, ended], [false, 0], "what it runs on is not taken away under it");
  letGo();
  await closing;
  assert.equal(ended, 3);
});

test("what a sound version does at a start of its own is not held against it", { timeout: 300_000 }, async t => {
  const h = await using(t), sound = async (name: string, change: Money) => { const tried = await h.next(change); assert.deepEqual([tried.ok, tried.alike, found(tried)], [true, true, []], name); };
  const at = (sql: string) => `await db.transaction((tx: any) => { ${sql} });`, more = (table: string) => `${V1}; CREATE TABLE IF NOT EXISTS ${table}`;
  await sound("a table beside the old one, filled for whoever has nothing in it", { schema: more("payers (entry TEXT PRIMARY KEY, paid_by TEXT NOT NULL)"), start: at(`tx.run("INSERT OR IGNORE INTO payers (entry, paid_by) SELECT id, 'me' FROM entries");`) });
  await sound("an index of words made anew", { schema: more("words (entry TEXT PRIMARY KEY, words TEXT NOT NULL)"), start: at(`tx.run("DELETE FROM words"); tx.run("INSERT INTO words (entry, words) SELECT id, lower(title) FROM entries");`) });
  await sound("ids in another case", { schema: V2, table: "entries_2", partition: { moved: [{ ...ONCE, key: "ID" }] }, start: moves().replace('"key":"id"', '"key":"ID"') });
  await sound("tables of other makes", { schema: `${V2}; CREATE TABLE IF NOT EXISTS log (at TEXT, what TEXT); CREATE TABLE IF NOT EXISTS tags (entry TEXT, tag TEXT, PRIMARY KEY (entry, tag)) WITHOUT ROWID`, table: "entries_2", partition: { moved: [ONCE] }, start: moves() });
  await sound("one row of its own under an id that an entry has too", { schema: `${V2}; CREATE TABLE IF NOT EXISTS prefs (ID TEXT PRIMARY KEY CHECK (id = 'r1'), currency TEXT NOT NULL)`, table: "entries_2", partition: { moved: [ONCE] }, start: `${moves()} ${at(`tx.run("INSERT OR IGNORE INTO prefs (id, currency) VALUES ('r1', 'JPY')");`)}` });
  // It reads the lines of each entry as it starts, which its foreign key lets it rely on.
  const lines = `CREATE TABLE IF NOT EXISTS lines_2 (id TEXT PRIMARY KEY, entry TEXT NOT NULL REFERENCES entries_2(id))`;
  await sound("lines under their entry", { schema: `${V2}; ${lines}`, table: "entries_2", partition: { moved: [ONCE] }, start: `${moves()} ${at(`tx.run("INSERT OR IGNORE INTO lines_2 (id, entry) SELECT id, id FROM entries_2");`)}
    const by = new Map(db.all("SELECT id FROM entries_2").map((row: any) => [row.id, [] as any[]])); for (const line of db.all("SELECT * FROM lines_2")) by.get(line.entry)!.push(line);` });
});

test("what taking an entry out cannot tell for sure is named and stops nothing", { timeout: 240_000 }, async t => {
  const h = await using(t), at = (sql: string) => `await db.transaction((tx: any) => { ${sql} });`, lines = (made: string) => `CREATE TABLE IF NOT EXISTS lines_2 (id TEXT PRIMARY KEY, entry TEXT NOT NULL${made})`;
  const seen = async (change: Money) => { const { ok, alike, spaces } = await h.next(change); return [ok, alike, spaces[0]!.findings]; }, fill = at(`tx.run("INSERT OR IGNORE INTO lines_2 (id, entry) SELECT 'l' || id, id FROM entries");`);
  // Every entry has a line that refers to it, and goes with it.
  assert.deepEqual(await seen({ schema: `${V2}; ${lines(" REFERENCES entries_2(id)")}`, table: "entries_2", start: `${every} ${fill}` }), [true, false, [{ code: "entry-came-back", table: "entries_2" }]]);
  // It comes over two steps, the first once and the second again at every start: what is taken out of the last table is in the one before it.
  const twice = `${moves()} ${at(`tx.run("INSERT OR IGNORE INTO entries_3 (id, title, amount, note) SELECT id, title, amount, note FROM entries_2");`)}`;
  assert.deepEqual(await seen({ schema: THREE, table: "entries_3", partition: { moved: [ONCE] }, start: twice }), [true, false, [{ code: "entry-came-back", table: "entries_3" }]]);
  assert.deepEqual(await seen({ schema: THREE, table: "entries_3", partition: { moved: [ONCE, TWICE] }, start: `${third.start} ${twice}` }), [false, false, [{ code: "start-failed", kind: "forbidden" }]]);
  // One under the other in the same table, three deep, goes with all that is under it.
  assert.deepEqual(await seen({ schema: `${V1}; CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT, up TEXT REFERENCES entries_2(id))`, table: "entries_2", partition: { moved: [ONCE] },
    start: `${moves()} ${at(`tx.run("UPDATE entries_2 SET up = 'r1' WHERE id = 'r2' AND up IS NULL"); tx.run("UPDATE entries_2 SET up = 'r2' WHERE id = 'r3' AND up IS NULL");`)}` }), [true, true, []]);
  // Only its own list needs the row beside it, which it makes anew: no worse for the person, and still not what the installed one does.
  const beside = "payers (id TEXT PRIMARY KEY, paid_by TEXT NOT NULL)";
  assert.deepEqual(await seen({ schema: `${V1}; CREATE TABLE IF NOT EXISTS ${beside}`, table: "entries JOIN payers USING (id)", start: at(`tx.run("INSERT OR IGNORE INTO payers (id, paid_by) SELECT id, 'me' FROM entries");`) }), [true, false, [{ code: "entry-came-back", table: "payers" }]]);
  // Nothing tells the platform that a line needs its entry, and the version cannot start without it.
  assert.deepEqual(await seen({ schema: `${V2}; ${lines("")}`, table: "entries_2", partition: { moved: [ONCE] }, start: `${moves()} ${fill.replace("FROM entries", "FROM entries_2")}
    const by = new Map(db.all("SELECT id FROM entries_2").map((row: any) => [row.id, [] as any[]])); for (const line of db.all("SELECT * FROM lines_2")) by.get(line.entry)!.push(line);` }), [true, false, [{ code: "deletion-untold" }]]);
});

test("a column that an old table never gets is named, and what else is found is told beside it, also where it refers to a new table", { timeout: 120_000 }, async t => {
  const notes = (more = "") => `CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT${more})`, h = await using(t, { schema: `${V1}; ${notes()}` }), db = openSqliteConnection(library(h.f.home, h.draft.plugin_uuid));
  db.exec("INSERT INTO notes (id, body) VALUES ('n1', 'one'), ('n2', 'two')");
  db.close();
  const tried = await h.next({ schema: `${V2}; ${notes(", entry TEXT REFERENCES entries_2(id)")}`, table: "entries_2", partition: { moved: [ONCE] }, start: moves(undefined, again) });
  assert.deepEqual([tried.ok, found(tried)], [false, [{ code: "columns-undone", table: "notes", fields: ["entry"] }, { code: "row-came-back", table: "entries_2" }]]);
});

test("a version that writes at each start what the one in use writes too is no worse than that one", { timeout: 120_000 }, async t => {
  const opens = { start: `await db.transaction((tx: any) => tx.run("INSERT INTO entries (id, title, amount) VALUES ('s' || (SELECT count(*) FROM entries), 'Opened', 0)"));` }, h = await using(t, opens);
  assert.partialDeepStrictEqual(await h.next({ ...opens, shown: "id, title, amount, note, 1 AS more" }), { ok: true, alike: true });
  assert.deepEqual(found(await h.next({ ...opens, shown: "id, title, amount * 2 AS amount, note" })).map(({ code }) => code), ["entries-changed"]);
});

test("a list that grows at each start and names no entry cannot be compared, and a read that does not answer either way holds up nothing", { timeout: 120_000 }, async t => {
  const feed = (told: string) => ({ start: `await db.transaction((tx: any) => tx.run("INSERT INTO entries (id, title, amount) VALUES ('s' || (SELECT count(*) FROM entries), 'Opened', 0)"));`,
    actions: ["money.feed", "money.one"].map(id => declaredAction(id, { query: true, permissions: ["money:read"] })), more: `{ capability_id: "money.feed", handle() { return { feed: db.all("SELECT title FROM entries")${told} }; } }, { capability_id: "money.one", handle(_caller: any, { id }: any) { return { title: id.trim() }; } },` });
  const h = await using(t, feed("")), codes = async (told: string) => { const { ok, alike, problems, spaces } = await h.next(feed(told)); return [ok, alike, problems.length, spaces[0]!.findings.map(({ code, capability_id }) => [code, capability_id])]; };
  assert.deepEqual(await codes(".slice(0, 0)"), [true, false, 1, [["read-unanswered", "money.one"], ["read-not-compared", "money.feed"]]]);
});

test("what a read wants of another plugin, of a service or of this computer is not on a copy, so nothing is taken to be as it was by what it says there", { timeout: 300_000 }, async t => {
  const SIGN_IN = `{ capability_id: "signin.list" }`, declares = (id: string, permissions: readonly string[] = [], action: object = {}) => { const one = declaredAction(id, { query: true, permissions: ["money:read", ...permissions], scheduling: "concurrent" }); return { ...one, action: { ...one.action, ...action } }; };
  const peer = { required_actions: [{ capability_id: "signin.list" }] }, reads = (times: number, { total = "1", own = "1" } = {}): Money => ({
    permissions: ["actions:invoke", "materials:read", "materials:fetch", "model:invoke"], declared: { requires: [{ capability_id: "signin.list", optional: true, reason: "who came" }] },
    actions: [...["split", "shared", "ready", "everyone", "plugins", "quiet", "which", "one", "total", "own"].map(id => declares(`money.${id}`)), declares("money.papers", ["materials:read"]), declares("money.needs", [], peer), declares("money.behind", [], { required_actions: [{ capability_id: "money.needs" }] }),
      declares("money.advice", ["model:invoke"]), declares("money.rate", ["materials:fetch"])],
    more: Object.entries({
      split: `const { people } = await services.actions.dependencies.invoke(${SIGN_IN}, {}); return { part: ${times} * people.length };`,
      shared: `const people = await services.actions.dependencies.invoke(${SIGN_IN}, {}).then((one: any) => one.people, () => []); return { parts: people.map((name: string) => ({ name, part: ${times} })) };`,
      ready: `return { ready: ${times} * Number(services.actions.availability(${SIGN_IN}).available) };`, everyone: `return { all: (await services.actions.dependencies.discover()).filter((one: any) => one.capability_id.startsWith("signin.")).length * ${times} };`,
      plugins: `return { all: ${times} * (await services.installations.list()).length };`, quiet: `return { all: services.installations ? (await services.installations.list()).length : 0, total: ${times} };`, which: `return { all: ${times} * Number("installations" in services) };`,
      papers: `return { readable: services.materials ? ${times} : 0 };`, needs: `return { times: ${times} };`, behind: `return { times: ${times} };`, advice: `return { times: ${times} };`, rate: `return { times: ${times} };`,
      one: `return { title: (input as any).id.trim() };`, total: `return { total: ${total} };`,
      own: `const mine = ${JSON.stringify({ capability_id: "money.list" })}; return { all: (await services.actions.discover()).length, there: !!await services.actions.discoverOne(mine), ready: services.actions.availability(mine).available, more: ${own} };`,
    }).map(([id, body]) => `{ capability_id: "money.${id}", async handle(_caller: any, input: unknown) { ${body} } },`).join("\n") });
  const h = await using(t, reads(1)), { ok, alike, problems, spaces: [space] } = await h.next(reads(100, { own: "1 + 0" })), told = (of: readonly { readonly code: string; readonly capability_id?: string }[]) => of.map(({ code, capability_id }) => [code, capability_id!.slice("money.".length)]);
  assert.deepEqual([ok, alike, problems.map(({ code }) => code)], [true, false, ["read-not-compared"]]);
  // What they say without is the same in both, or is a figure nobody could set right. Only `one` is the plugin's own doing, as it is in the person's own space; and what it asks of itself is all there.
  assert.deepEqual(told(space!.findings).toSorted(), [...["advice", "behind", "everyone", "needs", "papers", "plugins", "quiet", "rate", "ready", "shared", "split", "which"].map(id => ["read-not-compared", id]), ["read-unanswered", "one"]]);
  // A version that comes to want such a thing is not told that it broke the read.
  const wants = found(await h.next(reads(1, { total: `(await services.actions.dependencies.invoke(${SIGN_IN}, {})).people.length` })));
  assert.deepEqual(told(wants.filter(({ capability_id }) => capability_id === "money.total")), [["read-not-compared", "total"]]);
});

test("what a plugin looked for as it started, or reads of this computer with its own code, may be in all it says", { timeout: 300_000 }, async t => {
  const starts = (start: string, more = ""): Money => ({ permissions: ["actions:invoke", "model:invoke"], start, shown: `id, title, amount, note${more}` }), codes = async (change: Money) => { const { alike, spaces } = await h.next(change); return [alike, spaces.flatMap(({ findings }) => findings.map(({ code, capability_id }) => [code, capability_id]))]; };
  const h = await using(t, starts("")), untold = [false, [["read-not-compared", "money.list"]]];
  assert.deepEqual(await codes(starts(`const { database, model } = services; void [database, model];`, ", 1 AS more")), [true, []], "an action that asks the model says so itself");
  assert.deepEqual(await codes(starts(`const { database, installations } = services; void [database, installations];`, ", 2 AS more")), untold);
  assert.deepEqual(await codes(starts(`const all = { ...services }; void all;`, ", 3 AS more")), untold);
  assert.deepEqual(await codes(starts(`void services.actions.availability({ capability_id: "signin.list" });`, ", 4 AS more")), untold);

  // It answers on a copy as it does where the disk is empty, and nobody sees that it wanted one. What is found to be other than it was is told all the same.
  const disk = (times: number): Money => ({ declared: { local_access: { files: true, reason_text: { literal: "Counts the papers on the disk" } } }, actions: [declaredAction("money.disk", { query: true, permissions: ["money:read"] })], shown: `id, title, amount * ${times} AS amount, note`,
    more: `{ capability_id: "money.disk", async handle() { const { readdirSync } = await import("node:fs"); try { return { papers: ${times} * readdirSync("/").length }; } catch { return { papers: 0 }; } } },` });
  const other = await using(t, disk(1));
  assert.ok((await other.installed(other.draft.plugin_uuid, "money.disk") as { papers: number }).papers > 0, "in the person's own space it answers");
  assert.deepEqual(found(await other.next(disk(100))).map(({ code, capability_id }) => [code, capability_id]), [["entries-changed", "money.list"], ["read-not-compared", "money.list"], ["read-not-compared", "money.disk"]]);
});

test("a list whose entries nothing tells apart is compared as well, and a read that is gone is named", { timeout: 180_000 }, async t => {
  const recent = (told: string) => ({ actions: [declaredAction("money.recent", { query: true, permissions: ["money:read"] })],
    more: `{ capability_id: "money.recent", handle() { const all = db.all("SELECT title, amount FROM entries ORDER BY id"); return { recent: [...all, ...all]${told} }; } },` });
  const h = await using(t, recent("")), read = "money.recent";
  assert.partialDeepStrictEqual(await h.next(recent(".reverse()")), { ok: true, alike: true });
  assert.deepEqual(found(await h.next(recent(".map((row: any) => ({ ...row, amount: row.amount * 2 }))"))), [{ code: "entries-changed", capability_id: read, count: 10, at: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }]);
  assert.deepEqual(found(await h.next(recent(".slice(0, 0)"))), [{ code: "entries-gone", capability_id: read, count: 10, at: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }]);
  assert.deepEqual(found(await h.next(recent(".slice(1)"))), [{ code: "entries-gone", capability_id: read, count: 1, at: [6] }]);
  assert.partialDeepStrictEqual(await h.next({}), { ok: true, alike: false, spaces: [{ findings: [{ code: "read-gone", capability_id: read }] }] });
});

test("where the installed version does not run on a copy, that is what is said, and not that the data is broken or the new one to blame", { timeout: 120_000 }, async t => {
  // Every plugin that is installed has this service, and no sandbox does.
  const needs = { start: "services.projects.exist([]);" }, h = await using(t, needs), tried = await h.next({ ...needs, shown: "id, title, amount, note, 1 AS more" });
  assert.deepEqual([tried.ok, tried.alike, found(tried)], [true, false, [{ code: "installed-does-not-start" }, { code: "start-untold", kind: "internal" }]]);
  assert.equal(tried.problems[0]!.text, readWorkbenchText("workbench.plugin-studio.error.rehearsal-untold", "en"));
  // It would be told before every update of such a plugin, and say nothing of the version.
  await h.studio("sandbox.test", { build_uuid: h.draft.build_uuid });
  assert.equal((await h.studio<{ installed: { found: string | null } }>("drafts.get", { build_uuid: h.draft.build_uuid })).installed.found, null);
});

test("the work is not done while the version could not take the installed one's place, whatever QA passed, and the team is told that and what the installed one keeps", { timeout: 180_000 }, async t => {
  const h = await using(t), { build_uuid } = h.draft, qa = new StudioQa(h.f.home), [asked] = qa.save(build_uuid, [{ via: "action", statement: "Lists what was spent", expected: "All of it" }]);
  h.speaksFor(build_uuid);
  const second: Money = { schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves() };
  const made = async (change: Money) => {
    const { code, manifest } = money(change);
    await h.built("Money", code, manifest, {}, h.draft);
    qa.record(build_uuid, (await h.drafts.package(build_uuid)).version!, "qa", [{ requirement_id: asked!.requirement_id, result: "passed", evidence: "Looked" }]);
    await h.studio("sandbox.test", { build_uuid }, true);
    const state = await h.studio<StudioQaState>("requirements.get", { build_uuid }, true), { materials } = await h.studio<{ materials: { id: string; text: string }[] }>("session.materials", { session: { session_id: "s", runtime_id: "r" }, role_id: "lead", task: "Go on" }, true);
    return { state, told: Object.fromEntries(materials.map(({ id, text }) => [id, text])) };
  };
  const short = await made({ ...second, start: moves().replace("(row: any, tx: any) => {", "(row: any, tx: any) => { if (row.id === 'r2') throw new Error('no');") });
  assert.ok(short.state.stops);
  assert.deepEqual([studioQaVerdict(short.state), short.told.stops], ["continue", short.state.stops]);
  assert.match(short.told["installed-tables"]!, /CREATE TABLE IF NOT EXISTS entries /u);
  assert.doesNotMatch(short.told["installed-tables"]!, /entries_2/u);
  const whole = await made(second);
  assert.deepEqual([whole.state.stops, studioQaVerdict(whole.state), whole.told.stops], [undefined, "met", undefined]);
});

test("that a version did not start on a copy and nobody knows why is told before the person puts it in, and nothing else that could not be told is", { timeout: 300_000 }, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { build_uuid } = h.draft, reason_text = { literal: "x" }, word = (key: string) => readWorkbenchText(`workbench.plugin-studio.error.${key}`, null);
  const THERE = `db.get("SELECT 1 FROM entries WHERE title = 'Train'")`, FAILS = `if (${THERE}) throw new Error("Not with these");`, unsure = word("rehearsal-start-untold"), wrong = word("data-left-behind");
  const told = async (change: Money) => {
    const { code, manifest } = money(change);
    await h.built("Money", code, manifest, {}, h.draft);
    const { replaces } = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid });
    return [replaces!.ok, replaces!.alike, (await h.studio<{ installed: { found: string | null } }>("drafts.get", { build_uuid })).installed.found];
  };
  assert.equal(new Set([unsure, wrong, word("rehearsal-untold")]).size, 3);
  const agents = `if (${THERE}) { const { agents } = services; void agents; } ${FAILS}`;
  const kinds: Record<string, Money> = {
    "may read this computer's files": { declared: { local_access: { files: true, reason_text } }, start: FAILS },
    "may use the network itself": { declared: { local_access: { network: true, reason_text } }, start: FAILS },
    "asks at each start whether another plugin is there": { permissions: ["actions:invoke"], declared: { requires: [{ capability_id: "todo.items.list", optional: true, reason: "the rest" }] }, start: `void services.actions.availability({ capability_id: "todo.items.list" }); ${FAILS}` },
    "takes up the assistant only where there is something": { permissions: ["agent:run"], start: agents },
  };
  for (const [name, kind] of Object.entries(kinds)) assert.deepEqual(await told(kind), [true, false, unsure], name);
  assert.deepEqual(await told({ start: FAILS }), [false, false, wrong], "nothing but what is in there");
  assert.deepEqual(await told({ permissions: ["agent:run"], actions: [declaredAction("money.list2", { query: true, permissions: ["money:read"] })],
    shown: "id, title, amount, note", beside: "", more: `{ capability_id: "money.list2", handle() { return {}; } },`, after: ".map((row: any) => (void services.agents, row))" }), [true, false, null], "a read that looks for the assistant");
  // In one space it cannot tell, and in the other it can: what is known comes first.
  const trip = await h.f.project("River night", [id]);
  await h.installed(id, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  assert.deepEqual(await told({ permissions: ["agent:run"], start: `if (${BOAT} && !services.agents) throw new Error("Nobody to ask"); ${FAILS}` }), [false, false, wrong]);
  // What is known to be other than it was does not hide that it may not start at all.
  assert.deepEqual(await told({ permissions: ["agent:run"], start: `if (${BOAT} && !services.agents) throw new Error("Nobody to ask");`, shown: "id, title, amount * 2 AS amount, note" }), [true, false, unsure]);
});

test("a try that this computer had no room for is made again, and one that found something is not", { timeout: 120_000 }, async t => {
  const h = await using(t), real = fs.statfsSync, tested = async () => (await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid: h.draft.build_uuid }, true)).replaces!;
  await h.next({ shown: "id, title, amount * 2 AS amount, note" });
  h.speaksFor(h.draft.build_uuid);
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, "statfsSync", ((path: string) => ({ ...real(path), bavail: 1, bsize: 4_096 })) as never);
  syncBuiltinESMExports();
  assert.equal((await tested()).ok, false);
  t.mock.restoreAll();
  syncBuiltinESMExports();
  h.speaksFor(h.draft.build_uuid);
  const tried = await tested();
  assert.deepEqual([tried.ok, tried.alike], [true, false]);
  assert.equal(await tested(), tried, "told again, not tried again");
});
