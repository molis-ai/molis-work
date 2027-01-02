import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, setOffByItself, type ActionAudience, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { sessionsActions } from "@molis-ai/molis-work-contracts/services/sessions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { LOCAL_OWNER_PERMISSIONS, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { setServiceSwitch, switchServicesTo } from "./fixtures/runtime-grants.js";

/**
 * S-43: a plugin that declares and holds `actions:delegate` reaches the Host's action directory from inside its own running action, as
 * that action's original caller under the workflow audience (user decision 2026-10-20). Each test asserts a refusal: the target's handler
 * never runs, and nothing the plugin was meant to store after the call is stored.
 */

const DELEGATE = "actions:delegate";
const GRANTED = ["storage:private", DELEGATE];
const WITHOUT_GRANT = ["storage:private"];
const PAGE_PERMISSIONS = ["storage:private", "delegate:read"];

interface Directive { op: "discover" | "invoke" | "query"; reference?: ActionReference; input?: unknown }

/** A plugin (in each partition, batch 109-3) whose one action does what the directive says through `services.actions.directory`, then stores what it got. */
function delegateProbe(name: string, options: { declare?: boolean; permissions?: readonly string[] } = {}) {
  const id = testPluginUuid(`com.example.${name}`), contexts: PluginStartContext[] = [], seen: ActionExecutionContext[] = [];
  const action: ActionDefinition<Directive, unknown> = { capability_id: `${name}.run`, operation: "command", action: {
    title: "Use the action directory", description: "Reach another action as the original caller", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent",
    audiences: ["user", "agent", "mcp", "workflow"], permissions: ["storage:private"], subject_kinds: [],
    input_schema: { type: "object", properties: { op: { type: "string" }, reference: { type: "object" }, input: { type: "object" } } },
  } };
  const behavior: { handle?(context: PluginStartContext, caller: ActionExecutionContext): Promise<unknown> } = {};
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "Keep what the delegated call returned" },
      ...(options.declare === false ? [] : [{ permission: DELEGATE, reason: "Call other actions as the person who asked" }]),
      ...(options.permissions ?? []).map(permission => ({ permission, reason: "Use what the target needs" }))],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action],
  }, async start(context) {
    contexts.push(context);
    return { actions: [{ ...action, async handle(caller, raw) {
      seen.push(caller);
      if (behavior.handle) return behavior.handle(context, caller);
      const directive = raw as Directive, directory = context.services!.actions!.directory!;
      const result = directive.op === "discover" ? (await directory.discover()).map(view => view.capability_id).sort()
        : await directory.invoke(directive.reference!, directive.input ?? {});
      await caller.beforeEffect();
      context.services!.storage!.set("delivered", JSON.stringify(result));
      return result;
    } }] };
  } };
  return { id, action, behavior, definition, contexts, seen, delivered: () => contexts.at(-1)!.services!.storage!.get("delivered") };
}
type Probe = ReturnType<typeof delegateProbe>;

const target = (capability_id: string, audiences: ActionAudience[], permissions: string[]): ActionDefinition => ({ capability_id, operation: "command",
  action: { title: capability_id, description: "A delegation target", kind: "operation", effect: "local_write", scope: "project", audiences, permissions, subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "string" } } });
const OPEN = target("delegate.open", ["user", "agent", "mcp", "workflow"], ["delegate:read"]);
const NO_WORKFLOW = target("delegate.no_workflow", ["user", "agent", "mcp"], ["delegate:read"]);
const NO_AGENT = target("delegate.workflow_but_not_agent", ["user", "workflow"], ["delegate:read"]);
const NEEDS_MORE = target("delegate.needs_more", ["user", "agent", "mcp", "workflow"], ["delegate:read", "delegate:admin"]);
/** A target in no project, so a caller with no project reaches it as well: what refuses it is then the caller's own action list or its authority check. */
const HOME_OPEN: ActionDefinition = { ...OPEN, capability_id: "delegate.home_open", action: { ...OPEN.action, title: "delegate.home_open", scope: "home" } };
const ref = (definition: ActionDefinition): ActionReference => ({ capability_id: definition.capability_id });

async function setup(t: TestContext, probes: readonly Probe[] = [delegateProbe("delegator")], grants: readonly string[] = GRANTED) {
  const served = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: probes.map(probe => probe.definition) } } });
  const project = await served.createProject("Delegation", []);
  // Each probe runs in its own (plugin, partition) instance (113-4 3e-2).
  const platforms = new Map<string, Awaited<ReturnType<typeof grantPartitionFixture>>["platform"]>();
  for (const each of probes) {
    const { platform } = await grantPartitionFixture(served.host, project, each.id);
    platforms.set(each.id, platform);
  }
  const probe = probes[0]!, platform = platforms.get(probe.id)!;
  const installation = (target: Probe) => {
    const own = platforms.get(target.id)!;
    return own.runtime.get(own.supervisor.state(target.id)!.install_id!);
  };
  /**
   * What the probe may use is the person's switch for each permission it declares in the permission service (perm-11b): on for those
   * `permissions` names, off for the rest. A probe that does not declare `actions:delegate` has no switch for it.
   */
  const switchTo = (target: Probe, permissions: readonly string[]) =>
    switchServicesTo(served.host.permissions!.service, target.id, project.project_id, target.definition.manifest.permissions.map(row => row.permission), permissions);
  const regrant = async (target: Probe, permissions: readonly string[]) => {
    const own = platforms.get(target.id)!;
    await own.runtime.stop(installation(target).install_id); await switchTo(target, permissions); await own.supervisor.restart(target.id);
  };
  for (const each of probes) await regrant(each, each === probe ? grants : GRANTED);
  const client = served.host.actionClient(project.reference), ran: string[] = [], targetsSeen: ActionExecutionContext[] = [], availabilitySeen: ActionCallContext[] = [];
  const hold: { wait?: () => Promise<void> } = {};
  const offer = (definitions: readonly ActionDefinition[]) => served.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "delegation-targets", title: "Delegation targets", kind: "system" }, definitions: [...definitions],
    handlers: definitions.map(definition => ({ ...definition, availability: (caller: ActionCallContext) => { availabilitySeen.push(caller); return { available: true as const }; },
      handle: async (caller: ActionExecutionContext) => { ran.push(definition.capability_id); targetsSeen.push(caller); await hold.wait?.(); return "done"; } })) });
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: PAGE_PERMISSIONS };
  const run = (directive: Directive, current: ActionCallContext = caller, which: Probe = probe) => client.invoke(current, which.action, directive);
  return { ...served, project, platform, probe, installation, regrant, switchTo, client, ran, targetsSeen, availabilitySeen, hold, offer, caller, run,
    log: () => readFileSync(join(served.home, "logs/action-calls.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>) };
}

test("S-15 only a verified person entry can hand on a service its intermediary plugins do not hold", async t => {
  const outer = delegateProbe("outerrelay"), inner = delegateProbe("innerrelay", { permissions: ["terminal:run"] });
  const s = await setup(t, [outer, inner]);
  await s.regrant(inner, [...GRANTED, "terminal:run"]);
  const write = target("delegate.use_service", ["user", "mcp", "agent", "workflow"], ["terminal:run"]);
  const server = { provider_id: "delegation-targets", title: "Delegation target", kind: "system" as const };
  let effects = 0, hold = false;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(s.host.actionRegistry(s.project.reference).registerProvider({ provider: server, definitions: [write], handlers: [{ ...write,
    async handle(caller) {
      if (hold) { entered.resolve(); await release.promise; }
      await caller.beforeEffect();
      effects++;
      return "done";
    } }] }));
  const person = { ...s.caller, permissions: [...s.caller.permissions, "terminal:run"] };
  const direct: Directive = { op: "invoke", reference: { ...ref(write), provider_id: server.provider_id } };
  const relay: Directive = { op: "invoke", reference: { ...ref(inner.action), provider_id: inner.id }, input: direct };
  assert.equal(await s.run(relay, person, outer), "done");
  const client: ActionCallContext = { ...person, actor_id: "client", audience: "mcp", principal: { kind: "mcp_client", client_id: "client" } };
  const callers: ActionCallContext[] = [client,
    { ...person, actor_id: "workflow", audience: "workflow", principal: { kind: "workflow", workflow_id: "work" } },
    { ...person, actor_id: "system", audience: "user", principal: { kind: "system" } },
    { ...person, actor_id: "assistant", audience: "agent", principal: { kind: "assistant" } }];
  for (const caller of callers) {
    assert.equal(await s.run(direct, caller, inner), "done", caller.principal.kind);
    await assert.rejects(s.run(relay, caller, outer), { code: "actions.plugin_permission" }, caller.principal.kind);
  }
  assert.equal(effects, 1 + callers.length);
  hold = true;
  const pending = s.run(direct, client, inner);
  try {
    await Promise.race([entered.promise, pending.then(() => assert.fail("the target never reached its effect check"))]);
    await setServiceSwitch(s.host.permissions!.service, inner.id, s.project.project_id, "terminal:run", false);
  } finally { release.resolve(); }
  await assert.rejects(pending, { code: "plugin.grant_denied" });
  assert.equal(effects, 1 + callers.length);
});

test("W5-01-DELEGATE-01 S-43 only a plugin whose Manifest declares actions:delegate gets services.actions.directory", async t => {
  const undeclared = delegateProbe("undeclared", { declare: false }), declared = delegateProbe("declared");
  await setup(t, [undeclared, declared]);
  assert.equal(undeclared.contexts.at(-1)!.services!.actions!.directory, undefined);
  assert.equal(typeof declared.contexts.at(-1)!.services!.actions!.directory!.invoke, "function");
  assert.equal(typeof declared.contexts.at(-1)!.services!.actions!.directory!.discover, "function");
  assert.equal(typeof declared.contexts.at(-1)!.services!.actions!.directory!.check, "function");
});

// LQ-04
test("S-43 document names respect the provider filter and leave model titles and capabilities intact", async t => {
  const probe = delegateProbe("document"), other = delegateProbe("supplier");
  const service = { ...other, definition: { ...other.definition, manifest: { ...other.definition.manifest, name_text: { literal: "Supplier" } } } };
  const s = await setup(t, [probe, service]);
  probe.behavior.handle = async context => {
    const directory = context.services!.actions!.directory!, of = { plugin_id: other.id };
    const ordinary = await directory.discover(of);
    assert.ok(ordinary.every(view => !view.provider.title_locales));
    const document = await directory.discover(of, { provider_titles: "all-locales" });
    assert.deepEqual(document.map(view => view.capability_id), ordinary.map(view => view.capability_id));
    assert.ok(document.every(view => view.provider.plugin_id === other.id));
    const entry = document.find(view => view.capability_id === other.action.capability_id);
    assert.ok(entry);
    const raw = ordinary.find(view => view.capability_id === other.action.capability_id)!;
    assert.deepEqual(entry.action, raw.action);
    assert.equal(entry.provider.title, raw.provider.title);
    return { labels: entry.provider.title_locales, title: entry.provider.title };
  };
  const labels = { zh: "Supplier", en: "Supplier", ja: "Supplier" };
  assert.deepEqual(await s.run({ op: "discover" }), { labels, title: "Supplier" });
  const assistant: ActionCallContext = { ...s.caller, audience: "agent", principal: { kind: "assistant" } };
  assert.deepEqual(await s.run({ op: "discover" }, assistant), { labels, title: other.definition.manifest.name });
  await s.switchTo(probe, WITHOUT_GRANT);
  await assert.rejects(s.run({ op: "discover" }), { code: "plugin.grant_denied" });
  assert.equal(other.seen.length, 0);
});

test("W5-01-DELEGATE-01 S-43 a declared but not granted permission refuses discover and invoke, and the target never runs", async t => {
  const s = await setup(t, [delegateProbe("ungranted")], WITHOUT_GRANT);
  s.offer([OPEN]);
  // An installation without the grant is refused by its own activation, as `plugin.grant_denied`, before anything is reached.
  await assert.rejects(s.run({ op: "discover" }), { code: "plugin.grant_denied" });
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }), { code: "plugin.grant_denied" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
  await s.regrant(s.probe, GRANTED);
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }), "done");
  assert.deepEqual(s.ran, [OPEN.capability_id]);
});

test("W5-01-DELEGATE-01 S-43 without actions:delegate a guard retained as workflow reaches nothing: the plugin's own call to a workflow-only target is refused and the target never runs", async t => {
  // The plugin holds the target's own permission, so what refuses it is the audience alone.
  const plain = delegateProbe("plain", { declare: false, permissions: ["delegate:read"] });
  const s = await setup(t, [plain], ["storage:private", "delegate:read"]); s.offer([NO_AGENT]);
  plain.behavior.handle = async (context, caller) => {
    // The kernel admits the target into a guard as workflow sees it; a guard checks and grants nothing.
    const guard = caller.retainAuthority!([{ ...ref(NO_AGENT), provider_id: "delegation-targets" }], { audience: "workflow" });
    await guard();
    assert.equal(context.services!.actions!.directory, undefined);
    return context.services!.actions!.invoke(NO_AGENT, {}, caller);
  };
  await assert.rejects(s.run({ op: "invoke" }), { code: "actions.dependency_missing" });
  assert.deepEqual(s.ran, []); assert.equal(plain.delivered(), null);
});

test("W5-01-DELEGATE-02 S-43 outside a running action, from another installation's action, and after the action ended, the directory refuses", async t => {
  const first = delegateProbe("scopeone"), second = delegateProbe("scopetwo");
  const s = await setup(t, [first, second]);
  s.offer([OPEN]);
  const outside = first.contexts.at(-1)!.services!.actions!.directory!;
  await assert.rejects(outside.invoke(ref(OPEN), {}), { code: "actions.forbidden" });
  await assert.rejects(outside.discover(), { code: "actions.forbidden" });
  first.behavior.handle = async () => second.contexts.at(-1)!.services!.actions!.directory!.invoke(ref(OPEN), {});
  await assert.rejects(s.run({ op: "discover" }), { code: "actions.forbidden" });
  first.behavior.handle = undefined;
  const release = Promise.withResolvers<void>(); let late: Promise<unknown> | undefined, lateDiscover: Promise<unknown> | undefined;
  first.behavior.handle = async context => {
    const directory = context.services!.actions!.directory!;
    late = release.promise.then(() => directory.invoke(ref(OPEN), {})); lateDiscover = release.promise.then(() => directory.discover());
    return "done";
  };
  assert.equal(await s.run({ op: "discover" }), "done");
  release.resolve();
  await assert.rejects(late!, { code: "actions.expired" }); await assert.rejects(lateDiscover!, { code: "actions.expired" });
  assert.deepEqual(s.ran, []);
});

test("S-plugin-context S-43 a call from another conversation neither joins nor keeps alive one made for the first", async t => {
  const f = await setup(t), reference = { ...ref(OPEN), provider_id: "delegation-targets" };
  f.offer([OPEN]);
  for (const other of ["talk-1", "talk-2"]) {
    const held = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), checked = Promise.withResolvers<void>(), leave = new AbortController();
    let leads = true;
    f.hold.wait = () => { reached.resolve(); return held.promise; };
    f.probe.behavior.handle = async context => {
      const directory = context.services!.actions!.directory!;
      if (leads) { leads = false; return directory.invoke(reference, {}); }
      await directory.check(reference, {}); checked.resolve(); await held.promise;
      return "done";
    };
    const from = (runtime_session_id: string, signal?: AbortSignal) => f.run({ op: "invoke" }, { ...f.caller, runtime_session_id, ...(signal ? { signal } : {}) });
    const leader = from("talk-1", leave.signal); leader.catch(() => undefined);
    await reached.promise;
    const peer = from(other);
    await checked.promise;
    leave.abort(new Error("left"));
    assert.equal(f.targetsSeen.at(-1)!.signal!.aborted, other !== "talk-1", other);
    held.resolve();
    await Promise.allSettled([leader, peer]);
  }
});

test("W5-01-DELEGATE-02 S-43 a malformed reference is refused before any directory is asked", async t => {
  const s = await setup(t); s.offer([OPEN]);
  for (const bad of [{ capability_id: "../x" }, { capability_id: "" }, { capability_id: OPEN.capability_id, provider_id: "bad\nid" },
    { capability_id: OPEN.capability_id, provider_id: " " }, { capability_id: OPEN.capability_id, provider_id: "x".repeat(513) }]) {
    await assert.rejects(s.run({ op: "invoke", reference: bad }), { code: "actions.reference_invalid" });
  }
  assert.deepEqual(s.ran, []);
});

/** The provider ids the platform makes for external MCP servers: a connection in 服务连接, and a server a plugin's own MCP settings name. */
const MCP_PROVIDERS = ["system.connectors#mcp:3b2f0c1e-6a0d-4c55-9a8e-2f1d7c9e4b10", "4195638c-0ef3-4d89-9f95-e97baad5e8c8#mcp:notes"] as const;

test("W5-01-DELEGATE-02 S-43 a provider id the platform makes for an external MCP server (#mcp:) passes the reference check: check, invoke and a query delegation reach the target pinned to it", async t => {
  const command = target("delegate.mcp_tool", ["user", "workflow"], ["delegate:read"]), held = target("delegate.mcp_read", ["user", "workflow"], ["delegate:read"]);
  const query: ActionDefinition = { ...held, operation: "query", action: { ...held.action, kind: "query", effect: "read" } };
  const probe = delegateProbe("mcpshaped", { permissions: ["delegate:read"] });
  const s = await setup(t, [probe], [...GRANTED, "delegate:read"]);
  // Only the provider's id is under test: each target is offered under one of the two shapes, by a provider of its own.
  for (const [provider_id, definition] of [[MCP_PROVIDERS[0], command], [MCP_PROVIDERS[1], query]] as const) {
    t.after(s.host.actionRegistry(s.project.reference).registerProvider({ provider: { provider_id, title: provider_id, kind: "system" }, definitions: [definition],
      handlers: [{ ...definition, handle: async () => { s.ran.push(definition.capability_id); return "done"; } }] }));
  }
  probe.behavior.handle = async context => {
    const actions = context.services!.actions!, tool = { ...ref(command), provider_id: MCP_PROVIDERS[0] };
    await actions.directory!.check(tool, {});
    return [await actions.directory!.invoke(tool, {}), await actions.invokeQuery({ ...ref(query), provider_id: MCP_PROVIDERS[1] }, {})];
  };
  assert.deepEqual(await s.run({ op: "invoke" }), ["done", "done"]);
  assert.deepEqual(s.ran, [command.capability_id, query.capability_id]);
});

test("W5-01-DELEGATE-03 PW-6 PW-4 S-43 a plugin's own call (plugin audience) stays its own call: it reaches a target in its space as itself, whatever its Manifest declares, and the person's deny of that plugin refuses it and the target never runs", async t => {
  const delegator = delegateProbe("widened", { permissions: ["delegate:read"] }), caller = delegateProbe("widener", { permissions: ["delegate:read"] });
  const s = await setup(t, [delegator, caller], [...GRANTED, "delegate:read"]);
  await s.regrant(caller, [...GRANTED, "delegate:read"]);
  s.offer([OPEN]);
  caller.behavior.handle = (context, execution) => context.services!.actions!.invoke(delegator.action, { op: "invoke", reference: ref(OPEN) }, execution);
  // PW-6: what the calling plugin's Manifest declares no longer decides; the nested call is that plugin's own new call to the target, which the
  // permission service lets through by its in-space default. It is made as the calling plugin, with the delegating plugin named beside it.
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, s.caller, caller), "done");
  assert.equal(delegator.seen.at(-1)!.audience, "plugin");
  const nested = s.targetsSeen.at(-1)!;
  assert.equal(nested.audience, "plugin"); assert.equal(nested.principal?.kind, "plugin"); assert.equal(nested.delegated_by, delegator.id);
  assert.equal(nested.plugin_install_id, s.installation(caller).install_id); assert.equal(nested.host_plugin?.plugin_id, caller.id);
  assert.deepEqual(s.ran, [OPEN.capability_id]); assert.equal(delegator.delivered(), '"done"');
  // PW-4: the person's explicit deny of the calling plugin on this action refuses it, and the target never runs.
  s.ran.length = 0; delegator.contexts.at(-1)!.services!.storage!.delete("delivered");
  await s.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: s.project.project_id },
    { scope: { kind: "partition", partitionId: s.project.project_id }, subjectKey: "plugin:" + caller.id, capability: capability.action(OPEN.capability_id), origin: "explicit_grant", effect: "deny" });
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, s.caller, caller), { code: "actions.plugin_permission" });
  assert.deepEqual(s.ran, []); assert.equal(delegator.delivered(), null);
  // The same action, called by the person, may delegate: the refusal is the calling plugin's, nothing else.
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, s.caller, delegator), "done");
});

test("W5-01-DELEGATE-03 PW-6 PW-4 S-43 a plugin's own call is not amplified by the plugin that delegates: the target sees the calling plugin's identity and grants, not the delegating plugin's, and the person's deny of the calling plugin refuses it", async t => {
  // An installation holds every permission its Manifest declares (install means grant, perm-11b): the calling plugin does not declare
  // `delegate:read`, so it does not hold it.
  const delegator = delegateProbe("amplified", { permissions: ["delegate:read"] }), caller = delegateProbe("amplifier");
  const s = await setup(t, [delegator, caller], [...GRANTED, "delegate:read"]);
  s.offer([OPEN]);
  // The calling plugin does not hold `delegate:read`, which the delegating plugin holds; PW-6: the strings the target lists no longer decide a
  // plugin's call, so it reaches the target as itself: its audience, installation and grants, with the delegating plugin named beside it.
  caller.behavior.handle = (context, execution) => context.services!.actions!.invoke(delegator.action, { op: "invoke", reference: ref(OPEN) }, execution);
  assert.equal(delegator.contexts.at(-1)!.grants.includes("delegate:read"), true); assert.equal(caller.contexts.at(-1)!.grants.includes("delegate:read"), false);
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, s.caller, caller), "done");
  const nested = s.targetsSeen.at(-1)!, installed = s.installation(caller);
  assert.equal(nested.audience, "plugin"); assert.equal(nested.delegated_by, delegator.id); assert.equal(nested.delegated_audience, "plugin");
  assert.equal(nested.plugin_install_id, installed.install_id); assert.deepEqual([...nested.permissions].sort(), [...caller.contexts.at(-1)!.grants].sort());
  assert.ok(!nested.permissions.includes("delegate:read"), "the delegating plugin's grant is not lent");
  assert.deepEqual(s.ran, [OPEN.capability_id]);
  // PW-4: the person denies the calling plugin; the delegating plugin is still allowed, and lends it nothing.
  s.ran.length = 0;
  await s.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: s.project.project_id },
    { scope: { kind: "partition", partitionId: s.project.project_id }, subjectKey: "plugin:" + caller.id, capability: capability.action(OPEN.capability_id), origin: "explicit_grant", effect: "deny" });
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, s.caller, caller), { code: "actions.plugin_permission" });
  assert.deepEqual(s.ran, []);
});

for (const audience of ["user", "agent", "mcp", "workflow"] as const) {
  test(`W5-01-DELEGATE-03 S-43 an original caller of the ${audience} audience may delegate, and the target is reached as workflow`, async t => {
    const s = await setup(t); s.offer([OPEN]);
    assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, { ...s.caller, audience, actor_id: `runtime:${audience}` }), "done");
    assert.equal(s.targetsSeen.at(-1)!.audience, "workflow"); assert.equal(s.targetsSeen.at(-1)!.actor_id, `runtime:${audience}`);
  });
}

test("W5-01-DELEGATE-04 S-43 the nested caller is the original under the workflow audience with delegated_by, the same permissions and no plugin identity", async t => {
  const s = await setup(t); s.offer([OPEN]);
  const forged = { plugin_id: "1ff427d0-ad46-455a-ae13-b3b0f52fa611", install_id: "forged-install", actor_id: "runtime:shape", project_id: s.project.project_id, declaration: s.probe.definition, assertActive: () => undefined };
  const original: ActionCallContext = { ...s.caller, actor_id: "runtime:shape", audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "runtime:shape:session", runtime_session_id: "session-1",
    plugin_install_id: "forged-install" };
  // A caller that names a plugin the Host never issued is refused at the gateway (S-15) before the plugin's action starts, so only the install id can ride along.
  const started = s.probe.seen.length, ranBefore = s.ran.length;
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, { ...original, host_plugin: forged }), { code: "host.plugin_caller_invalid" });
  assert.equal(s.probe.seen.length, started, "the plugin's action never started"); assert.equal(s.ran.length, ranBefore, "the target never ran");
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, original), "done");
  const nested = s.targetsSeen.at(-1)!;
  assert.equal(nested.audience, "workflow"); assert.equal(nested.delegated_by, s.probe.id);
  assert.equal(nested.actor_id, "runtime:shape"); assert.deepEqual(nested.principal, { kind: "assistant" }); assert.equal(nested.audit_actor_id, "runtime:shape:session");
  assert.equal(nested.runtime_session_id, "session-1"); assert.equal(nested.project_id, s.project.project_id);
  assert.deepEqual(nested.permissions, original.permissions);
  assert.equal(Object.hasOwn(nested, "plugin_install_id"), false); assert.equal(Object.hasOwn(nested, "host_plugin"), false);
  // The permission the target needs was never granted to the plugin: the plugin's grants do not narrow the call.
  assert.equal(s.probe.contexts.at(-1)!.grants.includes("delegate:read"), false);
  // The plugin's own action saw the original, not a delegated caller.
  assert.equal(s.probe.seen.at(-1)!.audience, "agent"); assert.equal(s.probe.seen.at(-1)!.delegated_by, undefined);
});

test("113 W1-e C-05 a plugin that rewrites the principal on its view of the caller and then delegates does not change who the target is called for", async t => {
  const s = await setup(t); s.offer([OPEN]);
  s.probe.behavior.handle = async (context, caller) => {
    // The plugin reads its view of the call; whether or not that view is frozen, nothing the plugin writes into it is read back by the Host.
    try { Reflect.set(caller, "principal", { kind: "system" }); } catch { /* a frozen view */ }
    try { Reflect.set(caller.principal, "kind", "system"); } catch { /* a frozen principal */ }
    return context.services!.actions!.directory!.invoke(ref(OPEN), {});
  };
  assert.equal(await s.run({ op: "invoke" }), "done");
  const nested = s.targetsSeen.at(-1)!;
  assert.deepEqual(nested.principal, { kind: "human", entry: "workbench" }, "the target is called for the original principal");
  assert.equal(nested.delegated_by, s.probe.id);
});

test("W5-01-DELEGATE-05 S-43 a target not open to workflow, a permission the original caller lacks, and a pinned provider that is not the owner are refused", async t => {
  const s = await setup(t); s.offer([OPEN, NO_WORKFLOW, NEEDS_MORE]);
  await assert.rejects(s.run({ op: "invoke", reference: ref(NO_WORKFLOW) }), { code: "actions.dependency_missing" });
  await assert.rejects(s.run({ op: "invoke", reference: ref(NEEDS_MORE) }), { code: "actions.dependency_missing" });
  await assert.rejects(s.run({ op: "invoke", reference: { ...ref(OPEN), provider_id: "someone-else" } }), { code: "actions.dependency_missing" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
  // The grant of the permission is the original caller's, not the plugin's: with it the same reference is reached.
  assert.equal(await s.run({ op: "invoke", reference: ref(NEEDS_MORE) }, { ...s.caller, permissions: [...PAGE_PERMISSIONS, "delegate:admin"] }), "done");
});

test("W5-01-DELEGATE-05 S-43 discover lists what the delegated caller sees: not what only the plugin's own audience or the caller's missing permissions reach", async t => {
  const s = await setup(t); s.offer([OPEN, NO_WORKFLOW, NEEDS_MORE]);
  const listed = await s.run({ op: "discover" }) as string[];
  assert.ok(listed.includes(OPEN.capability_id));
  for (const hidden of [NO_WORKFLOW, NEEDS_MORE]) assert.equal(listed.includes(hidden.capability_id), false);
});

test("W5-01-DELEGATE-05 S-43 the target's audience is checked against workflow only, as for Workflows: an agent caller without per-action grants reaches a target open to workflow but not to agents, not one closed to workflow", async t => {
  const s = await setup(t); s.offer([NO_AGENT, NO_WORKFLOW]);
  const agent: ActionCallContext = { ...s.caller, audience: "agent", actor_id: "runtime:agent" };
  assert.equal(await s.run({ op: "invoke", reference: ref(NO_AGENT) }, agent), "done");
  assert.equal(s.targetsSeen.at(-1)!.audience, "workflow");
  s.ran.length = 0;
  await assert.rejects(s.run({ op: "invoke", reference: ref(NO_WORKFLOW) }, agent), { code: "actions.dependency_missing" });
  assert.deepEqual(s.ran, []);
});

/**
 * A caller shaped like the one `apps/local-host/src/mcp-action-client.ts` makes: `audience: "mcp"`, `allowed_actions` only the actions this client was granted
 * (`mcp-client-calls.ts` `resolveMcpActionContext`), and `validate_authority` / `assert_authority_current` that refuse an action outside that table with
 * `mcp.action_revoked` (`assertMcpActionAuthority`). The delegated call inherits both, so the client reaches what it was granted and no more.
 */
function mcpShaped(base: ActionCallContext, granted: () => readonly ActionReference[]): ActionCallContext {
  const assertGranted = (reference?: ActionReference) => {
    if (reference && !granted().some(item => item.capability_id === reference.capability_id)) {
      throw new ActionError("mcp.action_revoked", "此客户端的能力授权已撤销或发生变化，请重新检查对外接入设置", { text_key: "" });
    }
  };
  return { ...base, actor_id: "mcp:client", audience: "mcp", get allowed_actions() { return granted().map(item => ({ ...item })); },
    validate_authority: async reference => assertGranted(reference), assert_authority_current: reference => assertGranted(reference) };
}

test("W5-01-DELEGATE-05 S-43 a caller shaped like an MCP client cannot delegate past its own grants: a target open to workflow but not granted to it is refused and never runs", async t => {
  const s = await setup(t); s.offer([OPEN]);
  // The client holds `delegate:read` through some other granted action, so the permission is not what refuses the target: only its grant table is.
  const granted: ActionReference[] = [{ capability_id: s.probe.action.capability_id, provider_id: s.probe.id }];
  const mcp = mcpShaped(s.caller, () => granted);
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, mcp), { code: "actions.dependency_missing" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
  assert.equal(s.probe.seen.at(-1)!.audience, "mcp"); assert.deepEqual(s.probe.seen.at(-1)!.allowed_actions?.map(item => item.capability_id), [s.probe.action.capability_id]);
  // The same client with the target in its table reaches it, as workflow: the refusal above was the client's grants and nothing else.
  granted.push(ref(OPEN));
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, mcp), "done");
  assert.deepEqual(s.ran, [OPEN.capability_id]); assert.equal(s.targetsSeen.at(-1)!.audience, "workflow"); assert.equal(s.targetsSeen.at(-1)!.actor_id, "mcp:client");
});

test("W5-01-DELEGATE-05 S-43 a caller shaped like an MCP client whose grant on the target was withdrawn after its action list was made is refused by its own authority check, and the target never runs", async t => {
  const s = await setup(t); s.offer([OPEN]);
  // The target is still in `allowed_actions`, but the client's authority check no longer accepts it (mcp.action_revoked): the nested call asks that check too.
  const listed = [{ capability_id: s.probe.action.capability_id, provider_id: s.probe.id }, ref(OPEN)], accepted: ActionReference[] = [listed[0]!];
  const withdrawn: ActionCallContext = { ...mcpShaped(s.caller, () => accepted), get allowed_actions() { return listed.map(item => ({ ...item })); } };
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, withdrawn), { code: "mcp.action_revoked" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
  accepted.push(ref(OPEN));
  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, withdrawn), "done");
  assert.deepEqual(s.ran, [OPEN.capability_id]);
});

test("W5-01-DELEGATE-03 S-43 a plugin calling its own action through services.actions.invoke delegates only as far as that caller reaches: not to another plugin's target, which never runs", async t => {
  // `plugin-actions-client.ts` `actionCaller` makes this caller: the outer call's audience (the person's here, so `originOf` lets it through; S-73), the plugin's own grants, `allowed_actions` of
  // its own actions and `required_actions` only, and an authority check that knows only the actions the plugin declares. The delegated call inherits all of it.
  const selfcall = delegateProbe("selfcall", { permissions: ["delegate:read"] });
  const s = await setup(t, [selfcall], [...GRANTED, "delegate:read"]);
  const home = s.host.actionRegistry().registerProvider({ provider: { provider_id: "delegation-home-targets", title: "Delegation home targets", kind: "system" }, definitions: [HOME_OPEN],
    handlers: [{ ...HOME_OPEN, handle: async (caller: ActionExecutionContext) => { s.ran.push(HOME_OPEN.capability_id); s.targetsSeen.push(caller); return "done"; } }] });
  t.after(home);
  // The person reaches the home-scoped target by delegating from the plugin's action: the target itself is open, and the plugin holds the permission.
  assert.equal(await s.run({ op: "invoke", reference: ref(HOME_OPEN) }, s.caller, selfcall), "done");
  assert.deepEqual(s.ran, [HOME_OPEN.capability_id]); assert.equal(selfcall.delivered(), '"done"');
  s.ran.length = 0; selfcall.contexts.at(-1)!.services!.storage!.delete("delivered");
  let depth = 0;
  selfcall.behavior.handle = async (context, caller) => depth++ === 0
    ? context.services!.actions!.invoke(selfcall.action, { op: "invoke", reference: ref(HOME_OPEN) }, caller)
    : context.services!.actions!.directory!.invoke(ref(HOME_OPEN), {});
  await assert.rejects(s.run({ op: "invoke" }, s.caller, selfcall), { code: "actions.dependency_missing" });
  assert.equal(depth, 2);
  const inner = selfcall.seen.at(-1)!;
  assert.equal(inner.audience, "user"); assert.deepEqual(inner.allowed_actions?.map(item => item.capability_id), [selfcall.action.capability_id]);
  assert.deepEqual(s.ran, []); assert.equal(selfcall.delivered(), null);
});

for (const [mutation, expected] of [["source-stop", { code: "actions.forbidden" }], ["source-revoke", { code: "actions.forbidden" }],
  ["target-replace", { code: "actions.provider_changed" }], ["parent-revoke", { code: "actions.forbidden" }], ["cancel", { name: "AbortError" }]] as const) {
  test(`W5-01-DELEGATE-06 S-43 ${mutation} while the delegated call waits prevents result delivery`, async t => {
    const s = await setup(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    s.hold.wait = async () => { entered.resolve(); await release.promise; };
    let remove = s.offer([OPEN]), active = true;
    const abort = new AbortController();
    const pending = s.run({ op: "invoke", reference: ref(OPEN) }, { ...s.caller, signal: abort.signal,
      assert_authority_current: () => { if (!active) throw new ActionError("actions.forbidden", "Origin revoked", { text_key: "" }); } });
    const rejected = assert.rejects(pending, expected);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Missed delegated wait"); })]);
      const install = s.installation(s.probe);
      if (mutation === "source-stop") await s.platform.runtime.stop(install.install_id);
      if (mutation === "source-revoke") { await s.platform.runtime.stop(install.install_id); await s.switchTo(s.probe, WITHOUT_GRANT); }
      if (mutation === "target-replace") { remove(); remove = s.offer([OPEN]); }
      if (mutation === "parent-revoke") active = false;
      if (mutation === "cancel") abort.abort();
    } finally { release.resolve(); }
    await rejected; remove();
    if (mutation === "source-stop" || mutation === "source-revoke") await s.platform.supervisor.restart(s.probe.id);
    assert.equal(s.probe.delivered(), null);
  });
}

test("W5-01-DELEGATE-07 S-43 the call log row names the plugin beside the original actor, and the same call made directly names no plugin", async t => {
  const s = await setup(t); s.offer([OPEN]);
  const original: ActionCallContext = { ...s.caller, actor_id: "runtime:logged", audience: "agent" };
  await s.run({ op: "invoke", reference: ref(OPEN) }, original);
  await s.client.invoke({ ...original, audience: "workflow" }, OPEN, {});
  const rows = s.log().filter(row => row.capability_id === OPEN.capability_id);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0]!.actor_id, rows[0]!.audience, rows[0]!.delegated_by], ["runtime:logged", "workflow", s.probe.id]);
  assert.deepEqual([rows[1]!.actor_id, rows[1]!.audience, rows[1]!.delegated_by], ["runtime:logged", "workflow", undefined]);
  // The plugin's own action row is the original caller's call, with no delegation on it.
  const own = s.log().find(row => row.capability_id === s.probe.action.capability_id)!;
  assert.deepEqual([own.actor_id, own.audience, own.delegated_by], ["runtime:logged", "agent", undefined]);
  // The delegated call keeps the original call's call_id, so a lookup by that id shows the original and the call it delegated (the latter with delegated_by).
  assert.equal(typeof own.call_id, "string"); assert.equal(rows[0]!.call_id, own.call_id);
});

/** What `LOCAL_OWNER_PERMISSIONS` gives the person over the Host's own project settings; no probe here declares it. */
const PERSON_HOLDS = "projects:settings";
/** A Host provider the person holds `projects:settings` over (`localOwnerPermissionsOver`). */
const PERSON_HOLDS_PROVIDER = "system.project-workspaces";

/**
 * A project plugin whose page route runs its action as the person on the page, the production path: `web-request.ts` gives the route the
 * person's caller, `projectRouteControl` carries it and `bindPluginActionRoute` passes it on. The action then delegates through the directory.
 */
function routeProbe(name: string) {
  const id = testPluginUuid(`com.example.${name}`), contexts: PluginStartContext[] = [];
  const action: ActionDefinition<Directive, unknown> = { capability_id: `${name}.run`, operation: "command", action: {
    title: "Use the action directory from a page", description: "Reach another action as the person on the page", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent",
    audiences: ["user"], permissions: ["storage:private"], subject_kinds: [],
    input_schema: { type: "object", properties: { op: { type: "string" }, reference: { type: "object" }, input: { type: "object" } } },
  } };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "Keep what the delegated call returned" },
      { permission: DELEGATE, reason: "Call other actions as the person who asked" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action],
    routes: [{ route_id: "run", method: "POST", path: "/run", permission: "storage:private" }],
  }, async start(context) {
    contexts.push(context);
    return { actions: [{ ...action, async handle(caller, raw) {
      const directive = raw as Directive, actions = context.services!.actions!;
      const result = directive.op === "query" ? await actions.invokeQuery(directive.reference!, directive.input ?? {})
        : await actions.directory!.invoke(directive.reference!, directive.input ?? {});
      await caller.beforeEffect();
      context.services!.storage!.set("delivered", JSON.stringify(result));
      return result;
    } }], routes: [bindPluginActionRoute(context, action, request => request.body as Directive, "run")] };
  } };
  return { id, definition, grants: () => contexts.at(-1)!.grants, delivered: () => contexts.at(-1)!.services!.storage!.get("delivered") };
}

/** The page's call to the probe's route, with what S-03 asks of a page request. */
const fromPage = (s: { origin: string; controlToken: string }, projectId: string, pluginId: string, directive: Directive) =>
  fetch(`${s.origin}/projects/${projectId}/api/plugins/${pluginId}/run`, { method: "POST",
    headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify(directive) });

test("W5-01-DELEGATE-08 S-43 from the page, a project plugin's route reaches a target needing a permission the person holds and the plugin does not; not one the person lacks or one closed to workflow", async t => {
  const probe = routeProbe("routed");
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Route delegation", []);
  const held = target("delegate.person_holds", ["user", "workflow"], [PERSON_HOLDS]);
  const lacked = target("delegate.person_lacks", ["user", "workflow"], ["delegate:admin"]);
  const closed = target("delegate.person_holds_not_workflow", ["user"], [PERSON_HOLDS]);
  const ran: string[] = [];
  // What the person holds is held over a provider (PG-007 stage 4): the targets sit under the Host provider the person holds
  // `projects:settings` over, so "held" means held there; a Host provider the person holds nothing over would reach nothing at all.
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: PERSON_HOLDS_PROVIDER, title: "Delegation targets", kind: "system" },
    definitions: [held, lacked, closed], handlers: [held, lacked, closed].map(definition => ({ ...definition, handle: async () => { ran.push(definition.capability_id); return "done"; } })) }));
  const run = (definition: ActionDefinition) => fromPage(s, project.project_id, probe.id, { op: "invoke", reference: ref(definition) });
  for (const refused of [lacked, closed]) {
    const response = await run(refused);
    assert.notEqual(response.status, 200);
    assert.equal((await response.json() as { code?: string }).code, "actions.dependency_missing");
  }
  assert.deepEqual(ran, []); assert.equal(probe.delivered(), null);
  // The plugin answers for its own action's permission only; the target's is the person's.
  assert.equal(probe.grants().includes(PERSON_HOLDS), false);
  const response = await run(held);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(await response.json(), "done");
  assert.deepEqual(ran, [held.capability_id]); assert.equal(probe.delivered(), '"done"');
});

test("W5-01-DELEGATE-08 S-43 from the page, a plugin holding actions:delegate still has its query delegation narrowed to its own grants: invokeQuery cannot reach a query needing a permission only the person holds, which the directory reaches", async t => {
  const held = target("delegate.person_query", ["user", "workflow"], [PERSON_HOLDS]);
  const query: ActionDefinition = { ...held, operation: "query", action: { ...held.action, kind: "query", effect: "read" } };
  const probe = routeProbe("routedquery");
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Route query delegation", []);
  const ran: string[] = [];
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: PERSON_HOLDS_PROVIDER, title: "Delegation targets", kind: "system" },
    definitions: [query], handlers: [{ ...query, handle: async () => { ran.push(query.capability_id); return "done"; } }] }));
  // The route's person caller no longer narrows what a nested call adds for this plugin; the query delegation still narrows its own children.
  const refused = await fromPage(s, project.project_id, probe.id, { op: "query", reference: ref(query) });
  assert.notEqual(refused.status, 200);
  assert.equal((await refused.json() as { code?: string }).code, "actions.dependency_missing");
  assert.deepEqual(ran, []); assert.equal(probe.delivered(), null);
  assert.equal(probe.grants().includes(PERSON_HOLDS), false);
  // The same target through the directory, as the person: the refusal above was the query delegation's narrowing and nothing else.
  const reached = await fromPage(s, project.project_id, probe.id, { op: "invoke", reference: ref(query) });
  assert.equal(reached.status, 200, await reached.clone().text());
  assert.deepEqual(ran, [query.capability_id]); assert.equal(probe.delivered(), '"done"');
});

/**
 * The same person, through the page's action gateway instead of a route (`/api/host/plugin-page-actions`, user decision 2026-11-14): the
 * page of an installation that holds `actions:delegate` calls that installation's own action as the person. An installation without it
 * keeps what it had: its own grants, and nothing the person holds.
 */
function pageProbe(name: string, delegate: boolean, extraPermissions: readonly string[] = []) {
  const id = testPluginUuid(`com.example.${name}`), contexts: PluginStartContext[] = [];
  const action: ActionDefinition<Directive, unknown> = { capability_id: `${name}.run`, operation: "command", action: {
    title: "Use the action directory from a page", description: "Reach another action from the page's own action", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent",
    audiences: ["user"], permissions: ["storage:private"], subject_kinds: [],
    input_schema: { type: "object", properties: { op: { type: "string" }, reference: { type: "object" }, input: { type: "object" } } },
  } };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "Keep what the call returned" },
      ...(delegate ? [{ permission: DELEGATE, reason: "Call other actions as the person who asked" }] : []),
      ...extraPermissions.map(permission => ({ permission, reason: `Explicit ${permission}` }))],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action],
  }, async start(context) {
    contexts.push(context);
    return { actions: [{ ...action, async handle(caller, raw) {
      const directive = raw as Directive, actions = context.services!.actions!;
      const result = delegate && actions.directory ? await actions.directory.invoke(directive.reference!, directive.input ?? {}) : await actions.invoke(directive.reference as never, directive.input ?? {});
      await caller.beforeEffect();
      context.services!.storage!.set("delivered", JSON.stringify(result));
      return result;
    } }] };
  } };
  return { id, action, definition, grants: () => contexts.at(-1)!.grants, delivered: () => contexts.at(-1)!.services!.storage!.get("delivered") };
}

async function openedPage(s: { origin: string; controlToken: string }, projectId: string, probe: ReturnType<typeof pageProbe>) {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${s.origin}/projects/${projectId}${path}`, { method: "POST",
    headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers }, body: JSON.stringify(body) });
  const opened = await post("/api/host/plugin-pages", { plugin_id: probe.id });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  return { page_id, post, run: (definition: ActionDefinition, input: object = {}) => post("/api/host/plugin-page-actions", { reference: ref(probe.action), input: { op: "invoke", reference: ref(definition), input } }, { "x-molis-plugin-page": page_id }),
    direct: (definition: ActionDefinition) => post("/api/host/plugin-page-actions", { reference: ref(definition), input: {} }, { "x-molis-plugin-page": page_id }) };
}

test("WBR-06 PW-6 S-43 from the page's action gateway, an installation holding actions:delegate runs its own action as the person: it reaches what the person holds, not what the person lacks or what is closed to workflow, and the page itself reaches another provider's action only as the plugin", async t => {
  const probe = pageProbe("paged", true);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Page delegation", []);
  const held = target("delegate.page_person_holds", ["user", "workflow"], [PERSON_HOLDS]);
  const lacked = target("delegate.page_person_lacks", ["user", "workflow"], ["delegate:admin"]);
  const closed = target("delegate.page_not_workflow", ["user"], [PERSON_HOLDS]);
  const ran: string[] = [];
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: PERSON_HOLDS_PROVIDER, title: "Delegation targets", kind: "system" },
    definitions: [held, lacked, closed], handlers: [held, lacked, closed].map(definition => ({ ...definition, handle: async () => { ran.push(definition.capability_id); return "done"; } })) }));
  const page = await openedPage(s, project.project_id, probe);
  for (const refused of [lacked, closed]) assert.notEqual((await page.run(refused)).status, 200, refused.capability_id);
  // The page's own call of another provider's action is the plugin's call, never the person's (PW-6): a target not offered to plugins is
  // not there for it, whatever the person holds.
  const direct = await page.direct(held);
  assert.equal(direct.status, 503, await direct.clone().text());
  assert.equal((await direct.json() as { code?: string }).code, "actions.dependency_missing");
  assert.deepEqual(ran, []); assert.equal(probe.delivered(), null);
  assert.equal(probe.grants().includes(PERSON_HOLDS), false);
  const response = await page.run(held);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(ran, [held.capability_id]); assert.equal(probe.delivered(), '"done"');
});

test("S-15 S-43 what a plugin's page sets off reads the person's files and conversations in other AI tools only while the plugin declares that it does (decision 127)", async t => {
  const bare = pageProbe("pagebare", true), declared = pageProbe("pagedeclared", true, ["workspace:read", "sessions:history"]);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [bare.definition, declared.definition] } } });
  const project = await s.createProject("Page reads", []), folder = join(s.home, "files");
  await mkdir(folder);
  await writeFile(join(folder, "notes.md"), "The person's own.\n");
  const { workspace_id } = await setProjectDefaultFolder(s.web, project.project_id, folder);
  const page = await openedPage(s, project.project_id, bare), other = await openedPage(s, project.project_id, declared);
  const read = [workspaceReadActions.file, { workspace_id, path: ["notes.md"], kind: "text" }] as const, search = [sessionsActions.textSearch, { query: "budget" }] as const;
  const code = async (response: Response) => (await response.json() as { code?: string }).code;
  for (const [definition, input] of [read, search]) assert.equal(await code(await page.run(definition as ActionDefinition, input)), "actions.plugin_permission", definition.capability_id);
  assert.equal(bare.delivered(), null);
  // Declared and not agreed to in this project, it is the same.
  for (const permission of ["workspace:read", "sessions:history"]) await setServiceSwitch(s.host.permissions!.service, declared.id, project.project_id, permission, false);
  assert.equal(await code(await other.run(read[0] as ActionDefinition, read[1])), "actions.plugin_permission");
  for (const permission of ["workspace:read", "sessions:history"]) await setServiceSwitch(s.host.permissions!.service, declared.id, project.project_id, permission, true);
  const response = await other.run(read[0] as ActionDefinition, read[1]);
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(declared.delivered()!, /The person's own\./u);
  assert.equal(await code(await other.run(search[0] as ActionDefinition, search[1])), "sessions.project_ai_read_off", "the project's own switch still answers");
});

test("WBR-06 PW-6 PW-4 S-43 from the page's action gateway, an installation without actions:delegate gets nothing of the person's: a target offered to plugins is reached as the plugin, with its own grants, and the person's deny of the plugin refuses it and it never runs", async t => {
  const held = target("delegate.page_plain_target", ["user", "workflow", "plugin"], [PERSON_HOLDS]);
  const probe = pageProbe("pagedplain", false);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Page without delegation", []);
  const ran: ActionExecutionContext[] = [];
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: PERSON_HOLDS_PROVIDER, title: "Delegation targets", kind: "system" },
    definitions: [held], handlers: [{ ...held, handle: async (caller: ActionExecutionContext) => { ran.push(caller); return "done"; } }] }));
  const page = await openedPage(s, project.project_id, probe);
  // PW-6: the permission string the target lists does not decide a plugin's call; the permission service's in-space default does. The call
  // is the plugin's own: plugin audience and principal, the installation's grants, nothing the person holds.
  const reached = await page.run(held);
  assert.equal(reached.status, 200, await reached.clone().text());
  assert.equal(ran.length, 1); assert.equal(ran[0]!.audience, "plugin"); assert.equal(ran[0]!.principal?.kind, "plugin");
  assert.equal(ran[0]!.host_plugin?.plugin_id, probe.id); assert.ok(!ran[0]!.permissions.includes(PERSON_HOLDS));
  assert.equal(probe.grants().includes(PERSON_HOLDS), false); assert.equal(probe.delivered(), '"done"');
  // PW-4: the person's explicit deny of this plugin on the target refuses it, and it never runs.
  await s.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "plugin:" + probe.id, capability: capability.action(held.capability_id), origin: "explicit_grant", effect: "deny" });
  const refused = await page.run(held);
  assert.notEqual(refused.status, 200, await refused.clone().text());
  assert.equal((await refused.json() as { code?: string }).code, "actions.plugin_permission");
  assert.equal(ran.length, 1);
});

test("113 P3 C-08 C-11 S-15 S-43 a hand-on a plugin's own page sets off answers for the held services it reaches: the page's plugin holding no connections:use is refused before the target runs; the same hand-on the person sets off outside any plugin page passes", async t => {
  // 统筹 12-05 security review (not the user's words): option 1 (a hand-on asks the plugin only what the person turned off for it) is for the
  // person's own act in the Host's trusted UI. A plugin's page is the plugin's own script, so the Host cannot prove the person clicked: a
  // hand-on it sets off is asked as the plugin's own call, and the plugin must hold the held service the target names (here the person's
  // connected accounts, which it was never given).
  const probe = pageProbe("pagedheld", true);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Page hand-on", []);
  // A connection's tools name the person's connected account (`connections:use`); the person holds it over such a provider, the plugin never.
  const uses = target("delegate.page_uses_connection", ["user", "workflow"], [PLUGIN_CONNECTIONS_PERMISSION]);
  const ran: string[] = [];
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "system.connectors#mcp:held-fixture", title: "Held service target", kind: "system" },
    definitions: [uses], handlers: [{ ...uses, handle: async () => { ran.push(uses.capability_id); return "done"; } }] }));
  const page = await openedPage(s, project.project_id, probe);
  const refused = await page.run(uses);
  assert.notEqual(refused.status, 200, await refused.clone().text());
  assert.ok(["actions.plugin_permission", "actions.dependency_missing"].includes((await refused.json() as { code?: string }).code ?? ""),
    "refused at the target, or the target is not in the directory for this hand-on at all");
  assert.deepEqual(ran, [], "the target never ran"); assert.equal(probe.delivered(), null);
  // The person's own act, not a plugin page's: the same action of the plugin handing on the same call passes, the plugin asked only whether
  // the person turned the service off for it.
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: [...LOCAL_OWNER_PERMISSIONS, "storage:private"] };
  assert.equal(await s.host.actionClient(project.reference).invoke(person, ref(probe.action), { op: "invoke", reference: ref(uses) }), "done");
  assert.deepEqual(ran, [uses.capability_id]);
});

test("113 P3 C-08 C-09 S-15 S-43 Inbox's page drafting a document reads the Feed original on Inbox's own connections:use: with the person's agreement the document is drafted; once the person takes it back, refused and nothing written", { timeout: 90_000 }, async t => {
  // 统筹 12-05 ruling (not the user's words): what Inbox's page sets off is Inbox's to hold. Drafting reads the item's original from Feed, which
  // names the person's connected accounts (`connections:use`), so Inbox declares it and its enable records the person's agreement; taken back,
  // the page's draft is refused before Feed or Pages do anything.
  const s = await openTestHome(t, { host: { completeText: async () => "这份文稿只来自当前材料。[材料 1]" } });
  const project = await s.createProject("Inbox compose", ["feed", "inbox", "pages"].map(builtinPluginUuid));
  const store = await s.host.withProject(project.reference, (runtime: { store: LocalProjectDatabase }) => runtime.store);
  const feed = createLocalFeedApplication(store.db), source = (await createLocalFeedSourceService(store.db, project.project_id).register({ kind: "web_query", query: "inbox-compose-held", name: "Held compose source" })).source;
  const item = feed.ingestItem({ source, externalId: "inbox-compose-held", title: "保留原材料边界", summary: "保留原材料边界", occurredAt: new Date().toISOString(), attention: false }).item;
  const entry = feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual").entry;
  const permissions = s.host.permissions!.service, subjectKey = pluginSubjectKey(INBOX_PLUGIN_ID);
  // Only the person lists grants (C-11): the reader is the person at the workbench.
  const reader: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const [agreed] = (await permissions.listGrants(reader, { subjectKey, capabilityPrefix: capability.service(PLUGIN_CONNECTIONS_PERMISSION) })).items;
  assert.ok(agreed, "enabling Inbox recorded the person's agreement to connections:use, as its Manifest declares it");
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${s.origin}/projects/${project.project_id}${path}`, { method: "POST",
    headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers }, body: JSON.stringify(body) });
  // The person's own directory read starts the project's plugins, as opening it in the workbench does; Inbox's page is then served.
  await s.host.actionClient(project.reference).discover(await s.host.localPersonContext(project.reference));
  const opened = await post("/api/host/plugin-pages", { plugin_id: INBOX_PLUGIN_ID });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  const compose = async () => {
    const request_id = randomUUID();
    const response = await post(`/api/plugins/${INBOX_PLUGIN_ID}/pages`, { request_id, entry_keys: [attentionEntryKey(entry)], title: "草稿", instructions: "保留原材料边界" },
      { "x-molis-plugin-page": page_id });
    return { request_id, status: response.status, code: response.ok ? null : (await response.json() as { code?: string }).code ?? null };
  };
  const pages = openPagesStore(s.home, project.project_id);
  const first = await compose();
  assert.equal(first.status, 200, `with the person's agreement the page's draft goes through: ${JSON.stringify(first)}`);
  assert.equal(pages.list().length, 1, "and the document is written");
  await permissions.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, agreed.grantId);
  const documents = pages.list().length;
  const refused = await compose();
  assert.notEqual(refused.status, 200);
  assert.ok(["actions.plugin_permission", "actions.dependency_missing"].includes(refused.code ?? ""), `taken back, the page's draft is refused: ${JSON.stringify(refused)}`);
  assert.equal(pages.list().length, documents, "no document was written");
  assert.ok(!pages.generation(refused.request_id), "no generation was started for the refused draft");
});

test("WBR-06 S-43 from the page's action gateway, a page opened in one project is nobody's page in another: the same page id under another project's address is refused and nothing runs", async t => {
  const probe = pageProbe("pagedother", true);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Page here", []), other = await s.createProject("Page elsewhere", []);
  const held = target("delegate.page_other_project", ["user", "workflow"], [PERSON_HOLDS]);
  const ran: string[] = [];
  for (const each of [project, other]) t.after(s.host.actionRegistry(each.reference).registerProvider({ provider: { provider_id: PERSON_HOLDS_PROVIDER, title: "Delegation targets", kind: "system" },
    definitions: [held], handlers: [{ ...held, handle: async () => { ran.push(each.project_id); return "done"; } }] }));
  const page = await openedPage(s, project.project_id, probe), elsewhere = await openedPage(s, other.project_id, probe);
  const crossed = await elsewhere.post("/api/host/plugin-page-actions", { reference: ref(probe.action), input: { op: "invoke", reference: ref(held) } }, { "x-molis-plugin-page": page.page_id });
  assert.notEqual(crossed.status, 200, await crossed.clone().text());
  assert.deepEqual(ran, []); assert.equal(probe.delivered(), null);
  // The same call with that project's own page goes through: the refusal was the page id, nothing else.
  assert.equal((await elsewhere.run(held)).status, 200);
  assert.deepEqual(ran, [other.project_id]);
});

const TYPED: ActionDefinition = { ...OPEN, capability_id: "delegate.typed", action: { ...OPEN.action, title: "delegate.typed",
  input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } } };

test("W5-01-DELEGATE-09 S-43 check refuses an input the target's schema rejects with the code invoke gives, and runs and logs nothing either way", async t => {
  const s = await setup(t); s.offer([TYPED]);
  const inputs: unknown[] = [];
  s.probe.behavior.handle = async context => { await context.services!.actions!.directory!.check(ref(TYPED), inputs.at(-1)); return "checked"; };
  for (const bad of [{}, { title: 3 }]) {
    inputs.push(bad);
    await assert.rejects(s.run({ op: "invoke" }), { code: "actions.input_invalid" });
  }
  // A field the schema does not declare is dropped before the check, as invoke drops it (batch 113 W1-b).
  for (const good of [{ title: "A title" }, { title: "A title", extra: true }]) {
    inputs.push(good);
    assert.equal(await s.run({ op: "invoke" }), "checked");
  }
  assert.deepEqual(s.ran, []);
  assert.equal(s.log().some(row => row.capability_id === TYPED.capability_id), false);
  s.probe.behavior.handle = undefined;
  await assert.rejects(s.run({ op: "invoke", reference: ref(TYPED), input: { title: 3 } }), { code: "actions.input_invalid" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
});

test("W5-01-DELEGATE-09 S-43 check refuses what invoke refuses before the target runs: a malformed reference, a target closed to workflow or needing a permission the caller lacks, a call outside a running action, and a withdrawn grant", async t => {
  const s = await setup(t); s.offer([OPEN, NO_WORKFLOW, NEEDS_MORE]);
  const aim: { current: ActionReference } = { current: ref(OPEN) };
  s.probe.behavior.handle = async context => { await context.services!.actions!.directory!.check(aim.current, {}); return "checked"; };
  aim.current = { capability_id: "../x" };
  await assert.rejects(s.run({ op: "invoke" }), { code: "actions.reference_invalid" });
  for (const refused of [NO_WORKFLOW, NEEDS_MORE]) {
    aim.current = ref(refused);
    await assert.rejects(s.run({ op: "invoke" }), { code: "actions.dependency_missing" });
  }
  aim.current = ref(OPEN);
  assert.equal(await s.run({ op: "invoke" }), "checked");
  await assert.rejects(s.probe.contexts.at(-1)!.services!.actions!.directory!.check(ref(OPEN), {}), { code: "actions.forbidden" });
  await s.regrant(s.probe, WITHOUT_GRANT);
  await assert.rejects(s.run({ op: "invoke" }), { code: "plugin.grant_denied" });
  assert.deepEqual(s.ran, []);
});

test("W5-01-DELEGATE-09 S-43 check asks the original caller's own checks of the target, as invoke does: an assistant-shaped caller refusing at its async check and an MCP-shaped caller refusing only at its final check are both refused, and nothing runs", async t => {
  const s = await setup(t); s.offer([OPEN]);
  s.probe.behavior.handle = async context => { await context.services!.actions!.directory!.check(ref(OPEN), {}); return "checked"; };
  // Both callers list the target; what refuses it is each caller's own check, made after the list (the action switched off, the grant withdrawn).
  const listed = [{ capability_id: s.probe.action.capability_id, provider_id: s.probe.id }, ref(OPEN)].map(item => ({ ...item }));
  const off = new Set([OPEN.capability_id]);
  const refuse = (reference: ActionReference | undefined, code: string) => { if (reference && off.has(reference.capability_id)) throw new ActionError(code, "这项能力已关闭或授权已撤销", { text_key: "" }); };
  const assistant: ActionCallContext = { ...s.caller, actor_id: "assistant:round", audience: "agent", allowed_actions: listed,
    validate_authority: async reference => refuse(reference, "assistant.action_revoked") };
  const mcp: ActionCallContext = { ...s.caller, actor_id: "mcp:client", audience: "mcp", allowed_actions: listed,
    assert_authority_current: reference => refuse(reference, "mcp.action_revoked") };
  await assert.rejects(s.run({ op: "invoke" }, assistant), { code: "assistant.action_revoked" });
  await assert.rejects(s.run({ op: "invoke" }, mcp), { code: "mcp.action_revoked" });
  // invoke gives the same two refusals for the same target.
  s.probe.behavior.handle = undefined;
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, assistant), { code: "assistant.action_revoked" });
  await assert.rejects(s.run({ op: "invoke", reference: ref(OPEN) }, mcp), { code: "mcp.action_revoked" });
  assert.deepEqual(s.ran, []); assert.equal(s.probe.delivered(), null);
  // With the target back on, check passes for both and still runs nothing.
  off.clear();
  s.probe.behavior.handle = async context => { await context.services!.actions!.directory!.check(ref(OPEN), {}); return "checked"; };
  assert.equal(await s.run({ op: "invoke" }, assistant), "checked");
  assert.equal(await s.run({ op: "invoke" }, mcp), "checked");
  assert.deepEqual(s.ran, []);
});

test("F-hc2-10 delegated directory invokes and plugin query calls strip hop-scoped trust fields while preserving user_action", async t => {
  const queryTarget: ActionDefinition = {
    capability_id: "delegate.query_target",
    operation: "query",
    action: {
      title: "delegate.query_target",
      description: "Query delegation target",
      kind: "query", effect: "read",
      scope: "project",
      audiences: ["user", "agent", "mcp", "workflow", "plugin"],
      permissions: ["delegate:read"],
      subject_kinds: [],
      input_schema: { type: "object" },
      output_schema: { type: "string" },
    },
  };
  const probe = delegateProbe("stripcheck", { permissions: ["delegate:read"] });
  const s = await setup(t, [probe], [...GRANTED, "delegate:read"]);
  s.offer([OPEN, queryTarget]);

  const tainted: ActionCallContext = Object.assign({ ...s.caller }, {
    user_action: { source: "workbench" as const, conversation_ref: "chat:1", message_ref: "msg:1" },
    acting_for: { actor_id: "person:1", project_id: s.project.project_id },
    memory_session: { kind: "assistant", session_id: "sess:1" },
    original_file: { relative_path: "secret.md", content_sha256: "0".repeat(64) },
    named_skills: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", skill_id: "s1", version: "1.0.0" }],
  });

  assert.equal(await s.run({ op: "invoke", reference: ref(OPEN) }, tainted), "done");
  const delegatedSeen = s.targetsSeen.at(-1)!;
  assert.deepEqual(delegatedSeen.user_action, tainted.user_action, "user_action is intentionally inherited");
  assert.equal(Reflect.get(delegatedSeen, "acting_for"), undefined, "acting_for stripped from delegated invoke");
  assert.equal(Reflect.get(delegatedSeen, "memory_session"), undefined, "memory_session stripped from delegated invoke");
  assert.equal(Reflect.get(delegatedSeen, "original_file"), undefined, "original_file stripped from delegated invoke");
  assert.equal(Reflect.get(delegatedSeen, "named_skills"), undefined, "named_skills stripped from delegated invoke");

  probe.behavior.handle = async context => context.services!.actions!.invokeQuery(queryTarget, {});
  assert.equal(await s.run({ op: "query" }, tainted), "done");
  const querySeen = s.targetsSeen.at(-1)!;
  assert.deepEqual(querySeen.user_action, tainted.user_action, "user_action is preserved on plugin query");
  assert.equal(Reflect.get(querySeen, "acting_for"), undefined, "acting_for stripped from plugin query");
  assert.equal(Reflect.get(querySeen, "memory_session"), undefined, "memory_session stripped from plugin query");
  assert.equal(Reflect.get(querySeen, "original_file"), undefined, "original_file stripped from plugin query");
  assert.equal(Reflect.get(querySeen, "named_skills"), undefined, "named_skills stripped from plugin query");
});

test("113 P3b C-08 S-irreversible-callers an untrusted plugin iframe (setOffByPluginPage) with actions:delegate cannot invoke destructive or external_send actions without explicit UnifiedPermissionService allow", async t => {
  const probe = pageProbe("pagedirreversible", true);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Iframe irreversible C-08", []);
  const makeTarget = (id: string, effect: "destructive" | "external_send" | "read"): ActionDefinition => ({
    capability_id: id, operation: effect === "read" ? "query" : "command",
    action: {
      title: id, description: id, kind: effect === "read" ? "query" : "operation", effect,
      scope: "project", audiences: ["user", "workflow", "plugin"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "string" },
    },
  });
  const erase = makeTarget("delegate.iframe_erase", "destructive");
  const send = makeTarget("delegate.iframe_send", "external_send");
  const read = makeTarget("delegate.iframe_read", "read");
  const ran: string[] = [];
  t.after(s.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "irreversible-targets", title: "Targets", kind: "system" },
    definitions: [erase, send, read],
    handlers: [erase, send, read].map(def => ({ ...def, handle: async () => { ran.push(def.capability_id); return "ok"; } })),
  }));
  const page = await openedPage(s, project.project_id, probe);

  // 1. Untrusted plugin iframe can delegate to a read action, but CANNOT silently invoke destructive or external_send actions (C-08).
  assert.equal((await page.run(read)).status, 200);
  assert.deepEqual(ran, [read.capability_id]);
  for (const irreversible of [erase, send]) {
    const blocked = await page.run(irreversible);
    assert.notEqual(blocked.status, 200, `iframe must be refused ${irreversible.capability_id}`);
    const body = await blocked.json() as { code?: string };
    assert.ok(["actions.plugin_permission", "actions.dependency_missing"].includes(body.code ?? ""), `unexpected refusal code: ${body.code}`);
  }
  assert.deepEqual(ran, [read.capability_id], "neither destructive nor external_send handler ran from untrusted plugin iframe");

  // 2. Direct trusted human call (setOffByPluginPage === undefined, User 12-06 §5.1) reaches both destructive and external_send.
  const directClient = s.host.actionClient(project.reference);
  const directHuman: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id, permissions: LOCAL_OWNER_PERMISSIONS,
  };
  await directClient.invoke(directHuman, { ...ref(probe.action), provider_id: probe.id }, { op: "invoke", reference: ref(erase) });
  await directClient.invoke(directHuman, { ...ref(probe.action), provider_id: probe.id }, { op: "invoke", reference: ref(send) });
  assert.deepEqual(ran, [read.capability_id, erase.capability_id, send.capability_id], "direct trusted human delegation passes as action_as_grant");

  // 3. Only after an explicit lasting grant in UnifiedPermissionService for plugin:<probe.id> can the iframe invoke erase; revoking stops it at once (C-09).
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id };
  const grantScope = { kind: "partition" as const, partitionId: project.project_id };
  await s.host.permissions!.service.recordGrant(me, {
    scope: grantScope, subjectKey: pluginSubjectKey(probe.id), capability: capability.action(erase.capability_id),
    origin: "explicit_grant", source: "approval_card",
  });
  assert.equal((await page.run(erase)).status, 200, "explicit lasting allow permits iframe delegation for that one action");
  assert.notEqual((await page.run(send)).status, 200, "granting erase never opens external_send");
  assert.deepEqual(ran, [read.capability_id, erase.capability_id, send.capability_id, erase.capability_id]);

  await s.host.permissions!.service.patchToggle(me, {
    scope: grantScope, subjectKey: pluginSubjectKey(probe.id), capability: capability.action(erase.capability_id), enabled: false,
  });
  assert.notEqual((await page.run(erase)).status, 200, "turning off the action immediately refuses the iframe again (C-09)");
  assert.deepEqual(ran, [read.capability_id, erase.capability_id, send.capability_id, erase.capability_id]);
});

test("S-irreversible-callers a plugin page does not set off a deletion its owner could give back, whatever it says it is", async t => {
  const probe = pageProbe("pageddeletes", true), ran: string[] = [];
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } }), project = await s.createProject("Iframe deletion", []);
  const shape = { kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow", "agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } as const;
  const remove: ActionDefinition = { capability_id: "delegate.remove", operation: "command", action: { ...shape, title: "Remove", description: "Remove", deletes: true, undo: { capability_id: "delegate.restore", input: { id: "id" } },
    output_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] } } };
  const restore: ActionDefinition = { capability_id: "delegate.restore", operation: "command", action: { ...shape, title: "Restore", description: "Restore", input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object" } } };
  t.after(s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "deletion-targets", title: "Targets", kind: "system" }, definitions: [remove, restore],
    handlers: [remove, restore].map(def => ({ ...def, handle: async () => { ran.push(def.capability_id); return { id: "n1", title: "Milk" }; } })) }));
  const page = await openedPage(s, project.project_id, probe);
  assert.notEqual((await page.run(remove)).status, 200);
  assert.deepEqual(ran, []);
  // The person's own act through the same plugin is theirs.
  await s.host.actionClient(project.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: LOCAL_OWNER_PERMISSIONS },
    { ...ref(probe.action), provider_id: probe.id }, { op: "invoke", reference: ref(remove) });
  assert.deepEqual(ran, [remove.capability_id]);
});

test("113.3 P1-03 U-01 S-15 S-43 a plugin page holding actions:delegate without feed:read cannot read private-account Feed items via directory delegation, while one declaring feed:read can", async t => {
  const withoutFeed = pageProbe("pagedfeedno", true);
  const withFeed = pageProbe("pagedfeedyes", true, ["feed:read"]);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [withoutFeed.definition, withFeed.definition] } } });
  const project = await s.createProject("Page delegated Feed U-01", [builtinPluginUuid("feed")]);
  const store = await s.host.withProject(project.reference, (runtime: { store: LocalProjectDatabase }) => runtime.store);
  const source = (await createLocalFeedSourceService(store.db, project.project_id).register({ kind: "web_query", query: "u01-page-delegate", name: "Private Feed Source" })).source;
  const item = createLocalFeedApplication(store.db).ingestItem({
    source, externalId: "u01-secret-msg", title: "Private account email", summary: "Private summary", body: "Confidential external account body",
    occurredAt: new Date().toISOString(), attention: false,
  }).item;

  await s.host.actionClient(project.reference).discover(await s.host.localPersonContext(project.reference));
  const noFeedPage = await openedPage(s, project.project_id, withoutFeed);
  const withFeedPage = await openedPage(s, project.project_id, withFeed);
  const invokeFeed = (page: Awaited<ReturnType<typeof openedPage>>, probe: ReturnType<typeof pageProbe>, capability_id: string, input: Record<string, unknown>) =>
    page.post("/api/host/plugin-page-actions", { reference: ref(probe.action), input: { op: "invoke", reference: { capability_id }, input } }, { "x-molis-plugin-page": page.page_id });

  // 1. Plugin page with `actions:delegate` but WITHOUT `feed:read` is refused both `feed.content.list` and `feed.content.read` under U-01.
  for (const [capability_id, input] of [["feed.content.list", {}], ["feed.content.read", { item_id: item.item_id }]] as const) {
    const blocked = await invokeFeed(noFeedPage, withoutFeed, capability_id, input);
    assert.notEqual(blocked.status, 200, `${capability_id} must be refused without feed:read`);
    const body = await blocked.json() as { code?: string };
    assert.ok(["actions.plugin_permission", "actions.dependency_missing"].includes(body.code ?? ""), `unexpected refusal code for ${capability_id}: ${body.code}`);
  }
  assert.equal(withoutFeed.delivered(), null, "no Feed item content was delivered to the plugin lacking feed:read");

  // 2. Plugin page explicitly declaring + holding `feed:read` reads `feed.content.list` and `feed.content.read`.
  const allowedList = await invokeFeed(withFeedPage, withFeed, "feed.content.list", {});
  assert.equal(allowedList.status, 200, await allowedList.clone().text());
  const allowedRead = await invokeFeed(withFeedPage, withFeed, "feed.content.read", { item_id: item.item_id });
  assert.equal(allowedRead.status, 200, await allowedRead.clone().text());
  assert.match(withFeed.delivered() ?? "", /Confidential external account body/);

  // 3. Explicit deny in UPS immediately revokes the page-delegated Feed read (C-09).
  await s.host.permissions!.service.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: pluginSubjectKey(withFeed.id), capability: capability.action("feed.content.read"), enabled: false },
  );
  const revoked = await invokeFeed(withFeedPage, withFeed, "feed.content.read", { item_id: item.item_id });
  assert.notEqual(revoked.status, 200, "explicit deny immediately blocks further page-delegated Feed reads");
  const revokedBody = await revoked.json() as { code?: string };
  assert.ok(["actions.plugin_permission", "actions.dependency_missing"].includes(revokedBody.code ?? ""), `unexpected revoke code: ${revokedBody.code}`);
});

test("S-irreversible-callers P0-1: delegated deletes:true action passes only for interactive Agent with asks_person:true, and is refused for unattended/narrowed Agents", async t => {
  const probe = delegateProbe("agentdeletes");
  const s = await setup(t, [probe]);
  const shape = { kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow", "agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } as const;
  const remove: ActionDefinition = { capability_id: "delegate.agent.remove", operation: "command", action: { ...shape, title: "Remove", description: "Remove", deletes: true, undo: { capability_id: "delegate.agent.restore", input: { id: "id" } },
    output_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] } } };
  const restore: ActionDefinition = { capability_id: "delegate.agent.restore", operation: "command", action: { ...shape, title: "Restore", description: "Restore", input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object" } } };
  const ran: string[] = [];
  t.after(s.host.actionRegistry(s.project.reference).registerProvider({
    provider: { provider_id: "agent-deletion-targets", title: "Targets", kind: "system" },
    definitions: [remove, restore],
    handlers: [remove, restore].map(def => ({ ...def, handle: async () => { ran.push(def.capability_id); return { id: "n1", title: "Item" }; } })),
  }));
  const directive: Directive = { op: "invoke", reference: { ...ref(remove), provider_id: "agent-deletion-targets" } };
  const baseAgent: ActionCallContext = { actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" }, project_id: s.project.project_id, permissions: ["storage:private"] };

  const refused = (error: unknown) => ["actions.plugin_permission", "actions.unavailable"].includes((error as { code?: string })?.code ?? "");
  // Narrowed/non-asking Agent (no asks_person) is refused.
  await assert.rejects(s.run(directive, baseAgent), refused);
  // Unattended Agent (BY_ITSELF) is refused even if asks_person is passed.
  await assert.rejects(s.run(directive, { ...baseAgent, asks_person: true, pieces_of_work: setOffByItself(undefined) }), refused);
  assert.deepEqual(ran, []);

  // Interactive Agent with host-issued asks_person passes through plugin delegation, while the plugin handler itself never sees asks_person / delegated_asks_person (S-15).
  assert.deepEqual(await s.run(directive, { ...baseAgent, asks_person: true }), { id: "n1", title: "Item" });
  assert.deepEqual(ran, [remove.capability_id]);
  assert.equal(probe.seen.at(-1)?.asks_person, undefined);
  assert.equal(probe.seen.at(-1)?.delegated_asks_person, undefined);
});
