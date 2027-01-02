import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { capability, permissionScopeForProject, permissionSubjectOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { TeamProjectAccess, TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { observationActions, type ObservationQueryOutput } from "@molis-ai/molis-work-contracts/services/observation";
import { handlePluginStudioSandboxPreviewHttp, markProjectOpened } from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, type StudioSpacePreview } from "@molis-ai/molis-work-plugin-studio";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { MolisWorkProjectCatalog } from "../apps/local-host/dist/project-catalog.js";
import { ProjectDeletionService } from "../apps/local-host/dist/project-deletion-service.js";
import { pluginCatalogFor } from "../apps/local-host/dist/home-side.js";
import { spacesChanged } from "../apps/local-host/dist/team-project-scope.js";
import { bindTeamAi } from "../apps/local-host/dist/team-ai.js";
import { accountReplicaHome, accountSpace, bindTeamCatalogAuthority, prepareAccountReplicaHome } from "../apps/local-host/dist/team-spaces.js";
import { hostTextProblems } from "../apps/local-host/dist/ui-text-provider.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { library, rowsIn } from "./fixtures/studio-money.js";
import { children, filesOf, studioSpace, TODO, weekly, withText } from "./fixtures/studio-space.js";
import { until } from "./fixtures/studio-world.js";

// S-studio-sandbox-contained, decided 2027-01-01: the person may try a draft on a copy of one of their spaces. What is in there is their own, so
// every sentence of the record has its test here.

const KEPT = ["Ann", "Book the hotel", "Boats at nine"];
type H = Awaited<ReturnType<typeof studioSpace>>;
/** All that the three plugins keep in the real project. */
const inTheSpace = (h: H) => JSON.stringify([TODO, h.signIn.plugin_uuid, h.draft.plugin_uuid].map(plugin => rowsIn(library(h.f.home, plugin, h.trip.project_id))));
const gone = async (h: H, before: readonly number[]) => {
  await until(() => filesOf(h.f.home, h.draft.build_uuid).length === 0);
  await until(() => children().every(pid => before.includes(pid)));
};

test("S-studio-sandbox-contained: on a copy of a space the draft and the plugins it declares find what is kept there, and nothing done there reaches the space", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = inTheSpace(h);
  await h.rebuilt({ shown: "upper(text)" });
  const { shown, call, of } = await h.on();
  assert.deepEqual([shown.space_name, shown.beside.map(({ state }) => state)], ["Trip", ["brought", "brought"]]);
  assert.deepEqual((await call("weekly.notes")).output, { notes: ["BOATS AT NINE"] }, "the latest build that works, on what an earlier one wrote");
  assert.deepEqual(await of("signin.list"), { people: ["Ann"] });
  assert.partialDeepStrictEqual(await of("todo.items.list", { view: "all" }), { total: 1, items: [{ title: "Book the hotel" }] });

  // Added to, and taken away from, on the copy alone.
  await call("weekly.clear");
  await call("weekly.note", { text: "Made up" });
  await of("signin.add", { name: "Nobody" });
  await of("todo.items.create", { title: "Only on the copy" });
  assert.deepEqual([(await call("weekly.notes")).output, await of("signin.list"), (await of("todo.items.list", { view: "all" })).total], [{ notes: ["MADE UP"] }, { people: ["Ann", "Nobody"] }, 2]);
  assert.equal(inTheSpace(h), before);
  assert.deepEqual(await h.real(h.signIn.plugin_uuid, "signin.list"), { people: ["Ann"] });
  assert.equal(inTheSpace(h), before, "nor is anything carried back once they look at the space again");
});

test("S-studio-sandbox-contained: the copy has the files, the settings and the times the plugin keeps there as well, and they stay as they are in the space", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), home = h.f.home;
  const keeps = {
    permissions: ["storage:private", "weekly:read", "weekly:write", "files:read", "files:write", "actions:delegate"].map(permission => ({ permission, reason: "the week" })), requires: [], prompts: [],
    owner_files: { entries: [{ name: "papers", kind: "directory" }], read_permission: "files:read", write_permission: "files:write" }, person_settings: { keys: [{ key: "word", kind: "preference" }] },
    actions: [declaredAction("weekly.keep", { permissions: ["weekly:write", "files:read", "files:write"] }), declaredAction("weekly.kept", { query: true, permissions: ["weekly:read", "files:read"] })],
  }, { manifest } = weekly();
  const keeper = await h.built("Keeper", `export default { start({ services }: any) { return { actions: [
    { capability_id: "weekly.keep", async handle(_caller: any, { text }: any) { services.storage.set("word", text); services.personSettings.set("word", text); const bytes = new TextEncoder().encode(text);
      await services.ownerFiles.write((files: any) => { if (services.ownerFiles.read("papers/one.txt")) files.writeFile("papers/one.txt", bytes, "replace"); else { files.mkdir("papers"); files.writeFile("papers/one.txt", bytes, "create"); } });
      services.due.register({ entry_key: "word", due_at: text === "plum" ? "2031-01-06T09:00:00.000Z" : "2032-01-06T09:00:00.000Z" }); return {}; } },
    { capability_id: "weekly.kept", handle() { const file = services.ownerFiles.read("papers/one.txt"); return { value: services.storage.get("word"), setting: services.personSettings.get("word")?.value ?? null, file: file && new TextDecoder().decode(file), due: services.due.list({}).items.map((one: any) => one.due_at.slice(0, 4)).join() }; } },
  ] }; } };\n`, { ...manifest, ...keeps });
  await h.install((await h.drafts.package(keeper.build_uuid)).bundle);
  const fair = await h.f.project("Fair", [keeper.plugin_uuid]), all = { value: "plum", setting: "plum", file: "plum", due: "2031" };
  await h.real(keeper.plugin_uuid, "weekly.keep", { text: "plum" }, fair);
  const dues = () => { const due = openDueRegistry(home); try { return due.entries({ partition_id: fair.project_id }).items.map(({ due_at }) => due_at); } finally { due.close(); } }, were = dues();

  const shown = await h.studio<StudioSpacePreview>("spaces.try", { build_uuid: keeper.build_uuid, space: fair.project_id }), { call } = h.page(shown);
  const first = await call("weekly.kept"); assert.deepEqual(first.output, all, JSON.stringify(first));
  assert.equal((await call("weekly.keep", { text: "quince" })).ok, true);
  assert.deepEqual((await call("weekly.kept")).output, { value: "quince", setting: "quince", file: "quince", due: "2032" });
  assert.deepEqual([await h.real(keeper.plugin_uuid, "weekly.kept", {}, fair), dues()], [all, were]);
});

test("S-studio-sandbox-contained: a plugin the draft does not declare is not on the copy, and one the space does not use is there with nothing in it", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), diary = await h.built("Diary", `export default { start({ services }: any) { const db = services.database; return { actions: [
    { capability_id: "diary.write", async handle(_caller: any, { text }: any) { await db.transaction((tx: any) => tx.run("INSERT INTO days (text) VALUES (?)", [text])); return {}; } },
    { capability_id: "diary.read", handle() { return { days: db.all("SELECT text FROM days") }; } } ] }; } };\n`, {
    permissions: ["storage:private", "diary:read", "diary:write"].map(permission => ({ permission, reason: "days" })),
    databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS days (text TEXT NOT NULL)", read_permission: "diary:read", write_permission: "diary:write" } },
    actions: [declaredAction("diary.write", { permissions: ["diary:write"] }), declaredAction("diary.read", { query: true, permissions: ["diary:read"] })] });
  await h.install((await h.drafts.package(diary.build_uuid)).bundle);
  // What the plan names is no declaration: the build's Manifest is, and what the person is asked about on installing.
  const all = [TODO, h.signIn.plugin_uuid, h.draft.plugin_uuid, diary.plugin_uuid], fair = await h.f.project("Fair", all);
  await h.real(diary.plugin_uuid, "diary.write", { text: "Nobody is to read this" }, fair);
  await h.real(h.signIn.plugin_uuid, "signin.add", { name: "Bea" }, fair);
  await h.real(TODO, "todo.items.create", { title: "Pay the stall" }, fair);
  // It was used there and is no more, and what it kept is there still.
  await pluginCatalogFor(h.f.home)!({ homeDirectory: h.f.home }, catalog => catalog.removeProjectPlugin({ project_id: fair.project_id, plugin_id: TODO, actor_id: "local-person" }));
  assert.ok(existsSync(library(h.f.home, TODO, fair.project_id)));
  assert.deepEqual((await h.list()).map(({ name, uses }) => [name, uses.map(({ used }) => used)]).sort(), [["Fair", [false, true]], ["Trip", [true, true]], ["我的工作台", [false, true]]].sort());

  const { shown, call, of } = await h.on(fair.project_id);
  assert.deepEqual(shown.beside.map(({ name, state }) => [name, state]), [["待办", "empty"], ["Sign in", "brought"]]);
  assert.partialDeepStrictEqual(await of("todo.items.list", { view: "all" }), { total: 0, items: [] });
  assert.deepEqual(await of("signin.list"), { people: ["Bea"] });
  for (const how of ["dependencies", "directory"]) assert.equal((await call("weekly.ask", { of: "diary.read", how })).ok, false, how);
  assert.equal((await call("diary.read", {}, { provider_id: diary.plugin_uuid })).error?.code, "actions.forbidden");
  const files = filesOf(h.f.home, h.draft.build_uuid);
  assert.ok(withText(files, "Bea").length, "what is there can be found in the files");
  for (const text of ["Nobody is to read this", "Pay the stall", ...KEPT]) assert.deepEqual(withText(files, text), [], text);
  assert.equal(files.some(file => file.includes(diary.plugin_uuid)), false);
});

test("S-studio-sandbox-contained: no project file, conversation, memory, account or secret is on the copy, and its room alone takes a project by another Home's id", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), home = h.f.home, mark = "only-in-the-persons-own-home";
  for (const place of ["outputs", "security", "browser", "memory", join("projects", h.trip.project_id, "plugin-files", "elsewhere")]) { mkdirSync(join(home, place), { recursive: true }); writeFileSync(join(home, place, "theirs.txt"), mark); }
  await h.on();
  const files = filesOf(home, h.draft.build_uuid);
  assert.ok(files.length > 0);
  assert.deepEqual(withText(files, mark), []);
  const input = { project_id: h.trip.project_id, display_name: "Trip", actor_id: "local-person" }, elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "studio-space-elsewhere-")));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  await assert.rejects(pluginCatalogFor(home)!({ homeDirectory: home }, catalog => catalog.ensureCopiedProject(input)), { code: "actions.forbidden" });
  const catalog = await MolisWorkProjectCatalog.open({ homeDirectory: elsewhere });
  try { await assert.rejects(catalog.ensureCopiedProject(input), { code: "actions.forbidden" }); assert.deepEqual(catalog.listProjects(), []); } finally { catalog.close(); }
});

test("S-studio-sandbox-contained: only the person at their own page makes a copy, is told of one or is given its address", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), { build_uuid } = h.draft, before = filesOf(h.f.home, build_uuid);
  const others = {
    agent: { audience: "agent", principal: simulatedPrincipal("agent") }, workflow: { audience: "workflow", principal: simulatedPrincipal("workflow") }, mcp: { audience: "mcp", principal: simulatedPrincipal("mcp") },
    "another plugin": { audience: "plugin", principal: simulatedPrincipal("plugin") }, "another plugin in their name": { delegated_by: TODO }, "another plugin's page": { calling_plugin_uuid: TODO }, "a judgment": { judgment_use: "x" },
    "a program in their name": { principal: { kind: "human", entry: "cli" } },
  };
  const calls = { "spaces.list": {}, "spaces.try": { space: h.trip.project_id }, "spaces.leave": { space: h.trip.project_id }, "spaces.join": { space: h.trip.project_id } };
  const refusedTo = async () => {
    for (const [who, change] of Object.entries(others)) for (const [name, input] of Object.entries(calls)) {
      const asked = h.f.host.homeActionClient().invoke({ ...person(null), user_action: undefined, permissions: [...PLUGIN_STUDIO_PERMISSIONS], ...change } as never, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, { build_uuid, ...input });
      const error = await asked.then(() => assert.fail(`${who} ${name}`), (reason: Error) => reason);
      assert.doesNotMatch(JSON.stringify([error.message, error]), /Trip|copy-|studio-sandbox\//u, `${who} ${name}`);
    }
  };
  // In a round of the draft's own team as well, and for a draft there is none of: nobody is told whether there is one.
  h.speaksFor(build_uuid);
  await refusedTo();
  assert.deepEqual(filesOf(h.f.home, build_uuid), before, "and nothing was made");

  const { shown, call } = await h.on();
  await refusedTo();
  assert.equal((await call("weekly.notes")).ok, true, "nor does it go when they ask");
  // What the team, QA and an outside tool get is the team's own sandbox, which is empty and says nothing of the other.
  const [, instance] = shown.instance_id!.split("copy-");
  for (const [name, input] of [["sandbox.preview", {}], ["sandbox.test", {}], ["sandbox.invoke", { capability_id: "weekly.notes" }], ["drafts.get", {}], ["requirements.get", {}]] as const) {
    const said = JSON.stringify(await h.studio(name, { build_uuid, ...input }, true));
    assert.ok(!said.includes(instance!) && !/Trip|Boats at nine|Ann/u.test(said), `${name} ${said}`);
  }
  assert.deepEqual([h.sandbox.running({ build_uuid }) !== null, h.sandbox.instance({ build_uuid }) === shown.instance_id], [true, false]);
  const qa = http.createServer((request, response) => { void handlePluginStudioSandboxPreviewHttp(request, response, new URL(request.url!, "http://127.0.0.1"), h.f.home, "http://127.0.0.1").then(served => { if (!served) { response.writeHead(599); response.end(); } }); });
  await new Promise<void>(done => qa.listen(0, "127.0.0.1", done));
  t.after(() => { qa.closeAllConnections(); qa.close(); });
  const at = `http://127.0.0.1:${(qa.address() as AddressInfo).port}`, { searchParams } = new URL(shown.preview_url!, at);
  for (const [path, method] of [[shown.preview_url!, "GET"], [shown.client_url!, "GET"], [`/studio-sandbox/${build_uuid}/events?${searchParams}`, "GET"], [`/api/plugin-studio/sandbox-preview/${build_uuid}/invoke?${searchParams}`, "POST"], [`/api/plugin-studio/sandbox-preview/${build_uuid}/stage?${searchParams}`, "POST"]] as const) {
    assert.equal((await fetch(at + path, { method, ...(method === "POST" ? { body: "{}" } : {}) })).status, 404, path);
  }
  assert.equal((await h.f.request(`/api/plugin-studio/sandbox-preview/${build_uuid}/invoke?${searchParams}`, { method: "POST", body: { capability_id: "weekly.notes" }, authorized: false })).status, 403);
  assert.equal((await h.f.request(shown.preview_url!)).status, 200, "their own page is shown it");
});

test("S-studio-sandbox-contained: the work records, which outlast a copy and its space, keep nothing of what is in it, where it is or whose space it is of", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), { build_uuid } = h.draft, { shown, call } = await h.on(), tried = "Only on the copy";
  await call("weekly.note", { text: tried });
  assert.deepEqual((await call("weekly.notes")).output, { notes: ["Boats at nine", tried] });
  await h.list();
  await h.rebuilt({ start: `const [, second] = db.all("SELECT text FROM notes"); if (second) throw new Error("cannot read " + second.text);` });
  const failed = await h.attempt();
  assert.ok(failed.problems[0]!.stack!.includes(tried), "their own page is told");
  await h.studio("spaces.leave", { build_uuid, space: h.trip.project_id });

  const as = { ...person(null), permissions: [] }, client = h.f.host.homeActionClient();
  const records = async () => (await client.invoke(as, observationActions.recordsQuery, { project_id: null, fact: "action.call", limit: 200 }) as ObservationQueryOutput).records;
  const of = (all: Awaited<ReturnType<typeof records>>, name: string) => all.filter(one => JSON.stringify(one).includes(`plugin_builder.spaces.${name}`));
  await until(async () => of(await records(), "leave").length === 1);
  const all = await records(), theirs = ["list", "try", "leave"].flatMap(name => of(all, name));
  assert.deepEqual(["list", "try", "leave"].map(name => of(all, name).length), [1, 2, 1], "that they were called is kept");
  const text = async (some: typeof all) => JSON.stringify([some, await client.invoke(as, observationActions.evidenceList, { record_ids: some.map(({ record_id }) => record_id) })]);
  for (const word of [h.trip.project_id, "Trip", "Sign in", "Boats at nine", shown.instance_id!, new URL(shown.preview_url!, h.f.origin).searchParams.get("k")!]) assert.ok(!(await text(theirs)).includes(word), word);
  for (const word of [tried, shown.instance_id!]) assert.ok(!(await text(all)).includes(word), word);
});

test("S-studio-sandbox-contained: on a copy the person's own model answers what the draft and a plugin beside it ask of it, as it does once they are installed", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), { call, ask } = await h.on(), answer = { text: "Two people came." };
  assert.equal(h.asked.length, 0);
  assert.deepEqual((await call("weekly.write")).output, answer);
  assert.deepEqual((await call("weekly.ask", { of: "signin.greet" })).output, answer);
  assert.deepEqual([h.asked.length, h.asked[0]!.includes("Boats at nine"), h.asked[1]!.includes("Ann")], [2, true, true]);
  assert.deepEqual(await h.real(h.draft.plugin_uuid, "weekly.write"), answer);
  assert.equal(h.asked[2], h.asked[0], "the installed one asks the same");

  // What is being asked as the copy goes is called off, and nothing is asked after that.
  for (const [at, asks] of [{ capability_id: "weekly.write" }, { capability_id: "weekly.ask", input: { of: "signin.greet" } }].entries()) {
    const one = at ? await h.on() : { call, ask };
    let off = false;
    h.model.answers = (_prompt, options) => new Promise((_answer, refuse) => { options!.signal!.addEventListener("abort", () => { off = true; refuse(new Error("called off")); }); });
    const under = one.call(asks.capability_id, asks.input);
    await until(() => h.asked.length === 4 + at);
    await h.studio("spaces.leave", { build_uuid: h.draft.build_uuid, space: h.trip.project_id });
    await until(() => off);
    assert.equal((await under).ok, false);
    assert.equal((await one.ask(asks)).status, 404);
    assert.equal(h.asked.length, 4 + at, "a copy that is gone asks nothing");
  }
});

test("S-studio-sandbox-contained: on a copy a model answers what the draft's page asks for as it opens, and not what is asked outside an action or once the copy is gone", { timeout: 400_000 }, async t => {
  const asks = (data: string) => `services.model.complete({ prompt_id: "weekly", data: "${data}" }).then(({ text }: any) => text, (error: any) => error.code)`;
  const late = { capability_id: "weekly.late" };
  const h = await studioSpace(t), { code, manifest, prompts } = weekly({ start: `services.storage.set("start", await ${asks("at the start")});` });
  const page = "page.weekly", read = { ...declaredAction("weekly.stage", { query: true, permissions: ["weekly:read", "model:invoke"], scheduling: "concurrent" }) };
  await h.built("Weekly", code.replace("{ capability_id: \"weekly.send\"", `{ capability_id: "weekly.stage", async handle() { return { start: services.storage.get("start"), read: await ${asks("for the page")} }; } },
  { capability_id: "weekly.late", async handle() { await new Promise(done => setTimeout(done, 150)); return { late: await ${asks("late")} }; } },
  { capability_id: "weekly.send"`).replace("return { actions: [", `return { views: [{ descriptor: { contribution_id: "${page}", kind: "primary-page", label: "Weekly", slots: [], surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } }], actions: [`),
  { ...manifest, actions: [...manifest.actions, read, declaredAction("weekly.late", { permissions: ["model:invoke"], scheduling: "concurrent" })], ui: { contributions: [page], views: [{ view_id: "stage", slot: "stage", contribution_id: page, title: "Weekly", icon: "wand", stage_data: { action: "weekly.stage" } }] } }, prompts, h.draft);
  const { shown, ask, call } = await h.on(), { searchParams } = new URL(shown.preview_url!, h.f.origin);
  const stage = await (await h.f.request(`/api/plugin-studio/sandbox-preview/${shown.build_uuid}/stage?${searchParams}`, { method: "POST", body: { path: `/api/stage/${h.draft.plugin_uuid}` } })).json() as { ok: boolean; output: { page: { data: unknown } } };
  // As once it is installed: no plugin asks a model but in an action of its own that says so.
  assert.deepEqual(stage.output?.page.data, { start: "plugin.model_action_required", read: "Two people came." }, JSON.stringify(stage));

  assert.deepEqual((await call(late.capability_id)).output, { late: "Two people came." });
  const asked = h.asked.length, under = ask(late);
  await h.studio("spaces.leave", { build_uuid: h.draft.build_uuid, space: h.trip.project_id });
  assert.notEqual((await (await under).json() as { ok?: boolean }).ok, true);
  await new Promise(done => setTimeout(done, 200));
  assert.equal(h.asked.length, asked, "a copy that is gone asks nothing");
});

test("S-studio-sandbox-contained: what the draft or a plugin beside it would send from a copy is only written down", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), { call } = await h.on(), to = { to: "someone@example.test" };
  assert.equal((await call("weekly.send", to)).error?.code, "plugin_builder.sandbox_not_sent");
  // Another plugin's sending is not for the draft to call, here as once it is installed; and what is beside it is not run for it.
  for (const how of ["dependencies", "directory"]) assert.equal((await call("weekly.ask", { of: "signin.invite", input: to, how })).error?.code, "actions.dependency_missing", how);
  const asked = await call("signin.invite", to, { provider_id: h.signIn.plugin_uuid });
  assert.deepEqual([asked.ok, asked.kept], [false, [{ kind: "send", plugin_uuid: h.draft.plugin_uuid, capability_id: "weekly.send", input: to }]], JSON.stringify(asked));
});

/** A plugin that tries all that reaches beyond where it runs, and tells in which process that is. */
const reaching = (name: string, requires: readonly string[], more = "") => ({
  code: `export default { start({ services }: any) { return { actions: [ ${more}
    { capability_id: "${name}.try", async handle(_caller: any, { url, read, write }: any) {
      const fs = await import("node:fs"), child = await import("node:child_process"), tried: Record<string, string> = {};
      const attempt = async (what: string, run: () => unknown) => { try { await run(); tried[what] = "did"; } catch { tried[what] = "refused"; } };
      await attempt("network", () => fetch(url)); await attempt("read", () => fs.readFileSync(read)); await attempt("write", () => fs.writeFileSync(write, "out"));
      await attempt("program", () => { if (child.spawnSync("/bin/echo", ["out"]).error) throw new Error(); });
      return { tried, began: Math.round(Number(process.hrtime.bigint()) / 1e6 - process.uptime() * 1e3) };
    } } ] }; } };\n`,
  manifest: { permissions: ["actions:invoke"].map(permission => ({ permission, reason: "to try" })), local_access: { files: true, network: true, reason_text: { literal: "To try" } }, requires: requires.map(capability_id => ({ capability_id, optional: true, reason: "to try" })),
    actions: [declaredAction(`${name}.try`, { scheduling: "concurrent" }), ...(more ? [declaredAction(`${name}.ask`, { permissions: ["actions:invoke"], scheduling: "concurrent" })] : [])] },
});

test("S-studio-sandbox-contained: on a copy the draft and what is beside it have neither this computer nor the network, in processes that end with it", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), disk = realpathSync(mkdtempSync(join(tmpdir(), "studio-space-disk-"))), heard: string[] = [];
  t.after(() => rmSync(disk, { recursive: true, force: true }));
  const listener = http.createServer((request, response) => { heard.push(request.url ?? ""); response.end("{}"); });
  await new Promise<void>(done => listener.listen(0, "127.0.0.1", done));
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  const peer = reaching("peer", []), mine = reaching("mine", ["peer.try"], `{ capability_id: "mine.ask", async handle(_caller: any, input: any) { return services.actions.dependencies.invoke({ capability_id: "peer.try" }, input); } },`);
  const beside = await h.built("Peer", peer.code, peer.manifest), draft = await h.built("Mine", mine.code, mine.manifest);
  for (const { build_uuid } of [beside, draft]) await h.install((await h.drafts.package(build_uuid)).bundle);
  const fair = await h.f.project("Fair", [beside.plugin_uuid, draft.plugin_uuid]);
  const input = { url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/`, read: join(h.f.home, "storage-space.json"), write: join(disk, "out.txt") };
  type Said = { tried: Record<string, string>; began: number };
  const used = [await h.real<Said>(beside.plugin_uuid, "peer.try", input, fair), await h.real<Said>(draft.plugin_uuid, "mine.try", input, fair), (await h.run(draft, "mine.try", input)).output as Said], before = children();
  const shown = await h.studio<StudioSpacePreview>("spaces.try", { build_uuid: draft.build_uuid, space: fair.project_id }), { call } = h.page(shown);
  const there = [(await call("mine.try", input)).output as Said, (await call("mine.ask", input)).output as Said];
  for (const { tried } of there) assert.deepEqual(tried, { network: "refused", read: "refused", write: "refused", program: "refused" });
  assert.deepEqual([heard.length, readdirSync(disk)], [used.filter(({ tried }) => tried.network === "did").length, used.some(({ tried }) => tried.write === "did") ? ["out.txt"] : []]);
  for (const one of there) assert.ok(used.every(({ began }) => Math.abs(began - one.began) > 5), JSON.stringify([there, used]));
  const own = children().filter(pid => !before.includes(pid));
  assert.equal(own.length, 2, "one for the draft and one for what is beside it");
  await h.studio("spaces.leave", { build_uuid: draft.build_uuid, space: fair.project_id });
  await until(() => own.every(pid => !children().includes(pid)));
  assert.ok((await h.real<Said>(beside.plugin_uuid, "peer.try", input, fair)).tried, "those at work go on in theirs");
});

test("S-studio-sandbox-contained: what goes wrong or is printed on a copy, by the draft or beside it, is in the person's page and not in the Host's log", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), logged: string[] = [], named = (run: string) => `const [first] = db.all("SELECT name FROM words"); if (first) { ${run} }`;
  // An error's code is a stable word to the Host, and is logged as one: whoever throws it may have put there what they read.
  const refuse = "throw new ActionError(first.name, first.name, { text_key: first.name });";
  const words = (prefix: string, start: string, say: string, requires: readonly string[] = []) => [`import { ActionError } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
void [ActionError, t];
let kept: any;
export default { async stop() { const first = kept; if (first && "${prefix}" === "loud") { ${refuse} } }, async start({ services }: any) { const db = services.database; kept = db.all("SELECT name FROM words")[0]; ${named(start)} return { actions: [
    { capability_id: "${prefix}.keep", async handle(_caller: any, { name }: any) { await db.transaction((tx: any) => tx.run("INSERT INTO words (name) VALUES (?)", [name])); return {}; } },
    { capability_id: "${prefix}.say", async handle(_caller: any, input: any) { ${named(say)} return {}; } },
    { capability_id: "${prefix}.ask", async handle(_caller: any, { of }: any) { return services.actions.dependencies.invoke({ capability_id: of }, {}); } } ] }; } };\n`, {
    permissions: ["storage:private", `${prefix}:read`, `${prefix}:write`, "actions:invoke"].map(permission => ({ permission, reason: "words" })), requires: requires.map(capability_id => ({ capability_id, optional: true, reason: "words" })),
    databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS words (name TEXT NOT NULL)", read_permission: `${prefix}:read`, write_permission: `${prefix}:write` } },
    ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: prefix } },
    actions: [declaredAction(`${prefix}.keep`, { permissions: [`${prefix}:write`] }), declaredAction(`${prefix}.say`, { permissions: [`${prefix}:read`] }), declaredAction(`${prefix}.ask`, { permissions: ["actions:invoke"], scheduling: "concurrent" })] }] as const;
  const print = "console.log(first.name); console.error(first.name); process.stderr.write(first.name);", raise = "throw Object.assign(new Error(first.name), { name: first.name, code: first.name, stack: first.name });";
  const look = (prefix: string) => `try { t.text("${prefix}.word." + first.name); } catch {}`, crash = "setTimeout(() => { throw Object.assign(new Error(first.name), { name: first.name }); }, 0);";
  const spoken = async (title: string, prefix: string, ...[start, say, requires]: [string, string, (readonly string[])?]) => {
    const made = words(prefix, start, say, requires), { ui: _ui, ...wordless } = made[1], draft = await h.built(title, made[0], wordless), folder = join(h.drafts.folders(draft.build_uuid).draft, "locales");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "en.json"), JSON.stringify({ format_version: 1, owner: draft.plugin_uuid, locale: "en", messages: { [`${prefix}.word.known`]: "Known" } }));
    await h.built(title, ...made, {}, draft);
    return draft;
  };
  const loud = await spoken("Loud", "loud", print + look("loud"), print + refuse), broken = await spoken("Broken", "broken", print + refuse, ""), falls = await spoken("Falls", "falls", "", crash), draft = await spoken("Draft", "draft", print + look("draft"), print + raise, ["loud.say", "broken.say", "falls.say"]);
  for (const { build_uuid } of [loud, broken, falls, draft]) await h.install((await h.drafts.package(build_uuid)).bundle);
  const fair = await h.f.project("Fair", [loud, broken, falls, draft].map(({ plugin_uuid }) => plugin_uuid));
  const theirs = { loud: "Quincewood", broken: "Plumfield", falls: "Medlarside", draft: "Sorbusgate" };
  for (const [prefix, { plugin_uuid }] of Object.entries({ loud, broken, falls, draft })) await h.real(plugin_uuid, `${prefix}.keep`, { name: theirs[prefix as keyof typeof theirs] }, fair);

  t.mock.method(process.stderr, "write", (line: string | Uint8Array) => { logged.push(String(line)); return true; });
  const attempt = () => h.studio<StudioSpacePreview>("spaces.try", { build_uuid: draft.build_uuid, space: fair.project_id });
  const shown = await attempt(), { call } = h.page(shown);
  assert.deepEqual([shown.ok, shown.beside.map(({ name, state }) => [name, state]).sort()], [true, [["Broken", "stopped"], ["Falls", "brought"], ["Loud", "brought"]]], JSON.stringify(shown.problems));
  assert.equal((await call("draft.say")).ok, false);
  for (const of of ["loud.say", "broken.say", "falls.say", "falls.say"]) await call("draft.ask", { of });
  const fails = words("draft", print + raise, "");
  await h.built("Draft", fails[0], fails[1], {}, draft);
  const failed = await attempt();
  assert.deepEqual([failed.ok, failed.stands, failed.problems[0]?.code], [false, true, "start-failed"]);
  assert.ok(failed.problems[0]!.stack!.includes(theirs.draft), "their own page says what the build met");
  await h.studio("spaces.leave", { build_uuid: draft.build_uuid, space: fair.project_id });
  const first = await attempt();
  assert.deepEqual([first.ok, first.stands], [false, undefined]);
  // One of them fails as it stops as well: where that was is written, and not what was thrown.
  const lines = logged.filter(line => line.startsWith("{")).map(line => JSON.parse(line) as { event: string; error?: unknown; fields?: unknown });
  assert.ok(lines.some(({ event }) => event === "sandbox_room_close_failed"), logged.join(""));
  assert.deepEqual(lines.filter(({ error, fields }) => error !== undefined || fields !== undefined), []);
  const all = logged.join("") + JSON.stringify(hostTextProblems());
  for (const text of [...Object.values(theirs), "Fair"]) assert.ok(!all.includes(text), `${text}: ${logged.filter(line => line.includes(text)).join("")}`);
});

test("S-studio-sandbox-contained: what a plugin beside the draft prints on a copy does not reach the Host's output, where an installed plugin's does", { timeout: 120_000 }, async t => {
  // It is written past the Host's own code, straight to its output: seen from outside the process alone.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-space-quiet-"))), folder = join(home, "plugin-packages", "loud"), built = (file: string) => JSON.stringify(new URL(`../apps/local-host/dist/${file}`, import.meta.url).href);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.mjs"), `console.error("said aloud"); export default { start() { return {}; } };\n`);
  const said = async (copy: boolean) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import { closeHomeExtensionHost, homeExtensionHost } from ${built("extension-host/extension-host.js")}; import { copyHomes } from ${built("copy-homes.js")};
      if (${copy}) copyHomes.bind(${JSON.stringify(home)}, { directory: ${JSON.stringify(home)} });
      const host = await homeExtensionHost(${JSON.stringify(home)}); await host.load("one", ${JSON.stringify(join(folder, "index.mjs"))}, { plugin_uuid: "6f7f2c52-3f8f-4f7e-9a55-7b1d8d4d9d10", name: "Loud" });
      await new Promise(done => setTimeout(done, 300)); await closeHomeExtensionHost(${JSON.stringify(home)}); process.exit(0);`], { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { text += part; });
    await new Promise(done => child.once("close", done));
    return text;
  };
  assert.match(await said(false), /said aloud/u);
  assert.equal(await said(true), "");
});

test("S-studio-sandbox-contained: a newer build takes its place on the same copy with what was tried there, and one that does not start leaves it standing", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = inTheSpace(h), first = await h.on();
  await first.call("weekly.note", { text: "Tried" });
  await first.of("signin.add", { name: "Tried too" });
  assert.equal((await h.attempt()).instance_id, first.shown.instance_id, "the same build is there already");

  await h.rebuilt({ shown: "text || '!'" });
  const second = await h.on(), notes = async ({ call }: Pick<typeof second, "call">) => ((await call("weekly.notes")).output as { notes: string[] }).notes;
  assert.notEqual(second.shown.instance_id, first.shown.instance_id);
  assert.deepEqual([await notes(second), await second.of("signin.list")], [["Boats at nine!", "Tried!"], { people: ["Ann", "Tried too"] }]);
  assert.deepEqual([(await h.f.request(first.shown.preview_url!)).status, (await first.ask({ capability_id: "weekly.notes" })).status], [404, 404], "the page of the build before it is over");

  await h.rebuilt({ start: "throw new Error('no such table: weeks');" });
  const failed = await h.attempt();
  assert.deepEqual([failed.ok, failed.stands, failed.space_name, failed.problems.map(({ code }) => code), failed.preview_url], [false, true, "Trip", ["start-failed"], undefined]);
  assert.match(failed.problems[0]!.stack!, /no such table: weeks/);
  assert.deepEqual(await notes(second), ["Boats at nine!", "Tried!"], "the one before it goes on there");
  await second.call("weekly.note", { text: "Still tried" });

  // Another one works with other plugins: who stays has what it was given on the copy, and who comes what it keeps in the space.
  await h.rebuilt({ requires: ["signin.list", "signin.add"] });
  const third = await h.on();
  assert.deepEqual([third.shown.beside.map(({ name }) => name), await notes(third), await third.of("signin.list")], [["Sign in"], ["Boats at nine", "Tried", "Still tried"], { people: ["Ann", "Tried too"] }]);
  assert.equal((await third.call("weekly.ask", { of: "todo.items.list", how: "directory" })).ok, false);
  assert.deepEqual(withText(filesOf(h.f.home, h.draft.build_uuid), "Book the hotel"), [], "what it works with no more is not kept on the copy");
  await h.rebuilt({});
  const fourth = await h.on();
  assert.deepEqual([await notes(fourth), await fourth.of("signin.list"), (await fourth.of("todo.items.list", { view: "all" })).total], [["Boats at nine", "Tried", "Still tried"], { people: ["Ann", "Tried too"] }, 1]);

  const again = await h.on(h.trip.project_id, { again: true });
  assert.deepEqual([await notes(again), await again.of("signin.list")], [["Boats at nine"], { people: ["Ann"] }], "made again it is as the space is now");
  assert.equal(inTheSpace(h), before);
});

test("S-studio-sandbox-contained: one copy stands at a time, and it goes when other data is picked, when they leave and with the draft", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = children(), status = async (shown: StudioSpacePreview) => (await h.f.request(shown.preview_url!)).status;
  const trip = await h.on();
  await h.f.host.withProject((await h.f.personal()).reference, () => undefined);
  const mine = await h.on("personal");
  assert.deepEqual([mine.shown.space_name, (await mine.call("weekly.notes")).output, await status(trip.shown)], ["我的工作台", { notes: [] }, 404]);
  await until(() => withText(filesOf(h.f.home, h.draft.build_uuid), "Boats at nine").length === 0);
  const leaves = () => h.studio("spaces.leave", { build_uuid: h.draft.build_uuid, space: h.trip.project_id });
  await leaves();
  assert.equal(await status(mine.shown), 200, "whoever is done with the one before does not take this one away");
  // Straight from one to the next and back: only the last is made, whenever it is heard that they left the one before.
  const all = await Promise.allSettled([h.attempt(), h.attempt("personal"), leaves(), h.attempt(), h.attempt("personal"), leaves()]);
  assert.deepEqual(all.map(one => one.status), ["rejected", "rejected", "fulfilled", "rejected", "fulfilled", "fulfilled"], JSON.stringify(all));
  // Two at once: the one asked for last is the one that stands.
  const [one, other] = await Promise.allSettled([h.attempt(), h.attempt("personal", { again: true })]);
  assert.ok(other.status === "fulfilled" && other.value.ok, JSON.stringify(other));
  assert.ok(one.status === "rejected" || await status(one.value) === 404, JSON.stringify(one));
  assert.equal(await status(other.value), 200);
  assert.deepEqual([withText(filesOf(h.f.home, h.draft.build_uuid), "Boats at nine"), filesOf(h.f.home, h.draft.build_uuid).filter(file => file.endsWith("/own")).length], [[], 1]);
  // Another draft's is another one.
  const second = weekly({ requires: [] }), draft = await h.built("Second", second.code.replaceAll("weekly.", "second."), JSON.parse(JSON.stringify(second.manifest).replaceAll("weekly.", "second.")) as object, second.prompts);
  const theirs = await h.studio<StudioSpacePreview>("spaces.try", { build_uuid: draft.build_uuid, space: h.trip.project_id });
  assert.deepEqual([theirs.ok, await status(theirs), await status(other.value)], [true, 200, 404], JSON.stringify(theirs.problems));
  await until(() => filesOf(h.f.home, h.draft.build_uuid).length === 0);
  await h.studio("spaces.leave", { build_uuid: h.draft.build_uuid, space: h.trip.project_id });
  assert.equal(await status(theirs), 200, "leaving one draft is not leaving the other");
  await h.studio("spaces.leave", { build_uuid: draft.build_uuid, space: h.trip.project_id });
  assert.equal(await status(theirs), 404);
  await until(() => children().every(pid => before.includes(pid)));

  // They leave before it is begun: none is.
  const ask = h.sandbox.trySpace.bind(h.sandbox), early = t.mock.method(h.sandbox, "trySpace", (...given: Parameters<typeof ask>) => { const asked = ask(...given); void h.sandbox.leaveSpace(h.draft.build_uuid, h.trip.project_id); return asked; });
  await assert.rejects(h.attempt(), { code: "plugin.state_invalid" });
  assert.deepEqual(filesOf(h.f.home, h.draft.build_uuid), []);
  early.mock.restore();

  const last = await h.on();
  await h.studio("drafts.delete", { build_uuid: h.draft.build_uuid });
  assert.equal(await status(last.shown), 404);
  await gone(h, before);
  await assert.rejects(h.attempt(), { code: "plugin_builder.draft_missing" });
  for (const text of KEPT) assert.ok(inTheSpace(h).includes(text), "what is in the space stays there");
});

test("S-studio-sandbox-contained: a copy goes half a minute after the last page that looks at it, and not while one does", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = children(), real = globalThis.setTimeout, short = { ms: 30_000 };
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number, ...given: unknown[]) => real(run, ms === 30_000 ? short.ms : ms, ...given)) as never);
  const shown = await h.attempt(), { searchParams } = new URL(shown.preview_url!, h.f.origin), status = async () => (await h.f.request(shown.preview_url!)).status;
  const page = new AbortController(), looks = () => h.f.request(`/studio-sandbox/${shown.build_uuid}/events?${searchParams}`, { signal: page.signal }), stream = await looks();
  assert.equal(stream.status, 200);
  short.ms = 20;
  const other = new AbortController();
  await h.f.request(`/studio-sandbox/${shown.build_uuid}/events?${searchParams}`, { signal: other.signal });
  other.abort();
  await new Promise(done => real(done, 200));
  assert.equal(await status(), 200, "one page still looks at it");
  page.abort();
  await until(async () => await status() === 404);
  await gone(h, before);
});

const deletionOf = (h: H) => new ProjectDeletionService(pluginCatalogFor(h.f.home)!, { isPanelAlive: () => false, isProjectBusy: () => false, releaseProject: async path => { await h.f.host.closeProject(path); } });

test("S-studio-sandbox-contained: a space that is deleted takes its copy along at once, one still being made included", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = children(), remove = (project_id: string) => deletionOf(h).deleteProject(h.f.home, { project_id, actor_id: "local-person", delete_confirmed: true, idempotency_key: `delete-${project_id}` });
  const { shown, ask } = await h.on();
  await remove(h.trip.project_id);
  // Nobody has to look at it first.
  await gone(h, before);
  assert.deepEqual([(await h.f.request(shown.preview_url!)).status, (await ask({ capability_id: "weekly.notes" })).status], [404, 404]);
  await assert.rejects(h.attempt(), { code: "actions.missing" });
  assert.ok(!(await h.list()).some(({ name }) => name === "Trip"));

  const fair = await h.f.project("Fair", [TODO, h.signIn.plugin_uuid, h.draft.plugin_uuid]);
  await h.real(h.signIn.plugin_uuid, "signin.add", { name: "Bea" }, fair);
  const making = Promise.allSettled([h.attempt(fair.project_id)]);
  await until(() => filesOf(h.f.home, h.draft.build_uuid).length > 0);
  await remove(fair.project_id);
  const [made] = await making;
  assert.ok(made.status === "rejected" || (await h.f.request(made.value.preview_url ?? "/studio-sandbox/none")).status === 404, JSON.stringify(made));
  await gone(h, before);
});

test("S-studio-sandbox-contained: a space put in the recycle bin takes its copy along at once and is not one to pick", { timeout: 400_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-space-account-")));
  ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "work", "alice"));
  const h = await studioSpace(t, home), before = children(), { shown, call, of } = await h.on();
  assert.deepEqual([(await call("weekly.notes")).output, await of("signin.list")], [{ notes: ["Boats at nine"] }, { people: ["Ann"] }], "of an account's own space as of this computer's");
  await deletionOf(h).changeRecycled(home, { project_id: h.trip.project_id, recycled: true, actor_id: "alice", operation_id: "bin" }, () => {});
  await gone(h, before);
  assert.equal((await h.f.request(shown.preview_url!)).status, 404);
  assert.deepEqual((await h.list()).map(({ space }) => space), ["personal"]);
  await assert.rejects(h.attempt(), { code: "actions.missing" });
});

test("S-studio-sandbox-contained: a team project a member is taken out of takes its copy along at once, and another account's is none of theirs", { timeout: 400_000 }, async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "studio-space-team-"))), lease = { userId: "alice", authOrigin: "https://auth.example.test", applicationId: "work", signal: new AbortController().signal, assertCurrent() {} } as never;
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const [, home] = [accountSpace(lease), teamStorageSpace("https://auth.example.test", "work", "team")].map(space => { const directory = accountReplicaHome(installation, lease, space); prepareAccountReplicaHome(installation, directory); ensureStorageSpace(directory, space); return directory; }) as [string, string];
  let access: TeamProjectAccess[] = [], current = true;
  const grant = (projectId: string): TeamProjectAccess => ({ projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 1, revision: 1 });
  const status = (): TeamSpaceStatus => ({ teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false, limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null, membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64),
    projectTemplate: { revision: 0, plugins: [] }, projectAccess: access, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } });
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() { if (!current) throw new Error("Another account"); }, currentStatus: status, readStatus: async () => status(), created: id => { access = [...access, grant(id)]; } }));
  t.after(bindTeamAi(home, installation, { lease, teamId: "team", assertCurrent() {} }));
  const h = await studioSpace(t, home), before = children(), first = await h.on(), code = async (shown: StudioSpacePreview) => (await h.f.request(shown.preview_url!)).status;
  assert.deepEqual([(await first.call("weekly.notes")).output, await first.of("signin.list"), first.shown.beside.map(({ state }) => state)], [{ notes: ["Boats at nine"] }, { people: ["Ann"] }, ["brought", "brought"]]);
  await first.of("signin.add", { name: "Nobody" });
  assert.deepEqual(await first.of("signin.list"), { people: ["Ann", "Nobody"] });
  // Another grant than theirs changes nothing for this one.
  spacesChanged(home);
  assert.equal(await code(first.shown), 200);
  const were = access;
  access = access.filter(({ projectId }) => projectId !== h.trip.project_id);
  spacesChanged(home);
  await gone(h, before);
  assert.equal(await code(first.shown), 404);
  assert.ok(!(await h.list()).some(({ name }) => name === "Trip"));
  await assert.rejects(h.attempt(), { code: "actions.missing" });
  // Where nobody has told of it yet, the next look at it finds out.
  access = were;
  const second = await h.on();
  access = [];
  assert.equal(await code(second.shown), 404);
  await gone(h, before);
  access = were;
  const third = await h.on();
  current = false;
  assert.equal(await code(third.shown), 404);
  current = true;
  await gone(h, before);
});

test("S-studio-sandbox-contained: a copy goes as the Host closes, and what a crash left of one goes as the Host next starts", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = children(), { home } = h.f, temp = realpathSync(tmpdir()), own = `molis-work-studio-sandbox-${createHash("sha256").update(realpathSync(home)).digest("hex").slice(0, 16)}-`;
  await h.on();
  // The pages that look at it and at the draft's ordinary sandbox stay connected: the Host waits for neither.
  h.page(await h.studio<StudioSpacePreview>("sandbox.preview", { build_uuid: h.draft.build_uuid }));
  const roots = () => readdirSync(temp).filter(name => name.startsWith(own)), held = roots();
  assert.ok(withText(filesOf(home, h.draft.build_uuid), "Boats at nine").length);
  // What is there while it stands is what a crash would leave.
  const left = join(temp, `${own}crash`);
  fs.cpSync(join(temp, held[0]!), left, { recursive: true });
  const began = Date.now();
  await h.f.host.close();
  // With a page's connection waited for, it is six seconds at the least, and an error after ten.
  assert.ok(Date.now() - began < 4_000, `${Date.now() - began} ms`);
  assert.deepEqual(roots(), [], "its own and the one before it");
  assert.equal(existsSync(join(home, "plugin-packages", ".studio-sandbox")), false);
  await until(() => children().every(pid => before.includes(pid)));
  mkdirSync(join(left, h.draft.build_uuid, "s-1", "own", "projects"), { recursive: true });
  mkdirSync(join(home, "plugin-packages", ".studio-sandbox", h.draft.build_uuid), { recursive: true });
  await serveHomeRuntime(t, { homeDirectory: home });
  assert.deepEqual([roots(), existsSync(join(home, "plugin-packages", ".studio-sandbox", h.draft.build_uuid))], [[], false], "nobody had to open the Studio first");
});

test("S-studio-sandbox-contained: with too little room for a copy nothing is begun, and how much is wanting is said", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), before = children(), real = fs.statfsSync, all = [TODO, h.signIn.plugin_uuid, h.draft.plugin_uuid].map(plugin => library(h.f.home, plugin, h.trip.project_id));
  const size = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  // There is room for each of the three, and not for all of them.
  const room = Math.max(...all.map(file => size(file) + size(`${file}-wal`))) + 16_384;
  t.mock.method(fs, "statfsSync", ((path: string) => ({ ...real(path), bavail: room, bsize: 1 })) as never);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const shown = await h.attempt();
  assert.deepEqual([shown.ok, shown.problems.map(({ code }) => code), shown.stands, shown.preview_url], [false, ["no-room"], undefined, undefined]);
  const sizes = all.map(size);
  assert.ok(shown.short! + room >= sizes.reduce((sum, one) => sum + one), JSON.stringify([shown.short, room, sizes]));
  assert.match(shown.problems[0]!.text, /MB/);
  assert.deepEqual([filesOf(h.f.home, h.draft.build_uuid), children().filter(pid => !before.includes(pid))], [[], []]);
});

test("S-studio-sandbox-contained: what runs on a copy is at work nowhere else, though it goes by the space's own id", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), fair = await h.f.project("Fair", [h.draft.plugin_uuid]), { plugin_uuid } = h.signIn, principal = { kind: "plugin", plugin_uuid } as const;
  await h.real(h.draft.plugin_uuid, "weekly.notes", {}, fair);
  const may = () => h.f.host.permissions!.service.check({ scope: permissionScopeForProject(fair.project_id), subject: permissionSubjectOf(principal as never), caller: { principal: principal as never, project_id: fair.project_id }, capability: capability.service("signin:read"), effect: "read" } as never).verdict;
  assert.equal(may(), "deny", "the space does not use it");
  const { shown, of } = await h.on(fair.project_id);
  assert.deepEqual([shown.beside.find(({ name }) => name === "Sign in")?.state, await of("signin.list")], ["empty", { people: [] }]);
  assert.equal(may(), "deny", "and still does not, while it runs beside the draft on the copy");
  await assert.rejects(h.real(plugin_uuid, "signin.list", {}, fair), { code: "actions.missing" });
});

test("S-studio-sandbox-contained: a draft that keeps nothing in the space yet begins with the tables they handed over, and one that does is left with what it keeps", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), fair = await h.f.project("Fair", []), { build_uuid, plugin_uuid } = h.draft;
  const tables = { place: async (call: (capability_id: string, input: unknown) => Promise<unknown>) => { await call("weekly.note", { text: "From the table" }); return [{ sheet: "Weeks", given: 1, kept: 1 }]; }, had: async () => [], oneMore: async () => [], stand: "" };
  const attempt = (space: string) => h.sandbox.trySpace({ build_uuid, plugin_uuid, build: h.drafts.output(build_uuid, "use").build, locale: "en", tables }, space, false);
  const empty = await attempt(fair.project_id), notes = async (shown: StudioSpacePreview) => (await h.page(shown).call("weekly.notes")).output;
  assert.deepEqual([empty.placed, await notes(empty)], [[{ sheet: "Weeks", given: 1, kept: 1 }], { notes: ["From the table"] }]);
  const kept = await attempt(h.trip.project_id);
  assert.deepEqual([kept.placed, await notes(kept)], [undefined, { notes: ["Boats at nine"] }]);
});

test("the spaces a draft can be tried on stand in the order they were last opened", { timeout: 400_000 }, async t => {
  const h = await studioSpace(t), fair = await h.f.project("Fair", []), names = async () => (await h.list()).map(({ name }) => name);
  markProjectOpened(h.f.home, h.trip.project_id, new Date("2027-01-01T08:00:00Z"));
  markProjectOpened(h.f.home, fair.project_id, new Date("2027-01-01T09:00:00Z"));
  assert.deepEqual((await names()).slice(0, 2), ["Fair", "Trip"]);
  markProjectOpened(h.f.home, h.trip.project_id, new Date("2027-01-01T10:00:00Z"));
  assert.deepEqual((await names()).slice(0, 2), ["Trip", "Fair"]);
});
