import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { capability, permissionScopeForProject, permissionSubjectOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, type StudioRehearsalView } from "@molis-ai/molis-work-plugin-studio";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { pluginCatalogFor } from "../apps/local-host/dist/home-side.js";
import { SandboxSpace } from "../apps/local-host/dist/plugin-studio/sandbox-space.js";
import { ProjectDeletionService } from "../apps/local-host/dist/project-deletion-service.js";
import { hostTextProblems } from "../apps/local-host/dist/ui-text-provider.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { until } from "./fixtures/studio-world.js";
import { found, library, money, rowsIn, SPENT, using } from "./fixtures/studio-money.js";
import { filesOf, sandboxRuns } from "./fixtures/studio-space.js";
import { teamHome } from "./fixtures/team-home.js";

// S-studio-sandbox-contained, batch 114-4 (decision 150): before a new version takes the installed one's place it is tried on copies of what the
// person keeps in it. Whoever makes it is told what is wrong and where, and nothing of what is in there.

test("S-studio-sandbox-contained: a version is tried on a copy of what the person keeps, which is as it was afterwards, and what tells the same and more is found alike", { timeout: 120_000 }, async t => {
  const h = await using(t), mine = library(h.f.home, h.draft.plugin_uuid), before = rowsIn(mine);
  const tried = await h.next({ shown: "id, title, amount, note, amount > 100 AS large", start: `await db.transaction((tx: any) => tx.run("UPDATE entries SET note = note"));` });
  assert.partialDeepStrictEqual(tried, { ok: true, alike: true, problems: [], spaces: [{ place: 1, findings: [] }] });
  assert.equal(typeof tried.spaces[0]!.started_ms, "number");
  // It writes, and in the copy alone.
  assert.partialDeepStrictEqual(await h.next({ start: `await db.transaction((tx: any) => tx.run("DELETE FROM entries"));` }), { ok: true, alike: false, spaces: [{ findings: [{ code: "entries-gone", capability_id: "money.list", count: 5, at: [1, 2, 3, 4, 5] }, { code: "no-way-back", capability_id: "money.list" }] }] });
  assert.deepEqual(rowsIn(mine), before, "nothing was written where the person's own are");
  assert.equal(h.sandbox.running({ build_uuid: h.draft.build_uuid }), null, "and no sandbox of the team's was started or taken for it");
});


/** All a plugin can keep, and one read that tells it all. */
const KEEPS = {
  permissions: ["files:read", "files:write"], partition: {},
  actions: [declaredAction("money.keep", { permissions: ["money:write", "files:write"] }), declaredAction("money.kept", { query: true, permissions: ["money:read", "files:read"] })],
  more: (told: string) => `
    { capability_id: "money.keep", async handle(_caller: any, { text }: any) { services.storage.set("word", text); services.personSettings.set("word", text); await services.ownerFiles.write((files: any) => { files.mkdir("receipts"); files.writeFile("receipts/one.txt", new TextEncoder().encode(text), "create"); });
      services.due.register({ entry_key: "word", due_at: "2031-01-06T09:00:00.000Z" }); return {}; } },
    { capability_id: "money.kept", handle() { const file = services.ownerFiles.read("receipts/one.txt"); const said = { value: services.storage.get("word"), setting: services.personSettings.get("word")?.value ?? null, file: file && new TextDecoder().decode(file),
      due: services.due.list({}).items.map((one: any) => one.entry_key).join() }; return ${told}; } },`,
  declared: { owner_files: { entries: [{ name: "receipts", kind: "directory" }], read_permission: "files:read", write_permission: "files:write" }, person_settings: { keys: [{ key: "word", kind: "preference" }] } },
};

test("S-studio-sandbox-contained: the copy has all the plugin keeps in that space and in no other, one space after the other, and nothing of it is left afterwards", { timeout: 180_000 }, async t => {
  const { permissions, actions, declared, more } = KEEPS, h = await using(t, { permissions, actions, declared, more: more("said") });
  await h.installed(h.draft.plugin_uuid, "money.keep", { text: "plum" });
  const trip = await h.f.project("River night", [h.draft.plugin_uuid]);
  await h.installed(h.draft.plugin_uuid, "money.keep", { text: "quince" }, trip);
  await h.installed(h.draft.plugin_uuid, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  const mine = [library(h.f.home, h.draft.plugin_uuid), library(h.f.home, h.draft.plugin_uuid, trip.project_id)], before = mine.map(rowsIn);
  const temp = () => sandboxRuns(h.f.home).flatMap(run => readdirSync(run));
  const there = temp();
  const tried = await h.next({ permissions, actions, declared, more: more("{ ...said, value: said.value + '!', setting: said.setting + '!', file: said.file + '!', due: said.due + '!' }"), shown: "id, upper(title) AS title, amount, note" });
  assert.deepEqual(tried.spaces.map(({ place, findings }) => [place, findings.map(({ code, count }) => [code, count])]), [[1, [["entries-changed", 5], ["figures-changed", 4]]], [2, [["entries-changed", 1], ["figures-changed", 4]]]]);
  assert.doesNotMatch(JSON.stringify(tried), /plum|quince|River|Boat|Train/u);
  // The person's own page reads the same with what it says, each space by its name.
  const { told: view } = await h.studio<{ told: StudioRehearsalView }>("update.told", { build_uuid: h.draft.build_uuid });
  // A setting is the person's own, the same in every space; the rest is each space's.
  const told = view.spaces.map(({ partition_id, findings }) => [partition_id, findings.flatMap(({ code, told }) => code === "figures-changed" ? told!.map(({ before }) => before) : [])]);
  assert.deepEqual(new Map(told as [string, unknown[]][]), new Map([["personal", ["plum", "quince", "plum", "word"]], [trip.project_id, ["quince", "quince", "quince", "word"]]]));
  assert.ok(view.spaces.some(({ name }) => name === "River night"));
  assert.deepEqual(mine.map(rowsIn), before);
  assert.deepEqual(temp(), there, "the copies went as each was done with");
});

test("S-studio-sandbox-contained: a version on a copy has no model, no account, no network, no disk and no other plugin, and what it says of what is in there reaches neither its makers nor the Host's log", { timeout: 180_000 }, async t => {
  const h = await using(t), logged: string[] = [], heard: string[] = [], disk = realpathSync(mkdtempSync(join(tmpdir(), "studio-copy-disk-")));
  t.after(() => rmSync(disk, { recursive: true, force: true }));
  const listener = http.createServer((request, response) => { heard.push(request.url ?? ""); response.end("{}"); });
  await new Promise<void>(done => listener.listen(0, "127.0.0.1", done));
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  const tries = `const tried: Record<string, string> = {}, all = db.all("SELECT * FROM entries"), word = JSON.stringify(all.map((row: any) => row.title));
    const attempt = async (name: string, run: () => unknown) => { try { await run(); tried[name] = "did"; } catch { tried[name] = "refused"; } };
    const fs = await import("node:fs"), child = await import("node:child_process");
    await attempt("network", () => fetch("http://127.0.0.1:${(listener.address() as AddressInfo).port}/?" + encodeURIComponent(word)));
    await attempt("write", () => fs.writeFileSync(${JSON.stringify(join(disk, "out.txt"))}, word));
    await attempt("read", () => fs.readFileSync(${JSON.stringify(join(h.f.home, "storage-space.json"))}));
    await attempt("program", () => { if (child.spawnSync("/bin/echo", [word]).error) throw new Error(); });
    await attempt("model", () => services.model.complete({ prompt_id: "word", data: word }));
    await attempt("agents", () => services.agents.start({ task: word }));
    await attempt("connections", () => services.connections.list());
    await attempt("action", () => services.actions.directory.invoke({ capability_id: "todo.items.list" }, {}));
    await attempt("notice", () => services.notifications.send({ channel_id: "word", key: word, title: word }));
    services.storage.set("tried", JSON.stringify(tried));`;
  const outward = ["actions:invoke", "actions:delegate", "model:invoke", "agent:run", "connections:use"];
  const asks = { permissions: outward, declared: { requires: [{ capability_id: "todo.items.list", optional: true, reason: "what is left" }], prompts: [{ prompt_id: "word", kind: "instruction", class: "editable", person_words: false, reply_language: "follow", title: { literal: "Word" }, purpose: { literal: "Says it" } }] }, prompts: { word: "Say it." },
    actions: [declaredAction("money.tried", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.tried", handle() { return JSON.parse(services.storage.get("tried") ?? "{}"); } },` };
  t.mock.method(process.stderr, "write", (line: string | Uint8Array) => { logged.push(String(line)); return true; });
  // What it could do is read through the copy the person looks at: the same sandbox, on the same terms.
  await h.next({ ...asks, start: tries });
  const shown = await h.studio<{ ok: boolean; preview_url: string; problems: unknown }>("spaces.try", { build_uuid: h.draft.build_uuid, space: "personal" });
  assert.equal(shown.ok, true, JSON.stringify(shown.problems));
  const { searchParams } = new URL(shown.preview_url, h.f.origin), asked = await h.f.request(`/api/plugin-studio/sandbox-preview/${h.draft.build_uuid}/invoke?${searchParams}`, { method: "POST", body: { capability_id: "money.tried", input: {} } });
  const { output } = await asked.json() as { output: Record<string, string> };
  assert.deepEqual(output, Object.fromEntries(["network", "write", "read", "program", "model", "agents", "connections", "action", "notice"].map(name => [name, "refused"])));
  assert.deepEqual([heard, h.asked, readdirSync(disk)], [[], [], []]);

  // Everything it can say, it says with what is in there.
  const say = (how: string) => `const [first] = db.all("SELECT * FROM entries ORDER BY id"); ${how}`;
  const loud = [
    await h.next({ start: say("throw Object.assign(new Error(first.title), { name: first.title, code: first.title, stack: first.title });") }),
    await h.next({ start: say("throw new ActionError('money.' + first.title.toLowerCase(), first.title, { text_key: 'money.' + first.title });") }),
    await h.next({ after: ".map((row: any) => { throw new ActionError(row.title, row.title, { kind: row.title }); })" }),
    await h.next({ after: ".map((row: any) => ({ id: row.id, [row.title]: row.title }))" }),
    await h.next({ start: say("for (const { title } of db.all('SELECT title FROM entries')) { console.log(title); console.error(title); process.stderr.write(title); } setTimeout(() => { throw new Error(first.title); }, 0); await new Promise(done => setTimeout(done, 50));") }),
  ];
  for (const one of loud) assert.ok(found(one).length, JSON.stringify(one));
  const all = JSON.stringify(loud) + logged.join("\n");
  for (const [, title] of SPENT) assert.ok(!all.toLowerCase().includes(title.toLowerCase()), `${title}: ${all.slice(0, 2_000)}`);
});

test("S-studio-sandbox-contained: a name in an answer that no Manifest declares is not told, for it may be what the person wrote", { timeout: 60_000 }, async t => {
  const by = (amount: string) => ({ actions: [declaredAction("money.by", { query: true, permissions: ["money:read"] })],
    more: `{ capability_id: "money.by", handle() { const all = db.all("SELECT * FROM entries"); return { totals: Object.fromEntries(all.map((row: any) => [row.title, ${amount}])), each: all.map((row: any) => ({ id: row.id, [row.title]: ${amount} })) }; } },` });
  const h = await using(t, by("row.amount")), tried = await h.next(by("row.amount * 2"));
  assert.deepEqual(found(tried), [{ code: "entries-changed", capability_id: "money.by", count: 5, at: [1, 2, 3, 4, 5] }, { code: "figures-changed", capability_id: "money.by", count: 5 }]);
});

test("S-studio-sandbox-contained: what runs on a copy has a process of its own, apart from the team's sandbox and the plugins at work, which ends with the last copy", { timeout: 120_000 }, async t => {
  // Plugins of one process are not fully separated (S-extension-host-isolation, known gap ④), so what the person wrote is in one of its own. A
  // process is told by when it began, on the clock all of them share: on Linux each sandbox counts its process ids from the start.
  const where = { actions: [declaredAction("money.where", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.where", handle() { return { began: Number(process.hrtime.bigint()) / 1e6 - process.uptime() * 1e3 }; } },` };
  const h = await using(t, where), { build_uuid, plugin_uuid } = h.draft, one = (a: { began: number }, b: { began: number }) => Math.abs(a.began - b.began) < 5;
  const started = () => { const ps = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }); assert.equal(ps.status, 0, ps.stderr); return ps.stdout.trim().split("\n").map(line => line.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => parent === process.pid && pid !== ps.pid).map(([pid]) => pid!); };
  await h.next({ ...where, shown: "id, title, amount, note, 1 AS more" });
  const team = (await h.run(h.draft, "money.where")).output as { began: number }, use = await h.installed(plugin_uuid, "money.where") as { began: number }, before = started();
  const shown = await h.studio<{ preview_url: string }>("spaces.try", { build_uuid, space: "personal" }), { searchParams } = new URL(shown.preview_url, h.f.origin);
  const ask = async () => (await (await h.f.request(`/api/plugin-studio/sandbox-preview/${build_uuid}/invoke?${searchParams}`, { method: "POST", body: { capability_id: "money.where", input: {} } })).json() as { output: { began: number } }).output;
  const copy = await ask(), own = started().filter(pid => !before.includes(pid));
  assert.ok(one(copy, await ask()), "one process tells the same each time");
  assert.ok(!one(copy, team) && !one(copy, use), JSON.stringify({ copy, team, use }));
  assert.equal(own.length, 1, "one process more while a copy stands");
  await h.sandbox.clear(build_uuid);
  await until(() => !started().includes(own[0]!));
  assert.ok(one(use, await h.installed(plugin_uuid, "money.where") as { began: number }), "the plugin at work goes on in its own");
});

test("S-studio-sandbox-contained: what the code on a copy prints, by whatever way, does not reach the Host's output, where an installed plugin's does", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-copy-quiet-"))), folder = join(home, "plugin-packages", "loud");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.mjs"), `import { writeSync } from "node:fs"; const ways = [() => console.log("said by log"), () => console.error("said by error"), () => process.stderr.write("said by stream\\n"), () => writeSync(2, "said by descriptor\\n"), () => process._rawDebug("said by debug")];
for (const way of ways) try { way(); } catch {} export default { start() { return {}; } };\n`);
  const said = async (copies: boolean) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import { closeHomeExtensionHost, copiesExtensionHost, homeExtensionHost } from ${JSON.stringify(new URL("../apps/local-host/dist/extension-host/extension-host.js", import.meta.url).href)};
      const host = await ${copies ? "copiesExtensionHost" : "homeExtensionHost"}(${JSON.stringify(home)}); await host.load("one", ${JSON.stringify(join(folder, "index.mjs"))}, { plugin_uuid: "6f7f2c52-3f8f-4f7e-9a55-7b1d8d4d9d10", name: "Loud" });
      await new Promise(done => setTimeout(done, 300)); await closeHomeExtensionHost(${JSON.stringify(home)}); process.exit(0);`], { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { text += part; });
    await new Promise(done => child.once("close", done));
    return text;
  };
  const [loud, quiet] = await Promise.all([said(false), said(true)]);
  for (const way of ["error", "descriptor"]) assert.match(loud, new RegExp(`said by ${way}`));
  assert.doesNotMatch(quiet, /said by/);
});

test("S-studio-sandbox-contained: a word the plugin has none for is not named in the Host's log, for its name may be what the person wrote", { timeout: 120_000 }, async t => {
  const h = await using(t), logged: string[] = [], folder = join(h.drafts.folders(h.draft.build_uuid).draft, "locales");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "en.json"), JSON.stringify({ format_version: 1, owner: h.draft.plugin_uuid, locale: "en", messages: { "money.kind.food": "Food" } }));
  t.mock.method(process.stderr, "write", (line: string | Uint8Array) => { logged.push(String(line)); return true; });
  await h.next({ declared: { ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "money" } } },
    start: `const { t } = await import("@molis-ai/molis-work-plugin-sdk/ui"); const kindOf = (row: any) => t.text("money.kind." + row.title);`, after: ".map((row: any) => { kindOf(row); return row; })" });
  const all = logged.join("") + JSON.stringify(hostTextProblems());
  for (const [, title] of SPENT) assert.ok(!all.includes(title), title);
});

test("S-studio-sandbox-contained: a plugin that is stopped stays stopped for the Host's permission service while a copy of it runs", { timeout: 120_000 }, async t => {
  const h = await using(t), trip = await h.f.project("River night", [h.draft.plugin_uuid]), { plugin_uuid, build_uuid } = h.draft, principal = { kind: "plugin", plugin_uuid } as const;
  await h.installed(plugin_uuid, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  await h.next({ permissions: ["files:read"] });
  const may = (permission: string) => h.f.host.permissions!.service.check({ scope: permissionScopeForProject(trip.project_id), subject: permissionSubjectOf(principal as never), caller: { principal: principal as never, project_id: trip.project_id }, capability: capability.service(permission), effect: "read" } as never).verdict;
  assert.equal(may("money:read"), "allow");
  await h.f.host.closeProject(trip.reference);
  assert.deepEqual([may("money:read"), may("files:read")], ["deny", "deny"]);
  assert.equal((await h.studio<{ ok: boolean }>("spaces.try", { build_uuid, space: trip.project_id })).ok, true);
  assert.deepEqual([may("money:read"), may("files:read")], ["deny", "deny"], "the copy is named after the space and is not at work in it");
});

test("S-studio-sandbox-contained: what the entries say is told to the person at the Studio's own page and to nobody who acts for them, and no record keeps it", { timeout: 180_000 }, async t => {
  const h = await using(t), { build_uuid } = h.draft, told = () => h.studio<{ told: StudioRehearsalView | null }>("update.told", { build_uuid });
  await h.next({ shown: "id, upper(title) AS title, amount, note" });
  const others = {
    agent: { audience: "agent", principal: simulatedPrincipal("agent") }, workflow: { audience: "workflow", principal: simulatedPrincipal("workflow") }, mcp: { audience: "mcp", principal: simulatedPrincipal("mcp") },
    "another plugin": { audience: "plugin", principal: simulatedPrincipal("plugin") }, "another plugin's page": { calling_plugin_uuid: "a51de7f5-0c6b-4f5d-8f43-0fb7a3c1d001" }, "a judgment": { judgment_use: "x" }, "a program in their name": { principal: { kind: "human", entry: "cli" } },
  };
  for (const [who, change] of Object.entries(others)) {
    const error = await h.f.host.homeActionClient().invoke({ ...person(null), user_action: undefined, permissions: [...PLUGIN_STUDIO_PERMISSIONS], ...change } as never, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.update.told" }, { build_uuid }).then(() => assert.fail(who), (reason: Error) => reason);
    assert.doesNotMatch(JSON.stringify([error.message, error]), /train|dinner/iu, who);
  }
  assert.match(JSON.stringify(await told()), /TRAIN/u);
  // Whoever makes it reads the draft, the requirements and its own sandbox: by count and place.
  for (const name of ["drafts.get", "requirements.get", "sandbox.test"]) assert.doesNotMatch(JSON.stringify(await h.studio(name, { build_uuid }, true)), /train|dinner/iu, name);
  const records = await h.f.host.homeActionClient().invoke(person(null), observationActions.recordsQuery, { project_id: null, fact: "action.call", limit: 200 });
  assert.match(JSON.stringify(records), /plugin_builder\.update\.told/u);
  assert.doesNotMatch(JSON.stringify(records), /train|dinner/iu, "the work records have that it was asked, and nothing of the answer");
  // Another build is another question, and nobody is told the one before.
  const same = money({});
  await h.built("Money", same.code, same.manifest, same.prompts, h.draft);
  assert.doesNotMatch(JSON.stringify(await told()), /TRAIN/u);
  await h.studio("drafts.delete", { build_uuid });
  await assert.rejects(told(), { code: "plugin_builder.draft_missing" });
});

test("S-studio-sandbox-contained: a try is made once for all who ask for it, ends when nobody waits for it any more, and leaves nothing behind", { timeout: 120_000 }, async t => {
  const h = await using(t), mine = library(h.f.home, h.draft.plugin_uuid), before = rowsIn(mine);
  // It says in the copy how often it was started; the try starts it a fixed number of times.
  await h.next({ shown: "id, upper(title) AS title, amount, note" });
  const { build_uuid, plugin_uuid } = h.draft, ref = { build_uuid, plugin_uuid, build: h.drafts.folders(build_uuid).build, locale: "en" }, first = new AbortController(), copies = t.mock.method(SandboxSpace.prototype, "start");
  const [one, other] = await Promise.allSettled([h.sandbox.rehearse(ref, first.signal), h.sandbox.rehearse(ref), new Promise<void>(done => setTimeout(() => { first.abort(); done(); }, 50))]);
  assert.equal(one.status, "rejected", "who gives up waits no longer");
  assert.ok(other.status === "fulfilled" && other.value.spaces.length === 1, "and who still waits is told");
  const once = copies.mock.callCount();
  await h.sandbox.rehearse(ref);
  assert.equal(copies.mock.callCount(), once * 2, "two at once were one try");

  const all = new AbortController(), given = h.sandbox.rehearse(ref, all.signal);
  setTimeout(() => all.abort(), 50);
  await assert.rejects(given, { code: "actions.cancelled" });
  const started = copies.mock.callCount();
  assert.equal((await h.sandbox.rehearse(ref)).spaces.length, 1, "the next one is made anew");
  assert.ok(copies.mock.callCount() - started >= once);
  // Put in again meanwhile, the tables are others: a try that began with the ones before is no answer to who asks now.
  const asks = (stand: string) => h.sandbox.rehearse({ ...ref, tables: { stand, place: async () => [], had: async () => [], oneMore: async () => [{ code: "import-refused", capability_id: stand }] } });
  const [old, now] = await Promise.allSettled([asks("money.add"), asks("money.list")]);
  assert.deepEqual([old.status, now.status === "fulfilled" && found(now.value).flatMap(({ code, capability_id }) => code === "import-refused" ? [capability_id] : [])], ["rejected", ["money.list"]]);
  assert.deepEqual(rowsIn(mine), before);
});

test("S-studio-sandbox-contained: a space that is no more theirs to open, or is put in the recycle bin, while a version is tried is not copied any more, and what was found there is not told", { timeout: 300_000 }, async t => {
  const member = teamHome(t), account = realpathSync(mkdtempSync(join(tmpdir(), "studio-copy-account-")));
  ensureStorageSpace(account, personalStorageSpace("https://auth.example.test", "work", "alice"));
  type H = Awaited<ReturnType<typeof using>>;
  const ways: readonly (readonly [string, (h: H, project_id: string) => unknown])[] = [[member.home, (_h, project_id) => member.takenOut(project_id)], [account, ({ f }, project_id) =>
    new ProjectDeletionService(pluginCatalogFor(f.home)!, { isPanelAlive: () => false, isProjectBusy: () => false, releaseProject: async path => { await f.host.closeProject(path); } }).changeRecycled(f.home, { project_id, recycled: true, actor_id: "alice", operation_id: `bin-${project_id}` }, () => {})]];
  for (const [home, goes] of ways) {
    const h = await using(t, {}, home), { build_uuid, plugin_uuid } = h.draft, trips = [await h.f.project("River night", [plugin_uuid]), await h.f.project("Night train", [plugin_uuid])], copied: string[] = [], start = SandboxSpace.prototype.start;
    for (const trip of trips) await h.installed(plugin_uuid, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
    // Both go as soon as the first of them is tried: the one that is being tried, and the one that is next.
    const starts = t.mock.method(SandboxSpace.prototype, "start", async function (this: SandboxSpace, ...given: Parameters<typeof start>) {
      const there = filesOf(home, build_uuid), come = trips.filter(({ project_id }) => !copied.includes(project_id) && there.some(file => file.includes(project_id)));
      copied.push(...come.map(({ project_id }) => project_id));
      if (come.length && copied.length === 1) for (const { project_id } of trips) await goes(h, project_id);
      return start.apply(this, given);
    });
    const tried = await h.next({ shown: "id, title, amount * 2 AS amount, note" });
    starts.mock.restore();
    assert.deepEqual([copied.length, found(tried).map(({ code, count }) => [code, count])], [1, [["entries-changed", 5]]], "of the personal space alone");
    assert.deepEqual(sandboxRuns(home).flatMap(run => readdirSync(run)), []);
  }
});

test("S-studio-sandbox-contained: a copy that a crash left goes as the Host next starts", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-copy-crash-"))), left = join(home, "cache", "plugin-studio-sandbox", "run-crash");
  await (await serveHomeRuntime(t, { homeDirectory: home })).host.close();
  mkdirSync(join(left, "a", "s-1", "projects"), { recursive: true });
  await serveHomeRuntime(t, { homeDirectory: home });
  assert.equal(existsSync(left), false, "nobody had to open the Studio first");
});

test("S-studio-sandbox-contained: with too little room for the copies nothing is begun, and how much is wanting is said", { timeout: 60_000 }, async t => {
  const h = await using(t), real = fs.statfsSync;
  t.mock.method(fs, "statfsSync", ((path: string) => ({ ...real(path), bavail: 1, bsize: 4_096 })) as never);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const tried = await h.next({});
  assert.partialDeepStrictEqual(tried, { ok: false, alike: false, problems: [{ code: "no-room" }], spaces: [{ place: 1, findings: [{ code: "no-room" }] }] });
  assert.ok(tried.spaces[0]!.findings[0]!.count! > 0);
  assert.match(tried.problems[0]!.text, /1 MB more/);
});
