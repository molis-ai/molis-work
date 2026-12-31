/**
 * What a time a plugin keeps has the Assistant do is read, and handed in with one command of that plugin's own (`assistant.scheduled.run` with
 * `report`; S-task-grant-subjects). The Host, its permissions and the Assistant are the product's; the model's answers are the test's.
 */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_PROVIDER_ID, overviewReadAction, type PluginActionClient, PluginDefinition, PluginDueChange, PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_SCHEDULED_KIND, assistantScheduledActions, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_READ_PERMISSION, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { stillReadsBy } from "../apps/local-host/dist/agent-host-start-authority.js";
import { holdPartition } from "../apps/local-host/dist/partition-platform-services.js";
import { partitionPluginMembershipChanged } from "../apps/local-host/dist/partition-plugin-host.js";
import { shippedOwnerManifest } from "../apps/local-host/dist/host-surfaces.js";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import { LOCAL_OWNER_PERMISSIONS } from "@molis-ai/molis-work-app-local-host/testing";
import { ensureSystemAgentService } from "../apps/local-host/dist/system-agent-service.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const KEEPER = "5b0f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a61", NEIGHBOUR = "5b0f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a62", BYSTANDER = "5b0f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a63";
const REPORT = "report-round", TAKEN_BACK = { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" };
const action = (capability_id: string, operation: "command" | "query", more: Partial<ActionDefinition["action"]> = {}): ActionDefinition => ({ capability_id, operation, action: { title: capability_id, description: `Does ${capability_id}`,
  kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["user", "agent"], permissions: ["storage:private"], subject_kinds: [],
  ...(operation === "command" ? { scheduling: "concurrent" as const } : {}), input_schema: { type: "object" }, output_schema: { type: "object" }, ...more } });
const take = action("keeper.take", "command", { input_schema: { type: "object", properties: { slot: { type: "string", description: "SLOT_OF_THE_KEEPER" }, words: { type: "string", minLength: 1 } }, required: ["slot", "words"], additionalProperties: false } });
const note = action("keeper.note", "command"), look = action("keeper.look", "query");
const refused = [look, action("keeper.send", "command", { effect: "external_send" }), action("keeper.wipe", "command", { effect: "destructive" }), action("keeper.outside", "command", { external: true }),
  action("keeper.paid", "command", { execution: { cost: "metered" } }), action("keeper.private", "command", { audiences: ["user"] })];
/** Something of the person's own that asks every plugin for its permission by name, as Feed does, and one that tells of it through its own plugin. */
const mail = action("keeper.mail", "query", { explicit_plugin_permissions: ["feed:read"] }), digest = action("neighbour.digest", "query"), lookup = action("neighbour.lookup", "query");
/** Has a time come for whoever calls it. */
const ask = action("keeper.ask", "command");
const theirs = action("neighbour.take", "command"), lookNext = action("neighbour.look", "query", { input_schema: { type: "object", properties: { why: { type: "string" } }, required: ["why"] } });

interface Taken { readonly slot: string; readonly words: string; readonly principal: unknown; readonly audience: string }
/** One that keeps a time and takes what came of it, and one beside it. */
function keeping(taken: Taken[], woken: PluginDueChange[], given: { client?: PluginActionClient; due?: PluginDueClient; bystander?: PluginActionClient }): PluginDefinition[] {
  const of = (plugin_uuid: string, permissions: string[], actions: ActionDefinition[], start: PluginDefinition["start"]): PluginDefinition => ({ start, manifest: { plugin_uuid, name: "Keeper", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, permissions: permissions.map(permission => ({ permission, reason: "Keeps a time" })), actions,
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE kept (slot TEXT NOT NULL, words TEXT NOT NULL);" } } } });
  return [of(KEEPER, ["agent:run", "storage:private", "actions:invoke", "feed:read"], [take, note, mail, ask, ...refused], async context => {
    given.client = context.services!.actions!; given.due = context.services!.due!;
    const nothing = [note, ...refused].map(one => ({ ...one, handle: async () => ({}) }));
    return { onDue: async entry => { if (entry.change) woken.push(entry.change); return {}; }, actions: [...nothing, { ...mail, handle: async () => ({ said: "MAIL_BODY" }) }, { ...ask, handle: async () => {
      const { plugins } = await given.client!.invoke(assistantScheduledActions.behind, {});
      return { plugins, ...await given.client!.invoke(assistantScheduledActions.run, { request_id: "for-them", title: "Daily", text: "What changed?", report: { action: take.capability_id, input: { slot: "theirs" } } }) };
    } }, { ...take, handle: async (caller: ActionExecutionContext, input: unknown) => {
      await caller.beforeEffect();
      const { slot, words } = input as { slot: string; words: string };
      await context.services!.database!.transaction(tx => { tx.run("INSERT INTO kept (slot, words) VALUES (?, ?)", [slot, words]); });
      taken.push({ slot, words, principal: caller.principal, audience: caller.audience });
      return { kept: true };
    } }] };
  }), of(BYSTANDER, ["storage:private", "actions:invoke"], [], async context => { given.bystander = context.services!.actions!; return { actions: [] }; }),
  of(NEIGHBOUR, ["storage:private", "actions:invoke", "feed:read", KNOWLEDGE_READ_PERMISSION], [theirs, lookNext, digest, lookup], async context => ({ actions: [{ ...theirs, handle: async () => ({}) }, { ...digest, handle: async () => context.services!.actions!.invoke(mail, {}) }, { ...lookup, handle: async () => context.services!.actions!.invoke({ ...knowledgeActions.search, provider_id: KNOWLEDGE_PROVIDER_ID }, { query: "ZEBRATITLE" }) }, { ...lookNext, handle: async (_caller: ActionExecutionContext, input: unknown) => {
    const { why } = input as { why: string };
    if (why === "missing") throw new ActionError("neighbour.not_found", "No such thing", { kind: "not_found", text_key: "common.error.not-found" });
    if (why === "down") throw new ActionError("neighbour.down", "Out of reach", { kind: "unavailable", text_key: "common.error.unavailable" });
    if (why) throw new ActionError("actions.forbidden", "Refused by the neighbour", { text_key: "common.error.forbidden" });
    return {};
  } }] }))];
}

type Reply = (body: ModelWire) => string | { name: string; input: object } | Promise<string | { name: string; input: object }>;
async function until<T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) { const value = await read(); if (value) return value as NonNullable<T>; }
  throw new Error(`Never came: ${what}`);
}
const toolsOf = (body: ModelWire) => body.tools as { name: string; description: string; input_schema: { properties?: Record<string, unknown>; required?: string[] } }[];
const reads = (one: ActionDefinition, provider_id: string) => ({ name: "read-capability", input: { capability_id: one.capability_id, provider_id, input: {} } });
const lastResult = (body: ModelWire) => JSON.stringify(body.messages.at(-1));

async function world(t: TestContext, script: Reply[] = [], plugins: readonly string[] = []) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-hand-in-"))), seen: ModelWire[] = [], taken: Taken[] = [], woken: PluginDueChange[] = [], given: Parameters<typeof keeping>[2] = {};
  await recordingTextModel(t, home, async body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    seen.push(body);
    const next = await script.shift()?.(body) ?? "Done.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: keeping(taken, woken, given) } } });
  t.after(async () => { await f.close(); await f.host.close(); await rm(home, { recursive: true, force: true }); });
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const project = await f.createProject("Reports", plugins), by: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["agent:run", "storage:private"] };
  const offered = await f.host.inspectActions(by, project.reference);
  for (const one of [take, theirs]) assert.ok(offered.some(view => view.capability_id === one.capability_id), `${one.capability_id} is there`);
  const client = () => given.client!;
  const run = async (more: Partial<AssistantScheduledRunInput> = {}) => (await client().invoke(assistantScheduledActions.run, { request_id: "monday", title: "Daily", text: "What changed?", report: { action: take.capability_id, input: { slot: "mine" } }, ...more })).work_id;
  const read = async (work_id: string): Promise<AssistantScheduledWork> => (await client().invoke(assistantScheduledActions.read, { work_ids: [work_id], with_reply: true })).works[0]!;
  return { ...f, project, by, seen, taken, woken, given, run, read, over: (id: string) => until("the round to be over", async () => { const at = await read(id); return at.state === "running" ? undefined : at; }),
    works: async () => (await f.web.get<{ items: unknown[] }>(`/projects/${project.project_id}/api/assistant/works`)).items.length };
}

test("S-task-grant-subjects C-08 the round a plugin's time opened hands in with that one command, for the target the plugin named, and can change nothing else", { timeout: 120_000 }, async t => {
  const w = await world(t, [
    body => {
      const report = toolsOf(body).find(tool => tool.name === REPORT);
      assert.ok(report, "the round has the hand-in");
      assert.deepEqual([Object.keys(report.input_schema.properties!), report.input_schema.required], [["words"], ["words"]], "and is not told of the target");
      assert.ok(!JSON.stringify(body).includes("SLOT_OF_THE_KEEPER"));
      return { name: "change-capability", input: { capability_id: note.capability_id, provider_id: KEEPER, input: {} } };
    },
    body => { assert.doesNotMatch(lastResult(body), /"kept"/u); return { name: REPORT, input: { words: "Three things.", slot: "someone's" } }; },
    body => { assert.match(lastResult(body), /kept/u); return "Handed in."; },
  ]);
  const work_id = await w.run();
  assert.deepEqual(await w.over(work_id), { work_id, state: "succeeded", reply: "Handed in." });
  assert.deepEqual(w.taken, [{ slot: "mine", words: "Three things.", principal: { kind: "plugin", plugin_uuid: KEEPER }, audience: "agent" }], "taken as the plugin's own round, which its handler can tell from the Assistant's own calls");
  // What the person goes on to ask there is an ordinary round: nothing is left of the hand-in.
  await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id, text: "And yesterday?", request_id: "the-person-asks" });
  const next = await until("the person's round", () => w.seen[3]);
  assert.equal(toolsOf(next).some(tool => tool.name === REPORT), false);
});

test("S-task-grant-subjects C-08 a command of another plugin, one that sends, deletes, costs or reaches outside, and one that is not for Agents take no hand-in: nothing is opened", { timeout: 120_000 }, async t => {
  const w = await world(t);
  for (const one of [theirs, ...refused, action("keeper.nowhere", "command")]) await assert.rejects(w.run({ request_id: one.capability_id, report: { action: one.capability_id } }), { code: "actions.forbidden" }, one.capability_id);
  assert.deepEqual([w.seen.length, await w.works(), w.taken], [0, 0, []]);
});

for (const [what, takeBack] of [
  ["a kind of the person's own content is taken back from the plugin", async w => { await setServiceSwitch(w.host.permissions!.service, KEEPER, w.project.project_id, "feed:read", false); }],
  ["it is taken back and given again", async w => { for (const on of [false, true]) await setServiceSwitch(w.host.permissions!.service, KEEPER, w.project.project_id, "feed:read", on); }],
  ["the plugin may not run Agents any more", async w => { await setServiceSwitch(w.host.permissions!.service, KEEPER, w.project.project_id, "agent:run", false); }],
] satisfies [string, (w: Awaited<ReturnType<typeof world>>) => Promise<void>][]) test(`S-task-grant-subjects C-09 nothing is handed in once ${what} during the round`, { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const w: Awaited<ReturnType<typeof world>> = await world(t, [async () => { await gate.promise; return { name: REPORT, input: { words: "Late." } }; }, body => { assert.doesNotMatch(lastResult(body), /"kept"/u); return "The whole report."; }]);
  const work_id = await w.run();
  await until("the model to be asked", () => w.seen.length);
  await takeBack(w);
  gate.resolve();
  await until("the round to be over", async () => (await w.web.get<{ work: { state: string } }>(`/projects/${w.project.project_id}/api/assistant/works/${work_id}`)).work.state === "completed");
  assert.deepEqual(w.taken, []);
  // Its answer is in the conversation for the person; the plugin is not given it instead of what it could not hand in.
  if (what !== "the plugin may not run Agents any more") assert.deepEqual(await w.read(work_id), { work_id, state: "failed", reply: null, taken_back: true, problem: TAKEN_BACK });
});

test("S-task-grant-subjects C-09 what was handed in before something was taken back is marked as not to be kept; a Host that started since goes by what still stands", { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>(), w = await world(t, [() => ({ name: REPORT, input: { words: "From the mail." } }), async () => { await gate.promise; return "Handed in."; }]);
  const work_id = await w.run(), by = { permissions: ["feed:read", "storage:private"], ticks: [] };
  await until("the hand-in", () => w.taken.length);
  assert.equal(stillReadsBy(w.host, KEEPER, [], w.project.project_id, by), true);
  assert.deepEqual([NEIGHBOUR, BYSTANDER].map(other => stillReadsBy(w.host, KEEPER, [other], w.project.project_id, { ...by, shared: ["feed:read"] })), [true, false], "each of those it was written for by what they shared");
  await setServiceSwitch(w.host.permissions!.service, KEEPER, w.project.project_id, "feed:read", false);
  gate.resolve();
  assert.deepEqual(await w.over(work_id), { work_id, state: "failed", reply: null, taken_back: true, problem: TAKEN_BACK });
  assert.equal(stillReadsBy(w.host, KEEPER, [], w.project.project_id, by), false);
  assert.equal(stillReadsBy(w.host, KEEPER, [], "personal", { permissions: [], ticks: ["space:use:nowhere"] }), false);
});

test("S-task-grant-subjects C-09 a plugin turned off and on again in a project that is not open is given nothing of what was written for it there", { timeout: 120_000 }, async t => {
  const w = await world(t, [() => ({ name: REPORT, input: { words: "Handed in before." } }), () => "Handed in."]), work_id = await w.run(), at = w.project.project_id;
  assert.equal((await w.over(work_id)).state, "succeeded");
  await w.host.closeProject(w.project.reference);
  for (const on of [false, true]) partitionPluginMembershipChanged(w.home, KEEPER, at, on);
  await w.host.inspectActions(w.by, w.project.reference);
  assert.deepEqual(await w.read(work_id), { work_id, state: "failed", reply: null, taken_back: true, problem: TAKEN_BACK });
});

test("S-skill-delegation a time's round works by the Skills named for it that the Assistant may open by itself; naming a manual one opens nothing", { timeout: 120_000 }, async t => {
  const w = await world(t), pack = "d2e673f9-2677-4066-8adb-057019be3090", of = (skill_id: string, plugin_id = pack) => ({ source: { kind: "plugin" as const, plugin_id }, skill_id });
  const body = "Give a daily report to the day's changes";
  await w.over(await w.run({ skills: [of("work-report"), of("no-such-skill"), of("work-report", NEIGHBOUR)] }));
  assert.ok(JSON.stringify(w.seen[0]!.messages).includes(body), "put before the round whole");
  const skills = `/projects/${w.project.project_id}/api/skills`, { ref, settings_revision } = (await w.web.post<{ skills: SkillCatalogEntry[] }>(`${skills}/list`, {})).skills.find(one => one.ref.skill_id === "work-report")!;
  await w.web.post(`${skills}/set`, { install_id: ref.install_id, skill_id: ref.skill_id, scope: "home", expected_revision: settings_revision, state: "manual" });
  await w.over(await w.run({ request_id: "tuesday", skills: [of("work-report")] }));
  assert.ok(!JSON.stringify(w.seen.at(-1)!.messages).includes(body));
});

test("what a time's round looked up is told by its source: one that did not answer is told apart from one that may not be read, and a look-up that named something wrong blames nobody", { timeout: 120_000 }, async t => {
  const asked = (why: string) => ({ name: "read-capability", input: { capability_id: lookNext.capability_id, provider_id: NEIGHBOUR, input: { why } } });
  const w = await world(t, [() => asked("missing"), () => "Read.", () => asked("missing"), () => asked("forbidden"), () => "Read.", () => asked("forbidden"), () => asked(""), () => "Read.", () => asked("forbidden"), () => asked("down"), () => "Read."]);
  const reads = async (request_id: string) => {
    const work_id = await w.run({ request_id });
    await w.over(work_id);
    const { works } = await w.given.client!.invoke(assistantScheduledActions.read, { work_ids: [work_id], with_reads: true });
    return works[0]!.reads!.map(({ plugin_id, state }) => [plugin_id, state]);
  };
  assert.deepEqual([await reads("one"), await reads("two"), await reads("three"), await reads("four")], [[], [[NEIGHBOUR, "refused"]], [[NEIGHBOUR, "read"]], [[NEIGHBOUR, "failed"]]]);
});

test("S-partition-isolation the round a project's plugin had the Assistant do reads nothing of other projects, whatever the person ticked for the personal space", { timeout: 120_000 }, async t => {
  const look = { name: "read-capability", input: { capability_id: overviewReadAction.capability_id, provider_id: OVERVIEW_PROVIDER_ID, input: {} } };
  const w = await world(t, [() => look, () => "Read.", () => look, () => "Read."]), other = await w.createProject("Kitchen");
  await w.web.post("/api/settings/personal/cross-space", { join: other.project_id });
  await w.over(await w.run());
  assert.match(lastResult(w.seen[1]!), /forbidden/u);
  // The person asking there for themselves is as before.
  await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { text: "How is everything?", request_id: "the-person-asks" });
  assert.doesNotMatch(lastResult(await until("the person's round", () => w.seen[3])), /forbidden/u);
});

test("a plugin stops only the round its own time opened, and hears once how it ended without asking", { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>(), w = await world(t, [async () => { await gate.promise; return "Never read."; }]);
  t.after(() => gate.resolve());
  const work_id = await w.run(), stop = (id: string) => w.given.client!.invoke(assistantScheduledActions.stop, { work_id: id });
  w.given.due!.watch("ended", { subject: { plugin_uuid: KEEPER, kind: ASSISTANT_SCHEDULED_KIND, id: work_id }, quiet_ms: 200 });
  await until("the model to be asked", () => w.seen.length);
  assert.deepEqual(await stop("nobody's"), { stopped: false });
  assert.deepEqual(await stop(work_id), { stopped: true });
  assert.equal((await w.over(work_id)).state, "failed");
  assert.deepEqual([await stop(work_id), await until("the plugin to be woken", () => w.woken.length), w.taken], [{ stopped: false }, 1, []]);
});

test("while the person holds back what a project does by itself, a plugin hears of the end of what it had begun, and of nothing else it waits for", { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>(), w = await world(t, [async () => { await gate.promise; return "Done."; }]);
  t.after(() => gate.resolve());
  const work_id = await w.run(), subject = { plugin_uuid: KEEPER, kind: ASSISTANT_SCHEDULED_KIND, id: work_id }, due = w.given.due!;
  due.watch("ended", { subject, quiet_ms: 200, under_way: true });
  due.watch("next", { subject, quiet_ms: 200 });
  await until("the model to be asked", () => w.seen.length);
  const held = holdPartition(w.home, w.project.project_id, new Date(Date.now() + 3_600_000).toISOString());
  gate.resolve();
  assert.equal((await w.over(work_id)).state, "succeeded");
  await until("the plugin to be woken", () => w.woken.length);
  assert.deepEqual(due.list().items.map(({ entry_key, held_until }) => [entry_key, held_until]), [["next", held]]);
  holdPartition(w.home, w.project.project_id, null);
  await until("the other one, once it may", () => w.woken.length === 2);
});

test("U-01 C-11 what a plugin had written for another is read from only what that one may read too, and what the person has left alone is not read by it or through anybody else", { timeout: 120_000 }, async t => {
  const seen: string[] = [], look = (one: ActionDefinition, provider: string): Reply => body => { seen.push(lastResult(body)); return reads(one, provider); };
  /** Both ways to it, in one round each. */
  const round = (): Reply[] => [() => reads(mail, KEEPER), look(digest, NEIGHBOUR), body => { seen.push(lastResult(body)); return "Read."; }];
  const w = await world(t, [...round(), ...round(), ...round(), ...round()]), found = () => seen.splice(0).map(text => text.includes("MAIL_BODY"));
  const without = async (id: string) => (await w.over(id)).without;
  assert.deepEqual([await without(await w.run()), found()], [undefined, [true, true]]);
  assert.deepEqual([await without(await w.run({ request_id: "left alone", without: ["feed:read"] })), found()], [["feed:read"], [false, false]]);
  assert.deepEqual([await without(await w.run({ request_id: "bystander", for_plugins: [BYSTANDER] })), found()], [["feed:read"], [false, false]]);
  assert.deepEqual([await without(await w.run({ request_id: "neighbour", for_plugins: [NEIGHBOUR] })), found()], [undefined, [true, true]], "one that may read it itself takes nothing away");
});

test("U-01 C-11 a plugin that calls through the keeper is one it is written for, without the keeper saying so", { timeout: 120_000 }, async t => {
  const w = await world(t, [() => reads(mail, KEEPER), body => { assert.doesNotMatch(lastResult(body), /MAIL_BODY/u); return { name: REPORT, input: { words: "Nothing of the mail." } }; }]);
  const { plugins, work_id } = await w.given.bystander!.invoke(ask as ActionDefinition<object, { plugins: { plugin_id: string }[]; work_id: string }>, {});
  assert.deepEqual(plugins.map(one => one.plugin_id), [BYSTANDER]);
  const { state, reply, without } = await w.over(work_id);
  assert.deepEqual([state, reply, without, w.taken.map(one => one.words)], ["succeeded", "Done.", ["feed:read"], ["Nothing of the mail."]]);
});

test("S-memory-spaces U-01 C-11 what a plugin had written for another is given none of the person's memories, also as they go on there; what it had written for itself is", { timeout: 120_000 }, async t => {
  const w = await world(t), memory = bindActionClient(w.host.actionClient(w.project.reference), () => ({ ...w.by, permissions: LOCAL_OWNER_PERMISSIONS })), KEPT = ["CONCLUSIONS_FIRST", "METRIC_UNITS"];
  await memory.invoke(memoryActions.write, { spaces: ["*"], kind: "convention", text: KEPT[0]!, card_id: "system.assistant/conversation/working" });
  const marked = await memory.invoke(memoryActions.write, { spaces: ["*"], kind: "convention", text: KEPT[1]! });
  await memory.invoke(memoryActions.change, { memory_id: marked.memory!.memory_id, action: "always", always: true });
  const given = async (at: number) => { const round = JSON.stringify(await until("the round", () => w.seen[at])); return KEPT.filter(word => round.includes(word)); };
  await w.over(await w.run());
  assert.deepEqual(await given(0), KEPT);
  const work_id = await w.run({ request_id: "neighbour", for_plugins: [NEIGHBOUR] });
  await w.over(work_id);
  await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id, text: "Shorter, please.", request_id: "the-person-asks" });
  assert.deepEqual([await given(1), await given(2)], [[], []]);
  assert.ok(JSON.stringify(w.seen[2]).includes("for_other_plugins"), "told why nothing is kept there either: no switch of the person's is off");
});

test("S-task-grant-subjects C-09 what it is written for another by, taken back from that one during the round, ends the hand-in as well", { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>(), w = await world(t, [async () => { await gate.promise; return { name: REPORT, input: { words: "Late." } }; }]);
  const work_id = await w.run({ for_plugins: [NEIGHBOUR] });
  await until("the model to be asked", () => w.seen.length);
  for (const on of [false, true]) await setServiceSwitch(w.host.permissions!.service, NEIGHBOUR, w.project.project_id, "feed:read", on);
  gate.resolve();
  const { state, taken_back } = await w.over(work_id);
  assert.deepEqual([state, taken_back, w.taken], ["failed", true, []]);
});

test("C-11 what is left alone is not looked up either by a plugin the round asks, which the Host answers as the person", { timeout: 120_000 }, async t => {
  const seen: string[] = [], ask = (): Reply[] => [() => reads(lookup, NEIGHBOUR), body => { seen.push(lastResult(body)); return "Read."; }], script: Reply[] = [], w = await world(t, script, [FEED_PLUGIN_ID, INBOX_PLUGIN_ID]);
  const all = { ...w.by, permissions: [...LOCAL_OWNER_PERMISSIONS, ...[FEED_PLUGIN_ID, INBOX_PLUGIN_ID].flatMap(id => shippedOwnerManifest(id)!.permissions.map(one => one.permission))] };
  // Feed keeps what is put in: it may still be starting.
  await until("something to be found", async () => {
    const capture = (await w.host.inspectActions(all, w.project.reference)).find(view => view.capability_id === "inbox.capture" && view.availability.available);
    return capture && w.host.actionClient(w.project.reference).invoke(all, { capability_id: capture.capability_id, provider_id: capture.provider.provider_id } as never, { title: "ZEBRATITLE", body: "ZEBRABODY", request_id: "one" } as never).catch(() => undefined);
  });
  let round = 0;
  const found = async (more: Partial<AssistantScheduledRunInput>) => { script.push(...ask()); await w.over(await w.run({ request_id: `round-${round++}`, ...more })); return seen.at(-1)!.includes("ZEBRATITLE"); };
  await until("the index to have it", () => found({}));
  assert.equal(await found({ without: ["feed:read"] }), false);
});
