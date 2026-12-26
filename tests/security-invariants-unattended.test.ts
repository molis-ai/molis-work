import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, defineSearchEntriesAction, isSearchEntriesSource, isSubjectReader, LOCAL_PERSON_ACTOR_ID, type ActionAccount, type ActionCallContext, type ActionDefinition, type ActionReference, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import { CHARACTER_PLUGIN_ID, characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PRESENTATION_OVERVIEW_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/platform/presentation";
import { TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { PluginDefinition, PluginManifest, PluginStartContext, UnattendedCoverage, UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeIntegrationRegistry, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import { listActionAccounts, resolveActionAccount, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w, type AutoView, type RunSummary, type RunView } from "@molis-ai/molis-work-plugin-workflows";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { pluginPagesFor } from "../apps/local-host/dist/plugin-page-authority.js";
import { pluginUnattendedFor } from "../apps/local-host/dist/plugin-unattended.js";
import { invokeProjectReviewManagement } from "../apps/local-host/dist/project-review-entry.js";
import { openForReading, readingCaller } from "../apps/local-host/dist/unattended-reading.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel, wireText } from "./fixtures/recording-text-model.js";
import { DESK_PROVIDER, deskAction, deskRef, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// S-unattended-work (docs/system/security-invariants/S-unattended-work.md): what a person let run with nobody there, on a real Host with the real
// Workflows plugin. Every refusal below asserts that the step it is about never ran.
// Concurrent, so that one that takes long keeps nothing else in the project waiting.
const NOTE = deskAction("note", [], { scheduling: "concurrent" }), SECOND = deskAction("second", []), LEAFLET = deskAction("leaflet", [], { effect: "external_send" });
const TODO = builtinPluginUuid("todo"), RISK = builtinPluginUuid("risk");
const start = { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } };

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 20))) {
    const found = await read();
    if (found) return found;
    assert.ok(Date.now() < end, what);
  }
}

async function desk(t: TestContext, options: Parameters<typeof openWorkflowsHome>[1] = {}) {
  const s = await openWorkflowsHome(t, { targets: [NOTE, SECOND, LEAFLET], ...options });
  const due = () => runningPartitionPlatformServices(s.home)!.due.entries({ partition_id: s.projectId }).items.filter(entry => entry.plugin_id === WORKFLOWS_PLUGIN_ID && entry.entry_key.startsWith("start:"));
  const auto = async (id: string) => (await s.ok<{ auto: AutoView | null }>("GET", `/workflows/${id}`)).auto, runs = async (id: string) => (await s.ok<{ items: RunSummary[] }>("GET", `/workflows/${id}/runs`)).items;
  /** What the page asks the platform's card for, and what the card shows. */
  const asks = async (id: string) => ({ action: w.autoOpen.capability_id, request_id: (await s.ok<{ request: string }>("GET", `/workflows/${id}/auto`)).request + ":skip:do" });
  const read = async (id: string) => (await s.grantCard({ operation: "read", ...await asks(id) })).body;
  const allow = async (id: string, shown?: unknown) => s.grantCard({ operation: "allow", ...await asks(id), shown: shown ?? (await read(id)).shown, request_key: randomUUID() });
  /** Its time comes. */
  const fire = async () => { const [next] = due(); assert.ok(next, "nothing is due"); await runningPartitionPlatformServices(s.home)!.timer.fire(new Date(Date.parse(next.due_at) + 1000)); };
  const revoke = async () => {
    const page = await fetch(s.origin + "/api/settings/authorizations", { headers: { origin: s.origin, "x-molis-work-control-token": s.controlToken } });
    const { entries } = await page.json() as { entries: { owner: string; id: string; expected: string; title: string; scope: string[] }[] }, row = entries.find(entry => entry.owner === "unattended-work")!;
    await s.web.post("/api/settings/authorizations", { owner: row.owner, id: row.id, expected: row.expected, kind: "revoke" });
    return row;
  };
  return { ...s, due, auto, runs, asks, read, allow, fire, revoke };
}

test("S-unattended-work a workflow runs at its time only once the person turned it on from the platform's card, and then as itself, not as the person", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上记一笔", [deskStep(NOTE)], start);
  assert.deepEqual([(await s.auto(workflow_id))?.on, s.due()], [false, []], "writing down a time turns nothing on");
  const card = await s.read(workflow_id);
  assert.deepEqual([card.title, card.lines], ["早上记一笔", [{ group: "changes", provider: "台面", title: NOTE.action.title }]]);
  assert.deepEqual((await s.allow(workflow_id, card.shown)).body, { decided: true });
  assert.equal((await s.auto(workflow_id))?.on, true);
  await s.fire();
  const run = await until(async () => (await s.runs(workflow_id))[0], "a run begins");
  assert.equal((await s.settled(run.run_id)).run.state, "done");
  assert.equal(run.by?.kind, "time");
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, `workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`, "workflow", WORKFLOWS_PLUGIN_ID]]);
  // Their press is good for one write, and all of turning it on is in that one.
  assert.deepEqual(s.log(w.autoOpen.capability_id).map(row => row.ok), [true]);
  // The Host never called anything as the person for it.
  assert.ok(s.log(w.begin.capability_id).every(row => row.actor_id === `workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}` && row.audience === "workflow"));
});

test("S-unattended-work work of two plugins that goes by the same id is two pieces of work: each is turned on, and taken back, by itself", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上记一笔", [deskStep(NOTE)], start), { service } = s.host.permissions!, other = testPluginUuid("other");
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" } } as never, stands = () => service.listGrantsSync({ capabilityPrefix: "run:" }).filter(row => row.effect === "allow");
  await service.recordActionGrant(person, { scope: { kind: "partition", partitionId: s.projectId }, subjectKey: `workflow:${other}:${workflow_id}`, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid: other, version: "v1", uses: [], asks: [] } });
  assert.equal((await s.auto(workflow_id))?.on, false, "the other's is not this one's");
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  assert.deepEqual([(await s.auto(workflow_id))?.on, stands().map(row => row.subjectKey).sort()], [true, [`workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`, `workflow:${other}:${workflow_id}`].sort()]);
  await service.revoke(person, stands().find(row => row.subjectKey.startsWith(`workflow:${other}:`))!.grantId);
  assert.equal((await s.auto(workflow_id))?.on, true, "nor is it taken back with it");
});

test("S-unattended-work nothing but the platform's card turns it on: not another page, the project's approvals, the command line, or a card that showed something else", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上记一笔", [deskStep(NOTE)], start), asks = await s.asks(workflow_id), { shown } = await s.read(workflow_id), allow = { operation: "allow", ...asks, shown, request_key: "press" };
  for (const headers of [{ "x-molis-plugin-page": "" }, { "x-molis-context-page": "", "x-molis-plugin-page": "" }, {}] as Record<string, string>[])
    for (const body of [allow, { operation: "read", ...asks }]) assert.equal((await s.grantCard(body, headers)).status, 403, JSON.stringify(headers));
  assert.equal((await s.grantCard(allow, undefined, (await s.createProject("别处")).project_id)).status, 403);
  for (const body of [{ ...allow, more: true }, { ...allow, operation: "decide" }, { operation: "allow", ...asks }]) assert.equal((await s.grantCard(body)).body.code, "actions.input_invalid", JSON.stringify(body));
  assert.equal((await s.grantCard({ ...allow, shown: { ...shown, uses: [] } })).body.code, "actions.conflict");
  // A command of the same plugin that is no such one is not let through this door, nor this one through the door for letters.
  assert.notEqual((await s.grantCard({ ...allow, action: w.autoClose.capability_id })).status, 200);
  assert.notEqual((await s.card({ operation: "read", ...asks })).status, 200);
  const approvals = `/projects/${s.projectId}/api/project-approvals`, offer = await s.web.post<{ reference: never }>(approvals + "/request", { action: { capability_id: w.autoOpen.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, request_id: asks.request_id });
  const decide = { reference: offer.reference, choice_id: "open", request_key: "press-2" };
  await assert.rejects(s.web.post(approvals + "/decide", decide), { code: "actions.forbidden" });
  await assert.rejects(invokeProjectReviewManagement(s.host, s.project.reference, "decide", decide, randomUUID()), { code: "actions.forbidden", text_key: "workbench.project.error.grant-card-only" });
  // What it does changed after the card was read.
  await s.ok("POST", `/workflows/${workflow_id}`, { steps: [deskStep(NOTE), deskStep(SECOND)] });
  assert.notEqual((await s.grantCard(allow)).status, 200);
  assert.deepEqual([(await s.auto(workflow_id))?.on, s.due(), s.host.permissions!.service.listGrantsSync({ capabilityPrefix: "run:" })], [false, [], []]);
});

test("C-08 S-irreversible-callers S-unattended-work a letter waits for the person each time, and an action that came to send or delete is not done by itself", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上发传单", [deskStep(NOTE), deskStep(LEAFLET)], start);
  const card = await s.read(workflow_id);
  assert.deepEqual(card.lines.map((line: { group: string }) => line.group), ["changes", "asks"]);
  await s.allow(workflow_id, card.shown);
  const [grant] = s.host.permissions!.service.listGrantsSync({ capabilityPrefix: "run:" });
  const { uses, asks } = grant!.coverage as unknown as UnattendedCoverage;
  assert.deepEqual([uses.map(use => use.action.capability_id), asks], [[NOTE.capability_id], [deskRef(LEAFLET)]], "what sends can be seen, to say that it waits, and is no part of what it may do");
  await s.fire();
  const run = await until(async () => (await s.runs(workflow_id))[0], "a run begins");
  assert.deepEqual((await s.settled(run.run_id)).run.steps.map(step => step.state), ["done", "waiting"]);
  // Nobody was looking: the platform tells the person, once.
  const told = () => (withPersonNotices(s.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === WORKFLOWS_PLUGIN_ID);
  // The notice is written after the run stands: wait for it, then see that it is the only one.
  await until(() => told().length > 0, "the person is told");
  assert.deepEqual(told().map(row => [row.partition_id, row.channel_id, row.level, row.content.text, row.content.open]), [[s.projectId, "waits", "gentle",
    { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.auto.notice.waits", args: [{ name: "title", kind: "text", text: "早上发传单" }] }, { surface: WORKFLOWS_PLUGIN_ID, id: workflow_id, title: "早上发传单", project_id: s.projectId }]]);
  // The kernel refuses it to such a caller whatever the caller says it holds.
  const itself: ActionCallContext = { actor_id: `workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`, audience: "workflow", principal: { kind: "workflow", workflow_id: `${WORKFLOWS_PLUGIN_ID}:${workflow_id}` }, project_id: s.projectId, permissions: [], allowed_actions: [deskRef(LEAFLET)] };
  await assert.rejects(s.client.invoke(itself, deskRef(LEAFLET), { title: "传单" }), { code: "actions.person_required" });
  assert.deepEqual(s.reached.map(row => row.capability_id), [NOTE.capability_id]);

  await s.ok("POST", `/workflows/runs/${run.run_id}/stop`);
  assert.deepEqual(told(), [], "stopped: nothing waits for the person any more");
  for (const effect of ["external_send", "destructive"] as const) {
    s.reoffer([{ ...NOTE, action: { ...NOTE.action, effect } }, LEAFLET]);
    await s.fire();
    const next = await until(async () => { const found = (await s.runs(workflow_id))[0]!; return found.run_id !== run.run_id && found; }, "the next run begins").catch(() => undefined);
    if (next) { await s.settled(next.run_id); await s.ok("POST", `/workflows/runs/${next.run_id}/stop`).catch(() => undefined); }
    assert.equal(s.reached.length, 1, `${effect}: it did not run`);
  }
});

test("C-09 S-unattended-work taken back in Settings while it runs: nothing more is done, also when it is turned on again at once; a run the person started goes on", { timeout: 120_000 }, async t => {
  for (const again of [false, true]) await t.test(again ? "and turned on again at once" : "and left off", async t => {
    const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
    const s = await desk(t, { handle: async id => { if (id === NOTE.capability_id) { reached.resolve(); await go.promise; } return undefined; } });
    t.after(() => go.resolve());
    const { workflow_id } = await s.save("早上两笔", [deskStep(NOTE), deskStep(SECOND)], start);
    await s.allow(workflow_id);
    await s.fire(); await reached.promise;
    const row = await s.revoke();
    assert.deepEqual([row.title, row.scope], ["早上两笔", [NOTE.action.title, SECOND.action.title]]);
    if (again) assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
    go.resolve();
    const [run] = await s.runs(workflow_id), end = await s.settled(run!.run_id);
    assert.notEqual(end.run.state, "done");
    assert.deepEqual(s.reached.map(call => call.capability_id), [NOTE.capability_id], "the second step never ran");
    assert.deepEqual([end.run.state, s.log(w.autoOpen.capability_id).map(row => row.ok)], ["stopped", again ? [true, true] : [true]]);
    assert.equal((await s.auto(workflow_id))?.on, again);
    if (again) return;
    // The person's own start needs no such permission.
    const own = await s.ok<RunView>("POST", `/workflows/${workflow_id}/runs`);
    assert.equal((await s.settled(own.run.run_id)).run.state, "done");
  });
});

test("C-09 S-unattended-work taken back in Settings while it waits for the person: what it had going is stopped and what was said of it is taken down, with nobody on its page", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上发传单", [deskStep(NOTE), deskStep(LEAFLET)], start);
  await s.allow(workflow_id);
  await s.fire();
  const told = () => (withPersonNotices(s.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === WORKFLOWS_PLUGIN_ID && row.channel_id === "waits");
  await until(() => told().length === 1, "the person is told that it waits");
  await s.revoke();
  await until(() => told().length === 0, "nothing waits for them any more");
  assert.deepEqual([(await s.runs(workflow_id)).map(run => run.state), s.due()], [["stopped"], []]);
});

test("C-09 S-unattended-work taken back in Settings while the person's letter is on its way: it went out once, and nothing after it is done, least of all as the person", { timeout: 120_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const s = await desk(t, { handle: async id => { if (id === LEAFLET.capability_id) { reached.resolve(); await go.promise; } return undefined; } });
  t.after(() => go.resolve());
  const { workflow_id } = await s.save("早上发传单", [deskStep(LEAFLET), deskStep(NOTE), deskStep(SECOND)], start);
  await s.allow(workflow_id);
  await s.fire();
  const { run_id } = await until(async () => (await s.runs(workflow_id))[0], "a run begins"), { step_id } = (await s.settled(run_id)).run.steps[0]!;
  const asks = { action: w.send.capability_id, request_id: `${run_id}:${step_id}` }, shown = (await s.card({ operation: "read", ...asks })).body;
  const press = s.card({ operation: "send", ...asks, sends: shown.sends, input: shown.input, request_key: randomUUID() });
  await reached.promise;
  await s.revoke();
  go.resolve();
  assert.deepEqual((await press).body, { decided: true });
  const end = await s.settled(run_id);
  assert.deepEqual([end.run.state, end.run.steps.map(step => step.state)], ["stopped", ["done", "skipped", "skipped"]]);
  assert.deepEqual(s.reached.map(call => call.capability_id), [LEAFLET.capability_id]);
});

test("S-partition-wake-scope S-unattended-work with the project closed, its time wakes Workflows and the plugin its step names, and no other", { timeout: 120_000 }, async t => {
  const s = await desk(t, { plugins: ["todo", "risk"] });
  const found = (await s.client.discover(await s.host.localPersonContext(s.project.reference))).find(view => view.capability_id === "todo.items.create")!;
  const { workflow_id } = await s.save("早上记待办", [{ step_id: "step-todo", type: "ability", title: "新建", group: "Todo", action: { capability_id: found.capability_id, provider_id: found.provider.provider_id }, input: { title: { value: "到点记的" } } }], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.host.closeProject(s.project.reference);
  const running = (id: string) => existingPartitionPluginHost(s.home)?.platform(id, s.projectId) !== undefined;
  assert.deepEqual([WORKFLOWS_PLUGIN_ID, TODO, RISK].map(running), [false, false, false]);
  await s.fire();
  await until(() => running(TODO), "the step's plugin is started");
  assert.equal(running(RISK), false);
  const [run] = await s.runs(workflow_id);
  assert.equal((await s.settled(run!.run_id)).run.state, "done");
});

test("S-unattended-work with its plugin turned off nothing comes due; turned on again, what the person had on starts at its times as before", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("早上记一笔", [deskStep(NOTE)], start), turn = async (enabled: boolean) => s.client.invoke(await s.host.localPersonContext(s.project.reference), partitionPluginActions.set, { changes: [{ plugin_id: WORKFLOWS_PLUGIN_ID, enabled }] });
  await s.allow(workflow_id);
  assert.equal(s.due().length, 1);
  await turn(false);
  assert.deepEqual(s.due(), []);
  await turn(true);
  await until(() => s.due().length === 1, "its time is registered again");
  await s.fire();
  const run = await until(async () => (await s.runs(workflow_id))[0], "a run begins");
  assert.equal((await s.settled(run.run_id)).run.state, "done");
});

test("S-unattended-work a step that is there for the person and not for such work waits for their press", { timeout: 120_000 }, async t => {
  const s = await desk(t), { workflow_id } = await s.save("看看角色", [await stepsOf(s)("step-roles", "characters.roles.list", {})], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const over = await ownRun(s, workflow_id), { problem } = over.run.steps[0]!;
  assert.equal(problem && "key" in problem && problem.key, "workflows.error.action-absent");
  await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: "step-roles", answer: "again" });
  assert.equal((await s.settled(over.run.run_id)).run.state, "done");
});

test("S-unattended-work a step written as one of the person's roles reads that role by itself too, as the card said", { timeout: 120_000 }, async t => {
  const s = await desk(t, { model: true }), { requests } = await recordingTextModel(t, s.home, () => cogniaScriptedResponse({ name: "submit_answer", input: { title: "早报", text: "写好了" } }), s.withCatalog as never);
  const roles = openCharacters(s.home, LOCAL_PERSON_ACTOR_ID), { character_id } = roles.service.create({ title: "编辑", instructions: "说话短，不催人。", host_tools: null }); roles.close();
  const { workflow_id } = await s.save("早上写一段", [{ step_id: "step-write", type: "ai", how: "write", instructions: "写早报", uses: [], role: { ref: { kind: "personal", character_id }, title: "编辑" } }, deskStep(NOTE, { step: "step-write", path: "text" })], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const run = await until(async () => (await s.runs(workflow_id))[0], "a run begins"), over = await s.settled(run.run_id);
  assert.deepEqual([over.run.state, s.reached.map(row => row.title)], ["done", ["写好了"]], JSON.stringify(over.run.steps));
  assert.match(requests.map(wireText).join("\n"), /不催人/u);
  // The card says the role by its own name, whatever the step calls it, and that role is all of the person's it may read.
  const card = await s.read((await s.save("早上写一段", [{ step_id: "step-write", type: "ai", how: "write", instructions: "写早报\n第二行也要让人看到", uses: [], role: { ref: { kind: "personal", character_id }, title: "别的名字" } }], start)).workflow_id);
  assert.deepEqual(card.lines.map((line: { group: string; role?: string; about?: string }) => [line.group, line.role, line.about]), [["reads", "编辑", undefined], ["model", undefined, "写早报\n第二行也要让人看到"]]);
  const again = openCharacters(s.home, LOCAL_PERSON_ACTOR_ID), other = again.service.create({ title: "私人", instructions: "只给我看", host_tools: null }).character_id; again.close();
  const named = `personal:${character_id}`, work = { actor_id: `workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`, project_id: s.projectId, audience: "workflow" as const, principal: { kind: "workflow" as const, workflow_id: `${WORKFLOWS_PLUGIN_ID}:${workflow_id}` }, permissions: characterRoleActions.content.action.permissions, role_visible: (role: string) => role === named };
  const reads = (id: string, caller: ActionCallContext = work) => s.client.invoke(caller, characterRoleActions.content, { role: { kind: "personal", character_id: id } }) as Promise<{ instructions: string }>;
  assert.equal((await reads(character_id)).instructions, "说话短，不催人。");
  await assert.rejects(reads(other), { code: "actions.forbidden" });
  await assert.rejects(reads(character_id, { ...work, role_visible: undefined }), { code: "actions.forbidden" });
});

// Reading the project with nobody there: only an action that says so may, only once the person saw it on the card, and only read (user decision 2026-12-23).
const LOOKUP = { ...deskAction("lookup", [], { effect: "read", kind: "query", scheduling: "concurrent" }), operation: "query" as const }, DIGEST = { ...LOOKUP, capability_id: "fixture.desk.digest", action: { ...LOOKUP.action, title: "台面 digest", reads_project: true as const } };
const ofProject = async (s: Awaited<ReturnType<typeof desk>>, capability: string) => { const view = (await s.client.discover(await s.host.localPersonContext(s.project.reference))).find(one => one.capability_id === capability)!; return { capability_id: view.capability_id, provider_id: view.provider.provider_id }; };
/** A step that does an action of the project; `from` takes a value from an earlier step. */
const stepsOf = (s: Awaited<ReturnType<typeof desk>>) => async (step_id: string, capability: string, input: Record<string, unknown>) => ({ step_id, type: "ability", title: capability, group: "平台", action: await ofProject(s, capability),
  input: Object.fromEntries(Object.entries(input).map(([name, value]) => [name, value instanceof From ? { step: value.step, path: value.path } : { value }])) });
class From { constructor(readonly step: string, readonly path: string) {} }
/** Its action, called by the person. */
const personIn = (s: Awaited<ReturnType<typeof desk>>) => async <T>(capability: string, input: object) => await s.client.invoke(await s.host.localPersonContext(s.project.reference), await ofProject(s, capability), input) as T;
const APART = { owner: "workbench", key: "workbench.unattended.error.apart" };
const ownRun = async (s: Awaited<ReturnType<typeof desk>>, id: string) => s.settled((await until(async () => (await s.runs(id)).find(one => one.by), "a run begins")).run_id);

test("S-unattended-work a step that looks through other plugins without saying so stops for the person, and never says that it found nothing", { timeout: 120_000 }, async t => {
  let s: Awaited<ReturnType<typeof desk>>;
  const seen: number[] = [];
  s = await desk(t, { plugins: ["todo"], targets: [NOTE, LOOKUP], handle: async (id, _input, caller) => { if (id === LOOKUP.capability_id) seen.push((await s.client.discover(caller)).length); return { note: "看过了" }; } });
  const { workflow_id } = await s.save("看一圈", [deskStep(LOOKUP), deskStep(NOTE)], start), card = await s.read(workflow_id);
  assert.ok(!card.lines.some((line: { project?: true }) => line.project), "the card does not say that it reads the project");
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const over = await ownRun(s, workflow_id), [first, second] = over.run.steps;
  assert.deepEqual([over.run.state, first!.state, first!.problem, second!.state, seen], ["held", "failed", { owner: "workbench", key: "workbench.unattended.error.narrow" }, "queued", []]);
  // Pressed by the person, that step is done as them, and what comes after it as the workflow again.
  await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: first!.step_id, answer: "again" });
  assert.equal((await s.settled(over.run.run_id)).run.state, "done");
  assert.deepEqual([seen.length, s.reached.map(row => row.actor_id)], [1, [`workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`, LOCAL_PERSON_ACTOR_ID, `workflow:${WORKFLOWS_PLUGIN_ID}:${workflow_id}`]]);
});

test("S-unattended-work S-partition-wake-scope a search with nobody there finds what the person can see in the project, as the card said, with the project closed; a plugin turned on since is not left out without a word", { timeout: 160_000 }, async t => {
  const s = await desk(t, { plugins: ["todo"] }), step = stepsOf(s);
  const asPerson = async <T>(action: ActionReference, input: object) => await s.client.invoke(await s.host.localPersonContext(s.project.reference), action, input) as T;
  await asPerson({ capability_id: "todo.items.create", provider_id: TODO }, { title: "周六报名", notes: "带孩子来的有三家" });
  const { ref: subject } = await until(async () => (await asPerson<{ pieces: { title: string; ref: string }[] }>(await ofProject(s, "knowledge.list"), {})).pieces.find(piece => piece.title === "周六报名"), "it is among the project's material");
  // Looking for it, reading it whole and looking through it: each goes through the plugin that keeps it.
  const { workflow_id } = await s.save("找一找", [await step("step-find", "search.query", { query: "周六报名" }), await step("step-open", "knowledge.read", { subject }), await step("step-grep", "knowledge.grep", { pattern: "三家", subjects: [subject] })], start), card = await s.read(workflow_id);
  assert.ok(card.lines, JSON.stringify(card));
  const [project, ...actions] = card.lines as { group: string; project?: true; by?: string[]; title?: string }[];
  assert.deepEqual([project!.group, project!.project, project!.by, actions.map(line => [line.group, line.project])], ["reads", true, actions.map(line => line.title), actions.map(() => ["reads", undefined])]);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.host.closeProject(s.project.reference);
  const running = (id: string) => existingPartitionPluginHost(s.home)?.platform(id, s.projectId) !== undefined;
  assert.deepEqual([WORKFLOWS_PLUGIN_ID, TODO].map(running), [false, false]);
  await s.fire();
  const over = await ownRun(s, workflow_id);
  assert.equal(over.run.state, "done", JSON.stringify(over.run.steps));
  const [found, opened, through] = over.run.steps.map(step => step.output) as [{ hits: { title: string }[] }, object, { searched: number; found: unknown[] }];
  assert.deepEqual([found.hits.some(hit => hit.title === "周六报名"), JSON.stringify(opened).includes("带孩子来的有三家"), through.searched, through.found.length], [true, true, 1, 1]);

  await s.client.invoke(await s.host.localPersonContext(s.project.reference), partitionPluginActions.set, { changes: [{ plugin_id: RISK, enabled: true }] });
  await s.fire();
  const later = await s.settled((await until(async () => (await s.runs(workflow_id)).find(one => one.by && one.run_id !== over.run.run_id), "another run begins")).run_id);
  assert.deepEqual([later.run.state, later.run.steps[0]!.problem], ["held", { owner: "workbench", key: "workbench.unattended.error.unread" }]);
});

test("S-43 S-unattended-work an action that reads the project with nobody there reads, and does nothing else: no write, no account, no role, nothing beside the project's content, and nothing once it is taken back", { timeout: 160_000 }, async t => {
  let s: Awaited<ReturnType<typeof desk>>, back = false;
  const got: Record<string, unknown> = {}, tries: [string, ActionReference, unknown][] = [], code = (error: unknown) => (error as { code?: string }).code;
  s = await desk(t, { plugins: ["todo"], targets: [NOTE, DIGEST], handle: async (id, _input, caller) => {
    if (id !== DIGEST.capability_id) return { note: "记好了" };
    if (back) { await s.revoke(); got.after = await s.client.invoke(caller, tries[0]![1], tries[0]![2]).then(() => "ran", code); return { note: "" }; }
    got.listed = (await s.client.discover(caller)).filter(view => view.action.effect !== "read").length;
    for (const [name, target, input] of tries) got[name] = await s.client.invoke(caller, target, input).then(() => "ran", code);
    return { note: "" };
  } });
  const entries = await ofProject(s, "todo.search.entries");
  tries.push(["entries", entries, { cursor: null, limit: 5 }], ["write", { capability_id: "todo.items.create", provider_id: TODO }, { title: "多出来的" }], ["granted write", deskRef(NOTE), { title: "也不行" }], ["another read", { capability_id: "todo.items.list", provider_id: TODO }, {}],
    ["accounts", await ofProject(s, "connectors.accounts.list"), {}], ["roles", await ofProject(s, "characters.roles.list"), {}]);
  const { workflow_id } = await s.save("汇总", [deskStep(DIGEST), deskStep(NOTE)], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  // It took the refusals for nothing there, so what it answers is not believed.
  const { run } = await ownRun(s, workflow_id);
  assert.deepEqual(run.steps.map(step => step.problem), [{ owner: "workbench", key: "workbench.unattended.error.narrow" }, undefined]);
  const { entries: read, listed, ...refused } = got;
  assert.deepEqual([read, listed], ["ran", 0]);
  for (const [name, answer] of Object.entries(refused)) assert.ok(["actions.forbidden", "actions.missing"].includes(answer as string), `${name}: ${String(answer)}`);
  assert.deepEqual([Object.keys(refused).length, s.reached.map(row => row.capability_id)], [5, [DIGEST.capability_id]]);
  assert.equal((await s.client.invoke(await s.host.localPersonContext(s.project.reference), { capability_id: "todo.items.list", provider_id: TODO }, {}) as { items: unknown[] }).items.length, 0);

  await s.ok("POST", `/workflows/runs/${run.run_id}/stop`);
  back = true;
  await s.fire();
  await until(() => got.after, "it tries to read once it was taken back");
  assert.equal(got.after, "actions.forbidden");
});

test("S-unattended-work an action that takes the listing it was refused for nothing there, and says it found nothing, is not believed", { timeout: 120_000 }, async t => {
  const LOOKUP = { ...deskAction("lookup", [], { effect: "read", kind: "query", scheduling: "concurrent" }), operation: "query" as const }, answers: string[] = [];
  let s: Awaited<ReturnType<typeof desk>>;
  s = await desk(t, { targets: [NOTE, LOOKUP], handle: async (id, _input, caller) => {
    if (id !== LOOKUP.capability_id) return { note: "记好了" };
    let note = "什么都没有";
    try { if ((await s.client.discover(caller)).length) note = "看过了"; } catch { /* What it takes the refusal for. */ }
    answers.push(note);
    return { note };
  } });
  const { workflow_id } = await s.save("看一圈", [deskStep(LOOKUP), deskStep(NOTE)], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const over = await s.settled((await until(async () => (await s.runs(workflow_id)).find(one => one.by), "a run begins")).run_id), [first, second] = over.run.steps;
  assert.deepEqual([answers, first!.state, first!.problem, second!.state], [["什么都没有"], "failed", { owner: "workbench", key: "workbench.unattended.error.narrow" }, "queued"]);
  await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: first!.step_id, answer: "again" });
  assert.deepEqual([(await s.settled(over.run.run_id)).run.state, answers.at(-1)], ["done", "看过了"]);
});

test("S-unattended-work an action that wrote and then could not look at another plugin is done: it is not said to have failed, and not offered to be done again", { timeout: 120_000 }, async t => {
  const s = await desk(t, { plugins: ["form", "dataset"] }), asPerson = personIn(s);
  const { form: { id } } = await asPerson<{ form: { id: string } }>("form.create", { title: "报名表" }), { dataset } = await asPerson<{ dataset: { id: string } }>("dataset.create", { title: "名单" });
  await asPerson("form.update", { id, questions: [{ id: "who", type: "text", title: "姓名", required: true, order: 0 }] });
  await asPerson("form.publish", { id });
  // New answers go into the table by themselves: that is looked for once the answer is in.
  await asPerson("form.table.link", { id, target: { provider_id: builtinPluginUuid("dataset"), item_id: dataset.id }, automatic: true });
  const { workflow_id } = await s.save("每天交一份", [await stepsOf(s)("step-submit", "form.submit", { id, answers: { who: "林夏" } }), deskStep(NOTE)], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const { run } = await ownRun(s, workflow_id);
  assert.deepEqual([run.state, run.steps.map(step => step.state), (await asPerson<{ items: unknown[] }>("form.results", { id })).items.length], ["done", ["done", "done"], 1]);
});

test("S-unattended-work what a plugin keeps to the person is not read, and the card says so; asked for by name it waits for their press", { timeout: 160_000 }, async t => {
  const s = await desk(t, { plugins: ["todo", "coding"] }), asPerson = personIn(s), step = stepsOf(s);
  await asPerson("todo.items.create", { title: "周六报名" });
  await asPerson("coding.sessions.create", { title: "周六报名的代码" });
  type Found = { hits: { title: string }[] };
  const titles = (found: unknown) => (found as Found).hits.map(hit => hit.title), search = await step("step-find", "search.query", { query: "周六报名" });
  const { ref: subject } = await until(async () => (await asPerson<{ pieces: { title: string; ref: string }[] }>("knowledge.list", {})).pieces.find(piece => piece.title === "周六报名的代码"), "the person's own session is among the material");
  const { workflow_id } = await s.save("找一找", [search, await step("step-open", "knowledge.read", { subject })], start), card = await s.read(workflow_id);
  const coding = (await s.client.discover(await s.host.localPersonContext(s.project.reference))).find(view => view.capability_id === "coding.search.entries")!.provider;
  assert.ok(card.lines[0].except.includes(coding.title), JSON.stringify(card.lines[0]));
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const over = await ownRun(s, workflow_id), [found, opened] = over.run.steps;
  assert.deepEqual([["周六报名", "周六报名的代码"].map(title => titles(found!.output).includes(title)), opened!.state, opened!.problem], [[true, false], "failed", APART]);
  await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: "step-open", answer: "again" });
  assert.equal((await s.settled(over.run.run_id)).run.state, "done");
});

test("S-unattended-work a search turned on before a plugin that keeps to the person what it has stops once that is there, and says so", { timeout: 160_000 }, async t => {
  const s = await desk(t, { plugins: ["todo"] }), { workflow_id } = await s.save("找一找", [await stepsOf(s)("step-find", "search.query", { query: "周六报名" })], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.client.invoke(await s.host.localPersonContext(s.project.reference), partitionPluginActions.set, { changes: [{ plugin_id: builtinPluginUuid("coding"), enabled: true }] });
  await s.fire();
  assert.deepEqual((await ownRun(s, workflow_id)).run.steps[0]!.problem, { owner: "workbench", key: "workbench.unattended.error.unread" });
});

test("S-unattended-work a file in the project's folder waits for the person's press, however it is named; it is never counted as nothing found", { timeout: 160_000 }, async t => {
  const s = await desk(t), step = stepsOf(s), { directories: [folder] } = await personIn(s)<{ directories: { canonical_path: string }[] }>("projects.directories.get", {});
  mkdirSync(folder!.canonical_path, { recursive: true });
  writeFileSync(join(folder!.canonical_path, "notes.md"), "带孩子来的有三家\n周六报名");
  const { workflow_id } = await s.save("看文件", [await step("step-files", "knowledge.glob", { pattern: "*.md" }), await step("step-named", "knowledge.grep", { pattern: "周六", subjects: new From("step-files", "files[].subject") }), await step("step-glob", "knowledge.grep", { pattern: "周六", glob: "*.md" })], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  let over = await ownRun(s, workflow_id);
  const waits: unknown[] = [];
  for (const { step_id } of over.run.steps) {
    const held = over.run.steps.find(one => one.step_id === step_id)!;
    waits.push([held.state, held.problem]);
    await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: step_id, answer: "again" });
    over = await s.settled(over.run.run_id);
  }
  assert.deepEqual(waits, [["failed", { owner: "workbench", key: "workbench.unattended.error.narrow" }], ["failed", APART], ["failed", APART]]);
  assert.deepEqual([over.run.state, over.run.steps.slice(1).map(one => (one.output as { searched: number; found: unknown[] }).found.length)], ["done", [1, 1]]);
});

test("S-unattended-work charts and an outline read their table with nobody there, and what they write is the deck alone", { timeout: 160_000 }, async t => {
  const s = await desk(t, { plugins: ["ppt", "dataset"] }), asPerson = personIn(s), step = stepsOf(s);
  const { dataset } = await asPerson<{ dataset: { id: string } }>("dataset.create", { title: "报名表" });
  await asPerson("dataset.content.append", { item_id: dataset.id, columns: [{ key: "show", title: "场次" }], rows: [{ key: "a", cells: ["黄昏"] }, { key: "b", cells: ["黄昏"] }, { key: "c", cells: ["夜场"] }] });
  const { presentation: deck } = await asPerson<{ presentation: { id: string; slides: { id: string }[] } }>("ppt.create", { title: "放映介绍" }), slide_id = deck.slides[0]!.id;
  const table = { provider_id: builtinPluginUuid("dataset"), item_id: dataset.id }, reading = await asPerson<{ columns: { key: string; title: string }[] }>("ppt.charts.read", table), group_by = reading.columns.find(column => column.title === "场次")!.key;
  const { workflow_id } = await s.save("做演示稿", [await step("step-tables", "ppt.charts.tables", {}), await step("step-read", "ppt.charts.read", { ...table, group_by }), await step("step-set", "ppt.charts.set", { id: deck.id, slide_id, ...table, group_by, value: null }),
    await step("step-check", "ppt.charts.check", { id: deck.id }), await step("step-refresh", "ppt.charts.refresh", { id: deck.id }), await step("step-sources", "ppt.outline_pages", {}),
    await step("step-outline", "ppt.outline", { id: deck.id, page_id: dataset.id, page_source: { provider_id: builtinPluginUuid("dataset"), capability_id: "dataset.content.read" } })], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const { run } = await ownRun(s, workflow_id), out = run.steps.map(one => one.output) as Record<string, any>[];
  assert.deepEqual([run.state, run.steps.map(one => one.problem)], ["done", run.steps.map(() => undefined)]);
  assert.deepEqual([out[0]!, out[5]!].map(found => found.items.map((item: { title: string }) => item.title)).concat([out[3]!.charts]), [["报名表"], ["报名表"], [{ slide_id, state: "current" }]]);
  const made = (await asPerson<{ presentation: { slides: { chart?: { points: { label: string; value: string }[] } }[] } }>("ppt.get", { id: deck.id })).presentation.slides;
  assert.deepEqual([made[0]!.chart?.points.map(point => [point.label, point.value]), made.length > deck.slides.length], [[["黄昏", "2"], ["夜场", "1"]], true]);
});

// What the shipped plugins do when nobody is there. One that needs more than it was given has to say so: the person's press then does it, once.
const KEPT = ["cognia", "dataset", "feed", "form", "goals", "images", "inbox", "jelly", "lingguang", "pages", "ppt", "risk", "schedule", "todo"];
test("S-unattended-work a shipped plugin's reading actions give such work what they give the person, or say that it waits for them: never less without a word", { timeout: 170_000 }, async t => {
  let s: Awaited<ReturnType<typeof desk>>;
  interface Read { items?: { item_id: string }[]; entries?: { subject: { id: string; kind: string } }[] }
  const found = new Map<string, unknown>();
  const readAll = async (caller: ActionCallContext, into: (name: string, answer: Read | string | undefined) => void) => {
    const views = await s.client.discover(caller);
    const ask = async (view: (typeof views)[number], input: object) => {
      const answer = await s.client.invoke(caller, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input).then(value => value as Read, (error: { text_key?: string; code?: string }) => error.text_key ?? error.code);
      into(view.capability_id, answer);
      return typeof answer === "object" ? answer : undefined;
    };
    for (const view of views.filter(one => KEPT.some(plugin => one.capability_id.startsWith(plugin + ".")) && one.availability.available)) {
      if (view.action.output_type === PRESENTATION_OVERVIEW_OUTPUT_TYPE) await ask(view, {});
      const [entry] = isSearchEntriesSource(view.action) ? (await ask(view, { cursor: null, limit: 5 }))?.entries ?? [] : [], reader = entry && views.find(other => isSubjectReader(other.action) && other.action.subject_kinds.includes(entry.subject.kind));
      if (reader) await ask(reader, { subject_id: entry.subject.id });
      if (view.action.workflow_content?.role !== "list") continue;
      const [item] = (await ask(view, {}))?.items ?? [];
      for (const other of views) if (item && other.provider.provider_id === view.provider.provider_id && other.action.workflow_content?.role === "read") await ask(other, { item_id: item.item_id });
    }
  };
  s = await desk(t, { plugins: KEPT, targets: [NOTE, DIGEST], handle: async (_id, _input, caller) => { await readAll(caller, (name, answer) => found.set(name, answer)); return { note: "" }; } });
  const asPerson = personIn(s);
  for (const [name, input] of [["pages.create", { title: "放映介绍" }], ["lingguang.create", { title: "念头", body: "东门" }], ["todo.items.create", { title: "订场地" }], ["inbox.content.receive", { title: "场地方回话", body: "周六上午", request_id: "one" }]] as const) await asPerson(name, input);
  const theirs = new Map<string, Read>();
  await readAll(await s.host.localPersonContext(s.project.reference), (name, answer) => { if (typeof answer === "object") theirs.set(name, answer); });
  const { workflow_id } = await s.save("汇总", [deskStep(DIGEST)], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const { run } = await ownRun(s, workflow_id), much = (answer: Read) => answer.items?.length ?? answer.entries?.length ?? 1;
  const less = [...theirs].flatMap(([name, answer]) => { const got = found.get(name); return got === "workbench.unattended.error.narrow" || typeof got === "object" && much(got as Read) === much(answer) ? [] : [[name, much(answer), got]]; });
  assert.deepEqual(less.filter(([name]) => found.has(name as string)), []);
  // The action that was refused on the way is not believed either, and waits for the person.
  assert.deepEqual([run.state, run.steps[0]!.problem], ["held", { owner: "workbench", key: "workbench.unattended.error.narrow" }]);
  for (const name of ["todo.search.entries", "pages.search.entries", "pages.subject.read", "pages.content.list", "pages.content.read", "lingguang.content.list", "lingguang.content.read", "feed.content.list", "feed.subject.read"]) assert.equal(typeof found.get(name), "object", `${name}: ${String(found.get(name))}`);
});

test("S-unattended-work what waits in Inbox is found by a search with nobody there and looked through; Inbox's own list waits for the person, and is not said to be empty", { timeout: 160_000 }, async t => {
  const s = await desk(t, { plugins: ["feed", "inbox"] }), asPerson = personIn(s), step = stepsOf(s);
  await asPerson("inbox.content.receive", { title: "场地方回话", body: "周六上午可以", request_id: "one" });
  const { ref } = await until(async () => (await asPerson<{ pieces: { title: string; ref: string; subject: { kind: string } }[] }>("knowledge.list", {})).pieces.find(piece => piece.subject.kind === "inbox_entry"), "it is among the project's material");
  const { workflow_id } = await s.save("看收件箱", [await step("step-find", "search.query", { query: "场地方回话" }), await step("step-all", "knowledge.grep", { pattern: "周六上午" }), await step("step-named", "knowledge.grep", { pattern: "周六上午", subjects: [ref] }), await step("step-list", "inbox.content.list", {})], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const over = await ownRun(s, workflow_id);
  const [found, all, named, list] = over.run.steps, looked = [all, named].map(one => (one!.output as { found: { subject: { kind: string } }[] }).found.some(one => one.subject.kind === "inbox_entry"));
  assert.deepEqual([(found!.output as { hits: { title: string }[] }).hits.some(hit => hit.title === "场地方回话"), looked, list!.state, list!.problem], [true, [true, true], "failed", { owner: "workbench", key: "workbench.unattended.error.narrow" }]);
  await s.ok("POST", `/workflows/runs/${over.run.run_id}/answer`, { step: "step-list", answer: "again" });
  const pressed = (await s.settled(over.run.run_id)).run.steps[3]!;
  assert.deepEqual([pressed.state, (pressed.output as { items: { title: string }[] }).items.map(item => item.title)], ["done", ["场地方回话"]]);
});

test("S-unattended-work with the project closed too, a step that needs a plugin asleep and not on the card waits for the person: it does not take it for one that is not installed", { timeout: 170_000 }, async t => {
  const s = await desk(t, { plugins: ["feed", "inbox", "risk", "schedule", "todo"] }), asPerson = personIn(s), step = stepsOf(s), narrow = { owner: "workbench", key: "workbench.unattended.error.narrow" };
  await asPerson("inbox.content.receive", { title: "场地方回话", body: "周六上午可以", request_id: "one" });
  const { risk: { risk_id } } = await asPerson<{ risk: { risk_id: string } }>("risk.create", { title: "场地可能取消", statement: "还没签字", impact: "high", likelihood: "medium" });
  await asPerson("risk.review.schedule", { risk_id, at: "2027-12-01T09:00:00.000Z" });
  const { item } = await asPerson<{ item: { id: string } }>("todo.items.create", { title: "订场地" });
  const asked: [string, Record<string, unknown>][] = [["inbox.content.list", {}], ["risk.review.get", { risk_id }], ["risk.links.add", { risk_id, subject: { kind: "todo_item", id: item.id } }]];
  const flows = await Promise.all(asked.map(async ([name, input]) => {
    const { workflow_id } = await s.save(name, [await step("step-one", name, input)], start);
    assert.deepEqual((await s.allow(workflow_id)).body, { decided: true }, name);
    return { name, id: workflow_id };
  }));
  await s.host.closeProject(s.project.reference);
  const up = (plugin: Parameters<typeof builtinPluginUuid>[0]) => existingPartitionPluginHost(s.home)?.platform(builtinPluginUuid(plugin), s.projectId) !== undefined;
  await until(() => !up("feed") && !up("schedule"), "the project is closed");
  await s.fire();
  // Read from the Home's call log alone: asking for the page would open the project, and start every plugin with it.
  await until(() => flows.every(({ name }) => s.log(name).some(row => row.actor_id.startsWith("workflow:"))), "each step was tried");
  assert.deepEqual([up("feed"), up("schedule")], [false, false]);
  for (const { name, id } of flows) {
    const { run } = await ownRun(s, id);
    assert.deepEqual(run.steps[0]!.problem, narrow, name);
    await s.ok("POST", `/workflows/runs/${run.run_id}/answer`, { step: "step-one", answer: "again" });
    assert.equal((await s.settled(run.run_id)).run.state, "done", name);
  }
});

test("S-unattended-work what a shipped plugin takes in or makes is there once: done by itself, or waiting with nothing written and done by the person's press", { timeout: 170_000 }, async t => {
  // Every shipped plugin with such an action but Forms, which writes its questions with a model.
  const s = await desk(t, { plugins: ["dataset", "feed", "inbox", "jelly", "lingguang", "pages", "ppt"] }), asPerson = personIn(s), step = stepsOf(s), person = await s.host.localPersonContext(s.project.reference), views = await s.client.discover(person);
  const takers = views.filter(view => ["receive", "create"].includes(view.action.workflow_content?.role ?? "") && view.availability.available);
  assert.ok(takers.length > 7, "the shipped plugins take things in");
  const flows = await Promise.all(takers.map(async ({ capability_id: name, action }, index) => {
    const title = `第 ${index + 1} 件`, lists = name.replace(/\.[a-z]+$/u, ".list");
    const { workflow_id } = await s.save(name, [await step("step-take", name, { title, ...(action.workflow_content!.role === "receive" ? { body: "一段正文" } : {}) })], start);
    assert.deepEqual((await s.allow(workflow_id)).body, { decided: true }, name);
    return { name, title, id: workflow_id, lists };
  }));
  const kept = async ({ lists, title }: (typeof flows)[number]) => (await asPerson<{ items: { title: string }[] }>(lists, {})).items.filter(item => item.title === title).length;
  await s.fire();
  const waited: string[] = [];
  for (const flow of flows) {
    const { run } = await ownRun(s, flow.id), there = await kept(flow);
    if (run.state === "done") { assert.equal(there, 1, flow.name); continue; }
    waited.push(flow.name);
    assert.deepEqual([run.steps[0]!.problem, there], [{ owner: "workbench", key: "workbench.unattended.error.narrow" }, 0], flow.name);
    await s.ok("POST", `/workflows/runs/${run.run_id}/answer`, { step: "step-take", answer: "again" });
    assert.deepEqual([(await s.settled(run.run_id)).run.state, await kept(flow)], ["done", 1], flow.name);
  }
  // Inbox hands what it takes to Feed, which was not on the card.
  assert.deepEqual(waited, ["inbox.content.receive"]);
});

test("S-unattended-work an action to read that the grant does not name is not read, though it asks for nothing", async () => {
  const view = (capability_id: string) => ({ capability_id, operation: "query", provider: { provider_id: TODO, title: "Todo", kind: "native", project_id: "project" }, action: defineSearchEntriesAction(capability_id, [{ kind: "todo", title: "待办", surface: TODO }], "todos", []).action });
  const reads = [{ action: { capability_id: "todo.search.entries", provider_id: TODO }, permissions: [] }], open = (...ids: string[]) => openForReading("/no-such-home", "project", { reads }, () => ids.map(view) as never);
  assert.deepEqual((await open("todo.search.entries")).reads, reads);
  await assert.rejects(open("todo.search.entries", "todo.other.entries"), { text_key: "workbench.unattended.error.unread" });
});

test("S-43 S-unattended-work the work reaches the actions of its grant as they were agreed to, and nothing beside them", { timeout: 60_000 }, async t => {
  const s = await desk(t), { service } = s.host.permissions!, seen: ActionCallContext[] = [];
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const } };
  const roleRead = { capability_id: characterRoleActions.content.capability_id, provider_id: CHARACTER_PLUGIN_ID };
  const uses: UnattendedCoverage["uses"] = [
    { action: deskRef(NOTE), effect: "local_write", permissions: ["desk:write"], account: "mine", role: "personal:forged" },
    { action: roleRead, effect: "read", permissions: [], role: "personal:mine" },
  ], work = randomUUID();
  const give = (id: string, plugin_uuid = WORKFLOWS_PLUGIN_ID) => service.recordActionGrant(person as never, { scope: { kind: "partition", partitionId: s.projectId }, subjectKey: `workflow:${plugin_uuid}:${id}`, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid, version: "v1", uses, asks: [deskRef(LEAFLET)] } });
  let effect = "local_write", permissions = ["desk:write"];
  const client = { discoverOne: async (_: ActionCallContext, reference: ActionReference) => ({ ...reference, action: { effect, permissions } }), invoke: async (caller: ActionCallContext) => { seen.push(caller); return {}; } };
  const own = { capability_id: "fixture.begin", operation: "command" as const, action: { ...NOTE.action, permissions: ["desk:own"], trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } } };
  const port = pluginUnattendedFor({ plugin_uuid: WORKFLOWS_PLUGIN_ID, actions: [own] } as unknown as PluginManifest, { provider_id: WORKFLOWS_PLUGIN_ID } as PluginStartContext, { home: s.home, client: client as never, project_id: s.projectId, permissions: () => service, assertActive: () => {} })!;
  const run = (id: string, version = "v1", command: unknown = own) => port.run(id, version, command as never, {});

  await assert.rejects(run(work), { code: "actions.forbidden" });
  await give(work); await give("another", "another-plugin"); await give(work, "another-plugin");
  assert.deepEqual([port.standing(work)?.version, port.standing("another")], ["v1", null]);
  for (const refused of [() => run("another"), () => run(work, "v2"), () => run(work, "v1", NOTE)]) await assert.rejects(refused(), { code: "actions.forbidden" });
  assert.equal(seen.length, 0);
  await run(work);
  const [caller] = seen, beyond = { code: "actions.forbidden" };
  assert.deepEqual([caller!.actor_id, caller!.audience, caller!.principal, caller!.delegated_from_person], [`workflow:${WORKFLOWS_PLUGIN_ID}:${work}`, "workflow", { kind: "workflow", workflow_id: `${WORKFLOWS_PLUGIN_ID}:${work}` }, undefined]);
  assert.deepEqual([caller!.permissions, caller!.allowed_actions], [["desk:own", "desk:write"], [{ capability_id: own.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, deskRef(NOTE), roleRead, deskRef(LEAFLET)]]);
  assert.deepEqual(
    [["mine", "other"].map(account => caller!.account_visible!(account, deskRef(NOTE))), caller!.account_visible!("mine", deskRef(SECOND)), caller!.account_visible!("mine")],
    [[true, false], false, false],
    "account visibility is scoped per exact action and fails closed without an action reference",
  );
  assert.deepEqual(
    ["personal:mine", "personal:other", "personal:forged"].map(role => caller!.role_visible!(role)),
    [true, false, false],
    "role visibility comes only from characters.content.read uses",
  );
  const reader = readingCaller({ caller: caller!, target: deskRef(NOTE), permissions: ["desk:write"], reads: [] }, () => new ActionError("actions.forbidden", "beyond", { text_key: "common.error.forbidden" }));
  assert.deepEqual([reader.account_visible!("mine", deskRef(NOTE)), reader.role_visible!("personal:mine")], [false, false], "S-43 readingCaller exposes no accounts or roles");

  const held = caller!.retain_background_authority!([deskRef(NOTE)], []) as RetainedActionAuthority;
  await held();
  for (const target of [SECOND, LEAFLET]) assert.throws(() => held.forTargets!([deskRef(target)]), beyond);
  assert.throws(() => held.forTargets!([deskRef(NOTE)], { permissions: ["connections:use"] }), beyond);
  effect = "external_send";
  await assert.rejects(Promise.resolve(held()), beyond);
  effect = "local_write"; permissions = ["desk:write", "desk:own"];
  await assert.rejects(Promise.resolve(held()), beyond, "what one action was agreed to need is not lent to another");
  permissions = ["desk:write"];
  await held();
  await service.revoke(person as never, service.listGrantsSync({ capabilityPrefix: "run:" }).find(row => row.subjectKey === `workflow:${WORKFLOWS_PLUGIN_ID}:${work}`)!.grantId);
  assert.equal(held.signal!.aborted, true);
  await give(work);
  assert.throws(() => held.assertCurrent!(), beyond, "given again at once is a new permission, not the old one");
  assert.equal(port.standing(work)?.version, "v1");
  await port.withdraw("another"); await port.withdraw(work);
  assert.deepEqual([port.standing(work), service.listGrantsSync({ capabilityPrefix: "run:" }).filter(row => row.effect === "allow").map(row => row.subjectKey).sort()], [null, [`workflow:another-plugin:${work}`, "workflow:another-plugin:another"].sort()], "it takes away its own and no other plugin's, also of the same id");
});

test("S-unattended-work P1-9 shown includes canonicalized content reads so enabling a content-read plugin between read and allow conflicts without granting", { timeout: 120_000 }, async t => {
  const s = await desk(t, { plugins: ["todo"] }), step = stepsOf(s);
  const { workflow_id } = await s.save("找一找", [await step("step-find", "search.query", { query: "周六报名" })], start);
  const card = await s.read(workflow_id);
  const reads = card.shown?.reads as { action: { provider_id: string; capability_id: string }; permissions: string[] }[];
  assert.ok(Array.isArray(reads) && reads.some(entry => entry.action.provider_id === TODO), JSON.stringify(card.shown));
  assert.ok(!reads.some(entry => entry.action.provider_id === RISK));

  await s.client.invoke(await s.host.localPersonContext(s.project.reference), partitionPluginActions.set, { changes: [{ plugin_id: RISK, enabled: true }] });
  const stale = await s.allow(workflow_id, card.shown);
  assert.deepEqual([stale.status, stale.body.code], [409, "actions.conflict"]);
  assert.deepEqual(s.host.permissions!.service.listGrantsSync({ capabilityPrefix: "run:" }), []);

  const fresh = await s.read(workflow_id);
  const freshReads = fresh.shown?.reads as { action: { provider_id: string; capability_id: string } }[];
  assert.ok(freshReads.some(entry => entry.action.provider_id === RISK), "fresh card includes the newly enabled content-read plugin");
  assert.deepEqual((await s.allow(workflow_id, fresh.shown)).body, { decided: true });
});

test("S-unattended-work P1-9 grant card rejects use.role on non-characters.content.read, enforces in-tx assertBeforeStore, and refuses grant when page closes after decision commit", { timeout: 120_000 }, async t => {
  const TRAP = testPluginUuid("grant-trap");
  let offeredUses: UnattendedUse[] = [{ action: deskRef(NOTE) }];
  let afterCommit: (() => void) | undefined;
  const reviewDef: ActionDefinition = {
    capability_id: "trap.review", operation: "query",
    action: { title: "Review trap", description: "Read trap offer", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: ["storage:private"], subject_kinds: ["trap"], input_schema: TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, output_schema: { type: "object" } },
  };
  const openDef: ActionDefinition = {
    capability_id: "trap.open", operation: "command",
    action: { title: "Open trap", description: "Commit trap grant", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["storage:private"], subject_kinds: ["trap"],
      requires_trusted_decision: true, trusted_decision_request: { capability_id: reviewDef.capability_id }, trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" },
      input_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, version: { type: "string" }, uses: { type: "array", items: {} } }, required: ["id", "title", "version", "uses"], additionalProperties: false },
      output_schema: { type: "object", properties: { ok: { const: true } }, required: ["ok"] } },
  };
  const trap: PluginDefinition = {
    manifest: {
      plugin_uuid: TRAP, name: "grant-trap", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      permissions: [{ permission: "storage:private", reason: "Store trap" }], actions: [reviewDef, openDef],
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);" } },
    },
    start: async ({ services }) => ({
      actions: [
        { ...reviewDef, handle: (_caller, input) => {
          const requestId = (input as { request_id: string }).request_id;
          return {
            request: { summary: "Trap", requirements: [], approver: { kind: "person" as const }, expires_at: null, choices: [{ id: "open", label: { literal: "Open" }, availability: { available: true as const }, accepts: [], returns: [] }] },
            target: { subject: { kind: "trap", id: requestId }, version: "v1" },
            round_id: "r1",
            commands: { open: { id: requestId, title: "Trap", version: "v1", uses: offeredUses } },
          };
        } },
        { ...openDef, handle: async (_caller, input) => {
          const id = (input as { id: string }).id;
          await services!.database!.transaction(tx => { tx.run("INSERT OR REPLACE INTO notes (id) VALUES (?)", [id]); });
          // Decision commit already ran `onSaved(true)` so `decideFromCard` skips `pageCurrent()`.
          afterCommit?.();
          return { ok: true };
        } },
      ],
    }),
  };

  const s = await desk(t, { fixtures: [trap] }), { service } = s.host.permissions!;
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: s.projectId };
  // 1) recordActionGrant honors in-tx assertBeforeStore and rolls back on throw.
  const txSubject = `workflow:${TRAP}:tx-guard`;
  await assert.rejects(
    service.recordActionGrant(person, { scope: { kind: "partition", partitionId: s.projectId }, subjectKey: txSubject, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid: TRAP, version: "v1", uses: [], asks: [] } }, () => { throw new Error("tx-guard-failed"); }),
    { message: "tx-guard-failed" },
  );
  assert.deepEqual(service.listGrantsSync({ subjectKey: txSubject }), []);

  // Helper to open a plugin page for TRAP and call `/api/host/plugin-page-grant`.
  const openPage = async () => {
    const res = await fetch(`${s.origin}/projects/${s.projectId}/api/host/plugin-pages`, { method: "POST", body: JSON.stringify({ plugin_id: TRAP }), headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return ((await res.json()) as { page_id: string }).page_id;
  };
  const postCard = async (pageId: string, body: unknown) => {
    const res = await fetch(`${s.origin}/projects/${s.projectId}/api/host/plugin-page-grant`, { method: "POST", body: JSON.stringify(body), headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), "x-molis-context-page": pageId } });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  // 2) `use.role` on non-`characters.content.read` (and spoofed provider) is rejected.
  const roles = openCharacters(s.home, LOCAL_PERSON_ACTOR_ID), { character_id } = roles.service.create({ title: "秘密角色", instructions: "只给合法读", host_tools: null }); roles.close();
  const pageId1 = await openPage();
  for (const badAction of [deskRef(NOTE), { capability_id: characterRoleActions.content.capability_id, provider_id: DESK_PROVIDER }]) {
    offeredUses = [{ action: badAction, role: { kind: "personal", character_id } }];
    const bad = await postCard(pageId1, { operation: "read", action: openDef.capability_id, request_id: "bad-role" });
    assert.deepEqual([bad.status, bad.body.code], [400, "actions.input_invalid"], JSON.stringify(badAction));
  }

  // 3) Closing the page after `decideFromCard`'s decision commits prevents `recordActionGrant` from persisting the grant.
  offeredUses = [{ action: deskRef(NOTE) }];
  const pageId2 = await openPage();
  const card = await postCard(pageId2, { operation: "read", action: openDef.capability_id, request_id: "race-close" });
  assert.equal(card.status, 200, JSON.stringify(card.body));
  let closedAfterCommit = false;
  afterCommit = () => { closedAfterCommit = true; pluginPagesFor(s.home).close(pageId2); };
  const raced = await postCard(pageId2, { operation: "allow", action: openDef.capability_id, request_id: "race-close", shown: card.body.shown, request_key: randomUUID() });
  assert.equal(closedAfterCommit, true, "decision committed before page closed");
  assert.deepEqual([raced.status, raced.body.code], [403, "actions.forbidden"], JSON.stringify(raced.body));
  assert.deepEqual(service.listGrantsSync({ subjectKey: `workflow:${TRAP}:race-close`, capabilityPrefix: "run:" }), [], "closed page must not persist unattended grant");
});

test("S-43 S-unattended-work P1-9 resolveActionAccount enforces per-action account_visible and readingCaller hides all accounts", { timeout: 60_000 }, async t => {
  const s = await desk(t), { service } = s.host.permissions!;
  await homeIntegrationRegistry(s.home);
  const person = await s.host.localPersonContext(s.project.reference);
  const provider = (await s.client.discover(person)).find(item => item.capability_id === "linear.task.read")!.provider;
  const acctA = withConnectorConnections(s.home, store => store.createToken({ serviceId: "linear", displayName: "Linear A", token: "private-key-linear-a" })).connection_id;
  const acctB = withConnectorConnections(s.home, store => store.createToken({ serviceId: "linear", displayName: "Linear B", token: "private-key-linear-b" })).connection_id;
  const accountSpec: ActionAccount & { send?: never } = { service_id: "linear", methods: ["token"] };
  const defA = serviceAction("linear.step.a", { account: accountSpec, effect: "read", title: "Step A", description: "Step A", input: objectSchema({}), output: objectSchema({}) }, async () => ({})).definition;
  const defB = serviceAction("linear.step.b", { account: accountSpec, effect: "read", title: "Step B", description: "Step B", input: objectSchema({}), output: objectSchema({}) }, async () => ({})).definition;
  const refA = { capability_id: defA.capability_id, provider_id: provider.provider_id };
  const refB = { capability_id: defB.capability_id, provider_id: provider.provider_id };

  const seen: ActionCallContext[] = [], work = randomUUID();
  const uses: UnattendedCoverage["uses"] = [
    { action: refA, effect: "read", permissions: [], account: acctA },
    { action: refB, effect: "read", permissions: [], account: acctB },
  ];
  await service.recordActionGrant(person, { scope: { kind: "partition", partitionId: s.projectId }, subjectKey: `workflow:${WORKFLOWS_PLUGIN_ID}:${work}`, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid: WORKFLOWS_PLUGIN_ID, version: "v1", uses, asks: [] } });
  const own = { capability_id: "fixture.begin", operation: "command" as const, action: { ...NOTE.action, permissions: ["desk:own"], trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } } };
  const client = { discoverOne: async (_: ActionCallContext, reference: ActionReference) => ({ ...reference, action: { effect: "read", permissions: [] } }), invoke: async (caller: ActionCallContext) => { seen.push(caller); return {}; } };
  const port = pluginUnattendedFor({ plugin_uuid: WORKFLOWS_PLUGIN_ID, actions: [own] } as unknown as PluginManifest, { provider_id: WORKFLOWS_PLUGIN_ID } as PluginStartContext, { home: s.home, client: client as never, project_id: s.projectId, permissions: () => service, assertActive: () => {} })!;
  await port.run(work, "v1", own as never, {});
  const [caller] = seen;

  const heldA = resolveActionAccount(s.home, caller!, defA, provider, { account: acctA }, service, () => undefined);
  assert.equal(heldA.selection?.account, acctA);
  heldA.dispose?.();

  // Step B cannot borrow Step A's account even on the same service.
  assert.throws(() => resolveActionAccount(s.home, caller!, defB, provider, { account: acctA }, service, () => undefined), { code: "service.account_unavailable" });
  const heldB = resolveActionAccount(s.home, caller!, defB, provider, { account: acctB }, service, () => undefined);
  assert.equal(heldB.selection?.account, acctB);
  heldB.dispose?.();

  // Listing accounts without an action reference reveals nothing to unattended work.
  assert.deepEqual(listActionAccounts(s.home, caller!, { service_id: "linear" }, service), []);

  // readingCaller strips account visibility even for an action that had one in the grant.
  const reader = readingCaller({ caller: caller!, target: refA, permissions: [], reads: [] }, () => new ActionError("actions.forbidden", "beyond", { text_key: "common.error.forbidden" }));
  assert.throws(() => resolveActionAccount(s.home, reader, defA, provider, { account: acctA }, service, () => undefined), { code: "service.account_unavailable" });
});
