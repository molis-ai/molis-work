/**
 * S-27 for what the Assistant waits for when the Host is started again (120-4): a look goes on by the stored record of what that round was given and what the
 * conversation may do now, whichever is less. What the person took back meanwhile ends it for good. The whole Host is closed and opened on the same Home here.
 */
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ALL_AGENTS_SUBJECT_KEY } from "@molis-ai/molis-work-contracts/platform/permissions";
import { createPrologueConditionCheckers } from "../horizontal/agent-host/dist/adapters/prologue-checkers.js";
import { createHostPermissions, homePermissionServiceFor } from "../apps/local-host/dist/permission-host.js";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { AssistantActionPolicies } from "../horizontal/assistant/dist/assistant-requests.js";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { type Call, conversation, type Reply, until, waitFor } from "./fixtures/assistant-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { addProjectFolder, changeProjectDirectories, projectDefaultOf, projectFolderAt, readProjectDirectories, setProjectDefaultFolder, setProjectFolderAccess } from "./fixtures/project-directories-http.js";
import { toldNow } from "./fixtures/told-now.js";

const TODO = builtinPluginUuid("todo"), READS = JSON.stringify(["todo.items.get", TODO]), READER = JSON.stringify(["todo.item.subject.read", TODO]);
const PERSON = { principal: { kind: "human", entry: "workbench" }, project_id: null } as never;
/** As the permission service names an action, or that action on one object. */
const permissionOf = (key: string, ...object: string[]) => { const [capability_id, provider_id] = JSON.parse(key) as [string, string]; return `action:${JSON.stringify([provider_id, capability_id, ...object])}`; };
const watch = (id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input: { waits_for: "投影仪确认好", kind: "todo_item", id, states: ["done"] } } });
const arrived = (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)![1] } }], onFailure: "continue", reason: "投影仪" } });
/** Asks the to-do itself where it stands, at every look, as the round could with its own tool. */
const asks = (id: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.action-query", params: { tool: "read-capability", input: { capability_id: "todo.items.get", provider_id: TODO, input: { id } },
  status: { path: ["item", "status"], satisfied: ["done"], pending: ["open"] } } }], onFailure: "continue", reason: "投影仪" } });

async function world(t: Parameters<typeof conversation>[0], script: (id: () => string) => Reply[]) {
  let id = "";
  const c = await conversation(t, script(() => id), undefined, { plugins: [TODO] });
  let { f } = c;
  const call = async <T>(capability_id: string, input: object) => await f.host.actionClient(c.project.reference).invoke(await f.host.localPersonContext(c.project.reference), { capability_id, provider_id: TODO }, input) as T;
  id = (await call<{ item: { id: string } }>("todo.items.create", { title: "确认投影仪" })).item.id;
  await c.say("投影仪确认好就通知大家。");
  await c.stands(1, "waiting");
  const store = () => f.host.assistantStore!();
  return { ...c, call, store, restarts: async (meanwhile?: (home: string) => void) => { f = await c.restarts(meanwhile); }, done: () => call("todo.items.status", { id, status: "done" }),
    lets: (action: string, may: boolean) => store().setActionEnabled(LOCAL_PERSON_ACTOR_ID, action, may),
    told: () => toldNow(store().notices).flatMap(({ text }) => "key" in text ? [text.key] : []),
    plugin: async (on: boolean) => { await f.web[on ? "post" : "delete"](`/api/settings/projects/${encodeURIComponent(c.project.project_id)}/plugins`, { plugin_id: TODO, expected_revision: await projectPluginRevision(f.web, c.project.project_id) }); },
    answers: (service: ReturnType<typeof homePermissionServiceFor>, name: string, answer: "deny" | "ask" | "allow" | null, subjectKey = "assistant") => { service.applySync(PERSON, [{ kind: "answer", input: { scope: { kind: "home" }, subjectKey, capability: name, answer } }]); },
    service: () => f.host.permissions!.service, lists: () => f.web.get(`${c.at}/works`),
    quiet: (minutes = 2) => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + minutes * 60_000)) };
}

test("S-27 after the Host was started again a file is looked for in the folder that round was given, and the conversation goes on once it is there", { timeout: 300_000 }, async t => {
  const file = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]);
  await file.say("report.txt 到了就读一下。");
  await file.stands(1, "waiting");
  await file.restarts();
  await file.arrives("report.txt");
  assert.equal((await file.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "读到了。");
});

test("S-27 after the Host was started again a query is asked only by what that round was given", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => asks(id()), "等它勾掉。", "可以通知大家了。"]);
  await c.restarts();
  await c.done();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "可以通知大家了。");
});

test("S-27 C-09 what the person took back is out of what a wait was given for good: the query is asked no more after the Host was started again, also once they give it again", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => asks(id()), "等它勾掉。"]);
  await c.restarts();
  // Both before any look: what stands at the next one is as it was when the round began.
  c.lets(READS, false); c.lets(READS, true);
  await c.done();
  const last = await until("the look to be refused", async () => { const look = await c.look(); return look?.checker_error ? look : undefined; }, c.look, 90_000);
  assert.deepEqual([last.status, last.checker_error], ["unknown", "agent.collaboration_check_refused"]);
  assert.equal((await c.read()).rounds.length, 1, "nothing goes on");
});

for (const restarted of [false, true]) test(`S-27 C-09 a wait for a change is over as the person takes back what it is read with${restarted ? ", also after the Host was started again" : ""}: they are told, and giving it again does not bring it back`, { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => watch(id()), arrived, "等它勾掉。"]);
  await c.lists();
  if (restarted) await c.restarts();
  c.lets(READER, false);
  await until("the wait to be over", async () => (await c.waits()).length === 0);
  await until("the person to be told", () => c.told().includes("workbench.assistant-notice.waited-revoked"));
  // It is there until they have seen it, whatever they open, and nothing says that the work is done.
  await c.lists(); await new Promise(resolve => setTimeout(resolve, 400)); await c.lists();
  assert.deepEqual(c.told(), ["workbench.assistant-notice.waited-revoked"]);
  c.lets(READER, true);
  await c.done();
  await c.quiet();
  await until("nothing to be left of it", () => c.store().changeWaits.of(c.id()).length === 0);
  assert.equal((await c.read()).rounds.length, 1);
});

test("S-27 a plugin that is off is no permission taken back: what it keeps is not there yet, and the wait goes on once it is on again", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => watch(id()), arrived, "等它勾掉。", "可以通知大家了。"]);
  await c.done();
  await c.plugin(false);
  await c.restarts();
  // The Assistant is there by the time it answers.
  await c.read();
  await c.quiet();
  await until("it to be looked at while the plugin is off", () => c.store().changeWaits.of(c.id())[0]?.problem === "unreadable");
  assert.deepEqual([(await c.waits()).length, c.told()], [1, []]);
  await c.plugin(true);
  // It is tried again ten minutes after that.
  await c.quiet(11);
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "可以通知大家了。");
});

test("S-27 a plugin that is off while a query waits has not said anything yet, and the query goes on once it is on again", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => asks(id()), "等它勾掉。", "可以通知大家了。"]);
  await c.done();
  await c.plugin(false);
  await c.restarts();
  const last = await until("a look while it is off", async () => { const look = await c.look(); return /unavailable/iu.test(look?.note ?? "") ? look : undefined; }, c.look, 90_000);
  assert.deepEqual([last.status, last.checker_error], ["pending", undefined]);
  await c.plugin(true);
  assert.equal((await until("the conversation to go on", async () => { const view = await c.read(); return view.rounds[1]?.phase === "completed" ? view : undefined; }, c.look, 90_000)).rounds.length, 2);
});

test("S-27 C-09 what the person refused while no Host ran ends the wait as it starts again, and to be asked each time, a refusal of one object or the end of a standing yes ends none", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => watch(id()), arrived, "等它勾掉。"]), reader = permissionOf(READER);
  c.answers(c.service(), reader, "ask", ALL_AGENTS_SUBJECT_KEY); c.answers(c.service(), reader, null, ALL_AGENTS_SUBJECT_KEY);
  c.answers(c.service(), reader, "allow"); c.answers(c.service(), reader, null);
  c.answers(c.service(), permissionOf(READER, "another"), "deny");
  await c.quiet(); await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([(await c.waits()).length, c.told()], [1, []]);
  await c.restarts(home => c.answers(homePermissionServiceFor(home), reader, "deny"));
  await c.read();
  await until("the wait to be over", async () => (await c.waits()).length === 0);
  assert.ok(c.told().includes("workbench.assistant-notice.waited-revoked"));
});

for (const how of ["made read-only", "taken out"] as const) for (const restarted of [false, true]) test(`S-27 C-09 a folder that was ${how} and given again${restarted ? " after the Host was started again" : ""} is not looked in for a wait of before, also where another project has it as well`, { timeout: 300_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]), id = c.project.project_id, folder = join(c.f.home, "work"), other = join(c.f.home, "other"), beside = await c.f.createProject("Another", []);
  await mkdir(other);
  await addProjectFolder(c.f.web, beside.project_id, folder);
  await c.say("report.txt 到了就读一下。");
  await c.stands(1, "waiting");
  const { web } = restarted ? await c.restarts() : c.f;
  await setProjectDefaultFolder(web, id, other);
  if (how === "made read-only") { await setProjectFolderAccess(web, id, folder, "read"); await setProjectFolderAccess(web, id, folder, "read_write"); }
  else {
    await changeProjectDirectories(web, id, "remove", { workspace_id: (await projectFolderAt(await readProjectDirectories(web, id), folder)).workspace_id });
    await addProjectFolder(web, id, folder);
  }
  await c.arrives("report.txt");
  const last = await until("the look to be refused", async () => { const look = await c.look(); return look?.checker_error ? look : undefined; }, c.look, 90_000);
  assert.deepEqual([last.status, (await c.read()).rounds.length], ["unknown", 1]);
});

test("S-27 a folder made read-only in another project, or no longer the default one, is still looked in", { timeout: 300_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]), folder = join(c.f.home, "work"), other = join(c.f.home, "other"), beside = await c.f.createProject("Another", []);
  await mkdir(other);
  await addProjectFolder(c.f.web, beside.project_id, folder);
  await c.say("report.txt 到了就读一下。");
  await c.stands(1, "waiting");
  await setProjectFolderAccess(c.f.web, beside.project_id, folder, "read");
  await setProjectDefaultFolder(c.f.web, c.project.project_id, other);
  await c.arrives("report.txt");
  await until("the conversation to go on", async () => (await c.read()).rounds[1]?.phase === "completed", c.look, 90_000);
});

test("S-27 C-09 another project's default location that was taken out and added again is not looked in for a wait of before", { timeout: 300_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]), id = c.project.project_id, beside = await c.f.createProject("Another", []), other = join(c.f.home, "other");
  const theirs = projectDefaultOf(await readProjectDirectories(c.f.web, beside.project_id)).canonical_path;
  await mkdir(theirs, { recursive: true }); await mkdir(other);
  await setProjectDefaultFolder(c.f.web, id, theirs);
  await c.say("report.txt 到了就读一下。");
  await c.stands(1, "waiting");
  await setProjectDefaultFolder(c.f.web, id, other);
  await changeProjectDirectories(c.f.web, id, "remove", { workspace_id: (await projectFolderAt(await readProjectDirectories(c.f.web, id), theirs)).workspace_id });
  await addProjectFolder(c.f.web, id, theirs);
  await writeFile(join(theirs, "report.txt"), "HERE");
  await until("the look to be refused", async () => (await c.look())?.checker_error, c.look, 90_000);
  assert.equal((await c.read()).rounds.length, 1);
});

for (const restarted of [false, true]) test(`S-27 the project's own default location is looked in also once another folder is the default${restarted ? ", also after the Host was started again" : ""}`, { timeout: 300_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"], undefined, { own_location: true }), id = c.project.project_id, other = join(c.f.home, "other");
  const own = projectDefaultOf(await readProjectDirectories(c.f.web, id)).canonical_path;
  await mkdir(other);
  await c.say("report.txt 到了就读一下。");
  await c.stands(1, "waiting");
  const { web } = restarted ? await c.restarts() : c.f;
  await setProjectDefaultFolder(web, id, other);
  await writeFile(join(own, "report.txt"), "HERE");
  await until("the conversation to go on", async () => (await c.read()).rounds[1]?.phase === "completed", c.look, 90_000);
});

test("S-27 C-09 a team that is not reached yet, or for a moment not, has refused the Assistant nothing", t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "team-waits-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home, teamStorageSpace("https://auth.example.test", "work", "team"));
  const host = createHostPermissions(home, { partition: () => [], home: () => undefined } as never), policies = new AssistantActionPolicies(() => host.service);
  t.after(() => host.close());
  const refused = () => policies.refused("p1", READS);
  assert.equal(refused(), false, "as the Host starts");
  const status = { teamId: "team", readOnly: false, projectAccess: [{ projectId: "p1", role: "manager" }] };
  let current = true;
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() { if (!current) throw new Error("the account is being refreshed"); }, currentStatus: () => status, readStatus: async () => status } as never));
  assert.equal(refused(), false);
  current = false;
  assert.equal(refused(), false);
  const event = (capability: string, scopeKey = "home") => policies.concerns({ scopeKey, capability }, "p1", READS);
  assert.deepEqual([event(permissionOf(READS)), event(permissionOf(READS), "partition:p1"), event(permissionOf(READS), "partition:p2"), event(permissionOf(READS, "one")), event("service:somebody:else")], [true, true, false, false, false]);
});

/** A round that registers a wait on a query, and the looks at it, with what its conversation's owner keeps written here. */
async function registering({ kept = true }: { kept?: boolean } = {}) {
  const ref = { capability_id: "x.get", provider_id: "P" }, rows = new Set<string>(), now = { available: true, code: "actions.plugin_disabled", throws: false, offered: true };
  const view = () => ({ capability_id: "x.get", operation: "query", provider: { provider_id: "P" }, availability: { available: now.available, ...(now.available ? {} : { code: now.code }) }, action: { kind: "query", effect: "read", audiences: ["agent"], permissions: [] } });
  const client = { discover: async () => now.offered ? [view()] : [], discoverOne: async () => { if (now.throws) throw new Error("it is being started"); return now.offered ? view() : undefined; }, invoke: async () => ({ status: "done" }) };
  let hook: { handler(call: object): Promise<unknown> }, wait: object | undefined;
  const made = () => {
    const runtime = { waits: { list: () => wait ? [wait] : [], get: () => wait, subscribe: () => () => undefined }, hooks: { register: (one: typeof hook) => { hook = one; } } };
    const checks = createPrologueConditionCheckers({ runtime: () => runtime as never, online: () => true, project: async () => "p", owner: async () => undefined, round: async () => ({ started_at: new Date().toISOString(), frozen: { action_gateway: true } as never }),
      ports: { given: { keep: ({ run_id }, look) => { rows.add(run_id + JSON.stringify(look)); }, of: async ({ run_id }) => kept ? { may: look => rows.has(run_id + JSON.stringify(look)), offered: async () => now.offered, actions: { client: client as never }, assertCurrent: () => undefined, actor_id: "person" } : undefined } } });
    checks.open();
    return checks;
  };
  let checks = made();
  checks.remember("r", { session_id: "s", actions: { client } as never, gateway: true }, { subscribe: () => () => undefined } as never);
  const params = { tool: "read-capability", input: { ...ref, input: {} }, status: { path: ["status"], satisfied: ["done"] } }, scope = { kind: "board-step", board: "b", node: "n", generation: 1 };
  return { now, rows, restart: () => { checks = made(); },
    register: () => hook.handler({ toolName: "board-wait", origin: { run: "r", session: "s" }, input: { on: [{ kind: "external", checker: "molis.action-query", params }] } }),
    look: async () => { wait = { ref: { id: "w" }, state: "waiting", scope, run: { id: "r" }, session: { id: "s" }, on: [] }; const { status } = await checks.checkers.check({ wait: { ref: { id: "w" } }, scope, check: { checker: { id: "molis.action-query" }, params } } as never, new AbortController().signal).catch(() => ({ status: "unknown" })); return status; } };
}

test("S-27 a query is waited for also where its plugin was being started as the wait was registered; without a record, or for what that round was not given, a look after a restart is refused", async () => {
  const off = await registering();
  off.now.available = false;
  await off.register();
  assert.deepEqual([off.rows.size, await off.look()], [1, "pending"]);
  off.now.available = true;
  assert.equal(await off.look(), "satisfied");
  // An account or a server that is gone may never be there again: that is not told as "not yet".
  Object.assign(off.now, { available: false, code: "actions.connection_unavailable" });
  assert.equal(await off.look(), "unknown");
  const unsure = await registering();
  unsure.now.throws = true;
  assert.deepEqual([(await unsure.register() as { kind?: string }).kind, unsure.rows.size], ["deny", 0], "what the round could do cannot be told: it is asked to register again");
  const r = await registering();
  await r.register(); r.restart();
  assert.equal(await r.look(), "satisfied");
  r.now.offered = false;
  assert.equal(await r.look(), "pending", "nobody offers it just now");
  r.now.offered = true; r.rows.clear();
  assert.equal(await r.look(), "unknown", "the conversation may use it now, and that round was not given it");
  const others = await registering({ kept: false });
  await others.register();
  assert.equal(await others.look(), "satisfied", "while the Host remembers the round");
  others.restart();
  assert.equal(await others.look(), "unknown", "a session of anybody else's has no record");
});
