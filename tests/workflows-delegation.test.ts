import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginActionDirectory, type PluginDatabase, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { WORKFLOWS_ACTION_PERMISSIONS, WORKFLOWS_PLUGIN_ID, createWorkflowsPlugin, workflowsActions, workflowsManifest, type WorkflowInstance } from "@molis-ai/molis-work-plugin-workflows";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/**
 * Workflows on the Plugin Runtime reaches every station, action step and judgment rule through the action directory (`actions:delegate`) as the
 * person, MCP client or Agent that started the call. These tests state what the plugin holds, what a caller reaches through it, and what it does
 * not widen: the person reaches what the person holds and the plugin does not; an MCP client or an Agent reaches only what its own grants and
 * action list name, and a step it cannot reach neither runs nor leaves an attempt on the run.
 */

/** A step target of the fixture provider: `permissions` are what a caller needs to see it, and the audiences let a workflow, an MCP client and an Agent reach it. */
function desk(name: string, permissions: string[]): ActionDefinition {
  return { capability_id: `fixture.desk.${name}`, operation: "command", action: { title: `台面 ${name}`, description: "A workflow step target", kind: "operation", effect: "local_write",
    scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions, subject_kinds: [],
    input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
    output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } } };
}
// A3 / Q3: this system-provider step uses a Host permission also required by Workflows continue.
const NOTE = desk("note", ["model:invoke"]);
/** A permission the person holds over the project and the Workflows plugin does not (the Manifest below proves the second half). */
const SETTINGS = desk("settings", ["projects:settings"]);
/** A permission nobody on the page holds. */
const ADMIN = desk("admin", ["delegate:admin"]);
/** An irreversible step that declares a permission the person holds, as `todo.items.delete` or `pages.delete` do; `ERASE_SAVED` is the same step as a workflow saved it. */
const ERASE_SAVED = desk("erase", ["model:invoke"]);
const irreversible = (effect: "destructive" | "external_send"): ActionDefinition => ({ ...ERASE_SAVED, action: { ...ERASE_SAVED.action, effect } });
const ERASE = irreversible("destructive");
/** The kernel's own refusal when called directly as a workflow. */
const STOPS_AT_DELETE = "这一步是删除类操作，现在不能在流程里自动执行。请把这一步从流程里去掉，需要时自己动手删除。";
/**
 * The Host's own provider (`HOST_PROVIDER_ID`), where the person holds what each action asks (PG-007 stage 4): a made-up host provider
 * would give the person nothing, so the page could not reach NOTE or SETTINGS for a reason this file does not test.
 */
const PROVIDER = "platform";
const ref = (definition: ActionDefinition): ActionReference => ({ capability_id: definition.capability_id });
const stepRef = (definition: ActionDefinition) => ({ ...ref(definition), provider_id: PROVIDER });
// A station's content actions define delegated reads. Its platform-only demo initializer is not a workflow station.
const FEED_PERMISSIONS = feedManifest.actions!.filter(definition => definition.action.workflow_content?.id === "feed").flatMap(definition => definition.action.permissions);
const AGENT_PERMISSIONS = [...new Set([...WORKFLOWS_ACTION_PERMISSIONS, "model:invoke", ...FEED_PERMISSIONS])];

interface Reached { readonly capability_id: string; readonly actor_id: string; readonly audience: string; readonly delegated_by: string | undefined; readonly title: string | undefined }
const titleOf = (input: unknown): string | undefined => (typeof input === "object" && input !== null && "title" in input && typeof input.title === "string" ? input.title : undefined);

/** A project with a Feed item, the three fixture targets, and the page's own routes of the Workflows plugin: the production path of a request. */
async function setup(t: TestContext, targets: readonly ActionDefinition[] = [NOTE, SETTINGS, ADMIN]) {
  const served = await openTestHome(t, { catalogPolicy: false });
  const project = await served.createProject("Workflows delegation", ["feed", "workflows"].map(builtinPluginUuid));
  const projectId = project.project_id;
  const seed = new LocalProjectDatabase(project.database_path);
  try {
    const source = (await createLocalFeedSourceService(seed.db, projectId).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
    createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "note", title: "导出失败", summary: "客户反馈", body: "客户的周报导出一直失败。",
      url: "https://example.com/note", occurredAt: new Date().toISOString(), attention: false });
  } finally { seed.close(); }
  const reached: Reached[] = [];
  const offer = (definitions: readonly ActionDefinition[]) => served.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: PROVIDER, title: "台面", kind: "system" },
    definitions: [...definitions], handlers: definitions.map(definition => ({ ...definition, handle: async (caller: ActionExecutionContext, input: unknown) => {
      reached.push({ capability_id: definition.capability_id, actor_id: caller.actor_id, audience: caller.audience, delegated_by: caller.delegated_by, title: titleOf(input) });
      return { ok: true };
    } })) });
  let withdraw = offer(targets);
  t.after(() => withdraw());
  /** The same provider offering other definitions: a step saved before is now what `definitions` say it is. */
  const reoffer = (definitions: readonly ActionDefinition[]) => { withdraw(); withdraw = offer(definitions); };
  const root = `${served.origin}/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}`;
  const call = async (method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}) => {
    const response = await fetch(root + pathname, { method, headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const client = served.host.actionClient(project.reference);
  const log = (capabilityId: string) => served.host.callLog!.list(projectId).filter(row => row.capability_id === capabilityId);
  /** Feed, then the target as an action step: the shape a person builds in the editor. */
  const station = (target: ActionDefinition) => ({ plugin: "action", action: { ref: stepRef(target), title: target.action.title, group: "台面", mapping: { title: { from: "title" } } } });
  const chain = (target: ActionDefinition) => ({ stations: [{ plugin: "feed" }, station(target)],
    links: [{ kind: "function", title_template: "{title}", body_template: "{body}", instructions: "" }] });
  /** A run waiting at the Feed item, made as the person on the page. */
  const run = async (target: ActionDefinition) => {
    const created = await call("POST", "/workflows", { title: `到 ${target.capability_id}`, chain: chain(target) });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const workflowId = (created.body.workflow as { workflow_id: string }).workflow_id;
    const items = (await call("GET", "/workflows/stations/feed/items")).body.items as Array<{ item_id: string }>;
    const started = await call("POST", `/workflows/${workflowId}/instances`, { item_id: items[0]!.item_id });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return (started.body.instance as WorkflowInstance).instance_id;
  };
  const instance = async (id: string) => (await call("GET", `/workflows/instances/${id}`)).body.instance as WorkflowInstance;
  /** A caller shaped like an Agent run: the audience, the permissions it was given, and the list of actions it may use. */
  const agent = (allowed?: readonly ActionReference[]): ActionCallContext => ({ actor_id: "agent:wf-test", audience: "agent", principal: { kind: "assistant" }, project_id: projectId,
    permissions: AGENT_PERMISSIONS, ...(allowed ? { allowed_actions: allowed.map(item => ({ ...item })) } : {}) });
  /** Without an action list the Agent sees every action its audience and permissions reach. */
  const feedContent = async (): Promise<ActionView[]> => (await client.discover(agent())).filter(view => view.action.workflow_content?.id === "feed");
  return { ...served, project, projectId, reached, call, client, log, chain, run, instance, agent, feedContent, reoffer };
}

const attempted = (instance: WorkflowInstance) => instance.steps[0]!.pending?.attempted_at;

test("W5-01-WORKFLOWS-01 the Manifest asks for the permissions the plugin needs, and start succeeds when one grant is withheld (P1-34 lazy checks)", async () => {
  // Installing grants every declared permission (install means grant); individual permissions are enforced lazily by platform services on use (P1-34 / Decision 70 & 87).
  // Decision 87 A2 / U-01: reading Feed stations requires an explicit `feed:read` declaration on the delegating plugin.
  const required = workflowsManifest.permissions.map(item => item.permission).sort();
  assert.deepEqual(required, ["actions:delegate", "artifact:write", "feed:read", "model:invoke", "storage:private", "workflows:read", "workflows:write"]);
  // The write grant belongs to pinning a workflow definition. No station or step gets to use it.
  assert.deepEqual(workflowsManifest.actions!.filter(d => d.action.permissions.includes("artifact:write")).map(d => d.capability_id),
    ["workflows.definition.pin"]);
  for (const permission of [...FEED_PERMISSIONS.filter(item => item !== "model:invoke" && item !== "feed:read" && item !== "artifact:write"), "projects:settings", "delegate:admin"]) assert.equal(workflowsManifest.permissions.some(item => item.permission === permission), false, permission);

  const database: PluginDatabase = { get: () => null, all: () => [], transaction: () => { throw new Error("no write is made while starting"); } };
  const directory: PluginActionDirectory = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw new Error("nothing is reached while starting"); }, check: async () => {} };
  const contextWith = (grants: readonly string[], services: PluginStartContext["services"]): PluginStartContext => ({ install_id: "workflows-test", installation_generation: "1", plugin_id: WORKFLOWS_PLUGIN_ID, provider_id: WORKFLOWS_PLUGIN_ID,
    deployment: "local", grants: [...grants], project_id: "p", services,
    requireGrant: permission => { if (!grants.includes(permission)) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`); } });
  const unused = async (): Promise<never> => { throw new Error("unused"); };
  const services: NonNullable<PluginStartContext["services"]> = { database, actions: { directory, availability: () => ({ available: false, code: "actions.unavailable", reason: "unused" }), discoverOne: async () => undefined, discover: async () => [], invoke: unused, invokeQuery: unused },
    ui: { register: () => {}, unregister: () => {}, invalidate: () => {} } };
  const { database: omittedDatabase, ...noDatabase } = services;
  const { actions: omittedActions, ...noActions } = services;
  const started = await createWorkflowsPlugin().start(contextWith(required, services));
  assert.ok(started);
  assert.deepEqual((started.routes ?? []).map(route => route.route_id).sort(), (workflowsManifest.routes ?? []).map(route => route.route_id).sort());
  for (const missing of required) {
    const partial = await createWorkflowsPlugin().start(contextWith(required.filter(permission => permission !== missing), services));
    assert.ok(partial.actions?.length, `start without ${missing} succeeds and leaves enforcement to lazy service checks`);
  }
  await assert.rejects(createWorkflowsPlugin().start(contextWith(required, noDatabase)), { code: "actions.unredeemed", text_key: "common.error.unavailable" });
  await assert.rejects(createWorkflowsPlugin().start(contextWith(required, noActions)), { code: "actions.unredeemed", text_key: "common.error.unavailable" });
});

test("W5-01-WORKFLOWS-01 a project runs the plugin, and every Workflows action is still registered under its plugin id", async t => {
  const s = await setup(t);
  const views = (await s.client.discover(s.agent())).filter(view => view.capability_id.startsWith("workflows."));
  assert.deepEqual(
    views.map(view => view.capability_id).sort(),
    workflowsManifest.actions!.filter(definition => definition.action.audiences.includes("agent")).map(definition => definition.capability_id).sort(),
  );
  assert.ok(views.every(view => view.provider.provider_id === WORKFLOWS_PLUGIN_ID), "the provider identity did not change with the move");
  const personViews = (await s.client.discover({
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: s.projectId, permissions: WORKFLOWS_ACTION_PERMISSIONS,
  })).filter((view: ActionView) => view.capability_id.startsWith("workflows."));
  assert.deepEqual(personViews.map((view: ActionView) => view.capability_id).sort(), workflowsManifest.actions!.map(definition => definition.capability_id).sort());
  assert.ok(personViews.some((view: ActionView) => view.capability_id === workflowsActions.retry.capability_id), "user discovery includes user-only workflows.instances.retry");
  assert.ok(personViews.every((view: ActionView) => view.provider.provider_id === WORKFLOWS_PLUGIN_ID));
  assert.equal((await s.call("GET", "/workflows")).status, 200);
});

test("W5-01-WORKFLOWS-03 from the page, a station and a step are reached as the person: what the person holds and the plugin does not, not what the person lacks", async t => {
  const s = await setup(t);
  // The directory the editor offers is the person's: the step needing `projects:settings` is there, the one needing `delegate:admin` is not.
  const offered = await workflowChoices(async cursor =>
    (await s.call("GET", "/workflows/steps/actions" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""))).body as unknown as Page<{ ref: ActionReference }>);
  assert.ok(offered.some(row => row.ref.capability_id === SETTINGS.capability_id));
  assert.ok(offered.some(row => row.ref.capability_id === NOTE.capability_id));
  assert.equal(offered.some(row => row.ref.capability_id === ADMIN.capability_id), false);
  const refused = await s.call("POST", "/workflows", { title: "没有权限的一步", chain: s.chain(ADMIN) });
  assert.notEqual(refused.status, 200);
  assert.equal(refused.body.code, "workflows.unavailable");
  assert.deepEqual(s.reached, [] as Reached[]);

  const id = await s.run(SETTINGS);
  const continued = await s.call("POST", `/workflows/instances/${id}/continue`, {});
  assert.equal(continued.status, 200, JSON.stringify(continued.body));
  assert.equal((continued.body.instance as WorkflowInstance).status, "done");
  // The target ran once, as workflow, for the person who pressed the button, and the call log says the plugin carried it.
  assert.equal(s.reached.length, 1);
  const [own] = s.log("workflows.instances.continue");
  assert.equal(own!.audience, "user"); assert.equal(own!.delegated_by, undefined);
  assert.deepEqual([s.reached[0]!.capability_id, s.reached[0]!.audience, s.reached[0]!.delegated_by, s.reached[0]!.actor_id], [SETTINGS.capability_id, "workflow", WORKFLOWS_PLUGIN_ID, own!.actor_id]);
  const [step] = s.log(SETTINGS.capability_id);
  assert.deepEqual([step!.actor_id, step!.audience, step!.delegated_by, step!.ok], [own!.actor_id, "workflow", WORKFLOWS_PLUGIN_ID, true]);
  // The Feed station was read through the same door (a query, so it leaves no row in the call log of commands): the step was handed the item the station read.
  assert.equal(s.reached[0]!.title, "导出失败");
});

test("W5-01-WORKFLOWS-04 an MCP client that holds continue and the Feed station but whose step the person turned off is refused, the step never runs and no attempt is left; turned back on, it runs as workflow", async t => {
  const s = await setup(t);
  const id = await s.run(NOTE);
  const feed = await s.feedContent();
  assert.ok(feed.length >= 2, "the Feed station has list and read actions to grant");
  await s.grant("client-wf", s.projectId, [ref(workflowsActions.continue), ref(workflowsActions.instance), ...feed]);
  const mcp = await s.mcp("client-wf", s.projectId);
  // With the client on in the space, an ordinary write passes on the space's default (batch 113 P3a); the person turned this one step off,
  // an explicit refusal of that action alone.
  const [noteView] = (await s.inspect("client-wf", s.projectId)).filter(view => view.capability_id === NOTE.capability_id);
  await s.revoke("client-wf", s.projectId, [noteView!]);

  // The client holds the permission the step needs (it is the one `continue` needs), so only the person's refusal separates them.
  await assert.rejects(mcp.client.invoke(mcp.caller, ref(workflowsActions.continue), { id }), { code: "workflows.unavailable" });
  assert.deepEqual(s.reached, [] as Reached[], "the step never ran");
  assert.equal(attempted(await s.instance(id)), undefined, "and the run holds no attempt for a retry to be told about");
  assert.equal(s.log(NOTE.capability_id).length, 0, "no call to the step reached the log");

  // The same client with the step turned back on: it runs, as workflow, still the client's own identity.
  await s.grant("client-wf", s.projectId, [noteView!]);
  const done = await mcp.client.invoke(mcp.caller, ref(workflowsActions.continue), { id }) as { instance: WorkflowInstance };
  assert.equal(done.instance.status, "done");
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, "client-wf", "workflow", WORKFLOWS_PLUGIN_ID]]);
  const [outer] = s.log(workflowsActions.continue.capability_id);
  assert.deepEqual([outer!.actor_id, outer!.audience, outer!.delegated_by], ["client-wf", "mcp", undefined]);
});

test("W5-01-WORKFLOWS-05 an Agent whose action list leaves the step out is refused, and the step never runs; with it listed, it runs as workflow", async t => {
  const s = await setup(t);
  const id = await s.run(NOTE);
  const feed = (await s.feedContent()).map(view => ({ ...ref(view), provider_id: view.provider.provider_id }));
  assert.ok(feed.length >= 2);
  const without = s.agent([{ ...ref(workflowsActions.continue), provider_id: WORKFLOWS_PLUGIN_ID }, ...feed]);
  await assert.rejects(s.client.invoke(without, workflowsActions.continue, { id }), { code: "workflows.unavailable" });
  assert.deepEqual(s.reached, [] as Reached[]);
  assert.equal(attempted(await s.instance(id)), undefined);
  const listed = s.agent([{ ...ref(workflowsActions.continue), provider_id: WORKFLOWS_PLUGIN_ID }, ...feed, stepRef(NOTE)]);
  const done = await typedActionClient(s.client).invoke(listed, workflowsActions.continue, { id });
  assert.equal(done.instance.status, "done");
  assert.deepEqual(s.reached.map(row => [row.capability_id, row.actor_id, row.audience, row.delegated_by]), [[NOTE.capability_id, "agent:wf-test", "workflow", WORKFLOWS_PLUGIN_ID]]);
});

/**
 * S-irreversible-callers: until 「执行前先问」 reaches workflow stations (P3b), a workflow does not run a deletion or a send. A saved delete step
 * stops with a plain reason and nothing is deleted; the editor no longer offers it; an MCP client granted the step does not reach it through a
 * workflow either. The person still runs it directly.
 */
for (const [effect, key] of [["destructive", "workflows.error.action-delete"], ["external_send", "workflows.error.action-send"]] as const) {
  test(`S-irreversible-callers a saved ${effect} step that declares a permission stops with the plain reason, never runs, leaves no attempt, and is not offered again`, async t => {
    const step = irreversible(effect);
    const args = { action: ERASE_SAVED.action.title };
    const words = pageText("zh", "workflows")(key, args);
    const s = await setup(t, [NOTE, ERASE_SAVED]);
    const id = await s.run(ERASE_SAVED);
    s.reoffer([NOTE, step]);
    const stopped = await s.call("POST", `/workflows/instances/${id}/continue`, {});
    assert.notEqual(stopped.status, 200);
    assert.equal(stopped.body.code, "workflows.unavailable");
    assert.equal(stopped.body.text_key, key);
    assert.deepEqual(stopped.body.text_args, args);
    assert.equal(stopped.body.error, words, "the person reads why this action stopped and what to do");
    assert.deepEqual(s.reached, [], "nothing was deleted or sent");
    assert.equal(attempted(await s.instance(id)), undefined, "and no attempt waits on the run");
    assert.notEqual((await s.instance(id)).status, "done");
    assert.equal(s.log(step.capability_id).length, 0);

    const offered = await workflowChoices(async cursor =>
      (await s.call("GET", "/workflows/steps/actions" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""))).body as unknown as Page<{ ref: ActionReference }>);
    assert.ok(offered.some(row => row.ref.capability_id === NOTE.capability_id));
    for (const hidden of [step.capability_id, charactersActions.state.capability_id]) assert.equal(offered.some(row => row.ref.capability_id === hidden), false, `${hidden} is not offered as a step`);
    const saved = await s.call("POST", "/workflows", { title: "交出去", chain: s.chain(step) });
    assert.equal(saved.body.code, "workflows.unavailable");
    assert.equal(saved.body.text_key, key);
    assert.deepEqual(saved.body.text_args, args);
    assert.equal(saved.body.error, words);

    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: s.projectId, permissions: step.action.permissions };
    assert.deepEqual(await s.client.invoke(person, step, { title: "本人直接做" }), { ok: true }, "the person's own call is not what this stops");
    const reached: readonly Reached[] = s.reached;
    assert.deepEqual(reached.map(row => [row.capability_id, row.audience]), [[step.capability_id, "user"]]);
  });
}

test("S-irreversible-callers an MCP client granted a delete-class step does not reach it through a workflow: the step never runs and no attempt is left", async t => {
  const s = await setup(t, [NOTE, ERASE_SAVED]);
  const id = await s.run(ERASE_SAVED);
  s.reoffer([NOTE, ERASE]);
  const [erase] = (await s.inspect("client-erase", s.projectId)).filter(view => view.capability_id === ERASE.capability_id);
  assert.ok(erase);
  await s.grant("client-erase", s.projectId, [ref(workflowsActions.continue), ref(workflowsActions.instance), ...await s.feedContent(), erase]);
  const mcp = await s.mcp("client-erase", s.projectId);
  await assert.rejects(mcp.client.invoke(mcp.caller, ref(workflowsActions.continue), { id }), {
    code: "workflows.unavailable", text_key: "workflows.error.action-delete", text_args: { action: ERASE_SAVED.action.title },
  });
  assert.deepEqual(s.reached, []);
  assert.equal(attempted(await s.instance(id)), undefined);
});

test("S-irreversible-callers characters.state tombstoned is refused to a workflow call and to an MCP client that was not granted it; the role stays as it was", async t => {
  const s = await setup(t);
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: s.projectId, permissions: ["artifact:read", "artifact:write"] };
  const owner = bindActionClient(s.client, () => person);
  const input = { title: "核对员", instructions: "先验证再下结论。", host_tools: null };
  const { character } = await owner.invoke(charactersActions.create, input);
  const role = { kind: "personal" as const, character_id: character.character_id };
  const tombstone = { id: character.character_id, state: "tombstoned" as const };
  const readRole = async () => ({
    catalog: await owner.invoke(charactersActions.rolesList, {}),
    content: await owner.invoke(charactersActions.content, { role }),
  });
  const before = await readRole();
  assert.deepEqual(before.catalog.originals.map(({ ref, title, state }) => ({ ref, title, state })), [{ ref: role, title: input.title, state: "active" }]);
  assert.deepEqual(before.content, input);

  // A workflow call as the same person (a station, or a plugin's actions:delegate call): the directory says why, and the call is refused.
  const workflow: ActionCallContext = { ...person, audience: "workflow", principal: simulatedPrincipal("workflow") };
  const [view] = (await s.client.discover(workflow)).filter((row: ActionView) => row.capability_id === charactersActions.state.capability_id);
  assert.ok(view && !view.availability.available);
  const { reason, ...refusal } = view.availability;
  assert.ok(reason);
  assert.deepEqual(refusal, { available: false, code: "actions.unavailable", text_key: "workbench.kernel.error.workflow-delete" });
  await assert.rejects(s.client.invoke(workflow, charactersActions.state, tombstone), { code: "actions.unavailable", text_key: "workbench.kernel.error.workflow-delete" });
  assert.deepEqual(await readRole(), before);

  // An MCP client: the state change needs no permission, yet it is no longer open without the person's grant (mcp-client-calls openByDefault).
  const mcp = await s.mcp("client-roles", s.projectId);
  await assert.rejects(mcp.client.invoke(mcp.caller, ref(charactersActions.state), tombstone), { code: "mcp.action_revoked" });
  assert.deepEqual(await readRole(), before);
});
