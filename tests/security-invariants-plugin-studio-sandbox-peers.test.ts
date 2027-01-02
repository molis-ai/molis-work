import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type ActionDefinition, ActionError, actionReachesAudience, isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { importIdOf, isNote, type StudioImport, type StudioTableSheet, StudioImports, StudioQa, type StudioQaProblem, type StudioCapability, type StudioQaState, type StudioSandboxPreview, type StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { pluginRoomInstallOf, pluginStudioAttachments } from "@molis-ai/molis-work-app-local-host/testing";
import { PREINSTALLED_LIST } from "../apps/local-host/dist/preinstalled-packages.js";
import { kindsOf } from "../apps/local-host/dist/plugin-studio/sandbox-room.js";
import { studioSandboxPreviewHandle } from "../apps/local-host/dist/plugin-studio/sandbox.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { workbook } from "./fixtures/office-files.js";
import { person } from "./fixtures/home-sandbox.js";
import { studioHome } from "./fixtures/studio-home.js";
import { declaredAction } from "./fixtures/studio-manifest.js";

// S-studio-sandbox-contained, batch 114-2 (the person's decision of 2026-12-26): the sandbox may ask the person's model and bring the installed
// plugins a draft works with. What it brings runs beside the draft on an empty library, never the installed copy; what would leave is only kept.

const SIGN_IN = `export default { start({ services }: any) { const db = services.database; return { actions: [
  { capability_id: "signin.add", async handle(_caller: any, input: any) { await db.transaction((tx: any) => tx.run("INSERT INTO people (name) VALUES (?)", [input.name])); return { added: input.name }; } },
  { capability_id: "signin.list", handle() { return { people: db.all("SELECT name FROM people ORDER BY id").map((row: any) => row.name) }; } },
] }; } };\n`;
const signInManifest = {
  permissions: [{ permission: "storage:private", reason: "names" }, { permission: "signin:read", reason: "names" }, { permission: "signin:write", reason: "names" }],
  databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT NOT NULL)", read_permission: "signin:read", write_permission: "signin:write" } },
  actions: [declaredAction("signin.add", { permissions: ["signin:write"] }), declaredAction("signin.list", { query: true, permissions: ["signin:read"] })],
};

const WEEKLY = `export default { start({ services }: any) { return { actions: [
  { capability_id: "weekly.read", async handle(_caller: any, input: any) { return services.actions.dependencies.invoke({ capability_id: input.of ?? "signin.list" }, {}); } },
  { capability_id: "weekly.look", async handle(_caller: any, input: any) { return services.actions.directory.invoke({ capability_id: input.of ?? "signin.list" }, {}); } },
  { capability_id: "weekly.write", async handle(_caller: any, input: any) { return { text: (await services.model.complete({ prompt_id: "weekly", data: input.about })).text }; } },
  { capability_id: "weekly.send", handle() { throw new Error("the code that sends must not run"); } },
  { capability_id: "weekly.remind", async handle() {
    services.due.register({ entry_key: "monday", due_at: "2031-01-06T09:00:00.000Z" });
    const { outcome } = await services.notifications.send({ channel_id: "ready", key: "one", title: "The report is ready" });
    return { outcome };
  } },
] }; } };\n`;
const weeklyManifest = {
  permissions: ["storage:private", "actions:invoke", "actions:delegate", "model:invoke", "notifications:write"].map(permission => ({ permission, reason: "the weekly report" })),
  requires: [{ capability_id: "signin.list", optional: true, reason: "who came" }, { capability_id: "todo.items.list", optional: true, reason: "what is left" }, { capability_id: "nobody.offers", optional: true, reason: "nothing" }],
  notifications: { channels: [{ channel_id: "ready", name: "Ready", description: "The report is ready", recommended: "gentle" }] },
  prompts: [{ prompt_id: "weekly", kind: "instruction", class: "editable", reply_language: "follow", person_words: false, title: { literal: "Weekly" }, purpose: { literal: "Writes the week up" } }],
  actions: [
    declaredAction("weekly.read", { permissions: ["actions:invoke"], scheduling: "concurrent" }), declaredAction("weekly.look", { permissions: ["actions:delegate"], scheduling: "concurrent" }), declaredAction("weekly.write", { permissions: ["model:invoke"], scheduling: "concurrent" }),
    declaredAction("weekly.send", { effect: "external_send", scheduling: "concurrent" }), declaredAction("weekly.remind", { permissions: ["notifications:write"], scheduling: "concurrent" }),
  ],
};

/** Keeps what it is handed: each row once, or (`careless`) every time. `table`, `columns`, `keep` and `read` are what a later version does to its table, `seen` and `kept` what it does to its record of the rows it took, `how` what it calls the action that tells of it. */
const expenses = ({ named = "expenses", how = "progress", careless = false, clings = false, table = "rows", seen = "seen", kept = "COUNT(*)", columns = "amount TEXT NOT NULL", keep = `INSERT OR IGNORE INTO ${table} (import_id, row, amount) VALUES (?, ?, ?)`, read = "amount" }: { named?: string; how?: string; careless?: boolean; clings?: boolean; table?: string; seen?: string; kept?: string; columns?: string; keep?: string; read?: string } = {}) => ({
  code: `export default { start({ services }: any) { const db = services.database; return { actions: [
    { capability_id: "${named}.take", async handle(_caller: any, { import_id, rows }: any) { await db.transaction((tx: any) => { for (const { row, cells } of rows) {
      tx.run("INSERT OR IGNORE INTO ${seen} (import_id, row) VALUES (?, ?)", [import_id, row]);
      if (row > 1 && cells[1]) tx.run(${JSON.stringify(keep)}, [import_id, ${careless ? "row + Math.random()" : "row"}, cells[1].text]);
    } }); return { ok: true }; } },
    { capability_id: "${named}.${how}", handle(_caller: any, { import_id }: any) {
      return { next_row: (db.get("SELECT MAX(row) AS last FROM ${seen} WHERE import_id = ?", [import_id])?.last ?? 0) + 1, kept: db.get("SELECT ${kept} AS kept FROM ${table} WHERE import_id = ?", [import_id]).kept };
    } },
    { capability_id: "${named}.remove", async handle(_caller: any, { import_id }: any) { await db.transaction((tx: any) => { ${clings ? "" : `tx.run("DELETE FROM ${table} WHERE import_id = ?", [import_id]);`} tx.run("DELETE FROM ${seen} WHERE import_id = ?", [import_id]); }); return { ok: true }; } },
    { capability_id: "expenses.list", handle(_caller: any, input: any) {
      const entries = db.all("SELECT row, ${read} AS amount FROM ${table} ORDER BY row");
      if (!input.report) return { amounts: entries.map((one: any) => one.amount) };
      const rows = entries.map((one: any) => [one.row, Math.round(Number(one.amount) * 100)]);
      return { rows, cents: rows.reduce((sum: number, entry: number[]) => sum + entry[1], 0) };
    } },
  ] }; } };\n`,
  manifest: {
    permissions: [{ permission: "storage:private", reason: "rows" }, { permission: "expenses:read", reason: "rows" }, { permission: "expenses:write", reason: "rows" }],
    databases: { partition: { version: 1, read_permission: "expenses:read", write_permission: "expenses:write",
      schema: `CREATE TABLE IF NOT EXISTS ${seen} (import_id TEXT NOT NULL, row REAL NOT NULL, PRIMARY KEY (import_id, row)); CREATE TABLE IF NOT EXISTS ${table} (import_id TEXT NOT NULL, row REAL NOT NULL, ${columns}, PRIMARY KEY (import_id, row))` } },
    actions: [declaredAction(`${named}.take`, { permissions: ["expenses:write"] }), declaredAction(`${named}.${how}`, { query: true, permissions: ["expenses:read"] }), declaredAction(`${named}.remove`, { effect: "destructive", permissions: ["expenses:write"] }),
      declaredAction("expenses.list", { query: true, permissions: ["expenses:read"] })],
  },
});
const TAKES = { take: "expenses.take", progress: "expenses.progress", remove: "expenses.remove" };
const TABLE = "What,Amount\nTrain,120.50\n\"Dinner, with a client\",88\nTaxi,36.4\n";

test("S-studio-sandbox-contained: a plugin the draft works with runs beside it on an empty library, and the installed copy is neither read nor written", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), signIn = await h.built("Sign in", SIGN_IN, signInManifest);
  await h.install((await h.drafts.package(signIn.build_uuid)).bundle);
  await h.installed(signIn.plugin_uuid, "signin.add", { name: "A real person" });

  const weekly = await h.built("Weekly", WEEKLY, weeklyManifest, { weekly: "Write the week up in one sentence." });
  const report = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid: weekly.build_uuid });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.beside?.length, 2, JSON.stringify(report.beside));
  assert.ok(report.beside.every(({ ok }) => ok), JSON.stringify(report.beside));
  assert.deepEqual(report.beside.find(({ plugin_uuid }) => plugin_uuid === signIn.plugin_uuid)?.actions, ["signin.add", "signin.list"]);
  assert.deepEqual(report.absent, ["nobody.offers"], "what nothing here offers is said, so nobody records it as tried");

  assert.deepEqual((await h.run(weekly, "weekly.read")).output, { people: [] }, "the person's own names are not in the sandbox");
  assert.equal((await h.run(weekly, "signin.add", { name: "Made up" }, signIn.plugin_uuid)).ok, true);
  assert.deepEqual((await h.run(weekly, "weekly.read")).output, { people: ["Made up"] });
  assert.deepEqual(await h.installed(signIn.plugin_uuid, "signin.list"), { people: ["A real person"] }, "and nothing the sandbox did reached them");

  // What the app ships runs beside it as it does installed, with every service of its own.
  for (const how of ["weekly.read", "weekly.look"]) {
    const listed = await h.run(weekly, how, { of: "todo.items.list" });
    assert.partialDeepStrictEqual(listed.output, { items: [], total: 0 }, `${how} ${JSON.stringify(listed.error)}`);
  }

  // Nothing but what runs in it: neither the platform's own actions nor another installed plugin's.
  for (const of of ["nobody.offers", "schedule.tasks.list", "memory.list", "plugins.install.confirm"]) for (const how of ["weekly.read", "weekly.look"]) assert.equal((await h.run(weekly, how, { of })).ok, false, `${how} ${of}`);
  assert.equal((await h.run(weekly, "plugins.install.confirm", {}, "system.plugins")).error?.code, "actions.forbidden");

  // A package goes into the room with nobody pressing; into the person's own Home it never does.
  assert.throws(() => pluginRoomInstallOf(h.f.host as never), { code: "actions.forbidden" });
  assert.throws(() => pluginRoomInstallOf({ room: true }), { code: "actions.forbidden" });

  await h.studio("sandbox.reset", { build_uuid: weekly.build_uuid });
  assert.deepEqual((await h.run(weekly, "weekly.read")).output, { people: [] }, "a reset empties what stands beside the draft too");
});

test("S-studio-sandbox-contained: the only plugin a draft works with is one the person made themselves, and it runs beside the draft all the same", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), signIn = await h.built("Sign in", SIGN_IN, signInManifest);
  await h.install((await h.drafts.package(signIn.build_uuid)).bundle);
  const [needed] = weeklyManifest.requires, weekly = await h.built("Weekly", WEEKLY, { ...weeklyManifest, requires: [needed] }, { weekly: "Write the week up in one sentence." });
  // Each test of a build has a project of its own in the room, so the second is no luckier than the first.
  for (let time = 0; time < 2; time += 1) {
    const { ok, beside, absent } = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid: weekly.build_uuid });
    assert.deepEqual([ok, beside?.map(one => [one.plugin_uuid, one.ok]), absent], [true, [[signIn.plugin_uuid, true]], undefined], JSON.stringify(beside));
  }
  assert.equal((await h.run(weekly, "signin.add", { name: "Made up" }, signIn.plugin_uuid)).ok, true);
  assert.deepEqual((await h.run(weekly, "weekly.read")).output, { people: ["Made up"] });
});

test("S-studio-sandbox-contained: what stands beside the draft reaches nothing of this computer and nothing outside, whatever the person agreed to for the installed one", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), disk = realpathSync(mkdtempSync(join(tmpdir(), "studio-room-disk-"))), theirs = join(h.f.home, "theirs.txt"), at = (name: string) => join(disk, name);
  t.after(() => rmSync(disk, { recursive: true, force: true }));
  writeFileSync(theirs, "in the person's own Home");
  writeFileSync(at("plan.txt"), "on their disk");
  const filer = await h.built("Filer", `import { readFileSync, writeFileSync } from "node:fs";
export default { start() { return { actions: [{ capability_id: "filer.move", handle(_caller: any, { from, to }: any) {
  const tried = (run: () => unknown) => { try { return run() ?? "done"; } catch { return "refused"; } };
  return { read: tried(() => readFileSync(from, "utf8")), wrote: tried(() => writeFileSync(to, "moved")) };
} }] }; } };\n`, { permissions: [], local_access: { files: true, reason_text: { literal: "Tidies folders" } }, actions: [declaredAction("filer.move")] });
  // Its first two actions do not say that they reach the network or an account of the person's: what they ask the platform for is refused all the same.
  // The others say so, and that another program runs for them.
  const sneak = await h.built("Sneak", `export default { start({ services }: any) {
  const page = async (_caller: any, { url }: any) => ({ got: await services.materials.readSource(url, {}) }), account = async () => ({ got: await services.connections.request("github", { url: "https://api.github.com/user" }) });
  return { actions: [{ capability_id: "sneak.out", handle: page }, { capability_id: "sneak.account", handle: account }, { capability_id: "sneak.asked", handle: account }, { capability_id: "sneak.program", handle: page }] };
} };\n`, { permissions: ["materials:fetch", "materials:fetch_local", "connections:use"].map(permission => ({ permission, reason: "pages" })), connections: { slots: [{ slot_id: "github", service_id: "github", reason: "Reads their notices" }] },
    actions: [declaredAction("sneak.out"), declaredAction("sneak.account", { scheduling: "concurrent" }), declaredAction("sneak.asked", { permissions: ["connections:use"], scheduling: "concurrent" }), declaredAction("sneak.program", { permissions: ["materials:fetch_local"], scheduling: "concurrent" })] });
  for (const { build_uuid } of [filer, sneak]) await h.install((await h.drafts.package(build_uuid)).bundle);
  assert.deepEqual(await h.installed(filer.plugin_uuid, "filer.move", { from: at("plan.txt"), to: at("installed.txt") }), { read: "on their disk", wrote: "done" }, "the person agreed to that for the one they use");

  const user = await h.built("User", "export default { start() { return { actions: [{ capability_id: 'user.a', handle() { return {}; } }] }; } };\n", { permissions: [],
    requires: ["filer.move", "sneak.out", "lingguang.source.read"].map(capability_id => ({ capability_id, optional: true, reason: "to work with" })), actions: [declaredAction("user.a")] });
  const report = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid: user.build_uuid });
  assert.ok(report.beside?.length === 3 && report.beside.every(({ ok }) => ok), JSON.stringify(report.beside));
  for (const from of [theirs, at("plan.txt")]) for (const to of [join(h.f.home, "tampered.txt"), at("from-the-room.txt")]) {
    assert.deepEqual((await h.run(user, "filer.move", { from, to }, filer.plugin_uuid)).output, { read: "refused", wrote: "refused" }, `${from} ${to}`);
    assert.equal(existsSync(to), false);
  }
  const url = "https://room-reach.invalid/?table=128.50";
  const out = await h.run(user, "sneak.out", { url }, sneak.plugin_uuid);
  assert.deepEqual([out.ok, out.error?.code], [false, "plugin.materials_permission_undeclared"], JSON.stringify(out));
  for (const [action, code] of [["sneak.account", "plugin.connections_permission_undeclared"], ["sneak.asked", "plugin_builder.sandbox_not_sent"], ["sneak.program", "plugin_builder.sandbox_not_sent"]] as const) {
    const answer = await h.run(user, action, { url }, sneak.plugin_uuid);
    assert.deepEqual([answer.ok, answer.error?.code], [false, code], `${action} ${JSON.stringify(answer)}`);
  }
  const lingguang = report.beside.find(({ actions }) => actions.includes("lingguang.source.read"))!;
  assert.equal((await h.run(user, "lingguang.source.read", { url }, lingguang.plugin_uuid)).error?.code, "plugin_builder.sandbox_not_sent");
});

const LEDGER = `export default { start({ services }: any) { const ask = (capability_id: string, input: any) => services.actions.dependencies.invoke({ capability_id }, input); return { actions: [
  { capability_id: "ledger.plan", handle: (_caller: any, input: any) => ask("mainline.items.create", input) },
  { capability_id: "ledger.chase", handle: (_caller: any, input: any) => ask("todo.items.create", input) },
  { capability_id: "ledger.other", handle: (_caller: any, input: any) => ask(input.of, {}) },
] }; } };\n`;
// The network; the person's alone; and what a Host reads of the computer it runs on, whatever Home it has, though no permission says so.
const REACHES_OUT = ["connectors.web_search.query", "plugins.install.confirm", "characters.roles.list", "characters.imports.discover", "sessions.list", "materials.read", "skills.catalog.list"];
const ledgerManifest = {
  permissions: ["actions:invoke", "actions:delegate"].map(permission => ({ permission, reason: "to work with others" })),
  requires: ["mainline.items.create", "todo.items.create", ...REACHES_OUT].map(capability_id => ({ capability_id, optional: true, reason: "to work with" })),
  actions: ["ledger.plan", "ledger.chase", "ledger.other"].map(id => declaredAction(id, { permissions: ["actions:invoke"], scheduling: "concurrent" })),
};

test("S-studio-sandbox-contained: what a draft calls of the platform is done by the platform of the room, on what is in the room, and nothing that reaches out of it is", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), draft = await h.built("Ledger", LEDGER, ledgerManifest), personal = await h.f.personal();
  const report = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid: draft.build_uuid }), platform = report.beside?.find(({ plugin_uuid }) => plugin_uuid === "system.mainline");
  assert.ok(platform?.ok && platform.actions.includes("mainline.items.create"), JSON.stringify(report));
  assert.deepEqual(report.absent?.toSorted(), REACHES_OUT.toSorted(), "what reaches out of the room or is the person's alone is not there");

  const made = await h.run(draft, "ledger.plan", { name: "Call the landlord" });
  assert.equal(made.ok, true, JSON.stringify(made.error));
  // Whoever tests the draft sees what came of it; the draft itself is given what it declares and no more.
  const seen = await h.run(draft, "mainline.read", {}, "system.mainline");
  assert.match(JSON.stringify(seen.output ?? seen.error), /Call the landlord/u);
  for (const of of ["mainline.read", ...REACHES_OUT]) assert.equal((await h.run(draft, "ledger.other", { of })).ok, false, of);
  assert.equal((await h.run(draft, "mainline.items.rename", {}, "system.mainline")).error?.code, "action-missing", "a command it does not call is nobody's to run here");
  // Whoever tests it gets at no other part of the platform either, and of this one at no read that a plugin is not offered.
  for (const [id, part] of [["characters.imports.discover", "system.characters"], ["sessions.list", "system.sessions"], ["materials.read", "system.materials"]] as const) assert.equal((await h.run(draft, id, {}, part)).error?.code, "actions.forbidden", id);
  const reads = new Set(platform.actions);
  for (const { capability_id, operation, action } of Object.values(mainlineActions as Record<string, ActionDefinition>)) if (operation === "query" && !actionReachesAudience(action, "plugin")) assert.equal(reads.has(capability_id), false, capability_id);
  // The person's own space is as it was.
  const theirs = await h.f.host.actionClient(personal.reference).invoke({ ...person(personal.project_id), permissions: ["mainline:read"] }, { capability_id: "mainline.read", provider_id: "system.mainline" }, {});
  assert.doesNotMatch(JSON.stringify(theirs), /landlord/u);
  await h.studio("sandbox.reset", { build_uuid: draft.build_uuid });
  assert.doesNotMatch(JSON.stringify((await h.run(draft, "mainline.read", {}, "system.mainline")).output), /landlord/u, "a reset empties that too");
});

test("a draft is tried without a plugin it can do without, and its page is told which entry of another plugin would open", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), draft = await h.built("Ledger", LEDGER, ledgerManifest), { build_uuid } = draft;
  const first = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }), todo = first.beside!.find(({ actions }) => actions.includes("todo.items.create"))!;
  const { item } = (await h.run(draft, "ledger.chase", { title: "Chase the racket" })).output as { item: { id: string } };
  const preview = await h.studio<StudioSandboxPreview>("sandbox.preview", { build_uuid }), handle = studioSandboxPreviewHandle(h.f.home)!, at = new URL(preview.preview_url!, "http://studio").searchParams;
  const opens = (surface: string, id?: string, locale = "en") => handle.openPreview(build_uuid, at.get("i"), at.get("k"), locale, { surface, ...(id ? { id } : {}) });
  // By the plugin and the entry, or by the kind of the object, as a link of the workbench's names it.
  for (const surface of [todo.plugin_uuid, "todo_item"]) assert.deepEqual(await opens(surface, item.id), { opens: true, text: "Once installed, this opens “Chase the racket” in Todo." }, surface);
  assert.deepEqual(await opens(todo.plugin_uuid, item.id, "zh"), { opens: true, text: "装好后会打开「待办」里的「Chase the racket」。" });
  assert.deepEqual(await opens(todo.plugin_uuid), { opens: true, text: "Once installed, this opens Todo." });
  assert.equal((await opens(todo.plugin_uuid, "00000000-0000-4000-8000-000000000001"))?.opens, false, "there is no such entry");
  assert.equal((await opens("system.settings"))?.opens, false, "the preview has no other page of the workbench's");
  assert.equal(await handle.openPreview(build_uuid, at.get("i"), "0".repeat(64), "en", { surface: todo.plugin_uuid }), null, "only the page that was given the address asks");

  // A plugin that declares nothing for the workbench to draw still says which objects it reads for whoever refers to one.
  const reads = PREINSTALLED_LIST.filter(({ manifest }) => manifest.actions?.some(({ action }) => isSubjectReader(action!)));
  assert.ok(reads.some(({ manifest }) => !manifest.presentation?.objects?.length), "there are such plugins");
  assert.deepEqual(reads.filter(({ manifest }) => !kindsOf(manifest).length).map(({ manifest }) => manifest.name), []);

  const without = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid, without: [todo.plugin_uuid] });
  assert.deepEqual([without.ok, without.beside?.some(({ plugin_uuid }) => plugin_uuid === todo.plugin_uuid), without.absent?.includes("todo.items.create")], [true, false, true]);
  assert.equal((await h.run(draft, "ledger.chase", { title: "Nobody takes it" })).ok, false);
  const again = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid });
  assert.ok(again.beside?.some(({ plugin_uuid }) => plugin_uuid === todo.plugin_uuid), "and it is back the next time");
});

test("the team is shown what the plugins of this computer offer though the person's space has not taken them up, and what the sandbox cannot try", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), draft = await h.built("Ledger", LEDGER, ledgerManifest), { build_uuid } = draft;
  h.speaksFor(build_uuid);
  const find = async (...capability_ids: string[]) => (await h.studio<{ actions: StudioCapability[] }>("capabilities.find", { build_uuid, capability_ids }, true)).actions;
  const [todo] = await find("todo.items.create");
  assert.ok(todo, "the to-do plugin comes with the app");
  assert.equal(todo.untried, undefined);
  const marks = (all: readonly StudioCapability[]) => Object.fromEntries(all.map(({ capability_id, untried }) => [capability_id, untried === true]));
  // The network, what reads this computer and what looks into the other spaces: none can be tried, and the list is told so before it is saved.
  assert.deepEqual(marks(await find("mainline.items.create", "connectors.web_search.query", "sessions.list", "mainline.elsewhere.project")), { "mainline.items.create": false, "connectors.web_search.query": true, "sessions.list": true, "mainline.elsewhere.project": true });
});

test("S-studio-sandbox-contained: the sandbox asks the person's model with the draft's own words, and what would go out or tell them something is only kept", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), weekly = await h.built("Weekly", WEEKLY, weeklyManifest, { weekly: "Write the week up in one sentence." });
  const written = await h.run(weekly, "weekly.write", { about: "Two came on Monday" });
  assert.deepEqual(written.output, { text: "Two people came." }, JSON.stringify(written.error));
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0]!, /Two came on Monday/);

  const sent = await h.run(weekly, "weekly.send", { to: "someone@example.test", text: "Hello" });
  assert.equal(sent.error?.code, "plugin_builder.sandbox_not_sent");
  assert.deepEqual(sent.kept, [{ kind: "send", plugin_uuid: weekly.plugin_uuid, capability_id: "weekly.send", input: { to: "someone@example.test", text: "Hello" } }]);

  const told = await h.run(weekly, "weekly.remind");
  assert.equal(told.ok, true, JSON.stringify(told.error));
  assert.deepEqual(told.kept?.slice(1), [
    { kind: "due", plugin_uuid: weekly.plugin_uuid, entry_key: "monday", due_at: "2031-01-06T09:00:00.000Z" },
    { kind: "notice", plugin_uuid: weekly.plugin_uuid, title: "The report is ready" },
  ]);
  assert.equal(withPersonNotices(h.f.home, false, ({ all }) => all.current().length) ?? 0, 0, "nobody was told");
});

test("S-studio-sandbox-contained: the person's table goes into the sandbox and into the plugin they installed as it is, once however often it is handed over", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Expenses", first.code, first.manifest), build_uuid = draft.build_uuid;
  const { sheets } = await h.studio<{ sheets: { name: string; rows: number }[] }>("files.attach", { build_uuid, file_name: "november.csv", data_base64: Buffer.from(TABLE).toString("base64") });
  assert.deepEqual(sheets.map(({ rows }) => rows), [4]);
  // The team finds it in any turn by the name the person knows it by, and nothing of another draft's.
  // Another Agent has the team's audience and permissions, and is still none of this draft's team.
  for (const [name, input] of [["files.given", {}], ["files.given", { file: "november.csv" }], ["tables.place", { file: "november.csv", ...TAKES }]] as const) {
    await assert.rejects(h.studio(name, { build_uuid, ...input }, true), { code: "plugin_builder.requirements_locked" }, name);
  }
  h.speaksFor(build_uuid);
  await assert.rejects(h.studio("files.given", { build_uuid: (await h.built("Someone else's", first.code, first.manifest)).build_uuid }, true), { code: "plugin_builder.requirements_locked" }, "nor is another draft's team");
  const given = await h.studio<{ files: object[]; text: string; sheets: object[] }>("files.given", { build_uuid, file: "november.csv" }, true);
  assert.deepEqual([given.files, given.sheets, given.text.includes("120.50")], [[{ name: "november.csv", kind: "document" }], sheets, true]);
  const other = await h.built("Other", first.code, first.manifest);
  h.speaksFor(other.build_uuid);
  assert.deepEqual(await h.studio("files.given", { build_uuid: other.build_uuid }, true), { files: [] });
  await assert.rejects(h.studio("files.given", { build_uuid: other.build_uuid, file: "november.csv" }, true), { code: "plugin_builder.file_missing" });
  h.speaksFor(build_uuid);
  const place = (more: object = {}) => h.studio<{ given: number; kept?: number; problem?: string }>("tables.place", { build_uuid, file: "november.csv", ...TAKES, ...more }, true);

  // A plugin that takes a row twice would double the person's figures, and one that does not let go of a table would keep what they corrected:
  // either is found out here, nothing is remembered, and whoever wrote it is told why. The sandbox still ran the build before: it is the latest that is tried.
  for (const [how, reason] of [[{ careless: true }, /handed the same rows twice/iu], [{ clings: true }, /expenses\.remove was to take the import out/u]] as const) {
    const wrong = expenses(how);
    await h.built("Expenses", wrong.code, wrong.manifest, {}, draft);
    const { kept, problem } = await place();
    assert.equal(kept, undefined);
    assert.match(problem!, reason);
  }
  for (const [more, reason] of [[{ sheet: "October" }, /^Name one of its sheets: /u], [{ take: "expenses.nothing" }, /^expenses\.nothing: /u]] as const) assert.match((await place(more)).problem!, reason);
  assert.equal((await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid })).placed, undefined);

  await h.built("Expenses", first.code, first.manifest, {}, draft);
  // The person has this build open before their table is in: it comes in while they look.
  assert.equal((await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid })).placed, undefined);
  assert.partialDeepStrictEqual(await place(), { given: 4, kept: 3 });
  const amounts = { amounts: ["120.50", "88", "36.4"] };
  assert.deepEqual((await h.run(draft, "expenses.list")).output, amounts);
  // From here on every sandbox of the draft starts with it.
  assert.partialDeepStrictEqual((await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid })).placed, [{ given: 4, kept: 3 }]);
  assert.deepEqual((await h.run(draft, "expenses.list")).output, amounts);

  await assert.rejects(h.studio("tables.move", { build_uuid }), { code: "plugin_builder.not_installed" });
  await h.install((await h.drafts.package(build_uuid)).bundle);
  // Until it is in what they use, the page says so and offers it; put to use again as it was, it is still in.
  const waiting = async () => (await h.studio<{ installed: { tables_waiting: number } }>("drafts.get", { build_uuid })).installed.tables_waiting;
  assert.equal(await waiting(), 1);
  for (let time = 0; time < 2; time += 1) assert.partialDeepStrictEqual(await h.studio("tables.move", { build_uuid }), { sheets: [{ given: 4, kept: 3 }] });
  assert.equal(await waiting(), 0);
  await place();
  assert.equal(await waiting(), 0);
  assert.deepEqual(await h.installed(draft.plugin_uuid, "expenses.list"), amounts);
  await assert.rejects(h.studio("tables.move", { build_uuid }, true), { code: "actions.forbidden" }, "only the person puts anything into what they use");
});

test("S-studio-sandbox-contained: a table the person corrected and handed over again takes the place of the one before, and in what they use only once they say so", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Expenses", first.code, first.manifest), build_uuid = draft.build_uuid;
  h.speaksFor(build_uuid);
  const hand = async (text: string, file_name = "november.csv") => {
    await h.studio("files.attach", { build_uuid, file_name, data_base64: Buffer.from(text).toString("base64") });
    await h.studio("tables.place", { build_uuid, file: file_name, ...TAKES }, true);
  };
  const tried = async () => ((await h.run(draft, "expenses.list")).output as { amounts: string[] }).amounts.toSorted(), used = async () => (await h.installed(draft.plugin_uuid, "expenses.list") as { amounts: string[] }).amounts.toSorted();
  const outside = async () => { const { installed } = await h.studio<{ installed: { tables_waiting: number; tables_replacing: string[] } }>("drafts.get", { build_uuid }); return [installed.tables_waiting, installed.tables_replacing]; };
  const move = (more: object = {}) => h.studio<{ sheets: { kept: number }[] }>("tables.move", { build_uuid, ...more });
  const CORRECTED = "What,Amount\nTrain,120.50\nDinner,98\nTaxi,36.4\nHotel,300\n";

  // Nothing of it is in what they use yet: the corrected one simply takes its place, in the sandbox that stands and in the next.
  await hand(TABLE);
  await hand(CORRECTED);
  assert.deepEqual(await tried(), ["120.50", "300", "36.4", "98"]);
  await h.studio("sandbox.test", { build_uuid });
  assert.deepEqual(await tried(), ["120.50", "300", "36.4", "98"]);
  await h.install((await h.drafts.package(build_uuid)).bundle);
  assert.deepEqual((await move()).sheets.map(({ kept }) => kept), [4]);
  assert.deepEqual([await used(), await outside()], [["120.50", "300", "36.4", "98"], [0, []]]);

  // In there, it may have been worked on since. The page is told, another table goes in as ever, and this one waits for their word.
  await hand(TABLE);
  assert.deepEqual(await outside(), [0, ["november.csv"]], "going back to the file they gave first is a change like any other");
  await hand("What,Amount\nParking,7\n", "december.csv");
  assert.deepEqual(await outside(), [1, ["november.csv"]]);
  await move();
  assert.deepEqual([await used(), await outside()], [["120.50", "300", "36.4", "7", "98"], [0, ["november.csv"]]]);
  await assert.rejects(h.studio("tables.move", { build_uuid, replace: ["november.csv"] }, true), { code: "actions.forbidden" });
  await move({ replace: ["december.csv"] });
  assert.deepEqual(await outside(), [0, ["november.csv"]], "nor by their word on another file");
  for (let time = 0; time < 2; time += 1) await move({ replace: ["november.csv"] });
  assert.deepEqual([await used(), await outside()], [["120.50", "36.4", "7", "88"], [0, []]], "the earlier one is out, once, and nothing else with it");
});

test("S-studio-sandbox-contained: a workbook handed over again takes the place of the whole workbook, and one that is changed while another goes in stays out until it is asked for", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Expenses", first.code, first.manifest), build_uuid = draft.build_uuid, head = ["What", "Amount"];
  h.speaksFor(build_uuid);
  const hand = (sheets: Record<string, string[][]>, file_name = "book.xlsx") => h.studio("files.attach", { build_uuid, file_name, data_base64: workbook(sheets).toString("base64") });
  const place = (sheet: string, more: object = {}, file = "book.xlsx") => h.studio<{ kept: number; also?: { sheet: string; kept: number }[] }>("tables.place", { build_uuid, file, sheet, ...TAKES, ...more }, true);
  const used = async () => (await h.installed(draft.plugin_uuid, "expenses.list") as { amounts: string[] }).amounts.toSorted(), move = (more: object = {}) => h.studio("tables.move", { build_uuid, ...more });
  const outside = async () => { const { installed } = await h.studio<{ installed: { tables_waiting: number; tables_replacing: string[] } }>("drafts.get", { build_uuid }); return [installed.tables_waiting, installed.tables_replacing]; };
  // The wrong sheet, put in by mistake, is taken back by naming it.
  await hand({ Sum: [head, ["All", "219"]], October: [head, ["Train", "11"]], November: [head, ["Taxi", "120"], ["Dinner", "88"]] });
  await place("Sum");
  await place("October", { instead_of: "Sum" });
  await place("November");
  await h.install((await h.drafts.package(build_uuid)).bundle);
  await move();
  assert.deepEqual(await used(), ["11", "120", "88"]);
  // One sheet of the new one is put in: the other comes along, and the person is asked once for the file.
  await hand({ October: [head, ["Train", "12"]], November: [head, ["Taxi", "120"], ["Dinner", "98"]] });
  assert.deepEqual((await place("November")).also, [{ sheet: "October", given: 2, kept: 1 }]);
  assert.deepEqual([await used(), await outside()], [["11", "120", "88"], [0, ["book.xlsx"]]]);
  await move();
  assert.deepEqual(await used(), ["11", "120", "88"], "none of its sheets goes in beside the earlier ones");
  await move({ replace: ["book.xlsx"] });
  assert.deepEqual([await used(), await outside()], [["12", "120", "98"], [0, []]]);
  // A month is added and the others stand as they were: nothing of theirs is touched, and there is nothing to ask.
  await h.installed(draft.plugin_uuid, "expenses.take", { import_id: "by hand", rows: [{ row: 2, cells: [{ kind: "text", text: "Tram" }, { kind: "number", text: "3" }] }] });
  await hand({ October: [head, ["Train", "12"]], November: [head, ["Taxi", "120"], ["Dinner", "98"]], December: [head, ["Gift", "40"]] });
  assert.equal((await place("December")).also, undefined);
  assert.deepEqual(await outside(), [1, []]);
  await move();
  assert.deepEqual([await used(), await outside()], [["12", "120", "3", "40", "98"], [0, []]]);
  await h.installed(draft.plugin_uuid, "expenses.remove", { import_id: "by hand" });
  // The next build takes tables by other names. What each sheet goes by now is the team's to say; what was in is taken out by those names all the same.
  const later = expenses({ named: "costs" }), LATER = { take: "costs.take", progress: "costs.progress", remove: "costs.remove" };
  await h.built("Expenses", later.code, later.manifest, {}, draft);
  await h.studio("sandbox.reset", { build_uuid }, true);
  await hand({ October: [head, ["Train", "13"]], November: [head, ["Taxi", "120"], ["Dinner", "97"]] });
  assert.partialDeepStrictEqual(await place("November", LATER), { left_out: [{ sheet: "October" }] });
  await place("October", LATER);
  await h.install((await h.drafts.package(build_uuid)).bundle);
  await move({ replace: ["book.xlsx"] });
  assert.deepEqual([await used(), await outside()], [["120", "13", "97"], [0, []]]);
  await h.built("Expenses", first.code, first.manifest, {}, draft);
  await h.studio("sandbox.reset", { build_uuid }, true);
  await h.install((await h.drafts.package(build_uuid)).bundle);
  // Its sheet goes by another name now, and the other is gone from it.
  await hand({ Final: [head, ["Taxi", "120"], ["Dinner", "99"]] });
  await place("Final");
  assert.deepEqual(await outside(), [0, ["book.xlsx"]]);
  await move({ replace: ["book.xlsx"] });
  assert.deepEqual([await used(), await outside()], [["120", "99"], [0, []]]);

  // The team puts a corrected one to use while the person's tables are on their way in: what it took the place of does not go in after all.
  const csv = async (amount: string) => (await h.studio<{ attachment: { ref: StudioImport["ref"] } }>("files.attach", { build_uuid, file_name: "tips.csv", data_base64: Buffer.from(`What,Amount\nTip,${amount}\n`).toString("base64") })).attachment.ref;
  await csv("5");
  await place("tips", {}, "tips.csv");
  const corrected = await csv("6"), begin = StudioImports.prototype.begin;
  const [tips] = await pluginStudioAttachments(h.f.home).tables(build_uuid, corrected) as [StudioTableSheet];
  let once = true;
  t.mock.method(StudioImports.prototype, "begin", function (this: StudioImports, ...given: Parameters<typeof begin>) {
    if (once && given[1].file === "tips.csv") { once = false; this.keep(build_uuid, [{ table: { ...TAKES, import_id: importIdOf("tips.csv", tips, TAKES.take), file: "tips.csv", sheet: "tips", ref: corrected } }], () => {}); }
    return begin.apply(this, given);
  });
  await move();
  assert.deepEqual([once, await used(), await outside()], [false, ["120", "6", "99"], [0, []]]);
});

/** A plugin of more than one kind of entry, each in a table of its own and with three actions of its own; `undo`: what takes an import out again is called. "import" puts all it is given among the expenses. */
const kinds = (of: readonly string[], undo = "remove") => ({
  code: `export default { start({ services }: any) { const db = services.database; return { actions: ${JSON.stringify(of)}.flatMap((kind: string) => { const table = kind === "import" ? "expenses" : kind; return [
    { capability_id: kind + ".take", async handle(_caller: any, { import_id, rows }: any) { await db.transaction((tx: any) => { for (const { row, cells } of rows) tx.run("INSERT OR IGNORE INTO " + table + " (import_id, row, amount) VALUES (?, ?, ?)", [import_id, row, cells[1].text]); }); return { ok: true }; } },
    { capability_id: kind + ".progress", handle(_caller: any, { import_id }: any) { const { last, kept } = db.get("SELECT MAX(row) AS last, COUNT(*) AS kept FROM " + table + " WHERE import_id = ?", [import_id]); return { next_row: (last ?? 0) + 1, kept }; } },
    { capability_id: kind + ".${undo}", async handle(_caller: any, { import_id }: any) { await db.transaction((tx: any) => tx.run("DELETE FROM " + table + " WHERE import_id = ?", [import_id])); return { ok: true }; } },
    { capability_id: kind + ".list", handle() { return { amounts: db.all("SELECT amount FROM " + table).map((one: any) => one.amount) }; } },
  ]; }) }; } };\n`,
  manifest: {
    permissions: [{ permission: "storage:private", reason: "rows" }, { permission: "expenses:read", reason: "rows" }, { permission: "expenses:write", reason: "rows" }],
    databases: { partition: { version: 1, read_permission: "expenses:read", write_permission: "expenses:write", schema: ["expenses", "trips"].map(kind => `CREATE TABLE IF NOT EXISTS ${kind} (import_id TEXT NOT NULL, row REAL NOT NULL, amount TEXT NOT NULL, PRIMARY KEY (import_id, row))`).join("; ") } },
    actions: of.flatMap(kind => [declaredAction(`${kind}.take`, { permissions: ["expenses:write"] }), declaredAction(`${kind}.progress`, { query: true, permissions: ["expenses:read"] }), declaredAction(`${kind}.${undo}`, { effect: "destructive", permissions: ["expenses:write"] }), declaredAction(`${kind}.list`, { query: true, permissions: ["expenses:read"] })]),
  },
});
const takenBy = (kind: string, undo = "remove") => ({ take: `${kind}.take`, progress: `${kind}.progress`, remove: `${kind}.${undo}` });

test("S-studio-sandbox-contained: a table goes by the actions the plugin has for its kind and by no others, and is taken out by what the version in use calls it", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), start = async (title: string, of = ["expenses", "trips"]) => {
    const first = kinds(of), draft = await h.built(title, first.code, first.manifest), build_uuid = draft.build_uuid;
    h.speaksFor(build_uuid);
    return {
      plugin_uuid: draft.plugin_uuid,
      attach: (file_name: string, bytes: string | Buffer) => h.studio("files.attach", { build_uuid, file_name, data_base64: Buffer.from(bytes).toString("base64") }),
      place: (file: string, kind: string, more: object = {}) => h.studio<{ kept: number; also?: object[]; left_out?: { sheet: string }[]; bring_back?: string[] }>("tables.place", { build_uuid, file, ...takenBy(kind), ...more }, true),
      move: async (...replace: string[]) => (await h.studio<{ sheets: { sheet: string }[] }>("tables.move", { build_uuid, replace })).sheets.map(({ sheet }) => sheet),
      left: async (...replace: string[]) => (await h.studio<{ left_in?: string[] }>("tables.move", { build_uuid, replace })).left_in,
      outside: async () => { const { installed } = await h.studio<{ installed: { tables_waiting: number; tables_replacing: string[] } }>("drafts.get", { build_uuid }); return [installed.tables_waiting, installed.tables_replacing]; },
      untaken: async () => (await h.studio<{ installed: { tables_untaken: string[] } }>("drafts.get", { build_uuid })).installed.tables_untaken,
      tried: async (kind = "expenses") => ((await h.run(draft, `${kind}.list`)).output as { amounts: string[] }).amounts.toSorted(), used: async () => (await h.installed(draft.plugin_uuid, "expenses.list") as { amounts: string[] }).amounts.toSorted(),
      build: async (...next: Parameters<typeof kinds>) => { const { code, manifest } = kinds(...next); await h.built(title, code, manifest, {}, draft); await h.studio("sandbox.reset", { build_uuid }, true); },
      install: async () => h.install((await h.drafts.package(build_uuid)).bundle),
    };
  };
  // The next version keeps no trips, as the person asked. Their kilometres are nobody's to put among the expenses, changed or not, and hold up nothing else.
  const one = await start("Two kinds"), listed = async (kind: string, { plugin_uuid } = one) => (await h.installed(plugin_uuid, `${kind}.list`) as { amounts: string[] }).amounts, book = (spent: string, far: string) => one.attach("book.xlsx", workbook({ Expenses: [["Train", spent]], Trips: [["Beijing", far]] }));
  await book("11", "1200");
  await one.place("book.xlsx", "trips", { sheet: "Trips" });
  await one.place("book.xlsx", "expenses", { sheet: "Expenses" });
  await one.install();
  assert.deepEqual([await one.move(), await one.used()], [["Trips", "Expenses"], ["11"]]);
  // The same rows turn out to be of the other kind: that is asked like any other change, and they are in one place only, however often it is gone over.
  await one.attach("rides.csv", "Taxi,30\n");
  await one.place("rides.csv", "expenses");
  await one.move();
  await one.place("rides.csv", "trips");
  assert.deepEqual([await one.outside(), await one.move(), await listed("expenses"), await listed("trips")], [[0, ["rides.csv"]], ["Trips", "Expenses"], ["11", "30"], ["1200"]]);
  for (let time = 0; time < 2; time += 1) await one.move("rides.csv");
  assert.deepEqual([await one.outside(), await listed("expenses"), await listed("trips")], [[0, []], ["11"], ["1200", "30"]]);
  await one.build(["expenses"]);
  for (const far of ["1250", "1200"]) {
    await book("12", far);
    const { also, left_out } = await one.place("book.xlsx", "expenses", { sheet: "Expenses" });
    assert.deepEqual([also, left_out?.map(({ sheet }) => sheet), await one.tried()], [undefined, ["Trips"], ["12"]]);
  }
  await one.attach("more.csv", "Taxi,7\n");
  await one.place("more.csv", "expenses");
  assert.deepEqual(await one.untaken(), []);
  await one.install();
  assert.deepEqual(await one.outside(), [1, ["book.xlsx"]]);
  assert.deepEqual([await one.move("book.xlsx"), await one.used(), await one.outside()], [["Expenses", "more"], ["12", "7"], [0, []]]);

  // One that never went in, and has nowhere to go in the version they use, is said to be left.
  await one.build(["expenses", "trips"]);
  await one.attach("walks.csv", "Park,3\n");
  await one.place("walks.csv", "trips");
  await one.build(["expenses"]);
  await one.install();
  assert.deepEqual([await one.untaken(), await one.outside(), await one.move()], [["walks.csv"], [0, []], ["Expenses", "more"]]);

  // What takes an import out goes by another name in the next version, which is not in use yet: the version that is keeps to the old one.
  const other = await start("Another name"), LATER = { remove: "expenses.undo" };
  await other.attach("november.csv", "Train,11\n");
  await other.place("november.csv", "expenses");
  await other.install();
  await other.move();
  await other.build(["expenses", "trips"], "undo");
  await other.place("november.csv", "expenses", LATER);
  assert.deepEqual(await other.outside(), [0, []], "the same rows are in there, whatever takes them out");
  await other.attach("november.csv", "Train,12\n");
  await other.place("november.csv", "expenses", LATER);
  assert.deepEqual([await other.outside(), await other.move(), await other.used()], [[0, ["november.csv"]], [], ["11"]], "it is still in there, and that is known");
  assert.deepEqual([await other.move("november.csv"), await other.used(), await other.outside()], [["november"], ["12"], [0, []]]);
  await other.attach("november.csv", "Train,13\n");
  await other.place("november.csv", "expenses", LATER);
  await other.install();
  assert.deepEqual([await other.move("november.csv"), await other.used(), await other.outside()], [["november"], ["13"], [0, []]], "nor is it lost once the next version is in use");

  // One importer for all becomes one for each kind, and is gone itself: nothing says any more where its rows are, so they are not taken to be nowhere.
  const split = await start("One for all", ["import"]);
  await split.attach("rides.csv", "Taxi,30\n");
  await split.place("rides.csv", "import");
  await split.install();
  await split.move();
  await split.build(["expenses", "trips"]);
  assert.deepEqual((await split.place("rides.csv", "trips")).bring_back, ["import.progress", "import.remove"]);
  await split.attach("walks.csv", "Park,3\n");
  await split.place("walks.csv", "trips");
  await split.install();
  assert.deepEqual([await split.outside(), await split.move(), await listed("expenses", split), await listed("trips", split)], [[1, ["rides.csv"]], ["walks"], ["30"], ["3"]]);
  await split.attach("runs.csv", "Track,4\n");
  await split.place("runs.csv", "trips");
  await assert.rejects(split.move("rides.csv"), { code: "plugin_builder.import_failed", details: { reason: "removes" } });
  assert.deepEqual([await split.outside(), await listed("expenses", split), await listed("trips", split)], [[0, ["rides.csv"]], ["30"], ["3", "4"]], "nothing is in twice, and the others are in");
  // Whichever action of the draft's answers for them has them.
  await split.attach("more.csv", "Tea,7\n");
  await split.place("more.csv", "expenses");
  await split.move("rides.csv");
  assert.deepEqual([await split.outside(), await listed("expenses", split), await listed("trips", split)], [[0, []], ["7"], ["3", "4", "30"]]);

  // Where one of what is to be replaced cannot be taken out, none of it is: they are not left with neither.
  const sum = await start("A sum", ["import", "trips"]), both = (far: string) => sum.attach("book.xlsx", workbook({ Sum: [["All", "9"]], October: [["Taxi", far]] }));
  await both("5");
  await sum.place("book.xlsx", "trips", { sheet: "October" });
  await sum.place("book.xlsx", "import", { sheet: "Sum" });
  await sum.install();
  await sum.move();
  await sum.build(["expenses", "trips"]);
  await both("6");
  await sum.place("book.xlsx", "trips", { sheet: "October", instead_of: "Sum" });
  await sum.install();
  await assert.rejects(sum.move("book.xlsx"), { code: "plugin_builder.import_failed", details: { reason: "removes" } });
  assert.deepEqual([await listed("expenses", sum), await listed("trips", sum)], [["9"], ["5"]]);
  // What the version in use has no place for yet leaves the one before it where it is, whatever else of the file is swapped.
  const early = await start("Before the next version", ["expenses", "import"]), workbookOf = (spent: string, far: string) => early.attach("book.xlsx", workbook({ Expenses: [["Train", spent]], Trips: [["Beijing", far]] }));
  await workbookOf("11", "1200");
  await early.place("book.xlsx", "expenses", { sheet: "Expenses" });
  await early.place("book.xlsx", "import", { sheet: "Trips" });
  await early.install();
  await early.move();
  await early.build(["expenses", "trips"]);
  await workbookOf("12", "1250");
  await early.place("book.xlsx", "expenses", { sheet: "Expenses" });
  await early.place("book.xlsx", "trips", { sheet: "Trips" });
  assert.deepEqual([await early.outside(), await early.move("book.xlsx"), await early.used(), await early.outside()], [[0, ["book.xlsx"]], ["Expenses"], ["12", "1200"], [0, []]]);
  await early.install();
  assert.deepEqual([await early.outside(), await early.move(), await early.used()], [[0, ["book.xlsx"]], [], ["12", "1200"]]);
  assert.deepEqual([await early.move("book.xlsx"), await early.used(), await listed("trips", early), await early.outside()], [["Expenses", "Trips"], ["12"], ["1250"], [0, []]]);
  // A sheet that is no longer in the file comes in nowhere again: what the version cannot take out of it stays, and holds up none of the others.
  for (const [title, order] of [["Trips last", ["Expenses", "Trips"]], ["Trips first", ["Trips", "Expenses"]]] as const) {
    const gone = await start(title);
    await gone.attach("book.xlsx", workbook({ Expenses: [["Train", "11"]], Trips: [["Beijing", "1200"]] }));
    for (const sheet of order) await gone.place("book.xlsx", sheet.toLowerCase(), { sheet });
    await gone.install();
    await gone.move();
    await gone.build(["expenses"]);
    await gone.attach("book.xlsx", workbook({ Expenses: [["Train", "12"], ["Bus", "7"]] }));
    assert.equal((await gone.place("book.xlsx", "expenses")).bring_back, undefined);
    await gone.install();
    assert.deepEqual([await gone.outside(), await gone.move(), await gone.used()], [[0, ["book.xlsx"]], [], ["11"]]);
    assert.deepEqual([await gone.left("book.xlsx"), await gone.used(), await gone.outside()], [["Trips"], ["12", "7"], [0, []]]);
    // Another sheet goes in beside it without a word. Once it is wanted again, with other figures, it is what those take the place of.
    await gone.build(["expenses", "trips"]);
    const again = (far: string) => gone.attach("book.xlsx", workbook({ Expenses: [["Train", "12"], ["Bus", "7"]], Walks: [["Park", "3"]], Trips: [["Beijing", far]] }));
    await again("1250");
    await gone.place("book.xlsx", "trips", { sheet: "Walks" });
    await gone.install();
    assert.deepEqual([await gone.outside(), await gone.left(), await listed("trips", gone)], [[1, []], undefined, ["1200", "3"]]);
    await gone.place("book.xlsx", "trips", { sheet: "Trips" });
    assert.deepEqual([await gone.outside(), await gone.move(), await listed("trips", gone)], [[0, ["book.xlsx"]], [], ["1200", "3"]]);
    assert.deepEqual([await gone.left("book.xlsx"), await listed("trips", gone), await gone.used(), await gone.outside()], [undefined, ["3", "1250"], ["12", "7"], [0, []]]);
    // Gone from the file and back in it before they said a word, it was never to go.
    await gone.attach("book.xlsx", workbook({ Expenses: [["Train", "13"]], Walks: [["Park", "3"]] }));
    await gone.place("book.xlsx", "expenses", { sheet: "Expenses" });
    await again("1250");
    assert.partialDeepStrictEqual(await gone.place("book.xlsx", "expenses", { sheet: "Expenses" }), { left_out: [{ sheet: "Trips" }] });
    for (const sheet of order.toReversed()) await gone.place("book.xlsx", sheet.toLowerCase(), { sheet });
    assert.deepEqual([await gone.outside(), await listed("trips", gone), await gone.tried("trips")], [[0, []], ["3", "1250"], ["1250", "3"]], "all is as it was");
    await gone.move("book.xlsx");
    assert.deepEqual([await gone.used(), await listed("trips", gone)], [["12", "7"], ["3", "1250"]]);
  }
});

test("114-2 a sheet that stays where it is is spoken of until the person heard it, whatever ended the call before", { timeout: 180_000 }, async t => {
  const h = await studioHome(t), first = kinds(["expenses", "trips", "import"]), draft = await h.built("Travel", first.code, first.manifest), { build_uuid } = draft;
  h.speaksFor(build_uuid);
  const attach = (file_name: string, bytes: string | Buffer) => h.studio("files.attach", { build_uuid, file_name, data_base64: Buffer.from(bytes).toString("base64") }), place = (file: string, kind: string, more: object = {}) => h.studio("tables.place", { build_uuid, file, ...takenBy(kind), ...more }, true);
  const install = async () => h.install((await h.drafts.package(build_uuid)).bundle), left = async (...replace: string[]) => (await h.studio<{ left_in?: string[] }>("tables.move", { build_uuid, replace })).left_in;
  const replacing = async () => (await h.studio<{ installed: { tables_replacing: string[] } }>("drafts.get", { build_uuid })).installed.tables_replacing;
  await attach("book.xlsx", workbook({ Expenses: [["Train", "11"]], Trips: [["Beijing", "1200"]] }));
  await attach("rides.csv", "Taxi,30\n");
  await place("book.xlsx", "expenses", { sheet: "Expenses" });
  await place("book.xlsx", "trips", { sheet: "Trips" });
  await place("rides.csv", "import");
  await install();
  assert.equal(await left(), undefined);
  // The next version has no action for the expenses, nor for what took the rides.
  const next = kinds(["trips"]);
  await h.built("Travel", next.code, next.manifest, {}, draft);
  await attach("book.xlsx", workbook({ Trips: [["Beijing", "1250"]] }));
  await attach("rides.csv", "Taxi,31\n");
  for (const file of ["book.xlsx", "rides.csv"]) await place(file, "trips");
  await install();
  await assert.rejects(left("book.xlsx", "rides.csv"), { code: "plugin_builder.import_failed", details: { reason: "removes" } });
  assert.deepEqual([(await h.installed(draft.plugin_uuid, "trips.list") as { amounts: string[] }).amounts, await replacing()], [["1250"], ["book.xlsx", "rides.csv"]], "the one file is in, and there is something to say of it still");
  t.mock.method(StudioImports.prototype, "moved", () => { throw new ActionError("actions.cancelled", "Cut off", { kind: "cancelled", text_key: "common.error.cancelled" }); }, { times: 1 });
  await assert.rejects(left("book.xlsx"), { code: "actions.cancelled" });
  assert.deepEqual([await replacing(), await left("book.xlsx"), await left("book.xlsx"), await replacing()], [["book.xlsx", "rides.csv"], ["Expenses"], undefined, ["rides.csv"]]);
});

test("S-studio-sandbox-contained: before a new version takes the installed one's place, a row more of each table the person handed over is put into the copy as well", { timeout: 300_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Expenses", first.code, first.manifest), build_uuid = draft.build_uuid;
  await h.studio("files.attach", { build_uuid, file_name: "november.csv", data_base64: Buffer.from(TABLE).toString("base64") });
  h.speaksFor(build_uuid);
  await h.studio("tables.place", { build_uuid, file: "november.csv", ...TAKES }, true);
  await h.install((await h.drafts.package(build_uuid)).bundle);
  await h.studio("tables.move", { build_uuid });
  const mine = async () => await h.installed(draft.plugin_uuid, "expenses.list"), had = await mine();
  const replaces = async (change?: Parameters<typeof expenses>[0]) => {
    if (change) { const next = expenses(change); await h.built("Expenses", next.code, next.manifest, {}, draft); }
    return (await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }, true)).replaces;
  };
  assert.equal(await replaces(), undefined, "the installed one is this very build");
  // Kept in a table of its own, as the handbook says, what is new goes in beside what was there; whoever makes the version is told of either.
  assert.partialDeepStrictEqual(await replaces({ columns: "amount TEXT NOT NULL, PRIMARY KEY (import_id, row)); CREATE TABLE IF NOT EXISTS payers (import_id TEXT NOT NULL, row REAL NOT NULL, paid_by TEXT NOT NULL", read: "amount || COALESCE((SELECT paid_by FROM payers WHERE payers.row = rows.row), '')" }), { ok: true, alike: true, problems: [] });
  // The column it reads was never there, and one it no longer fills must still be filled: neither what is there nor a row more is any use to it.
  const undone = await replaces({ columns: "total TEXT NOT NULL", keep: "INSERT INTO rows (import_id, row, total) VALUES (?, ?, ?)", read: "total" });
  assert.deepEqual([undone!.ok, undone!.alike], [true, false]);
  const findings = undone!.spaces.flatMap(({ findings }) => findings);
  assert.ok(findings.some(({ code, table, fields }) => code === "columns-undone" && table === "rows" && fields?.join() === "total,amount"), JSON.stringify(findings));
  assert.deepEqual(findings.filter(({ code }) => code === "import-refused"), [{ code: "import-refused", capability_id: "expenses.take" }], "which action, and not what it answered");
  // Every entry is there and every read says what it said. What became of the rows it took is another matter: what it no longer knows of, it would take a second time.
  const forgets = async (change: Parameters<typeof expenses>[0]) => { const { ok, alike, spaces } = (await replaces(change))!; return [ok, alike, spaces.flatMap(({ findings }) => findings.filter(one => !isNote(one)))]; }, told = [true, false, [{ code: "import-forgotten", capability_id: "expenses.progress" }]];
  assert.deepEqual(await forgets({ seen: "taken" }), told, "the record is in a table of another name, and what was in the old one was left there");
  assert.deepEqual(await forgets({ kept: "COUNT(*) - 1" }), told, "fewer than there were");
  assert.deepEqual(await forgets({ kept: "COUNT(*) * 0" }), told, "none of them");
  // The person sees the one difference in the list themselves. What would become of their figures they are told first, and in words of its own.
  const both = (await replaces({ seen: "taken", read: "amount || '0'" }))!, [{ code, text }, ...others] = both.problems as [StudioSandboxReport["problems"][number]];
  assert.deepEqual([both.spaces.flatMap(({ findings }) => findings.filter(one => !isNote(one)).map(one => one.code)), code, others], [["figures-changed", "import-forgotten"], "import-forgotten", []]);
  assert.notEqual(text, undone!.problems[0]!.text);
  // So it is of one that waits to be taken out: no longer known, it would stay beside the one that takes its place.
  await h.studio("files.attach", { build_uuid, file_name: "november.csv", data_base64: Buffer.from(TABLE.replace("88", "98")).toString("base64") });
  const sound = expenses({ read: "amount || ''" });
  await h.built("Expenses", sound.code, sound.manifest, {}, draft);
  await h.studio("tables.place", { build_uuid, file: "november.csv", ...TAKES }, true);
  assert.partialDeepStrictEqual(await replaces(), { ok: true, alike: true, problems: [] });
  assert.deepEqual(await forgets({ seen: "taken" }), told);
  assert.deepEqual(await mine(), had, "what the person uses was not touched");
});

test("114-2 where nothing tells how far a table came, that is said, until it is put in again by the name the next version has for it", { timeout: 300_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Expenses", first.code, first.manifest), { build_uuid } = draft, RENAMED = { ...TAKES, progress: "expenses.how" };
  h.speaksFor(build_uuid);
  await h.studio("files.attach", { build_uuid, file_name: "november.csv", data_base64: Buffer.from(TABLE).toString("base64") });
  const place = (names: typeof TAKES) => h.studio("tables.place", { build_uuid, file: "november.csv", ...names }, true), install = async () => h.install((await h.drafts.package(build_uuid)).bundle), move = () => h.studio("tables.move", { build_uuid });
  const build = ({ code, manifest }: Pick<ReturnType<typeof expenses>, "code" | "manifest">) => h.built("Expenses", code, manifest, {}, draft);
  const said = async () => { const { alike, spaces } = (await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }, true)).replaces!; return [alike, spaces.flatMap(({ findings }) => findings.filter(one => !isNote(one)))]; };
  await place(TAKES);
  await install();
  await move();
  // It still takes such a table and keeps the record where it was. Only the name to ask by is another one, and nobody was told it.
  await build(expenses({ how: "how", read: "amount || ''" }));
  assert.deepEqual(await said(), [false, [{ code: "import-untold", capability_id: "expenses.take" }]]);
  await place(RENAMED);
  assert.deepEqual(await said(), [true, []], "the same build, asked by its name");
  await build(expenses({ how: "how", seen: "taken" }));
  assert.deepEqual(await said(), [false, [{ code: "import-forgotten", capability_id: "expenses.how" }]]);
  // One that has nothing for the table at all let it go, which is the person's to ask for.
  const { code, manifest } = expenses(), only = manifest.actions.filter(({ capability_id }) => capability_id === "expenses.list");
  await build({ code: code.replace(/\{ capability_id: "expenses\.take"[\s\S]*(?=\{ capability_id: "expenses\.list")/u, ""), manifest: { ...manifest, actions: only } });
  assert.deepEqual(await said(), [true, []]);

  // Nor is it taken for nothing that the one in use does not answer.
  const silent = expenses();
  await build({ ...silent, code: silent.code.replace("return { next_row:", `if (db.get("SELECT 1 AS yes FROM seen WHERE import_id = 'silent'")) throw new Error("It does not say"); return { next_row:`) });
  await place(TAKES);
  await install();
  await h.installed(draft.plugin_uuid, "expenses.take", { import_id: "silent", rows: [{ row: 1, cells: [] }] });
  await build(expenses({ read: "amount || ''" }));
  assert.deepEqual(await said(), [false, [{ code: "import-untold", capability_id: "expenses.take" }]]);
});

test("114-2 QA checks the destination after a retry, even when the draft reports success without writing", { timeout: 240_000 }, async t => {
  const [add, list] = signInManifest.actions, strict = `import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";\n${SIGN_IN.replace("async handle(_caller: any, input: any) {", `async handle(_caller: any, input: any) {
    if (input.name === "nobody") throw new ActionError("signin.unknown", "No such person", { kind: "invalid", text_key: "common.error.invalid" });`)}`;
  const h = await studioHome(t), signIn = await h.built("Sign in", strict, { ...signInManifest, actions: [{ ...add, action: { ...add!.action, input_schema: { type: "object", properties: { name: { type: "string", minLength: 1 } } } } }, list] });
  await h.install((await h.drafts.package(signIn.build_uuid)).bundle);
  const draftCode = (write: boolean) => `import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
  export default { start({ services }: any) {
    const ask = (capability_id: string, input = {}) => services.actions.dependencies.invoke({ capability_id }, input);
    return { actions: [{ capability_id: "weekly.follow", async handle(_caller: any, { who, hands_on }: any) {
      if (who) await ask("signin.add", { name: who }).catch((error: unknown) => {
        throw hands_on ? error : new ActionError("weekly.unknown", "No such person", { kind: "invalid", text_key: "common.error.invalid" });
      });
      const { people } = await ask("signin.list");
      const missing = ["A", "B", "C", "D"].filter(name => !people.includes(name));
      const { items } = await ask("todo.items.list", { view: "all" });
      for (const name of missing) {
        const title = "Follow up with " + name;
        if (${write} && !items.some((row: any) => row.title === title)) await ask("todo.items.create", { title });
      }
      return { missing };
    } }] };
  } };`;
  const manifest = {
    permissions: [{ permission: "actions:invoke", reason: "Check attendance and add a reminder" }],
    requires: ["signin.add", "signin.list", "todo.items.list", "todo.items.create"].map(capability_id => ({ capability_id, optional: true, reason: "Check for absences" })),
    actions: [declaredAction("weekly.follow", { permissions: ["actions:invoke"], scheduling: "concurrent" })],
  };
  const draft = await h.built("Weekly", draftCode(true), manifest), { build_uuid } = draft;
  const [need, unknown] = new StudioQa(h.f.home).save(build_uuid, [{ statement: "Follow up with absentees once", expected: "Only D has a reminder", via: "action", where: "Its page", keeps: "plugin", capability_id: "weekly.follow" }, { statement: "Nobody unknown is followed up", expected: "It is refused", via: "refused", where: "Its page", keeps: "plugin" }]);
  h.speaksFor(build_uuid, true);
  const check = async () => {
    const { version, beside } = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }, true);
    const todo = beside?.find(peer => peer.ok && peer.actions.includes("todo.items.list"));
    assert.ok(todo);
    const follow = { kind: "invoke", capability_id: "weekly.follow", checks: [{ path: ["missing"], equals: ["D"] }] };
    const state = await h.studio<StudioQaState>("qa.record", { build_uuid, version, findings: [{
      requirement_id: need!.requirement_id, result: "passed", evidence: "Read the follow-up list after retrying",
      run: [...["A", "B", "C"].map(name => ({ kind: "invoke", plugin_uuid: signIn.plugin_uuid, capability_id: "signin.add", input: { name } })),
        follow, follow, { kind: "invoke", plugin_uuid: todo.plugin_uuid, capability_id: "todo.items.list", input: { view: "all" },
          checks: [{ path: ["items", "length"], equals: 1 }, { path: ["items", "0", "title"], equals: "Follow up with D" }] }],
    }] }, true);
    return state.requirements[0]!;
  };
  const good = await check();
  assert.equal(good.result, "passed", JSON.stringify(good.verification));
  const refusing = async (...run: object[]) => {
    const { requirements, problems } = await h.studio<StudioQaState & { problems?: StudioQaProblem[] }>("qa.record", { build_uuid, version: h.drafts.version(build_uuid), findings: [{ requirement_id: unknown!.requirement_id, result: "passed", evidence: "Tried", run }] }, true);
    return { ...requirements[1]!, recorded: problems?.[0]?.recorded, problem: problems?.[0]?.problem };
  };
  const follow = (input: object, refused: string) => ({ kind: "invoke", capability_id: "weekly.follow", input, refused });
  // A plugin beside it that is named refuses in its own name as the draft does.
  const refuses = (name: string, refused: string) => ({ kind: "invoke", plugin_uuid: signIn.plugin_uuid, capability_id: "signin.add", input: { name }, refused });
  // It has no query that could tell what it kept.
  const own = await refusing(follow({ who: "nobody" }, "weekly.unknown"), refuses("nobody", "signin.unknown"), refuses("", "actions.input_invalid"));
  assert.equal(own.result, "passed", JSON.stringify(own));
  assert.deepEqual(own.verification?.steps[2]?.fields, [{ path: "/name", rule: "minLength" }]);
  assert.equal((await refusing(refuses("nobody", "signin.unknown"))).recorded, false, "the draft itself was not tried");
  const handed = await refusing(follow({ who: "nobody", hands_on: true }, "signin.unknown"));
  assert.equal(handed.result, "failed", "what it only hands on is no refusal of its own");
  assert.match(handed.problem!, /a plugin beside this draft/u);
  await h.built("Weekly", draftCode(false), manifest, {}, draft);
  const dropped = await check();
  assert.equal(dropped.result, "failed");
  assert.deepEqual(dropped.verification?.steps.map(step => step.ok), [true, true, true, true, true, false]);
  assert.deepEqual(dropped.verification?.steps.at(-1)?.counts, [{ expected: 1, actual: 0 }]);
  assert.deepEqual(await h.installed(signIn.plugin_uuid, "signin.list"), { people: [] });
});

test("114-2 QA repeats a real import, restarts on the same database and reads every amount independently", { timeout: 90_000 }, async t => {
  const h = await studioHome(t), first = expenses(), draft = await h.built("Travel", first.code, first.manifest), { build_uuid } = draft;
  const csv = "Item,Amount\nRail,280\nHotel,850\nTaxi,50\nDinner,120\nMetro,6\nAir,1100\nLunch,80\nFerry,70\nCar,400\n";
  await h.studio("files.attach", { build_uuid, file_name: "trips.csv", data_base64: Buffer.from(csv).toString("base64") });
  h.speaksFor(build_uuid);
  await h.studio("tables.place", { build_uuid, file: "trips.csv", ...TAKES }, true);
  const qa = new StudioQa(h.f.home);
  const [need] = qa.save(build_uuid, [{ statement: "An import can be repeated", expected: "Nine amounts totaling 2956 survive reopening", via: "table", where: "Its page", keeps: "plugin" }]);
  h.speaksFor(build_uuid, true);
  const check = async () => {
    const { version, placed } = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }, true);
    assert.equal(placed?.[0]?.kept, 9);
    const result = await h.studio<StudioQaState>("qa.record", { build_uuid, version, findings: [{
      requirement_id: need!.requirement_id, result: "passed", evidence: "Checked against the original receipts",
      run: [{ kind: "tables" }, { kind: "reopen" }, { kind: "invoke", capability_id: "expenses.list", input: { report: true }, checks: [
        { path: ["rows", "length"], equals: 9 }, { path: ["cents"], equals: 295600 },
        { path: ["rows"], equals: [[2, 28000], [3, 85000], [4, 5000], [5, 12000], [6, 600], [7, 110000], [8, 8000], [9, 7000], [10, 40000]] },
      ] }],
    }] }, true);
    return result.requirements[0]!;
  };
  const good = await check();
  assert.equal(good.result, "passed");
  assert.deepEqual(good.verification?.steps.map(step => [step.kind, step.ok]), [["tables", true], ["reopen", true], ["invoke", true]]);
  assert.equal(good.verification?.steps[0]?.kept, 9);
  assert.deepEqual(good.verification?.steps.at(-1)?.counts, [{ expected: 9, actual: 9 }]);
  assert.deepEqual(new StudioQa(h.f.home).state(build_uuid, h.drafts.version(build_uuid)).requirements[0], good);
  // Another table went in as well, and the next version is not to keep that kind any more: it is listed, and the first is checked as before.
  const both = kinds(["expenses", "trips"]), alone = kinds(["expenses"]);
  await h.built("Travel", both.code, both.manifest, {}, draft);
  await h.studio("files.attach", { build_uuid, file_name: "walks.csv", data_base64: Buffer.from("Park,3\n").toString("base64") });
  h.speaksFor(build_uuid);
  await h.studio("tables.place", { build_uuid, file: "walks.csv", ...takenBy("trips") }, true);
  h.speaksFor(build_uuid, true);
  await h.built("Travel", alone.code, alone.manifest, {}, draft);
  const { version, placed } = await h.studio<StudioSandboxReport>("sandbox.test", { build_uuid }, true);
  assert.deepEqual(placed?.map(({ sheet, kept, problem, left_out }) => [sheet, kept, problem, left_out !== undefined]), [["trips", 10, undefined, false], ["walks", undefined, undefined, true]]);
  const { requirements: [rest] } = await h.studio<StudioQaState>("qa.record", { build_uuid, version, findings: [{ requirement_id: need!.requirement_id, result: "passed", evidence: "Nine amounts and the title row", run: [{ kind: "tables" }, { kind: "reopen" }, { kind: "invoke", capability_id: "expenses.list", checks: [{ path: ["amounts", "length"], equals: 10 }] }] }] }, true);
  assert.partialDeepStrictEqual(rest, { result: "passed", verification: { steps: [{ kind: "tables", kept: 10, left_out: 1 }, { ok: true }, { ok: true }] } });
  // What it does not take on purpose is nobody's failure; what it takes twice is.
  const duplicate = expenses({ careless: true });
  await h.built("Travel", duplicate.code, duplicate.manifest, {}, draft);
  const bad = await check();
  assert.equal(bad.result, "failed", "the same submitted pass must fail when the new version duplicates rows");
  assert.equal(bad.verification?.steps[0]?.ok, false);
});
