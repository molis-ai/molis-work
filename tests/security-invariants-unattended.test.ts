import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginManifest, PluginStartContext, UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w, type AutoView, type RunSummary, type RunView } from "@molis-ai/molis-work-plugin-workflows";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { pluginUnattendedFor } from "../apps/local-host/dist/plugin-unattended.js";
import { invokeProjectReviewManagement } from "../apps/local-host/dist/project-review-entry.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel, wireText } from "./fixtures/recording-text-model.js";
import { deskAction, deskRef, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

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
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, `workflow:${workflow_id}`, "workflow", WORKFLOWS_PLUGIN_ID]]);
  // Their press is good for one write, and all of turning it on is in that one.
  assert.deepEqual(s.log(w.autoOpen.capability_id).map(row => row.ok), [true]);
  // The Host never called anything as the person for it.
  assert.ok(s.log(w.begin.capability_id).every(row => row.actor_id === `workflow:${workflow_id}` && row.audience === "workflow"));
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
  // Nobody was looking: the platform tells the person, once. The run is written down as waiting first and the person is told after that, so
  // a run that already waits does not mean they were told yet.
  const told = () => (withPersonNotices(s.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === WORKFLOWS_PLUGIN_ID);
  await until(() => told().length > 0, "the person is told");
  assert.deepEqual(told().map(row => [row.partition_id, row.channel_id, row.level, row.content.text, row.content.open]), [[s.projectId, "waits", "gentle",
    { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.auto.notice.waits", args: [{ name: "title", kind: "text", text: "早上发传单" }] }, { surface: WORKFLOWS_PLUGIN_ID, id: workflow_id, project_id: s.projectId }]]);
  // The kernel refuses it to such a caller whatever the caller says it holds.
  const itself: ActionCallContext = { actor_id: `workflow:${workflow_id}`, audience: "workflow", principal: { kind: "workflow", workflow_id }, project_id: s.projectId, permissions: [], allowed_actions: [deskRef(LEAFLET)] };
  await assert.rejects(s.client.invoke(itself, deskRef(LEAFLET), { title: "传单" }), { code: "actions.person_required" });
  assert.deepEqual(s.reached.map(row => row.capability_id), [NOTE.capability_id]);

  assert.equal(told().length, 1, "nothing more was said since");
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

test("S-unattended-work a step written as one of the person's roles reads that role by itself too, as the card said", { timeout: 120_000 }, async t => {
  const s = await desk(t, { model: true }), { requests } = await recordingTextModel(t, s.home, () => cogniaScriptedResponse({ name: "submit_answer", input: { title: "早报", text: "写好了" } }), s.withCatalog as never);
  const roles = openCharacters(s.home, LOCAL_PERSON_ACTOR_ID), { character_id } = roles.service.create({ title: "编辑", instructions: "说话短，不催人。", host_tools: null }); roles.close();
  const { workflow_id } = await s.save("早上写一段", [{ step_id: "step-write", type: "ai", how: "write", instructions: "写早报", uses: [], role: { ref: { kind: "personal", character_id }, title: "编辑" } }, deskStep(NOTE, { step: "step-write", path: "text" })], start);
  assert.deepEqual((await s.allow(workflow_id)).body, { decided: true });
  await s.fire();
  const run = await until(async () => (await s.runs(workflow_id))[0], "a run begins"), over = await s.settled(run.run_id);
  assert.deepEqual([over.run.state, s.reached.map(row => row.title)], ["done", ["写好了"]], JSON.stringify(over.run.steps));
  assert.match(requests.map(wireText).join("\n"), /不催人/u);
});

test("S-43 S-unattended-work the work reaches the actions of its grant as they were agreed to, and nothing beside them", { timeout: 60_000 }, async t => {
  const s = await desk(t), { service } = s.host.permissions!, seen: ActionCallContext[] = [];
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const } };
  const uses: UnattendedCoverage["uses"] = [{ action: deskRef(NOTE), effect: "local_write", permissions: ["desk:write"], account: "mine" }], work = randomUUID();
  const give = (id: string, plugin_uuid = WORKFLOWS_PLUGIN_ID) => service.recordActionGrant(person as never, { scope: { kind: "partition", partitionId: s.projectId }, subjectKey: `workflow:${id}`, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid, version: "v1", uses, asks: [deskRef(LEAFLET)] } });
  let effect = "local_write", permissions = ["desk:write"];
  const client = { discoverOne: async (_: ActionCallContext, reference: ActionReference) => ({ ...reference, action: { effect, permissions } }), invoke: async (caller: ActionCallContext) => { seen.push(caller); return {}; } };
  const own = { capability_id: "fixture.begin", operation: "command" as const, action: { ...NOTE.action, permissions: ["desk:own"], trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } } };
  const port = pluginUnattendedFor({ plugin_uuid: WORKFLOWS_PLUGIN_ID, actions: [own] } as unknown as PluginManifest, { provider_id: WORKFLOWS_PLUGIN_ID } as PluginStartContext, { client: client as never, project_id: s.projectId, permissions: () => service, assertActive: () => {} })!;
  const run = (id: string, version = "v1", command: unknown = own) => port.run(id, version, command as never, {});

  await assert.rejects(run(work), { code: "actions.forbidden" });
  await give(work); await give("another", "another-plugin");
  assert.deepEqual([port.standing(work)?.version, port.standing("another")], ["v1", null]);
  for (const refused of [() => run("another"), () => run(work, "v2"), () => run(work, "v1", NOTE)]) await assert.rejects(refused(), { code: "actions.forbidden" });
  assert.equal(seen.length, 0);
  await run(work);
  const [caller] = seen, beyond = { code: "actions.forbidden" };
  assert.deepEqual([caller!.actor_id, caller!.audience, caller!.principal, caller!.delegated_from_person], [`workflow:${work}`, "workflow", { kind: "workflow", workflow_id: work }, undefined]);
  assert.deepEqual([caller!.permissions, caller!.allowed_actions], [["desk:own", "desk:write"], [{ capability_id: own.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, deskRef(NOTE), deskRef(LEAFLET)]]);
  assert.deepEqual(["mine", "other"].map(account => caller!.account_visible!(account)), [true, false]);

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
  await service.revoke(person as never, service.listGrantsSync({ capabilityPrefix: "run:" }).find(row => row.subjectKey === `workflow:${work}`)!.grantId);
  assert.equal(held.signal!.aborted, true);
  await give(work);
  assert.throws(() => held.assertCurrent!(), beyond, "given again at once is a new permission, not the old one");
  assert.equal(port.standing(work)?.version, "v1");
  await port.withdraw("another"); await port.withdraw(work);
  assert.deepEqual([port.standing(work), service.listGrantsSync({ capabilityPrefix: "run:" }).filter(row => row.effect === "allow").map(row => row.subjectKey)], [null, ["workflow:another"]], "it takes away its own and no other plugin's");
});
