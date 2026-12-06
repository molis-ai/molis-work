import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionAudience, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

import { capability, isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { simulatedPrincipal } from "./fixtures/principals.js";
/**
 * S-73 (PG-028): a plugin's call to one of its own actions (`services.actions.invoke`) is made in the audience of the call it is part
 * of, so an Agent's, an MCP client's, a workflow's or another plugin's call does not become the person's by passing through the plugin's
 * own code. Without an outer call it is the installation's own (`plugin`) unless it runs in a route the person's page opened. Every test
 * asserts a refusal or a refused audience: the handler the call would have reached never runs.
 */

const DELEGATE = "actions:delegate";
const ALL: ActionAudience[] = ["user", "agent", "mcp", "workflow", "plugin"];

type Behavior = (context: PluginStartContext, caller: ActionExecutionContext) => Promise<unknown>;
interface StartedProbe {
  readonly actions: { readonly inner: ActionDefinition; readonly userOnly: ActionDefinition };
  readonly started: Array<Promise<unknown>>;
}

/** A project plugin (batch 109-3: every plugin runs in a partition) with an outer action, an inner one open to every audience, and one open to the person alone (the plugin audience reaches what agents reach). */
function selfCallProbe(name: string, options: { delegate?: boolean; atStart?: (context: PluginStartContext, self: StartedProbe) => void } = {}) {
  const id = testPluginUuid(`com.example.${name}`);
  const action = (suffix: string, audiences: ActionAudience[]): ActionDefinition => ({ capability_id: `${name}.${suffix}`, version: 1, operation: "command", action: {
    title: suffix, description: "A self call probe", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences, permissions: ["storage:private"], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "string" } } });
  const actions = { outer: action("outer", ALL), inner: action("inner", ALL), userOnly: action("user_only", ["user"]) };
  const contexts: PluginStartContext[] = [], seen: Record<string, ActionExecutionContext[]> = {}, behavior: Record<string, Behavior> = {}, started: Array<Promise<unknown>> = [];
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, version: "1.0.0", name, kind: "app",
    publisher: { publisher_id: "example", signature: `self-call-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "Keep what a call returned" },
      ...(options.delegate ? [{ permission: DELEGATE, reason: "Call other actions as the person who asked" },
        { permission: "self_call:read", reason: "Hold what the delegated target needs" }] : [])],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: Object.values(actions),
  }, async start(context) {
    contexts.push(context);
    options.atStart?.(context, { actions, started });
    return { kind: "app", actions: Object.values(actions).map(each => ({ ...each, async handle(caller) {
      (seen[each.capability_id] ??= []).push(caller);
      const suffix = each.capability_id.slice(name.length + 1);
      return behavior[suffix] ? behavior[suffix](context, caller) : "done";
    } })) };
  } };
  return { id, actions, contexts, seen, behavior, started, definition,
    saw: (each: ActionDefinition) => seen[each.capability_id] ?? [],
    ran: (each: ActionDefinition) => (seen[each.capability_id] ?? []).length };
}
type Probe = ReturnType<typeof selfCallProbe>;

const OPEN: ActionDefinition = { capability_id: "self_call.open", version: 1, operation: "command", action: { title: "Open", description: "A target open to every audience", kind: "operation", effect: "local_write",
  scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: ["self_call:read"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "string" } } };
const ref = (definition: ActionDefinition): ActionReference => ({ capability_id: definition.capability_id, version: definition.version });

async function setup(t: TestContext, probes: readonly Probe[]) {
  // Batch 109-3: the probes run in the project's partition, installed with every permission they declare (install means grant).
  const served = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: probes.map(probe => probe.definition) } } });
  const project = await served.createProject("Self call", []);
  const platform = (await grantPartitionFixture(served.host, project, probes[0]!.id)).platform;
  const client = served.host.actionClient(project.reference), targetRan: string[] = [], targetCallers: ActionExecutionContext[] = [];
  const dispose = served.host.actionRegistry().registerProvider({ provider: { provider_id: "self-call-targets", title: "Self call targets", kind: "system" }, definitions: [OPEN],
    handlers: [{ ...OPEN, handle: async (caller: ActionExecutionContext) => { targetRan.push(OPEN.capability_id); targetCallers.push(caller); return "done"; } }] });
  t.after(dispose);
  const caller = (audience: ActionAudience): ActionCallContext => ({ actor_id: audience === "user" ? LOCAL_PERSON_ACTOR_ID : `runtime:${audience}`, audience, principal: simulatedPrincipal(audience), project_id: project.project_id,
    permissions: ["storage:private", "self_call:read"] });
  return { ...served, project, platform, client, targetRan, targetCallers, caller, run: (_probe: Probe, definition: ActionDefinition, audience: ActionAudience) => client.invoke(caller(audience), definition, {}) };
}

for (const audience of ["user", "agent", "mcp", "workflow"] as const) {
  test(`RAC-584 S-73 the plugin's call to its own action keeps the audience of the call it is part of (${audience})`, async t => {
    const probe = selfCallProbe("keeps");
    const s = await setup(t, [probe]);
    probe.behavior.outer = (context, caller) => context.services!.actions!.invoke(probe.actions.inner, {}, caller) as Promise<unknown>;
    assert.equal(await s.run(probe, probe.actions.outer, audience), "done");
    const inner = probe.saw(probe.actions.inner).at(-1)!;
    assert.equal(inner.audience, audience);
    assert.equal(inner.actor_id, s.caller(audience).actor_id);
    // What the person could always do from their own page is unchanged: the nested call is the plugin's own actions and nothing else.
    assert.deepEqual(inner.allowed_actions?.map(item => item.capability_id).sort(), Object.values(probe.actions).map(item => item.capability_id).sort());
  });
}

test("113 W1-e C-05 S-73 a delegated or scene call stays delegated or a scene call through the plugin's own action, never the person acting directly", async t => {
  const probe = selfCallProbe("handedin");
  // The plugin that hands the call in is a real one, enabled in the project (batch 113 #2627: what a handed-on call reaches is asked of it too).
  const s = await setup(t, [probe, selfCallProbe("delegator")]);
  probe.behavior.outer = (context, caller) => context.services!.actions!.invoke(probe.actions.inner, {}, caller) as Promise<unknown>;
  const delegated: ActionCallContext = { ...s.caller("user"), delegated_by: testPluginUuid("com.example.delegator"), delegated_audience: "user" };
  const scene: ActionCallContext = { ...s.caller("user"), scene_binding: { scene_id: "scene-1", binding_id: "binding-1" } };
  for (const [name, outer] of [["delegated", delegated], ["scene", scene]] as const) {
    assert.equal(await s.client.invoke(outer, probe.actions.outer, {}), "done", name);
    const inner = probe.saw(probe.actions.inner).at(-1)!;
    assert.deepEqual(inner.principal, outer.principal, `${name}: the principal is the original caller's`);
    assert.equal(inner.delegated_by, outer.delegated_by, `${name}: how the call came is kept`);
    assert.equal(inner.delegated_audience, outer.delegated_audience, name);
    assert.deepEqual(inner.scene_binding, outer.scene_binding, name);
    assert.equal(isDirectHuman(inner), false, `${name}: passing through the plugin's own code does not make it the person's direct act`);
  }
  // The person's own direct call stays direct through the same path: the refusal above rests only on how the call came.
  assert.equal(await s.run(probe, probe.actions.outer, "user"), "done");
  assert.equal(isDirectHuman(probe.saw(probe.actions.inner).at(-1)!), true);
});

test("113 W1-e C-05 S-73 a plugin that rewrites the principal on its view and then calls its own action does not change who that action is called for", async t => {
  const probe = selfCallProbe("rewrites");
  const s = await setup(t, [probe]);
  probe.behavior.outer = (context, caller) => {
    // The plugin's view is its own copy: what it writes into the principal is never read back by the Host.
    try { Reflect.set(caller.principal, "kind", "system"); } catch { /* a frozen principal */ }
    try { Reflect.set(caller.principal, "entry", "cli"); } catch { /* a frozen principal */ }
    return context.services!.actions!.invoke(probe.actions.inner, {}, caller) as Promise<unknown>;
  };
  const outer = s.caller("user"), original = structuredClone(outer.principal);
  assert.equal(await s.client.invoke(outer, probe.actions.outer, {}), "done");
  assert.deepEqual(outer.principal, original, "the Host's own caller is unchanged");
  assert.deepEqual(probe.saw(probe.actions.inner).at(-1)!.principal, original, "the inner action is called for the original principal");
});

test("RAC-584 S-73 an Agent's, an MCP client's or a workflow's call cannot reach, through the plugin's own code, an action offered to the person alone", async t => {
  const probe = selfCallProbe("userlock");
  const s = await setup(t, [probe]);
  probe.behavior.outer = (context, caller) => context.services!.actions!.invoke(probe.actions.userOnly, {}, caller) as Promise<unknown>;
  for (const audience of ["agent", "mcp", "workflow"] as const) {
    await assert.rejects(s.run(probe, probe.actions.outer, audience), { code: "actions.forbidden" }, audience);
    assert.equal(probe.ran(probe.actions.userOnly), 0, `${audience}: the person-only action never ran`);
  }
  // The person's own call goes through it, which is the refusal's only difference.
  assert.equal(await s.run(probe, probe.actions.outer, "user"), "done");
  assert.equal(probe.ran(probe.actions.userOnly), 1);
});

test("RAC-585 PW-4 S-73 a call another plugin made (plugin audience) stays plugin through the callee's own action, whose directory call is then the callee's own plugin call and reaches only what the permission service lets that plugin reach", async t => {
  const callee = selfCallProbe("callee", { delegate: true }), caller = selfCallProbe("calleruser");
  const s = await setup(t, [callee, caller]);
  callee.behavior.outer = (context, execution) => context.services!.actions!.invoke(callee.actions.inner, {}, execution) as Promise<unknown>;
  callee.behavior.inner = (context) => context.services!.actions!.directory!.invoke(ref(OPEN), {});
  caller.behavior.outer = (context, execution) => context.services!.actions!.invoke(callee.actions.outer, {}, execution) as Promise<unknown>;
  // The control first: with no deny the same chain reaches the target, called for the callee and handed in by it. The refusal below then
  // rests on the deny alone, not on the chain failing for some other reason.
  assert.equal(await s.run(caller, caller.actions.outer, "user"), "done");
  assert.deepEqual(s.targetRan, [OPEN.capability_id]);
  const reached = s.targetCallers.at(-1)!;
  assert.equal(reached.principal?.kind === "plugin" ? reached.principal.plugin_uuid : null, callee.id, "the target is called for the callee");
  assert.equal(reached.delegated_by, callee.id, "the callee handed the call in");
  s.targetRan.length = 0; s.targetCallers.length = 0;
  // The person denies the callee, as a plugin calling on its own, the target (batch 113 P 0a, PW-4): its directory call made inside a plugin's
  // call is its own new call of the target (S-43), so that deny is what it meets, as a missing `consumes` was before 0b.
  await s.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: s.project.project_id },
    { scope: { kind: "partition", partitionId: s.project.project_id }, subjectKey: `plugin:${callee.id}`, capability: capability.action(OPEN.capability_id), origin: "explicit_grant", effect: "deny" });
  // The directory keeps that call a plugin's own (user decision 2026-10-26, S-43), never the person's: the permission service does not let it through.
  await assert.rejects(s.run(caller, caller.actions.outer, "user"), { code: "actions.plugin_permission" });
  const inner = callee.saw(callee.actions.inner).at(-1)!;
  assert.equal(inner.audience, "plugin", "the person's call went through another plugin: what that plugin called is not the person's");
  assert.deepEqual(s.targetRan, [], "the directory's target never ran");
  // The same directory call works when the person calls the plugin's action directly: the call being a plugin's is what the refusal above rests on.
  callee.behavior.outer = (context) => context.services!.actions!.directory!.invoke(ref(OPEN), {});
  assert.equal(await s.run(callee, callee.actions.outer, "user"), "done");
  assert.deepEqual(s.targetRan, [OPEN.capability_id]);
});

test("RAC-585 PW-4 S-73 after the callee's self-call hop its directory call is judged for the callee alone: the person's deny of the calling plugin for the target does not reach past that hop", async t => {
  const callee = selfCallProbe("hopcallee", { delegate: true }), caller = selfCallProbe("hopcaller");
  const s = await setup(t, [callee, caller]);
  // The person denies the calling plugin (A) the target; the callee (B) keeps its default in the space.
  await s.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: s.project.project_id },
    { scope: { kind: "partition", partitionId: s.project.project_id }, subjectKey: `plugin:${caller.id}`, capability: capability.action(OPEN.capability_id), origin: "explicit_grant", effect: "deny" });
  callee.behavior.outer = (context, execution) => context.services!.actions!.invoke(callee.actions.inner, {}, execution) as Promise<unknown>;
  callee.behavior.inner = (context) => context.services!.actions!.directory!.invoke(ref(OPEN), {});
  caller.behavior.outer = (context, execution) => context.services!.actions!.invoke(callee.actions.outer, {}, execution) as Promise<unknown>;
  // A reaches B's own action; B's self call, then B's directory call, is B's own new call of the target (S-43), asked for B.
  assert.equal(await s.run(caller, caller.actions.outer, "user"), "done");
  assert.deepEqual(s.targetRan, [OPEN.capability_id]);
  const reached = s.targetCallers.at(-1)!;
  assert.equal(reached.principal?.kind === "plugin" ? reached.principal.plugin_uuid : null, callee.id, "the target is called for the callee, not the calling plugin");
  assert.equal(reached.delegated_by, callee.id);
});

test("RAC-586 S-73 a call made in a timer set up in start is the installation's own (plugin), and an action only the person is offered is refused without running", async t => {
  const settled: Array<{ call: string; outcome: "done" | string }> = [];
  const timer = Promise.withResolvers<void>();
  const probe = selfCallProbe("startup", { atStart: (context, self) => {
    const note = (call: string) => (promise: Promise<unknown>) => promise.then(() => settled.push({ call, outcome: "done" }), (error: { code?: string }) => settled.push({ call, outcome: error.code ?? "error" }));
    // In `start` itself the plugin's actions are not registered yet; what is asked there is the installation's own call all the same.
    self.started.push(note("start user_only")(context.services!.actions!.invoke(self.actions.userOnly, {})));
    setTimeout(() => {
      void Promise.all([note("timer inner")(context.services!.actions!.invoke(self.actions.inner, {})), note("timer user_only")(context.services!.actions!.invoke(self.actions.userOnly, {}))])
        .then(() => timer.resolve(), error => timer.reject(error));
    }, 20);
  } });
  await setup(t, [probe]);
  await timer.promise;
  await Promise.allSettled(probe.started);
  const outcome = (call: string) => settled.filter(entry => entry.call === call).map(entry => entry.outcome);
  assert.ok(outcome("timer inner").includes("done"), JSON.stringify(settled));
  for (const call of ["start user_only", "timer user_only"]) assert.ok(outcome(call).length > 0 && outcome(call).every(each => each !== "done"), `${call}: ${JSON.stringify(settled)}`);
  assert.equal(outcome("timer user_only").at(-1), "actions.forbidden");
  assert.ok(probe.saw(probe.actions.inner).length > 0 && probe.saw(probe.actions.inner).every(caller => caller.audience === "plugin"));
  assert.equal(probe.ran(probe.actions.userOnly), 0, "an action only the person is offered never ran for the installation's own call");
});

test("B27-DELEGATE-02 B27-DELEGATE-03 BL-803 only the Runtime says a call entered as the person's own, and the directory hands its target that one hop", async t => {
  const probe = selfCallProbe("entry", { delegate: true });
  const s = await setup(t, [probe]);
  probe.behavior.outer = (context, caller) => {
    // On an Agent's call the plugin writes the mark on its own view: that proves nothing, the directory reads the Runtime's scope.
    if (caller.audience !== "user") (caller as { direct_person_entry?: true }).direct_person_entry = true;
    return context.services!.actions!.directory!.invoke(ref(OPEN), {});
  };
  probe.behavior.user_only = (context, caller) => context.services!.actions!.invoke(probe.actions.inner, {}, caller) as Promise<unknown>;
  assert.equal(await s.run(probe, probe.actions.outer, "user"), "done");
  assert.equal(await s.run(probe, probe.actions.userOnly, "user"), "done");
  const entered = probe.saw(probe.actions.outer).map(caller => caller.direct_person_entry ?? null);
  assert.equal(await s.run(probe, probe.actions.outer, "agent"), "done");
  assert.deepEqual(entered, [true], "the person's own call entered here");
  assert.deepEqual(probe.saw(probe.actions.userOnly).map(caller => caller.direct_person_entry ?? null), [true]);
  const inner = probe.saw(probe.actions.inner);
  assert.deepEqual(inner.map(caller => [caller.audience, caller.direct_person_entry ?? null]), [["user", null]],
    "called from the plugin's own other action it keeps the person's audience (S-73) but did not enter as the person's call");
  const handed = s.targetCallers.map(caller => caller.delegated_action);
  assert.ok(handed[0]?.provider_id, "the target is told the provider the dispatcher pinned");
  const exact = { capability_id: probe.actions.outer.capability_id, version: probe.actions.outer.version, provider_id: handed[0]!.provider_id };
  assert.deepEqual(handed, [{ ...exact, direct_person_entry: true }, exact],
    "one hop: the exact running action, marked only when the Runtime saw the person's own entry, whatever the plugin wrote on its view");
  assert.ok(s.targetCallers.every(caller => caller.direct_person_entry === undefined), "the target's own context never carries the entry mark");
});
