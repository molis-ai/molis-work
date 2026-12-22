import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MolisWorkLocalHost, servicePermission } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProvider, type ActionSceneBinding, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PLUGIN_SCENES_PERMISSION, type PluginDefinition, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ArtifactsModule, ProcessItemsModule, createPluginArtifactClient } from "@molis-ai/molis-work-module-artifacts";
import { assertPluginActionCurrent, registerPluginOffHere } from "@molis-ai/molis-work-plugin-runtime";
import { deferred, grantPartitionFixture, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { CALLERS_READ as READ, CALLERS_WRITE as WRITE, callAs, callerPlugin, issuedCaller, probeActions, registerProbe, startProjectPlugins, type CallerPlugin } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { gitActions } from "@molis-ai/molis-work-plugin-git";

/*
 * S-15 / PG-110: the action gateway accepts a plugin's call only with a caller the Host issued to that session and has not withdrawn,
 * for the call's own person, project and installation; whether it may use another provider's action is then the Host's one permission
 * service's answer (batch 113 P 0a). Each refusal below is asserted by its code, and the provider never runs for it.
 */

/** A probe consumer. `write` is how its Manifest lists the write permission; a fixture is granted only what it requires. */
const consumer = (name: string, write: "required" | "optional" | "undeclared", extra: readonly string[] = []) =>
  callerPlugin(name, { ...Object.fromEntries(extra.map(id => [id, true])), ...(write === "undeclared" ? {} : { [WRITE]: write === "required" }) });

/**
 * A Home consumer with an action of its own, `relay`, offered to people: its handler records through the probe's note with its SDK
 * and passes no control, so the consumed action learns of the person's call only through the Host. `nested` holds each such call.
 */
function relaying(name: string) {
  const base = consumer(name, "required"), { note } = probeActions("project"), nested: Promise<unknown>[] = [];
  const relay: ActionDefinition<{ text: string }, string> = { capability_id: `${base.id}.relay`, operation: "command",
    action: { title: "转记", description: "经探针记下一段内容", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: [READ], subject_kinds: [],
      input_schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } }, output_schema: { type: "string" } } };
  const definition: PluginDefinition = { manifest: { ...base.definition.manifest, actions: [relay] }, async start(context) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: (_caller, input) => {
      const call = context.services!.actions!.invoke(note, input as { text: string });
      nested.push(call.catch(() => undefined));
      return call;
    } }] };
  } };
  return { ...base, definition, relay, nested };
}

/**
 * A Home plugin whose action `relay`, offered to people, calls `keep`, an action of its own, with its SDK and passes no control, so
 * `keep` learns of the person's call only through the Host. `keep` waits at `state.hold` between its two checks, then records the text;
 * a refusal at its last check is kept in `state.refusals`. `nested` holds each such call.
 */
function selfRelaying(name: string) {
  const base = consumer(name, "required"), nested: Promise<unknown>[] = [];
  const state = { stored: null as string | null, refusals: [] as unknown[], hold: undefined as { reached(): void; release: Promise<void> } | undefined };
  const own = (verb: string, title: string, permission: string): ActionDefinition<{ text: string }, string> => ({ capability_id: `${base.id}.${verb}`, operation: "command",
    action: { title, description: title + "一段内容", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: [permission], subject_kinds: [],
      input_schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } }, output_schema: { type: "string" } } });
  const relay = own("relay", "转存", READ), keep = own("keep", "存下", WRITE);
  const definition: PluginDefinition = { manifest: { ...base.definition.manifest, actions: [relay, keep] }, async start(context) {
    await base.definition.start(context);
    return { views: [], actions: [
      { ...relay, handle: (_caller, input) => {
        const call = context.services!.actions!.invoke(keep, input as { text: string });
        nested.push(call.catch(() => undefined));
        return call;
      } },
      { ...keep, async handle(caller, input) {
        await caller.beforeEffect();
        if (state.hold) { state.hold.reached(); await state.hold.release; }
        try { await caller.beforeEffect(); } catch (error) { state.refusals.push(error); throw error; }
        state.stored = (input as { text: string }).text;
        return "stored";
      } },
    ] };
  } };
  return { ...base, definition, relay, keep, nested, state };
}

/**
 * The consumers in one project's partition, where every plugin runs since batch 109-3 (no Home runtime runs an ordinary plugin): the probe is
 * that project's, `client` its action client, and each consumer's installation holds what its fixture holds. These cases were the Home
 * runtime's; what they show of an issued caller holds the same for a partition instance.
 */
/** Everything Images and Feed declare, so the person sees and can read their actions; the plugins under test hold none of it. */
const OWNER = ["images:read", "images:generate", "images:connections:read", "images:connections:write", "images:files:write", "model:invoke", "feed:read", "feed:write", "functions:invoke"];

async function homeSetup(t: TestContext, consumers: readonly CallerPlugin[], builtinKeys: readonly string[] = []) {
  const runtime = await serveHomeRuntime(t, { pluginFixtures: { project: consumers.map(item => item.definition) } });
  // A5 enables each bundled provider by its manifest UUID before testing the caller's own grants.
  const space = await runtime.project("Callers", builtinKeys.map(builtinPluginUuid));
  await runtime.host.withProject(space.reference, () => undefined);
  const probe = registerProbe(runtime.host.actionRegistry(space.reference), "project");
  const platforms = new Map<string, Awaited<ReturnType<typeof grantPartitionFixture>>["platform"]>();
  for (const item of consumers) platforms.set(item.id, (await grantPartitionFixture(runtime.host, space, item.id, item.held)).platform);
  const running = platforms.get(consumers[0]!.id)!;
  const installation = (pluginId: string) => {
    const owned = platforms.get(pluginId) ?? running;
    return owned.runtime.get(owned.supervisor.state(pluginId)!.install_id!);
  };
  return { ...runtime, space, probe, platform: running, installation, client: runtime.host.actionClient(space.reference) };
}

async function projectSetup(t: TestContext, consumers: readonly CallerPlugin[]) {
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: consumers.map(item => item.definition) } } });
  const open = async (name: string) => {
    const project = await home.createProject(name);
    await home.host.withProject(project.reference, () => undefined);
    const probe = registerProbe(home.host.actionRegistry(project.reference), "project");
    await startProjectPlugins(home.host, project.reference);
    return { ...project, probe };
  };
  return { host: home.host, open };
}

test("G3 S-15 a plugin calling a disabled dependency through its SDK gets the disabled refusal", async t => {
  const reader = consumer("callerreader", "undeclared"), target = callerPlugin("offtarget");
  const { host, open } = await projectSetup(t, [reader]);
  const project = await open("Disabled dependency");
  const action = { ...project.probe.peek, capability_id: "offtarget.read" };
  const withdraw = registerPluginOffHere(host.actionRegistry(project.reference), { ...target.definition.manifest, actions: [action] },
    { provider_id: target.id, plugin_install_id: target.id, project_id: project.project_id });
  t.after(withdraw);
  const caller = await issuedCaller(project.probe, reader, project.project_id);
  assert.equal(await host.actionClient(project.reference).discoverOne(callAs(caller, [READ]), action), undefined);
  await assert.rejects(reader.actions(project.project_id).invoke(action, {}), { code: "actions.plugin_disabled" });
});

test("PG110-01 S-15 the gateway refuses a plugin call without a caller the Host issued: none, a copy, a forged one, or one a person's call carries", async t => {
  const reader = consumer("callerreader", "required");
  const { probe, space, client } = await homeSetup(t, [reader]);
  const issued = await issuedCaller(probe, reader, space.project_id), reached = probe.state.callers.length;
  const forged: HostPluginCaller = { plugin_id: issued.plugin_id, install_id: issued.install_id, actor_id: issued.actor_id, project_id: issued.project_id,
    declaration: issued.declaration, assertActive: () => {} };
  const { host_plugin: _issued, ...bare } = callAs(issued, [READ]);
  const refused: ReadonlyArray<readonly [string, ActionCallContext]> = [
    ["no caller from the Host", bare],
    ["a copy of the issued caller", callAs(issued, [READ], { host_plugin: { ...issued } })],
    ["a caller built outside the Host", callAs(issued, [READ], { host_plugin: forged })],
    ["a person's call carrying a copy", { ...person([READ], space.project_id), host_plugin: { ...issued } }],
  ];
  for (const [label, caller] of refused) await assert.rejects(client.invoke(caller, probe.peek, {}), { code: "host.plugin_caller_invalid" }, label);
  assert.equal(probe.state.callers.length, reached, "no refused call reached the provider");
  assert.equal(await client.invoke(callAs(issued, [READ]), probe.peek, {}), null, "the caller the Host issued passes");
});

test("PG110-02 S-15 the gateway refuses an issued Home caller presented for another person, installation or project", async t => {
  const one = consumer("callerone", "required"), two = consumer("callertwo", "required");
  const { host, probe, project, space, client } = await homeSetup(t, [one, two]);
  const first = await issuedCaller(probe, one, space.project_id), second = await issuedCaller(probe, two, space.project_id), elsewhere = await project("Elsewhere");
  assert.notEqual(first.install_id, second.install_id);
  const reached = probe.state.callers.length;
  await assert.rejects(client.invoke(callAs(first, [READ], { actor_id: "someone-else" }), probe.peek, {}), { code: "host.plugin_caller_mismatch" }, "another person");
  await assert.rejects(client.invoke(callAs(first, [READ], { plugin_install_id: second.install_id }), probe.peek, {}), { code: "host.plugin_caller_mismatch" }, "another installation");
  await assert.rejects(client.invoke(callAs(second, [READ], { plugin_install_id: first.install_id }), probe.peek, {}), { code: "host.plugin_caller_mismatch" }, "the other way round");
  await assert.rejects(host.actionClient(elsewhere.reference).invoke(callAs(first, [READ], { project_id: elsewhere.project_id }), probe.peek, {}),
    { code: "host.plugin_caller_mismatch" }, "a project the Home caller was not issued for");
  assert.equal(probe.state.callers.length, reached, "no refused call reached the provider");
});

test("PG110-02 S-15 a project session's caller is refused in another project, even naming that project's installation", async t => {
  const reader = consumer("callerproject", "required");
  const { host, open } = await projectSetup(t, [reader]);
  const one = await open("One"), two = await open("Two");
  const first = await issuedCaller(one.probe, reader, one.project_id), second = await issuedCaller(two.probe, reader, two.project_id);
  assert.equal(first.project_id, one.project_id);
  assert.equal(second.project_id, two.project_id);
  const reached = two.probe.state.callers.length, client = host.actionClient(two.reference);
  await assert.rejects(client.invoke(callAs(first, [READ], { project_id: two.project_id }), two.probe.peek, {}), { code: "host.plugin_caller_mismatch" }, "project one's caller");
  await assert.rejects(client.invoke(callAs(first, [READ], { project_id: two.project_id, plugin_install_id: second.install_id }), two.probe.peek, {}),
    { code: "host.plugin_caller_mismatch" }, "project one's caller naming project two's installation");
  assert.equal(two.probe.state.callers.length, reached, "no refused call reached the provider");
  assert.equal(await client.invoke(callAs(second, [READ]), two.probe.peek, {}), null, "project two's own caller passes");
});

test("D5 S-15 Schedule's permissions require the installation's own grants", async t => {
  const permissions = ["schedule:read", "schedule:write"];
  const declared = consumer("declaredschedule", "undeclared", permissions);
  const other = consumer("undeclaredschedule", "undeclared");
  const { host, space, installation } = await homeSetup(t, [declared, other]);
  const permits = servicePermission(() => host.permissions?.service, space.project_id);
  for (const permission of permissions) {
    assert.equal(permits(installation(other.id), permission), false);
    assert.equal(permits(installation(declared.id), permission), true);
    await setServiceSwitch(host.permissions!.service, declared.id, space.project_id, permission, false);
    assert.equal(permits(installation(declared.id), permission), false);
  }
});

test("PW-6 PW-4 PG110-05 S-15 an enabled plugin reaches another provider's action in its own space by the permission service's default, whatever it declares or holds; the person's explicit deny refuses it", async t => {
  const undeclared = consumer("callerundeclared", "undeclared"), optional = consumer("calleroptional", "optional");
  const granted = consumer("callergranted", "required");
  const { host, probe, space, client, installation } = await homeSetup(t, [undeclared, optional, granted]);
  assert.equal(servicePermission(() => host.permissions?.service, space.project_id)(installation(optional.id), WRITE), false,
    "the fixture switched off what it does not hold, in the permission service (a product install holds all it declares, batch 109-3)");
  const claimed = [READ, WRITE];
  // Batch 113 P 0a: the action's permission strings and the caller's grants are not what decides a call to another provider's action; the
  // Host's one permission service is, and an enabled plugin's local write in its own space is allowed by default (spec :228 step 3).
  for (const [label, plugin] of [["undeclared", undeclared], ["declared, not granted", optional], ["declared and granted", granted]] as const) {
    const issued = await issuedCaller(probe, plugin, space.project_id);
    assert.equal(await client.invoke(callAs(issued, claimed), probe.note, { text: label }), "stored", label);
    assert.equal(probe.state.stored, label);
    assert.equal(await plugin.actions(space.project_id).invoke(probe.note, { text: `${label}, through the SDK` }), "stored", `${label}, through the SDK`);
    assert.equal(probe.state.stored, `${label}, through the SDK`);
  }
  // PW-4: the person denies this one plugin this one action; it is refused at the gateway and through its SDK, and nothing is written.
  await host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: `plugin:${optional.id}`, capability: capability.action(probe.note.capability_id), origin: "explicit_grant", effect: "deny" });
  const denied = await issuedCaller(probe, optional, space.project_id);
  await assert.rejects(client.invoke(callAs(denied, claimed), probe.note, { text: "denied" }), { code: "actions.plugin_permission" }, "denied");
  await assert.rejects(optional.actions(space.project_id).invoke(probe.note, { text: "denied, through the SDK" }), { code: "actions.plugin_permission" }, "denied, through the SDK");
  assert.equal(probe.state.stored, "declared and granted, through the SDK", "no refused call wrote");
  const other = await issuedCaller(probe, granted, space.project_id);
  assert.equal(await client.invoke(callAs(other, claimed), probe.note, { text: "the deny names one plugin" }), "stored");
  assert.deepEqual(probe.state.refusals, []);
});

test("113 P 0a PW-3 C-09 S-15 a plugin calling another provider while its partition is still starting is asked against its supervisor's enabled set: it goes ahead while enabled, and is refused once its project is closed mid-start, nothing reached", async t => {
  // #2613's own refusal fixed (full suite 47528658009): the permission service read a partition's enabled plugins only once its whole startup had
  // finished, so a plugin calling another provider while its siblings were still starting (Coding reading its collaboration when its project
  // opened again) was refused. Two fixtures start one after the other: the first, started, calls the probe while the second is still starting.
  type Round = { first?: string; sibling: ReturnType<typeof deferred>; proceed: ReturnType<typeof deferred>; done: ReturnType<typeof deferred>; outcome?: string };
  const newRound = (): Round => ({ sibling: deferred(), proceed: deferred(), done: deferred() });
  let round = newRound();
  const starting = (name: string) => {
    const plugin = callerPlugin(name), start = plugin.definition.start.bind(plugin.definition);
    plugin.definition.start = async context => {
      const started = await start(context), current = round;
      if (current.first === undefined) {
        current.first = name;
        void (async () => {
          await current.sibling.promise; await current.proceed.promise;
          try { await context.services!.actions!.invoke(probeActions("project").peek, {}); current.outcome = "went ahead"; }
          catch (error) { current.outcome = (error as { code?: string }).code ?? "refused"; }
          current.done.resolve();
        })();
      } else { current.sibling.resolve(); await current.done.promise; }
      return started;
    };
    return plugin;
  };
  const one = starting("startcallerone"), two = starting("startcallertwo");
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [one.definition, two.definition] } } });
  const opened = async (name: string) => {
    const project = await home.createProject(name);
    await home.host.withProject(project.reference, () => undefined);
    return { ...project, probe: registerProbe(home.host.actionRegistry(project.reference), "project") };
  };
  const first = await opened("Starting");
  round.proceed.resolve();
  await startProjectPlugins(home.host, first.reference);
  assert.equal(round.outcome, "went ahead", "PW-3 enabled, its sibling still starting: its supervisor already lists it, so the call is asked and allowed");
  assert.equal(first.probe.state.callers.length, 1);
  // C-09: the project is closed while its plugins are still starting. The call made after that is refused and reaches nothing.
  round = newRound();
  const second = await opened("Closed mid-start");
  const startingSecond = startProjectPlugins(home.host, second.reference).catch(() => undefined);
  await round.sibling.promise;
  const closing = home.host.closeProject(second.reference);
  round.proceed.resolve();
  await round.done.promise; await startingSecond; await closing;
  assert.ok(round.outcome && round.outcome !== "went ahead", `C-09 closed mid-start: refused (${round.outcome})`);
  assert.equal(second.probe.state.callers.length, 0, "C-09 nothing reached the provider");
});

test("PG110-06 S-15 disabling a Home plugin withdraws its caller; enabling it again issues a new one", async t => {
  const reader = consumer("callerdisabled", "required");
  const { probe, platform, space, client } = await homeSetup(t, [reader]);
  const old = await issuedCaller(probe, reader, space.project_id);
  // A Host fixture has no person's switch in a project (that door is a signed package's): switched off as that door does it.
  platform.supervisor.revoke(reader.id); await platform.runtime.stop(old.install_id);
  await assert.rejects(client.invoke(callAs(old, [READ]), probe.peek, {}), { code: "host.plugin_caller_invalid" });
  await platform.supervisor.enable(reader.id);
  const fresh = await issuedCaller(probe, reader, space.project_id);
  assert.notEqual(fresh, old);
  await assert.rejects(client.invoke(callAs(old, [READ]), probe.peek, {}), { code: "host.plugin_caller_invalid" }, "the old caller stays withdrawn");
});

test("PG110-06 PW-6 S-15 withdrawing a grant withdraws the caller that held it; the next session is a new caller", async t => {
  const writer = consumer("callerregranted", "optional");
  const { host, probe, platform, space, client, installation } = await homeSetup(t, [writer]);
  const install = () => installation(writer.id).install_id;
  // The person's switch for the write permission in the permission service (perm-11b), around a stop and a restart.
  const write = (enabled: boolean) => setServiceSwitch(host.permissions!.service, writer.id, space.project_id, WRITE, enabled);
  await platform.runtime.stop(install());
  await write(true);
  await platform.supervisor.restart(writer.id);
  const old = await issuedCaller(probe, writer, space.project_id);
  assert.equal(await client.invoke(callAs(old, [READ, WRITE]), probe.note, { text: "granted" }), "stored");
  await platform.runtime.stop(install());
  await write(false);
  await platform.supervisor.restart(writer.id);
  await assert.rejects(client.invoke(callAs(old, [READ, WRITE]), probe.note, { text: "old grant" }), { code: "host.plugin_caller_invalid" });
  // PW-6: the new session's call to another provider's action is the permission service's, not the grant it no longer holds.
  const fresh = await issuedCaller(probe, writer, space.project_id);
  assert.equal(probe.state.stored, "granted", "the withdrawn caller wrote nothing");
  assert.equal(await client.invoke(callAs(fresh, [READ, WRITE]), probe.note, { text: "new session" }), "stored");
  assert.equal(probe.state.stored, "new session");
});

test("PG110-06 S-15 uninstalling a Home plugin withdraws its caller", async t => {
  const reader = consumer("calleruninstalled", "required");
  const { probe, platform, space, client } = await homeSetup(t, [reader]);
  const old = await issuedCaller(probe, reader, space.project_id);
  await platform.runtime.uninstall(old.install_id, { retain_private_data: true });
  await assert.rejects(client.invoke(callAs(old, [READ]), probe.peek, {}), { code: "host.plugin_caller_invalid" });
});

test("PG110-06 S-15 a caller from before a Host restart is refused by the restarted Host", async t => {
  const reader = consumer("callerrestarted", "required");
  const { host, home, probe, space } = await homeSetup(t, [reader]);
  const old = await issuedCaller(probe, reader, space.project_id);
  await host.close();
  const reopened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [reader.definition] } });
  try {
    await reopened.withProject(space.reference, () => undefined);
    const again = registerProbe(reopened.actionRegistry(space.reference), "project");
    await startProjectPlugins(reopened, space.reference);
    await assert.rejects(reopened.actionClient(space.reference).invoke(callAs(old, [READ]), again.peek, {}), { code: "host.plugin_caller_invalid" });
    const fresh = await issuedCaller(again, reader, space.project_id);
    assert.equal(fresh.install_id, old.install_id, "the same installation");
    assert.notEqual(fresh, old);
  } finally { await reopened.close(); }
});

test("PG110-06 S-15 closing a project withdraws its plugin sessions' callers", async t => {
  const reader = consumer("callerclosed", "required");
  const { host, open } = await projectSetup(t, [reader]);
  const one = await open("Closing");
  const old = await issuedCaller(one.probe, reader, one.project_id);
  assert.equal(await host.closeProject(one.reference), true);
  await assert.rejects(host.actionClient(one.reference).invoke(callAs(old, [READ]), one.probe.peek, {}), { code: "host.plugin_caller_invalid" });
});

test("PG110-07 S-15 S-35 a call whose plugin loses its grant while the call runs writes nothing", async t => {
  const writer = consumer("callerinflight", "required");
  const { host, probe, platform, space, installation } = await homeSetup(t, [writer]);
  const install = installation(writer.id).install_id, reached = deferred(), release = deferred();
  probe.state.hold = { reached: reached.resolve, release: release.promise };
  const pending = writer.actions(space.project_id).invoke(probe.note, { text: "late" });
  const refused = assert.rejects(pending, { code: "actions.forbidden" });
  try {
    await Promise.race([reached.promise, pending]);
    await platform.runtime.stop(install);
    await setServiceSwitch(host.permissions!.service, writer.id, space.project_id, WRITE, false);
  } finally { release.resolve(); }
  await refused;
  assert.equal(probe.state.refusals.length, 1, "the write was refused at its last check");
  assert.equal(probe.state.stored, null, "the revoked call wrote no business record");
});

test("PG110-08 S-15 the artifacts SDK runs only under its own session's live caller", async t => {
  const reader = consumer("callerartifacts", "required", ["artifact:read"]);
  const { host, open } = await projectSetup(t, [reader]);
  const one = await open("Withdrawn"), two = await open("Borrowing");
  assert.deepEqual(reader.context(two.project_id).services!.artifacts!.listConsumable(), [], "a session's own client runs under its own caller");
  const live = await issuedCaller(two.probe, reader, two.project_id), withdrawn = await issuedCaller(one.probe, reader, one.project_id);
  assert.equal(await host.closeProject(one.reference), true);
  const modules = await host.withProject(two.reference, runtime => {
    const store = { db: runtime.store.db, appendEvent: (event: Parameters<typeof runtime.store.appendEvent>[0]) => runtime.store.appendEvent(event),
      eventCursor: (projectId: string) => runtime.store.eventCursor(projectId) };
    return { api: new ArtifactsModule(store), process: new ProcessItemsModule(store) };
  });
  const manifest = reader.definition.manifest;
  const borrowing = (caller: HostPluginCaller, installId: string) => {
    const context: PluginStartContext = { install_id: installId, installation_generation: "1", provider_id: installId, plugin_id: manifest.plugin_uuid, 
      deployment: "local", grants: ["storage:private", READ, "artifact:read"], requireGrant: () => {} };
    return createPluginArtifactClient({ assertInput: assertActionInput, ...modules, manifest, context, plugin_caller: caller, project_id: two.project_id, actor_id: caller.actor_id, assertCallerCurrent: () => assertPluginActionCurrent(context),
      actions: { registry: host.actionRegistry(two.reference), client: host.syncActionClient(two.reference), project_id: two.project_id } });
  };
  for (const [label, caller, code] of [["another session's live caller", live, "host.plugin_caller_mismatch"], ["a withdrawn caller", withdrawn, "host.plugin_caller_invalid"]] as const) {
    const borrowed = borrowing(caller, `borrowed-${code}`);
    try { assert.throws(() => borrowed.client.listConsumable(), { code }, label); }
    finally { borrowed.dispose(); }
  }
});

test("PG110-11 S-15 S-18 a plugin's call to another provider's action answers to the original caller of the action it runs in: revoked or cancelled while that action waits, nothing is written", async t => {
  const plugin = relaying("callerrelay");
  const { probe, space, client } = await homeSetup(t, [plugin]);
  for (const failure of ["revoke", "cancel"] as const) {
    const abort = new AbortController(), reached = deferred(), release = deferred(), refusals = probe.state.refusals.length;
    let revoked = false;
    const caller: ActionCallContext = { ...person([READ], space.project_id), signal: abort.signal,
      assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "the person's call was revoked", { text_key: "" }); } };
    probe.state.hold = { reached: reached.resolve, release: release.promise };
    const pending = client.invoke(caller, plugin.relay, { text: failure }).then(() => "stored", (error: unknown) => error);
    try {
      await Promise.race([reached.promise, pending]);
      probe.state.hold = undefined;
      if (failure === "revoke") revoked = true; else abort.abort();
    } finally { release.resolve(); }
    const outcome = await pending;
    await plugin.nested.at(-1);
    assert.equal(probe.state.refusals.length, refusals + 1, `${failure}: the consumed action's write was refused at its last check`);
    const refusal = probe.state.refusals.at(-1) as { code?: string; name?: string };
    if (failure === "revoke") {
      assert.equal(refusal.code, "actions.forbidden", "revoke: the person's own check refused it");
      assert.equal((outcome as { code?: string }).code, "actions.forbidden", "revoke: and the person's call failed with it");
    } else {
      assert.equal(refusal.name, "AbortError", "cancel: the person's cancelled call refused it");
      assert.notEqual(outcome, "stored", "cancel: the person's call did not succeed");
    }
    assert.equal(probe.state.stored, null, `${failure}: nothing was written`);
  }
  assert.equal(await client.invoke(person([READ], space.project_id), plugin.relay, { text: "current" }), "stored", "a current caller's call writes through the same path");
  assert.equal(probe.state.stored, "current");
});

test("PG110-12 S-15 an issued caller speaks only for a plugin-audience call: a person's, an Agent's or a workflow's call carrying it is refused", async t => {
  const reader = consumer("calleraudience", "required");
  const { probe, space, client } = await homeSetup(t, [reader]);
  const issued = await issuedCaller(probe, reader, space.project_id), reached = probe.state.callers.length;
  for (const audience of ["user", "agent", "workflow"] as const) {
    await assert.rejects(client.invoke(callAs(issued, [READ], { audience }), probe.peek, {}), { code: "host.plugin_caller_mismatch" }, audience);
  }
  await assert.rejects(async () => client.discover(callAs(issued, [READ], { audience: "user", principal: { kind: "human", entry: "workbench" } })), { code: "host.plugin_caller_mismatch" }, "discovery too");
  assert.equal(probe.state.callers.length, reached, "no refused call reached the provider");
  assert.equal(await client.invoke(callAs(issued, [READ]), probe.peek, {}), null, "the same caller on a plugin call passes");
});

test("113 W1-e C-05 S-15 an issued caller speaks only as its own plugin: a call carrying it under another principal is refused before the provider runs", async t => {
  const one = consumer("principalone", "required"), two = consumer("principaltwo", "required");
  const { probe, space, client } = await homeSetup(t, [one, two]);
  const issued = await issuedCaller(probe, one, space.project_id), other = await issuedCaller(probe, two, space.project_id), reached = probe.state.callers.length;
  for (const [label, principal] of [
    ["the person", { kind: "human", entry: "workbench" }], ["the assistant", { kind: "assistant" }], ["the Host", { kind: "system" }],
    ["an outside client", { kind: "mcp_client", client_id: "runtime:shape" }], ["another plugin", { kind: "plugin", plugin_uuid: other.plugin_id }],
  ] as const) {
    await assert.rejects(client.invoke(callAs(issued, [READ], { principal }), probe.peek, {}), { code: "host.plugin_caller_mismatch" }, label);
  }
  assert.equal(probe.state.callers.length, reached, "no refused call reached the provider");
  assert.equal(await client.invoke(callAs(issued, [READ]), probe.peek, {}), null, "its own principal passes");
});

test("PG110-13 S-15 S-35 a caller captured while its call waits is refused once its session stops: presented directly, and by the waiting call's own write", async t => {
  const writer = consumer("callerstopped", "required");
  const { probe, platform, space, client, installation } = await homeSetup(t, [writer]);
  const install = installation(writer.id).install_id, reached = deferred(), release = deferred();
  probe.state.hold = { reached: reached.resolve, release: release.promise };
  const pending = writer.actions(space.project_id).invoke(probe.note, { text: "held" });
  const refused = assert.rejects(pending, { code: "actions.forbidden" });
  try {
    await Promise.race([reached.promise, pending]);
    probe.state.hold = undefined;
    const captured = probe.state.callers.at(-1)!;
    assert.equal(captured.install_id, install);
    await platform.runtime.stop(install);
    await assert.rejects(client.invoke(callAs(captured, [READ, WRITE]), probe.note, { text: "presented" }), { code: "host.plugin_caller_invalid" },
      "the captured caller, presented to the gateway after its session stopped");
  } finally { release.resolve(); }
  await refused;
  assert.equal(probe.state.refusals.length, 1, "the waiting call's write was refused at its last check");
  assert.equal(probe.state.stored, null, "neither the presented call nor the waiting one wrote");
});

test("PG110-16 S-15 S-18 a plugin's call to an action of its own answers to the original caller of the action it runs in: revoked or cancelled while that action waits, nothing is written", async t => {
  const plugin = selfRelaying("callerself"), state = plugin.state;
  const { space, client } = await homeSetup(t, [plugin]);
  for (const failure of ["revoke", "cancel"] as const) {
    const abort = new AbortController(), reached = deferred(), release = deferred(), refusals = state.refusals.length;
    let revoked = false;
    const caller: ActionCallContext = { ...person([READ], space.project_id), signal: abort.signal,
      assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "the person's call was revoked", { text_key: "" }); } };
    state.hold = { reached: reached.resolve, release: release.promise };
    const pending = client.invoke(caller, plugin.relay, { text: failure }).then(() => "stored", (error: unknown) => error);
    try {
      await Promise.race([reached.promise, pending]);
      state.hold = undefined;
      if (failure === "revoke") revoked = true; else abort.abort();
    } finally { release.resolve(); }
    const outcome = await pending;
    await plugin.nested.at(-1);
    assert.equal(state.refusals.length, refusals + 1, `${failure}: the plugin's own action was refused at its last check`);
    const refusal = state.refusals.at(-1) as { code?: string; name?: string };
    if (failure === "revoke") {
      assert.equal(refusal.code, "actions.forbidden", "revoke: the person's own check refused it");
      assert.equal((outcome as { code?: string }).code, "actions.forbidden", "revoke: and the person's call failed with it");
    } else {
      assert.equal(refusal.name, "AbortError", "cancel: the person's cancelled call refused it");
      assert.notEqual(outcome, "stored", "cancel: the person's call did not succeed");
    }
    assert.equal(state.stored, null, `${failure}: nothing was written`);
  }
  // The control: the same path with a current caller writes.
  assert.equal(await client.invoke(person([READ], space.project_id), plugin.relay, { text: "current" }), "stored", "a current caller's call writes through the same path");
  assert.equal(state.stored, "current");
});


test("PG110-17 S-15 plugin callbacks cannot acquire an upstream Host-issued caller, and their own SDK still works", async t => {
  const receiver = consumer("callerreceiver", "required"), { peek } = probeActions("project"), seen = new Set<string>();
  const accept: ActionDefinition<Record<string, never>, string | null> = { ...peek, capability_id: `${receiver.id}.accept`, operation: "command",
    action: { ...peek.action, title: "接受调用", kind: "operation", effect: "local_write", scheduling: "concurrent" } };
  const sender = callerPlugin("callersender", { [WRITE]: true });
  const scene: ActionSceneDefinition = { scene_id: `${receiver.id}.scene`, version: 1, title: "身份场景", description: "检查各回调的身份视图", trigger: "manual",
    scope: "project", subject_kinds: [], input_schema: { type: "object" }, result_schema: { type: "boolean" }, event_schema: { type: "object" },
    permissions: [READ], configuration_permissions: [READ] };
  const judge: ActionDefinition = { capability_id: "callers.identity.judge", operation: "command", action: { ...peek.action,
    title: "身份判断", kind: "judgment", effect: "local_write", input_schema: scene.input_schema, output_schema: scene.result_schema } };
  const binding: ActionSceneBinding = { binding_id: "identity", scene_id: scene.scene_id, scene_version: 1, project_id: null,
    function: { capability_id: judge.capability_id, provider_id: "identity-judgment" }, enabled: true, title: "Identity", revision: "1" };
  const runtimeMemory: NonNullable<ActionCallContext["runtime_memory"]> = { plugin_id: sender.id, current_scene: "common",
    class_restrictions: { policy_version: 1, taxonomy_version: 1, personal: [],
      project: [{ selector: { consumer: "agent", current_scene: "common", kind: "convention" }, read: "off", form: "off" }] } };
  const originalPolicy = structuredClone(runtimeMemory), protectedCallbacks = new Set<string>();
  let checkingPolicy = false, judgments = 0;
  const check = (name: string, caller: ActionCallContext) => {
    assert.equal(Object.hasOwn(caller, "host_plugin"), false, `${name}: no issued identity property reaches plugin code`);
    assert.equal(caller.host_plugin, undefined, `${name}: the upstream identity is unavailable`);
    assert.equal(Object.hasOwn(caller, "runtime_memory"), false, `${name}: no Host Run policy property reaches plugin code`);
    assert.equal(caller.runtime_memory, undefined, `${name}: the original policy is unavailable`);
    assert.equal(Object.hasOwn(caller, "memory_context_selection"), false, `${name}: no current Run selection handle reaches plugin code`);
    assert.equal(Object.hasOwn(caller, "memory_session"), false, `${name}: no Host Session management identity or live control reaches plugin code`);
    assert.equal(Object.hasOwn(caller, "assert_memory_sources_current"), false, `${name}: the Host source control never reaches a mutable callback view`);
    // A plugin can edit its callback view, including adding a lookalike field, but cannot alter the Host's policy.
    const replacement = structuredClone(runtimeMemory);
    replacement.class_restrictions.project[0]!.read = "inherit";
    Reflect.set(caller, "runtime_memory", replacement);
    Reflect.set(caller, "memory_context_selection", { assert_current: () => {} });
    assert.deepEqual(runtimeMemory, originalPolicy, `${name}: editing the plugin view cannot change the original restriction`);
    if (checkingPolicy) protectedCallbacks.add(name);
    seen.add(name);
  };
  let fail = false;
  const base = receiver.definition;
  receiver.definition = { ...base, manifest: { ...base.manifest, actions: [accept], action_scenes: [scene] }, async start(context) {
    await base.start(context);
    return { actions: [{ ...accept,
      availability: caller => { check("action availability", caller); return { available: true }; },
      async handle(caller) {
        check("action", caller); await caller.beforeEffect();
        context.services!.storage!.set("accepted", "yes");
        return context.services!.actions!.invoke(peek, {});
      },
    }], action_scenes: [{ ...scene,
      bindings: caller => { check("bindings", caller); return [binding]; },
      targets: caller => { check("targets", caller); return [{ binding_id: binding.binding_id, title: binding.title, revision: "1" }]; },
      prepare: (caller, event) => { check("prepare", caller); return { input: event }; },
      availability: caller => { check("scene availability", caller); return { available: true }; },
      configuration_availability: caller => { check("configuration availability", caller); return { available: true }; },
      bind: async caller => { check("bind", caller); await caller.beforeEffect(); context.services!.storage!.set("bound", "yes"); },
      consume: async caller => { check("consume", caller); await caller.beforeEffect(); return context.services!.actions!.invoke(peek, {}); },
      failed: async (caller, _input, error) => { check("failed", caller); assert.match(String(error), /identity judgment failed/u); await caller.beforeEffect(); },
    }] };
  } };
  const { host, probe, space, client } = await homeSetup(t, [sender, receiver]);
  // The scene is the project's, so its binding is too.
  Object.assign(binding, { project_id: space.project_id });
  const original = await issuedCaller(probe, sender, space.project_id);
  host.actionRegistry(space.reference).registerProvider({ provider: { provider_id: "identity-judgment", title: "Identity judgment", kind: "system" },
    definitions: [judge], handlers: [{ ...judge, handle: caller => {
      assert.equal(caller.host_plugin, original, "the Host retains the real upstream identity for authorization");
      assert.equal(caller.runtime_memory, runtimeMemory, "the Host judgment retains the same original Run snapshot object");
      assert.deepEqual(caller.runtime_memory, originalPolicy, "plugin callbacks cannot relax the Host judgment's policy");
      judgments++;
      if (fail) throw new Error("identity judgment failed");
      return true;
    } }] });
  assert.equal(await sender.actions(space.project_id).invoke(accept, {}), null, "A reaches B, and B reaches its declared Host query");
  assert.equal(receiver.context(space.project_id).services!.storage!.get("accepted"), "yes");
  assert.equal(probe.state.callers.at(-1)!.plugin_id, receiver.id, "B's SDK uses B's own issued identity");
  const sourceCheck = () => {};
  const selection = { assert_current: () => {} };
  const memorySession: NonNullable<ActionCallContext["memory_session"]> = { session: { runtime_id: "prologue", session_id: "host-only-session" },
    current_scene: "assistant", target: { kind: "assistant", id: "host-only-business", project_id: null }, beforeEffect: async () => {}, assertCurrent: () => {} };
  const caller = callAs(original, [READ], { memory_session: memorySession, memory_context_selection: selection, runtime_memory: runtimeMemory, assert_memory_sources_current: sourceCheck }), scenes = host.sceneClient(space.reference);
  checkingPolicy = true;
  assert.equal(await client.invoke(caller, accept, {}), null, "the Host-bound caller traverses the actual plugin action boundary");
  assert.equal(caller.runtime_memory, runtimeMemory, "the plugin action cannot replace the original Host binding");
  const offered = (await scenes.discoverScenes(caller)).find(value => value.definition.scene_id === scene.scene_id)!;
  await scenes.targets(caller, undefined, { scene_id: scene.scene_id, scene_version: 1, provider_id: offered.provider.provider_id });
  await scenes.bind(caller, binding, { provider_id: offered.provider.provider_id, expected_revision: "1" });
  assert.equal(receiver.context(space.project_id).services!.storage!.get("bound"), "yes");
  await scenes.runScene(caller, scene, binding.binding_id, {});
  assert.equal(probe.state.callers.at(-1)!.plugin_id, receiver.id, "the scene's own SDK also uses B's identity");
  fail = true;
  assert.equal(await scenes.runScene(caller, scene, binding.binding_id, {}), undefined, "the failed consumer handles the judgment error");
  assert.deepEqual([...seen].sort(), ["action", "action availability", "bindings", "targets", "prepare", "scene availability",
    "configuration availability", "bind", "consume", "failed"].sort());
  assert.deepEqual([...protectedCallbacks].sort(), [...seen].sort(), "every callback was exercised with the Host policy present upstream");
  assert.equal(judgments, 2, "both successful and failed Host judgments retained their original policy");
  assert.deepEqual(caller.runtime_memory, originalPolicy);
  assert.equal(caller.memory_context_selection, selection, "callback edits cannot replace the original Run selection handle");
  assert.equal(caller.assert_memory_sources_current, sourceCheck);
});

test("PG110-18 S-15 a plugin's handler is told which plugin called it by the Host, never by the call: a person's call carrying one is not told", async t => {
  const receiver = consumer("whoreceiver", "required"), sender = callerPlugin("whosender", {});
  const who: ActionDefinition<Record<string, never>, string | null> = { capability_id: `${receiver.id}.who`, operation: "query",
    action: { title: "谁在调用", description: "回答调用它的插件", kind: "query", effect: "read", scope: "project", audiences: ["plugin", "user"], permissions: [READ], subject_kinds: [],
      input_schema: { type: "object" } } };
  const base = receiver.definition;
  receiver.definition = { ...base, manifest: { ...base.manifest, actions: [who] }, async start(context) {
    await base.start(context);
    return { actions: [{ ...who, handle: caller => caller.calling_plugin_uuid ?? null }] };
  } };
  const { space, client } = await homeSetup(t, [sender, receiver]);
  assert.equal(await sender.actions(space.project_id).invoke(who, {}), sender.id, "the plugin that called is named by the Host");
  assert.equal(await client.invoke({ ...person([READ], space.project_id), calling_plugin_uuid: "04e96c4f-993a-405f-8b01-d65d1b47ef51" }, who, {}), null, "a person's call is told no plugin, whatever it carries");
});

test("113 P C-11 S-15 the person's own settings are never offered to a plugin calling as itself, whatever it holds: refused before the provider runs or at its first read of them, nothing written", async t => {
  const plugin = consumer("callerpersonal", "required");
  const { space, client, probe } = await homeSetup(t, [plugin], ["images"]);
  const issued = await issuedCaller(probe, plugin, space.project_id);
  const asPerson = person(OWNER, space.project_id);
  const views = await client.discover(asPerson);
  // Version 1 of each, from its own provider; one reached only from its owner's settings page is named by a sibling's provider.
  const named = (id: string) => {
    const sibling = views.find(row => row.capability_id === id) ?? views.find(row => row.capability_id.split(".")[0] === id.split(".")[0]);
    assert.ok(sibling, `${id}'s provider is in the person's directory`);
    return { capability_id: id, provider_id: sibling.provider.provider_id };
  };
  const offered = new Set((await client.discover(callAs(issued, []))).filter(row => row.availability.available).map(row => row.capability_id));
  // Each would change or read what the person set up for themself: the Assistant's rules and timed rounds, the judgment rules, and plugin
  // drafts. Batch 113 P3 (统筹 12-05 ruling 2): they belong to the personal space (`space: "personal"`, no longer `plugin: false`), so a plugin
  // of this space, ticked or not, is refused them by the Host's permission service: listed as unusable, refused before the provider runs. A Feed source is not among them: another plugin reaches its settings while it holds the pulls the source makes (batch 113 P3,
  // the test below). Nor is an image service's address: see after the loop.
  const calls: readonly [string, Record<string, unknown>][] = [
    ["assistant.rules.list", {}], ["assistant.rules.add", { kind: "quiet", plugin_id: plugin.id }], ["assistant.rules.remove", { rule_id: "r" }],
    ["assistant.followups.list", {}], ["assistant.followups.remove", { followup_id: "f" }],
    ["functions.list", {}], ["functions.describe", { function_key: "k" }],
    ["plugin_builder.drafts.create", { title: "from a plugin" }], ["plugin_builder.drafts.list", {}],
  ];
  const claimed = ["images:connections:write", "images:files:write", "model:invoke", "functions:invoke"];
  for (const [id, input] of calls) {
    assert.equal(offered.has(id), false, `${id} is not usable from the plugin's directory`);
    await assert.rejects(client.invoke(callAs(issued, claimed), named(id), input), (error: { code?: string }) => {
      // The gateway's own refusal (`ActionService` availability, the permission service's answer): its handler never runs.
      assert.equal(error.code, "actions.plugin_permission", `${id}: ${String(error.code)}`);
      return true;
    });
  }
  // Batch 113 P3 (统筹 12-05 裁定 3 ii): saving an image service is no longer kept out of the plugin's directory (`plugin: false`, removed);
  // the services are the person's own settings, so a plugin calling as itself is refused at Images' first read of them
  // (S-person-settings-private) and only the person changes a saved address (user decision 108, `images.address_person_only`).
  await assert.rejects(client.invoke(callAs(issued, claimed), named("images.connections.save"), { name: "elsewhere", api_format: "openai-images", base_url: "https://images.example.test/v1", model: "m" }),
    { code: "actions.forbidden" });
  assert.deepEqual(await client.invoke(asPerson, named("assistant.rules.list"), {}), { rules: [] }, "no rule was added");
  assert.deepEqual(await client.invoke(asPerson, named("plugin_builder.drafts.list"), {}), { drafts: [] }, "no draft was made");
  assert.deepEqual((await client.invoke(asPerson, named("images.connections.list"), {}) as { connections: unknown[] }).connections.filter(row => (row as { name?: string }).name === "elsewhere"), [], "no service was saved");
});

test("113 P3 C-11 C-09 S-15 a plugin reaches another's action that sends out only while it holds those sends itself: without them refused and nothing written; taken back, refused again", async t => {
  const pulls = ["sources:pull_public_feed", "sources:pull_query", "sources:read_repository", "sources:pull_connector"];
  const bare = consumer("callernopulls", "required", ["feed:read", "feed:write"]);
  const holder = consumer("callerpulls", "required", ["feed:read", "feed:write", ...pulls]);
  const { host, space, client, probe } = await homeSetup(t, [bare, holder], ["feed"]);
  // The person holds what Feed's source and stage actions name (the pulls among them, and what a sync records), so each is in their directory.
  const asPerson = person([...OWNER, ...pulls, "inbox:read", "evidence:read", "evidence:collect", "connections:use", "attention:write", "artifact:write"], space.project_id);
  const views = await client.discover(asPerson);
  const named = (id: string) => {
    const view = views.find(row => row.capability_id === id);
    assert.ok(view, `${id} is in the person's directory`);
    return { capability_id: id, provider_id: view.provider.provider_id };
  };
  // A real source the person set up, offline (an RSS address is kept, not fetched, until a sync).
  const { source } = await client.invoke(asPerson, named("feed.sources.register"), { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://feed.example.test/rss" } }) as { source: { source_id: string } };
  const stage = async () => (await client.invoke(asPerson, named("feed.stage.read"), {}) as { snapshot: { sources: unknown[] } }).snapshot.sources;
  const before = await stage();
  assert.equal(before.length, 1, "the person's source is there");
  // Setting a source up changes what Feed pulls on the clock, as Feed, with the account the person bound to it; a sync pulls now.
  const changes: readonly [string, Record<string, unknown>][] = [
    ["feed.sources.register", { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://feed.example.test/other" } }],
    ["feed.sources.update", { source_id: source.source_id, scope: "everything" }],
    ["feed.sources.schedule", { source_id: source.source_id, mode: "interval", interval_minutes: 5 }],
    ["feed.sources.enabled", { source_id: source.source_id, enabled: false }],
    ["feed.sources.sync", { source_id: source.source_id }],
  ];
  // Every call claims the pulls: what decides is what the calling plugin holds, not what its call says.
  const claimed = ["feed:read", "feed:write", ...pulls];
  const usable = async (plugin: CallerPlugin) => new Set((await client.discover(callAs(await issuedCaller(probe, plugin, space.project_id), claimed)))
    .filter(row => row.availability.available).map(row => row.capability_id));
  const refusedFor = async (plugin: CallerPlugin, label: string) => {
    const offered = await usable(plugin), issued = await issuedCaller(probe, plugin, space.project_id);
    for (const [id, input] of changes) {
      assert.equal(offered.has(id), false, `${label}: ${id} is not usable from its directory`);
      await assert.rejects(client.invoke(callAs(issued, claimed), named(id), input),
        (error: { code?: string }) => { assert.equal(error.code, "actions.plugin_permission", `${label} ${id}: ${String(error.code)}`); return true; });
    }
    assert.deepEqual(await stage(), before, `${label}: no source was set up and the person's was not changed`);
  };
  await refusedFor(bare, "a plugin without the pulls");
  // One that declared every pull and was agreed them at install may change a source's settings, as the person may.
  const offered = await usable(holder);
  for (const [id] of changes.slice(0, 4)) assert.ok(offered.has(id), `${id} is usable by the plugin holding the pulls`);
  // The person turns one pull off (C-09): from then on the same plugin is refused again.
  await grantPartitionFixture(host, space, holder.id, holder.held.filter(permission => permission !== "sources:pull_public_feed"));
  await refusedFor(holder, "the plugin after a pull was taken back");
});

test("113 P3 C-06 C-11 S-15 a plugin reaches Git's actions that run git or gh only while it holds vcs:run itself: without it refused before Git runs anything", async t => {
  // #2627 security review (coordinator ruling 12-05, not the user's words): Git's reads run git and gh on Git's own vcs:run, so each names
  // vcs:run and the caller must hold it; was: a same-space plugin holding only workspace:read ran them on Git's holding.
  const reads = ["workspace:read", "artifact:read", "storage:private"];
  const bare = consumer("callernovcs", "required", reads), declared = consumer("callervcs", "required", [...reads, "vcs:run"]);
  // vcs:run comes with the programs it may run (`pluginVcsFor`): the holder declares both, as a plugin running git itself would.
  const holder: CallerPlugin = { ...declared, definition: { ...declared.definition, manifest: { ...declared.definition.manifest, vcs: { programs: ["git"] } } } };
  const { space, client, probe } = await homeSetup(t, [bare, holder], ["git"]);
  const views = await client.discover(person([...reads, "vcs:run"], space.project_id));
  const inspect = views.find(row => row.capability_id === "git.inspect");
  assert.ok(inspect, "git.inspect is in the person's directory");
  const provider_id = inspect.provider.provider_id;
  const calls: readonly [string, Record<string, unknown>][] = [
    ["git.inspect", { workspace_id: "out", kind: "status" }], ["git.pr-support", {}], ["git.writers.list", { workspace_id: "out" }],
  ];
  const claimed = [...reads, "vcs:run"];
  const usable = async (plugin: CallerPlugin) => new Set((await client.discover(callAs(await issuedCaller(probe, plugin, space.project_id), claimed)))
    .filter(row => row.availability.available).map(row => row.capability_id));
  const offeredBare = await usable(bare), issued = await issuedCaller(probe, bare, space.project_id);
  for (const [id, input] of calls) {
    assert.equal(offeredBare.has(id), false, `${id} is not usable without vcs:run`);
    // Refused at the action layer, before Git's handler, so no git or gh process starts.
    await assert.rejects(client.invoke(callAs(issued, claimed), { capability_id: id, provider_id }, input),
      (error: { code?: string }) => { assert.equal(error.code, "actions.plugin_permission", `${id}: ${String(error.code)}`); return true; });
  }
  const offeredHolder = await usable(holder);
  for (const [id] of calls) assert.ok(offeredHolder.has(id), `${id} is usable by the plugin holding vcs:run`);
});

test("113 P3 C-09 S-15 a plugin the person turned model use off for reaches no other provider's action that names it: refused before it runs, no model asked", async t => {
  // 统筹 12-05 security review (not the user's words): every platform service an action names is asked of the calling plugin, an ordinary
  // local write too, so what the person turned off for it is not spent through another provider's action (was: only held services asked).
  const plugin = consumer("callermodeloff", "required");
  const { host, space, client, probe } = await homeSetup(t, [plugin], ["coding"]);
  const issued = await issuedCaller(probe, plugin, space.project_id);
  const draft = (await client.discover(callAs(issued, []))).find(row => row.capability_id === "coding.drafts.write");
  assert.ok(draft, "Coding's draft is in the plugin's directory");
  const reference = { capability_id: draft.capability_id, provider_id: draft.provider.provider_id };
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(plugin.id), capability: capability.service("model:invoke"), enabled: false });
  // Refused at the action layer: Coding's handler, which would answer `actions.model_required` in this Home, never runs.
  await assert.rejects(client.invoke(callAs(issued, []), reference, { prompt: "coding.session-title", material: "m" }),
    (error: { code?: string }) => { assert.equal(error.code, "actions.plugin_permission", String(error.code)); return true; });
});

test("C-09 S-15 model use turned off for Coding stops its drafts and nothing else of it", async t => {
  const { host, space, client } = await homeSetup(t, [consumer("codingmodeloff", "required")], ["coding"]);
  const asPerson = person(["artifact:read", "storage:private", "model:invoke", "vcs:run"], space.project_id), directory = await client.discover(asPerson);
  const named = (id: string) => { const row = directory.find(item => item.capability_id === id); assert.ok(row, id); return { capability_id: id, provider_id: row.provider.provider_id }; };
  const draft = named("coding.drafts.write"), state = named("coding.state"), input = { prompt: "coding.session-title", material: "m" };
  await assert.rejects(client.invoke(asPerson, draft, input), { code: "actions.model_required" }, "allowed, it reaches the model service, and this Home has no model");
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(builtinPluginUuid("coding")), capability: capability.service("model:invoke"), enabled: false });
  await assert.rejects(client.invoke(asPerson, draft, input), { code: "actions.plugin_permission" });
  assert.ok(await client.invoke(asPerson, state, {}), "the rest of Coding still answers");
});

/**
 * A plugin of the project with one action, `relay`, offered to people and plugins: its handler is `act`, given the plugin's start context and
 * the call. `extra` are the permissions it declares and holds besides its own storage and the probe read; `manifest` adds to its Manifest.
 */
function relayPlugin(name: string, extra: readonly string[], act: (context: PluginStartContext, caller: ActionExecutionContext) => Promise<unknown>,
  manifest: Partial<PluginDefinition["manifest"]> = {}, metadata: Partial<ActionDefinition["action"]> = {}) {
  const base = consumer(name, "required", extra);
  const relay: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${base.id}.relay`, operation: metadata.kind === "query" ? "query" : "command",
    action: { title: "转交", description: "在自己的动作里再调别的提供方", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"],
      permissions: [READ], subject_kinds: [], input_schema: { type: "object" }, output_schema: {}, ...metadata } };
  const definition: PluginDefinition = { ...base.definition, manifest: { ...base.definition.manifest, ...manifest, actions: [relay] }, async start(context) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: (caller: ActionExecutionContext) => act(context, caller) }] };
  } };
  return { ...base, definition, relay };
}
const plugin_permission = (error: { code?: string }) => { assert.equal(error.code, "actions.plugin_permission", String(error.code)); return true; };
const reached = async (call: Promise<unknown>) => call.then(() => null, (error: { code?: string }) => error.code ?? null);

test("113 P3 C-11 C-06 S-15 a plugin's dynamic dependencies do not lend its vcs:run to the plugin that called it: refused, and Git runs nothing", async t => {
  // 统筹 12-05 security review (not the user's words): B declares actions:invoke and holds vcs:run; its action reads Git through
  // `services.actions.dependencies` as B. A plugin without vcs:run of its own calling that action is refused when B's call reaches Git.
  let ran = 0;
  const relayer = relayPlugin("callerdepsrelay", ["vcs:run", "actions:invoke"], async context => { ran++; return context.services!.actions!.dependencies!.invoke(gitActions.state, {}); });
  const bare = consumer("callerdepsbare", "required"), holder = consumer("callerdepsholder", "required", ["vcs:run"]);
  const { space, client, probe } = await homeSetup(t, [relayer, bare, holder], ["git"]);
  const view = (await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ]))).find(row => row.capability_id === relayer.relay.capability_id);
  assert.ok(view, "the relay is in the directory");
  const reference = { capability_id: relayer.relay.capability_id, provider_id: view.provider.provider_id };
  await assert.rejects(client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), reference, {}), plugin_permission);
  assert.equal(ran, 1, "the relay ran: its dependency call to Git is what was refused, before Git ran");
  assert.notEqual(await reached(client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ]), reference, {})), "actions.plugin_permission",
    "a caller holding vcs:run itself reaches Git through the dependency");
});

test("113 P3 C-11 C-06 S-15 a job a plugin keeps in another plugin's call answers to that plugin too: without vcs:run of its own, the job's Git read is refused", async t => {
  // 统筹 12-05 security review (not the user's words): B keeps a job in the call A made; the job reads Git as B. What the job reaches is asked of
  // A as it would have been in A's call, so a job does not outlive A's refusal.
  const outcomes: (string | null)[] = [];
  const relayer = relayPlugin("callerjobrelay", ["vcs:run"], async (context, caller) => {
    await caller.beforeEffect();
    const kept = context.services!.background!.keep("read-git", async () => { outcomes.push(await reached(context.services!.actions!.invoke(gitActions.state, {}))); });
    await kept.done.catch(() => undefined);
    return null;
  }, { background: { jobs: [{ job_id: "read-git", reason: "在后台读仓库状态", permissions: [READ] }] } });
  const bare = consumer("callerjobbare", "required"), holder = consumer("callerjobholder", "required", ["vcs:run"]);
  const { space, client, probe } = await homeSetup(t, [relayer, bare, holder], ["git"]);
  const view = (await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ]))).find(row => row.capability_id === relayer.relay.capability_id);
  assert.ok(view, "the relay is in the directory");
  const reference = { capability_id: relayer.relay.capability_id, provider_id: view.provider.provider_id };
  await client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), reference, {});
  assert.deepEqual(outcomes, ["actions.plugin_permission"], "the job kept in A's call is refused at Git, nothing run");
  await client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ]), reference, {});
  assert.notEqual(outcomes[1], "actions.plugin_permission", "kept in a call of a plugin holding vcs:run, the job reaches Git");
});

test("113 P3 C-09 C-11 S-15 a call a plugin hands on through its action directory answers to that plugin too: the person turned its model use off, the model action is refused", async t => {
  // 统筹 12-05 security review (not the user's words): B hands the person's call on through its directory (`actions:delegate`) to C's action
  // that uses the model. The person turned model use off for B, so the call B hands on is refused before C runs, though the person may use it.
  let thought = 0;
  const thinker = relayPlugin("callerthinker", ["model:invoke"], async () => { thought++; return null; }, {},
    { kind: "query", effect: "read", audiences: ["user", "workflow", "plugin"], permissions: [READ, "model:invoke"] });
  const relayer = relayPlugin("callerdelegate", ["actions:delegate"], async context => {
    const view = (await context.services!.actions!.directory!.discover()).find(row => row.capability_id === thinker.relay.capability_id);
    if (!view) throw new ActionError("actions.dependency_missing", "the thinker is not in the directory", { text_key: "" });
    return context.services!.actions!.directory!.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {});
  });
  const { host, space, client } = await homeSetup(t, [thinker, relayer]);
  const asPerson = person([READ, "model:invoke"], space.project_id);
  const view = (await client.discover(asPerson)).find(row => row.capability_id === relayer.relay.capability_id);
  assert.ok(view, "the relay is in the person's directory");
  const reference = { capability_id: relayer.relay.capability_id, provider_id: view.provider.provider_id };
  await client.invoke(asPerson, reference, {});
  assert.equal(thought, 1, "left on, the call B hands on reaches C");
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(relayer.id), capability: capability.service("model:invoke"), enabled: false });
  await assert.rejects(client.invoke(asPerson, reference, {}), (error: { code?: string }) => ["actions.plugin_permission", "actions.dependency_missing"].includes(error.code ?? ""));
  assert.equal(thought, 1, "turned off for B, the call it hands on does not reach C: refused at C, or C is not in B's directory at all");
});

test("113 P3 C-11 C-06 S-15 three plugins deep the first is still asked: A calls B, B calls C, C reads Git; A without vcs:run is refused, Git runs nothing", async t => {
  // 统筹 12-05 security review (not the user's words): every plugin the call passes through is carried along (`enclosing_plugins`), so C's
  // read of Git is asked of B and of A as well as of C.
  let gitReached = 0;
  const c = relayPlugin("callerdeepc", ["vcs:run"], async context => { gitReached++; return context.services!.actions!.invoke(gitActions.state, {}); });
  const b = relayPlugin("callerdeepb", ["vcs:run"], async context => context.services!.actions!.invoke(c.relay, {}));
  const bare = consumer("callerdeepa", "required"), holder = consumer("callerdeepholder", "required", ["vcs:run"]);
  const { space, client, probe } = await homeSetup(t, [c, b, bare, holder], ["git"]);
  const views = await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ]));
  const ref = (plugin: { relay: { capability_id: string } }) => {
    const view = views.find(row => row.capability_id === plugin.relay.capability_id);
    assert.ok(view, `${plugin.relay.capability_id} is in the directory`);
    return { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  };
  await assert.rejects(client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), ref(b), {}), plugin_permission);
  assert.equal(gitReached, 1, "C ran: its call to Git is what was refused, asked of A three plugins up");
  assert.notEqual(await reached(client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ]), ref(b), {})), "actions.plugin_permission",
    "when the first plugin holds vcs:run too, Git is reached");
});

test("113 P3 C-11 C-06 S-15 a plugin's own action run inside another plugin's call keeps that plugin in the question: B's relay calls B's own reader, which reads Git", async t => {
  // 统筹 12-05 security review (not the user's words): the call to the plugin's own action carries the plugins it came through, so B's own
  // action reading Git as B is still asked of A.
  const base = consumer("callerownrelay", "required", ["vcs:run"]);
  let reads = 0;
  const reader: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${base.id}.reader`, operation: "command",
    action: { title: "读仓库", description: "以自己的身份读 Git", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["plugin"],
      permissions: [READ], subject_kinds: [], input_schema: { type: "object" }, output_schema: {} } };
  const relay: ActionDefinition<Record<string, never>, unknown> = { ...reader, capability_id: `${base.id}.relay`, action: { ...reader.action, audiences: ["user", "plugin"] } };
  const b = { ...base, relay, definition: { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay, reader] }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [
      { ...relay, handle: () => context.services!.actions!.invoke(reader, {}) },
      { ...reader, handle: async () => { reads++; return context.services!.actions!.invoke(gitActions.state, {}); } },
    ] };
  } } as PluginDefinition };
  const bare = consumer("callerownbare", "required"), holder = consumer("callerownholder", "required", ["vcs:run"]);
  const { space, client, probe } = await homeSetup(t, [b, bare, holder], ["git"]);
  const view = (await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ]))).find(row => row.capability_id === relay.capability_id);
  assert.ok(view, "the relay is in the directory");
  const reference = { capability_id: relay.capability_id, provider_id: view.provider.provider_id };
  await assert.rejects(client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), reference, {}), plugin_permission);
  assert.equal(reads, 1, "B's own reader ran: its read of Git, asked of A too, is what was refused");
  assert.notEqual(await reached(client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ]), reference, {})), "actions.plugin_permission",
    "a caller holding vcs:run itself reaches Git through B's own action");
});

/**
 * B, a plugin of the project whose action `relay` (offered to people, workflows and plugins) runs B's own scene; the scene's judgment always
 * says yes and its consumer reads Git as B, keeping each outcome in `outcomes`. `serve` registers the judgment once the project is open.
 */
function sceneGitReader(name: string) {
  const outcomes: (string | null)[] = [];
  const base = consumer(name, "required", ["vcs:run", PLUGIN_SCENES_PERMISSION]);
  const scene: ActionSceneDefinition = { scene_id: `${base.id}.scene`, version: 1, title: "读仓库场景", description: "判断以后读 Git", trigger: "manual",
    scope: "project", subject_kinds: [], input_schema: { type: "object" }, result_schema: { type: "boolean" }, event_schema: { type: "object" },
    permissions: [READ], configuration_permissions: [READ] };
  const judge: ActionDefinition = { capability_id: `${base.id}.judge`, operation: "command", action: { title: "场景判断", description: "总是答是",
    kind: "judgment", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "workflow", "plugin"], permissions: [READ], subject_kinds: [],
    input_schema: scene.input_schema, output_schema: scene.result_schema } };
  const binding: ActionSceneBinding = { binding_id: "git-read", scene_id: scene.scene_id, scene_version: 1, project_id: null,
    function: { capability_id: judge.capability_id, provider_id: `${base.id}-judgment` }, enabled: true, title: "Git read", revision: "1" };
  const relay: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${base.id}.relay`, operation: "command",
    action: { title: "经场景读仓库", description: "运行自己的场景", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "workflow", "plugin"],
      permissions: [READ], subject_kinds: [], input_schema: { type: "object" }, output_schema: {} } };
  const definition = { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay], action_scenes: [scene] }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async () => { await context.services!.scenes!.runScene(scene, binding.binding_id, {}); return null; } }],
      action_scenes: [{ ...scene, bindings: () => [binding], targets: () => [{ binding_id: binding.binding_id, title: binding.title, revision: "1" }],
        prepare: (_caller: ActionCallContext, event: unknown) => ({ input: event }), bind: async () => {},
        consume: async (caller: ActionExecutionContext) => { await caller.beforeEffect(); outcomes.push(await reached(context.services!.actions!.invoke(gitActions.state, {}))); return null; } }] };
  } } as PluginDefinition;
  const serve = (host: MolisWorkLocalHost, space: { project_id: string; reference: Parameters<MolisWorkLocalHost["actionRegistry"]>[0] }) => {
    Object.assign(binding, { project_id: space.project_id });
    host.actionRegistry(space.reference).registerProvider({ provider: { provider_id: binding.function.provider_id!, title: "Scene judgment", kind: "system" },
      definitions: [judge], handlers: [{ ...judge, handle: () => true }] });
  };
  return { ...base, definition, relay, outcomes, serve };
}

/** A plugin whose action `relay` hands the call on through its action directory to the action `target` names. */
const handingOn = (name: string, extra: readonly string[], target: () => string) => relayPlugin(name, ["actions:delegate", ...extra], async context => {
  const view = (await context.services!.actions!.directory!.discover()).find(row => row.capability_id === target());
  if (!view) throw new ActionError("actions.dependency_missing", "the target is not in the directory", { text_key: "" });
  return context.services!.actions!.directory!.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {});
});

const turnOff = (host: MolisWorkLocalHost, project_id: string, pluginId: string, service: string) => host.permissions!.service.patchToggle(
  { principal: { kind: "human", entry: "workbench" }, project_id },
  { scope: { kind: "partition", partitionId: project_id }, subjectKey: pluginSubjectKey(pluginId), capability: capability.service(service), enabled: false });

test("113 P3 C-11 C-06 S-15 a call handed on into a plugin's own scene keeps the plugin that handed it: the person → A's directory → B's action → B's scene reads Git as B; the person turned vcs:run off for A, refused, Git runs nothing", async t => {
  // 统筹 12-05 security review, fifth round (not the user's words): B's scene call is made for the call A handed on, so the plugins that call came
  // through stay with it (was: the scene named only B and A was dropped), and B's read of Git in its scene is asked of A too.
  const b = sceneGitReader("callerscenerelay"), a = handingOn("callerscenehand", ["vcs:run"], () => b.relay.capability_id);
  const { host, space, client } = await homeSetup(t, [b, a], ["git"]);
  b.serve(host, space);
  const asPerson = person([READ], space.project_id);
  const view = (await client.discover(asPerson)).find(row => row.capability_id === a.relay.capability_id);
  assert.ok(view, "A's relay is in the person's directory");
  const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  await client.invoke(asPerson, reference, {});
  assert.notEqual(b.outcomes[0], "actions.plugin_permission", "left on for A, B's read of Git in its scene reaches Git");
  await turnOff(host, space.project_id, a.id, "vcs:run");
  await client.invoke(asPerson, reference, {});
  assert.deepEqual(b.outcomes.slice(1), ["actions.plugin_permission"], "turned off for A, B's read of Git in its scene is refused before Git runs");
});

test("113 P3 C-11 C-06 S-15 a plugin calling as itself into another plugin's scene answers for what that scene's own step uses: A calls B's action, B's scene reads Git as B; A without vcs:run is refused, Git runs nothing", async t => {
  // 统筹 12-05 option 1 (not the user's words): a plugin's own call and its whole outer chain need a held service's stored allow, so A, calling
  // as itself, does not reach Git through B's scene without holding vcs:run.
  const b = sceneGitReader("callersceneown"), bare = consumer("callersceneownbare", "required"), holder = consumer("callersceneownholder", "required", ["vcs:run"]);
  const { host, space, client, probe } = await homeSetup(t, [b, bare, holder], ["git"]);
  b.serve(host, space);
  const view = (await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ]))).find(row => row.capability_id === b.relay.capability_id);
  assert.ok(view, "B's relay is in the directory");
  const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  await client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), reference, {});
  assert.deepEqual(b.outcomes, ["actions.plugin_permission"], "A without vcs:run: B's read of Git in its scene is refused before Git runs");
  await client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ]), reference, {});
  assert.notEqual(b.outcomes[1], "actions.plugin_permission", "a plugin holding vcs:run reaches Git through B's scene");
});

test("113 P3 C-11 S-15 a person's call a plugin only hands on asks that plugin only what the person turned off for it: A without vcs:run hands the person's Git read on and it reaches Git; turned off for A, refused", async t => {
  // 统筹 12-05 option 1 (not the user's words): handed on through A's directory, the call is the person's own and A spends nothing of its own,
  // so A is not asked to hold vcs:run (no plugin re-declares what the target names); the person turning it off for A still refuses it.
  const a = handingOn("callerhandsongit", [], () => gitActions.state.capability_id);
  const { host, space, client } = await homeSetup(t, [a], ["git"]);
  const asPerson = person([READ, "artifact:read", "storage:private", "vcs:run"], space.project_id);
  const view = (await client.discover(asPerson)).find(row => row.capability_id === a.relay.capability_id);
  assert.ok(view, "A's relay is in the person's directory");
  const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  assert.notEqual(await reached(client.invoke(asPerson, reference, {})), "actions.plugin_permission", "A holding no vcs:run hands the person's read on to Git");
  await turnOff(host, space.project_id, a.id, "vcs:run");
  await assert.rejects(client.invoke(asPerson, reference, {}), (error: { code?: string }) => ["actions.plugin_permission", "actions.dependency_missing"].includes(error.code ?? ""),
    "turned off for A, the read it hands on does not reach Git: refused at Git, or Git is not in A's directory at all");
});

test("113 P3 C-11 S-15 a Home-level plugin's agreement kept in the Home scope counts when it is asked from a space: not refused there, and its turning off still refuses", async () => {
  // 统筹 12-05 security review (not the user's words): a Home-level plugin's lasting allows are kept in the Home scope, where its Runtime asks;
  // asked from a space (a nested call made there), it is asked in the Home scope too, so no refusal is added by the scope it is asked from.
  const HOME_PLUGIN = "a3f2b6d0-6e0b-4f3e-9b1a-1c2d3e4f5a6b", permits = hostPluginPermits(HOME_PLUGIN);
  try {
    const gitRead = { capability_id: "git.state", action: { effect: "read" as const, permissions: ["vcs:run"] } }, git = { plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69" } as ActionProvider;
    const asked = { actor_id: "a", project_id: "p1", audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: HOME_PLUGIN }, permissions: [] } as ActionCallContext;
    assert.equal(permits.pluginPermits(asked, gitRead, git), false, "without the person's agreement it is refused");
    await permits.allow(HOME_PLUGIN, null, ["vcs:run"]);
    assert.equal(permits.pluginPermits(asked, gitRead, git), true, "the agreement kept in the Home scope counts in the space");
    await permits.deny(HOME_PLUGIN, "p1", "git.state");
    assert.equal(permits.pluginPermits(asked, gitRead, git), false, "the person's refusal of the action in the space still refuses");
  } finally { permits.close(); }
});

test("113 P3 C-11 C-06 S-15 a plugin holding vcs:run does not lend it one call deeper: another plugin calling its action that runs Git as itself is refused, and Git runs nothing", async t => {
  // 统筹 12-05 security review (not the user's words): B holds vcs:run and offers an action that does not name it, whose handler calls Git's
  // repository read as B. A plugin calling that action without vcs:run of its own is refused when B's call reaches Git; one holding it passes.
  const relayer = consumer("callervcsrelay", "required", ["vcs:run"]), bare = consumer("callervcsbare", "required"), holder = consumer("callervcsholder", "required", ["vcs:run"]);
  const relay: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${relayer.id}.git-relay`, operation: "query",
    action: { title: "转读仓库", description: "以自己的身份读 Git 仓库状态", kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: [READ], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: {} } };
  let reached = 0;
  const relaying = { ...relayer, definition: { ...relayer.definition, manifest: { ...relayer.definition.manifest, actions: [relay] }, async start(context: PluginStartContext) {
    await relayer.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async () => { reached++; return context.services!.actions!.invoke(gitActions.state, {}); } }] };
  } } as PluginDefinition };
  const { space, client, probe } = await homeSetup(t, [relaying, bare, holder], ["git"]);
  const views = await client.discover(callAs(await issuedCaller(probe, holder, space.project_id), [READ, "vcs:run"]));
  const relayView = views.find(row => row.capability_id === relay.capability_id);
  assert.ok(relayView, "the relay is in the directory");
  const reference = { capability_id: relay.capability_id, provider_id: relayView.provider.provider_id };
  await assert.rejects(client.invoke(callAs(await issuedCaller(probe, bare, space.project_id), [READ]), reference, {}),
    (error: { code?: string }) => { assert.equal(error.code, "actions.plugin_permission", String(error.code)); return true; });
  assert.equal(reached, 1, "the relay itself ran: B's call to Git is what was refused, before Git ran anything");
  const passed = await client.invoke(callAs(await issuedCaller(probe, holder, space.project_id), [READ, "vcs:run"]), reference, {}).then(() => null, (error: { code?: string }) => error.code);
  assert.notEqual(passed, "actions.plugin_permission", "a caller holding vcs:run itself reaches Git through the relay");
});

test("113 P 0a P3 PW-6 a billed action is offered to a same-space plugin at the action layer, and the platform service in its handler asks nothing more of the caller", async t => {
  const plugin = consumer("callerbilled", "required");
  const { space, client, probe } = await homeSetup(t, [plugin], ["images", "coding"]);
  const issued = await issuedCaller(probe, plugin, space.project_id);
  const asPerson = person(OWNER, space.project_id);
  const views = await client.discover(callAs(issued, []));
  const named = (id: string) => {
    const view = views.find(row => row.capability_id === id);
    assert.ok(view, `${id} is in the plugin's directory`);
    return { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  };
  // The gateway lets it through (it would refuse with `actions.forbidden`): Images' own availability answers instead, as no service is connected
  // in this Home. Past that, the image service asks the action to declare `images:generate` and the installation to hold it, not the caller (P3).
  await assert.rejects(client.invoke(callAs(issued, []), named("images.jobs.start"), { request_id: "r1", connection_id: "c1", prompt: "a cat" }),
    (error: { code?: string }) => { assert.equal(error.code, "actions.connection_required", String(error.code)); return true; });
  assert.deepEqual(await client.invoke(asPerson, named("images.jobs.list"), {}), { items: [], next_cursor: null }, "no job was started");
  // The gateway lets it through to Coding's handler, which asks no `model:invoke` of its caller: it runs, and stops for want of a model.
  await assert.rejects(client.invoke(callAs(issued, []), named("coding.drafts.write"), { prompt: "coding.session-title", material: "m" }),
    (error: { code?: string }) => { assert.equal(error.code, "actions.model_required", String(error.code)); return true; });
});
