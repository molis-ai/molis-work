import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginActionDirectory, type PluginDatabase, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { WORKFLOWS_PLUGIN_ID, createWorkflowsPlugin, workflowsActions as w, workflowsManifest, type Ability } from "@molis-ai/molis-work-plugin-workflows";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { WORKFLOWS_ACTION_PERMISSIONS, deskAction, deskRef, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/**
 * Workflows on the Plugin Runtime does every step through the action directory (`actions:delegate`) as the person, MCP client or Agent that started
 * the run, also once that call has answered and the run goes on in the background. These tests state what the plugin holds, what a caller reaches
 * through it, and what it does not widen: a step a caller cannot reach does not run and leaves no attempt on the run.
 */

/** A3 / Q3: a Host-owned step uses a Host permission the caller of a run holds. */
const NOTE = deskAction("note", ["model:invoke"]);
/** A permission the person holds over the project and the Workflows plugin does not (the Manifest below proves the second half). */
const SETTINGS = deskAction("settings", ["projects:settings"]);
/** A permission nobody on the page holds. */
const ADMIN = deskAction("admin", ["delegate:admin"]);
const TARGETS = [NOTE, SETTINGS, ADMIN];

type Home = Awaited<ReturnType<typeof openWorkflowsHome>>;
/** A caller shaped like an Agent run: the audience, the permissions it was given, and the list of actions it may use. */
const agent = (s: Home, allowed?: readonly ActionReference[]): ActionCallContext => ({ actor_id: "agent:wf-test", audience: "agent", principal: { kind: "assistant" }, project_id: s.projectId,
  permissions: [...WORKFLOWS_ACTION_PERMISSIONS], ...(allowed ? { allowed_actions: allowed.map(item => ({ ...item })) } : {}) });
const offered = async (s: Home) => (await workflowChoices(async cursor => await s.ok<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "")))).map(row => row.action.capability_id);
const ref = ({ capability_id }: { capability_id: string }): ActionReference => ({ capability_id });
const own = (action: { capability_id: string }) => ({ capability_id: action.capability_id, provider_id: WORKFLOWS_PLUGIN_ID });

test("W5-01-WORKFLOWS-01 the Manifest asks for the permissions the plugin needs, and start succeeds when one grant is withheld (P1-34 lazy checks)", async () => {
  // Installing grants every declared permission (install means grant); individual permissions are enforced lazily by platform services on use (P1-34 / Decision 70 & 87).
  // Decision 87 A2 / U-01: a permission that belongs to one plugin's data is asked for by name; the person's roles and accounts are too.
  const required = workflowsManifest.permissions.map(item => item.permission).sort();
  assert.deepEqual(required, ["actions:delegate", "agent:run", "artifact:write", "connections:use", "feed:read", "model:invoke", "notifications:write", "sessions:history", "storage:private", "workflows:read", "workflows:write", "workspace:read"]);
  // The write grant belongs to pinning a workflow definition. No step gets to use it.
  assert.deepEqual(workflowsManifest.actions!.filter(d => d.action.permissions.includes("artifact:write")).map(d => d.capability_id),
    ["workflows.definition.pin"]);
  for (const permission of ["projects:settings", "delegate:admin"]) assert.equal(workflowsManifest.permissions.some(item => item.permission === permission), false, permission);

  const database: PluginDatabase = { get: () => null, all: () => [], requests: { done: () => null, doneOf: () => [] }, transaction: () => { throw new Error("no write is made while starting"); } };
  const directory: PluginActionDirectory = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw new Error("nothing is reached while starting"); }, check: async () => {} };
  const contextWith = (grants: readonly string[], services: PluginStartContext["services"]): PluginStartContext => ({ install_id: "workflows-test", installation_generation: "1", plugin_id: WORKFLOWS_PLUGIN_ID, provider_id: WORKFLOWS_PLUGIN_ID,
    deployment: "local", grants: [...grants], project_id: "p", services,
    requireGrant: permission => { if (!grants.includes(permission)) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`, { key: "" }); } });
  const kept: string[] = [], unused = async (): Promise<never> => { throw new Error("unused"); };
  const services: NonNullable<PluginStartContext["services"]> = { database, actions: { directory, availability: () => ({ available: false, code: "actions.unavailable", reason: "unused" }), discoverOne: async () => undefined, discover: async () => [], invoke: unused, invokeQuery: unused },
    ui: { register: () => {}, unregister: () => {}, invalidate: () => {} }, background: { start: unused, keep: (job: string) => { kept.push(job); } } as never, fixedVersions: {} as never, agents: {} as never };
  const { database: omittedDatabase, ...noDatabase } = services;
  const { actions: omittedActions, ...noActions } = services;
  const started = await createWorkflowsPlugin().start(contextWith(required, services));
  assert.ok(started);
  assert.deepEqual(kept, workflowsManifest.background?.jobs.map(job => job.job_id), "what it looks after at each start is the job it declares");
  assert.deepEqual((started.routes ?? []).map(route => route.route_id).sort(), (workflowsManifest.routes ?? []).map(route => route.route_id).sort());
  for (const missing of required) {
    const partial = await createWorkflowsPlugin().start(contextWith(required.filter(permission => permission !== missing), services));
    assert.ok(partial.actions?.length, `start without ${missing} succeeds and leaves enforcement to lazy service checks`);
  }
  await assert.rejects(createWorkflowsPlugin().start(contextWith(required, noDatabase)), { code: "actions.unredeemed", text_key: "common.error.unavailable" });
  await assert.rejects(createWorkflowsPlugin().start(contextWith(required, noActions)), { code: "actions.unredeemed", text_key: "common.error.unavailable" });
});

test("W5-01-WORKFLOWS-01 a project runs the plugin, and every Workflows action is registered under its plugin id", async t => {
  const s = await openWorkflowsHome(t);
  const mine = (views: readonly ActionView[]) => views.filter(view => view.capability_id.startsWith("workflows."));
  const seen = mine(await s.client.discover(agent(s))), all = mine(await s.client.discover(s.person()));
  assert.deepEqual(seen.map(view => view.capability_id).sort(), workflowsManifest.actions!.filter(definition => definition.action.audiences.includes("agent")).map(definition => definition.capability_id).sort());
  // The rest are the plugin's own and a workflow's that starts by itself: nobody sees them.
  assert.deepEqual(all.map(view => view.capability_id).sort(), workflowsManifest.actions!.filter(definition => definition.action.audiences.includes("user")).map(definition => definition.capability_id).sort());
  assert.deepEqual(workflowsManifest.actions!.filter(definition => !definition.action.audiences.includes("user")).map(definition => definition.capability_id).sort(), [w.autoWake, w.begin, w.carryOn].map(definition => definition.capability_id).sort());
  assert.ok([...seen, ...all].every(view => view.provider.provider_id === WORKFLOWS_PLUGIN_ID));
  // What only the person answers is not an Agent's to press.
  for (const action of [w.answer, w.send]) assert.equal(seen.some(view => view.capability_id === action.capability_id), false, action.capability_id);
});

test("W5-01-WORKFLOWS-03 from the page a step is reached as the person: what the person holds and the plugin does not, not what the person lacks", async t => {
  const s = await openWorkflowsHome(t, { targets: TARGETS }), choices = await offered(s);
  assert.deepEqual([NOTE, SETTINGS, ADMIN].map(one => choices.includes(one.capability_id)), [true, true, false]);

  // A draft keeps a step nobody can do; starting it says so, and nothing runs.
  const lacking = await s.save("没有权限的一步", [deskStep(NOTE), deskStep(ADMIN)]), refused = await s.call("POST", `/workflows/${lacking.workflow_id}/runs`);
  assert.notEqual(refused.status, 200);
  assert.equal(refused.body.text_key, "workflows.error.action-gone");
  assert.equal(s.reached.length, 0);

  const first = deskStep(SETTINGS, "导出失败");
  const flow = await s.save("两步", [first, deskStep(NOTE, { step: first.step_id, path: "note" })]), run = await s.start(flow.workflow_id);
  assert.equal((await s.settled(run)).run.state, "done");
  // Each step ran once, as workflow, for the person who pressed Start, and the call log says the plugin carried it.
  const [started] = s.log("workflows.runs.start");
  assert.deepEqual([started!.audience, started!.delegated_by], ["user", undefined]);
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.title, row.audience, row.delegated_by, row.actor_id]),
    [[SETTINGS.capability_id, "导出失败", "workflow", WORKFLOWS_PLUGIN_ID, started!.actor_id], [NOTE.capability_id, "记好了", "workflow", WORKFLOWS_PLUGIN_ID, started!.actor_id]]);
  const [step] = s.log(SETTINGS.capability_id);
  assert.deepEqual([step!.actor_id, step!.audience, step!.delegated_by, step!.ok], [started!.actor_id, "workflow", WORKFLOWS_PLUGIN_ID, true]);
});

test("W5-01-WORKFLOWS-04 an MCP client that may start a run but whose step the person turned off is refused, and the step never runs; turned back on, it runs as workflow under the client's own name", async t => {
  const s = await openWorkflowsHome(t, { targets: TARGETS });
  const flow = await s.save("一步", [deskStep(NOTE)]), start = { capability_id: w.start.capability_id };
  await s.grant("client-wf", s.projectId, [start, { capability_id: w.run.capability_id }]);
  const mcp = await s.mcp("client-wf", s.projectId);
  // With the client on in the space, an ordinary write passes on the space's default (batch 113 P3a); the person turned this one step off,
  // an explicit refusal of that action alone. The client holds the permission the step needs, so only the refusal separates them.
  const [view] = (await s.inspect("client-wf", s.projectId)).filter(one => one.capability_id === NOTE.capability_id);
  await s.revoke("client-wf", s.projectId, [view!]);
  await assert.rejects(mcp.client.invoke(mcp.caller, start, { id: flow.workflow_id }), { text_key: "workflows.error.action-gone" });
  assert.deepEqual([s.reached.length, s.log(NOTE.capability_id).length], [0, 0], "the step never ran, and no call to it reached the log");

  await s.grant("client-wf", s.projectId, [view!]);
  const { run } = await mcp.client.invoke(mcp.caller, start, { id: flow.workflow_id }) as { run: { run_id: string } };
  assert.equal((await s.settled(run.run_id)).run.state, "done");
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, "client-wf", "workflow", WORKFLOWS_PLUGIN_ID]]);
  const outer = s.log(w.start.capability_id).at(-1)!;
  assert.deepEqual([outer.actor_id, outer.audience, outer.delegated_by], ["client-wf", "mcp", undefined]);
});

test("W5-01-WORKFLOWS-05 an Agent whose action list leaves the step out is refused, and the step never runs; with it listed, it runs as workflow", async t => {
  const s = await openWorkflowsHome(t, { targets: TARGETS }), client = typedActionClient(s.client);
  const flow = await s.save("一步", [deskStep(NOTE)]);
  await assert.rejects(client.invoke(agent(s, [own(w.start)]), w.start, { id: flow.workflow_id }), { text_key: "workflows.error.action-gone" });
  assert.equal(s.reached.length, 0);
  const { run } = await client.invoke(agent(s, [own(w.start), deskRef(NOTE)]), w.start, { id: flow.workflow_id });
  assert.equal((await s.settled(run.run_id)).run.state, "done");
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, "agent:wf-test", "workflow", WORKFLOWS_PLUGIN_ID]]);
});

/**
 * S-irreversible-callers: a deletion is never a workflow's step, saved or not. A send is one, and waits at that step for the person; whoever started
 * the run, nothing goes out before they have agreed to exactly that content.
 */
test("S-irreversible-callers a step that became a deletion is not offered and does not run, for the person, an MCP client granted it, or an Agent", async t => {
  const saved = deskAction("erase", ["model:invoke"]), erase = { ...saved, action: { ...saved.action, effect: "destructive" as const } };
  const s = await openWorkflowsHome(t, { targets: [NOTE, saved] });
  const flow = await s.save("交出去", [deskStep(saved)]);
  s.reoffer([NOTE, erase]);
  const choices = await offered(s);
  assert.ok(choices.includes(NOTE.capability_id));
  for (const hidden of [erase.capability_id, charactersActions.delete.capability_id]) assert.equal(choices.includes(hidden), false, `${hidden} is not offered as a step`);
  const refused = await s.call("POST", `/workflows/${flow.workflow_id}/runs`);
  assert.deepEqual([refused.body.text_key, refused.body.text_args], ["workflows.error.action-gone", { action: saved.action.title }]);
  const [view] = (await s.inspect("client-erase", s.projectId)).filter(one => one.capability_id === erase.capability_id);
  await s.grant("client-erase", s.projectId, [{ capability_id: w.start.capability_id }, view!]);
  const mcp = await s.mcp("client-erase", s.projectId);
  await assert.rejects(mcp.client.invoke(mcp.caller, { capability_id: w.start.capability_id }, { id: flow.workflow_id }), { text_key: "workflows.error.action-gone" });
  await assert.rejects(s.client.invoke(agent(s), w.start, { id: flow.workflow_id }), { text_key: "workflows.error.action-gone" });
  assert.deepEqual([s.reached.length, s.log(erase.capability_id).length], [0, 0], "nothing was deleted");
  assert.deepEqual(await s.client.invoke(s.person(erase.action.permissions), erase, { title: "本人直接做" }), { note: "记好了" }, "the person's own call is not what this stops");
});

test("S-irreversible-callers a send waits at its step whoever started the run; without the platform's proof of the person's decision nothing goes out", async t => {
  const letter = deskAction("letter", ["model:invoke"], { effect: "external_send" });
  const s = await openWorkflowsHome(t, { targets: [NOTE, letter] }), step = deskStep(letter, "周六见");
  const flow = await s.save("发一封", [step, deskStep(NOTE, "发完记一笔")]);
  assert.ok((await offered(s)).includes(letter.capability_id));
  const runs = [await s.start(flow.workflow_id), (await typedActionClient(s.client).invoke(agent(s), w.start, { id: flow.workflow_id })).run.run_id];
  for (const id of runs) {
    const { run } = await s.settled(id), send = run.steps[0]!.send!;
    assert.deepEqual([run.state, send.input], ["waiting", { title: "周六见" }]);
    const agreed = { id, step: step.step_id, version: send.version, action: send.action, input: send.input };
    for (const caller of [s.person(), agent(s)]) await assert.rejects(s.client.invoke(caller, w.send, agreed), { code: "actions.forbidden" }, `${caller.audience} cannot send it by calling the action`);
  }
  assert.deepEqual([s.reached.length, s.log(letter.capability_id).filter(row => row.ok).length], [0, 0], "nothing went out");

  // The person reads the platform's card over exactly what would go out, changes a word, and presses Send.
  const [id] = runs, asks = { action: w.send.capability_id, request_id: `${id}:${step.step_id}` }, shown = await s.card({ operation: "read", ...asks });
  assert.deepEqual([shown.body.title, shown.body.provider, shown.body.input], [letter.action.title, "台面", { title: "周六见" }]);
  assert.equal(s.reached.length, 0, "reading the card sends nothing");
  const press = { operation: "send", ...asks, sends: shown.body.sends, input: { title: "周日见" }, request_key: "press-1" };
  assert.deepEqual((await s.card(press)).body, { decided: true });
  assert.equal((await s.settled(id!)).run.state, "done");
  // What the send came to is written after its decision was, and the run goes on from there by itself.
  assert.deepEqual(s.reached.map(row => [row.title, row.audience, row.delegated_by]), [["周日见", "workflow", WORKFLOWS_PLUGIN_ID], ["发完记一笔", "workflow", WORKFLOWS_PLUGIN_ID]]);
  // The same press again, or a new card for a step that is over, sends no second one.
  assert.notEqual((await s.card(press)).status, 200);
  assert.equal((await s.card({ operation: "read", ...asks })).body.code, "workflows.invalid");
  assert.equal(s.reached.length, 2);
  assert.equal((await s.view(runs[1]!)).run.state, "waiting", "the other run still waits for its own nod");
});

test("C-09 a client whose access is taken back while its run is under way does no further step, and the run says it was cut off", async t => {
  let withdraw = async () => {};
  const s = await openWorkflowsHome(t, { targets: TARGETS, handle: async () => { await withdraw(); return undefined; } });
  const flow = await s.save("两步", [deskStep(NOTE), deskStep(NOTE)]), start = { capability_id: w.start.capability_id };
  await s.grant("client-cut", s.projectId, [start]);
  const [startView] = (await s.inspect("client-cut", s.projectId)).filter(one => one.capability_id === start.capability_id), mcp = await s.mcp("client-cut", s.projectId);
  withdraw = async () => { await s.revoke("client-cut", s.projectId, [startView!]); };
  const { run } = await mcp.client.invoke(mcp.caller, start, { id: flow.workflow_id }) as { run: { run_id: string } };
  const now = await s.settled(run.run_id);
  assert.equal(s.reached.length, 1, "the second step was not done");
  assert.deepEqual([now.run.state, now.run.steps[0]!.state, now.run.steps[1]!.state], ["checking", "checking", "queued"], "what came of the first is for the person to say");
});

test("S-irreversible-callers characters.delete is refused to a workflow call and to an MCP client that was not granted it; the role stays as it was", async t => {
  const s = await openWorkflowsHome(t);
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: s.projectId, permissions: ["artifact:read", "artifact:write"] };
  const owner = bindActionClient(s.client, () => person);
  const input = { title: "核对员", instructions: "先验证再下结论。", host_tools: null };
  const { character } = await owner.invoke(charactersActions.create, input);
  const role = { kind: "personal" as const, character_id: character.character_id };
  const tombstone = { id: character.character_id };
  const readRole = async () => ({
    catalog: await owner.invoke(charactersActions.rolesList, {}),
    content: await owner.invoke(charactersActions.content, { role }),
  });
  const before = await readRole();
  assert.deepEqual(before.catalog.originals.map(({ ref, title, state }) => ({ ref, title, state })), [{ ref: role, title: input.title, state: "active" }]);
  assert.deepEqual(before.content, input);

  // A workflow call as the same person (a station, or a plugin's actions:delegate call): the directory says why, and the call is refused.
  const workflow: ActionCallContext = { ...person, audience: "workflow", principal: simulatedPrincipal("workflow") };
  const [view] = (await s.client.discover(workflow)).filter((row: ActionView) => row.capability_id === charactersActions.delete.capability_id);
  assert.ok(view && !view.availability.available);
  const { reason, ...refusal } = view.availability;
  assert.ok(reason);
  assert.deepEqual(refusal, { available: false, code: "actions.unavailable", text_key: "workbench.kernel.error.workflow-delete" });
  await assert.rejects(s.client.invoke(workflow, charactersActions.delete, tombstone), { code: "actions.unavailable", text_key: "workbench.kernel.error.workflow-delete" });
  assert.deepEqual(await readRole(), before);

  // An MCP client: the deletion needs no permission, yet it is no longer open without the person's grant (mcp-client-calls openByDefault).
  const mcp = await s.mcp("client-roles", s.projectId);
  await assert.rejects(mcp.client.invoke(mcp.caller, ref(charactersActions.delete), tombstone), { code: "mcp.action_revoked" });
  assert.deepEqual(await readRole(), before);
});
