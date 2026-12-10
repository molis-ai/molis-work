import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { registerHostCode } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory, PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { openTestHome, type TestProject } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { switchServicesTo } from "./fixtures/runtime-grants.js";

const target: ActionDefinition = { capability_id: "dependency.write", operation: "command", action: {
  title: "Write", description: "Write after checking current authority", kind: "operation", effect: "local_write", scope: "project", audiences: ["plugin"], permissions: ["dependency:write"],
  scheduling: "concurrent", subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, output_schema: { type: "string" },
} };
const query: ActionDefinition = { ...target, capability_id: "dependency.read", operation: "query", action: { ...target.action, kind: "query", permissions: [] } };
const userOnly: ActionDefinition = { ...target, capability_id: "dependency.person", action: { ...target.action, audiences: ["user", "workflow"], permissions: [] } };

/** A fixture plugin the Host runs in every partition; what it does inside its own action is set per call, per partition. */
function dependent(name: string, declare = true, write = true) {
  const id = testPluginUuid(name);
  const command: ActionDefinition = { ...target, capability_id: name + ".run", action: { ...target.action, audiences: ["user"], permissions: [], input_schema: { type: "object" }, output_schema: {} } };
  const read: ActionDefinition = { ...command, capability_id: name + ".read", operation: "query", action: { ...command.action, kind: "query" } };
  const grants = [...declare ? ["actions:invoke"] : [], ...write ? ["dependency:write"] : []];
  const contexts = new Map<string, PluginStartContext>(), borrowed = new Map<string, PluginActionDirectory>();
  const state: { work: (directory: PluginActionDirectory) => Promise<unknown> } = { work: async () => null };
  const definition: PluginDefinition = registerHostCode({ manifest: { plugin_uuid: id, name, kind: "app",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: grants.map(permission => ({ permission, reason: "Call a public dependency" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [command, read] },
    async start(value) {
      contexts.set(value.project_id!, value);
      return { kind: "app", actions: [command, read].map(action => ({ ...action,
        handle: () => state.work(borrowed.get(value.project_id!) ?? value.services!.actions!.dependencies!) })) };
    } });
  return { id, definition, grants, command, read, contexts, borrowed, state };
}

async function fixture(t: TestContext, plugins: readonly ReturnType<typeof dependent>[]) {
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: plugins.map(plugin => plugin.definition) } } });
  let stored = "", last: ActionExecutionContext | undefined, hold: { entered(): void; release: Promise<void> } | undefined;
  const space = async (name: string) => {
    const project = await home.createProject(name);
    home.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "dependency-target", kind: "system", title: "Dependency target", project_id: project.project_id },
      definitions: [target, query, userOnly], handlers: [target, query, userOnly].map(definition => ({ ...definition, async handle(caller, input) {
        last = caller; if (hold) { hold.entered(); await hold.release; }
        await caller.beforeEffect();
        if (definition.operation === "command") stored = (input as { text: string }).text;
        return stored;
      } })) });
    return project;
  };
  const running = async (plugin: ReturnType<typeof dependent>, project: TestProject) => {
    const { platform, install } = await grantPartitionFixture(home.host, project, plugin.id, plugin.grants);
    const client = { ...home.host.actionClient(project.reference), ...home.host.syncActionClient(project.reference) };
    return { id: plugin.id, install: install!, platform,
      get directory() { return plugin.contexts.get(project.project_id)?.services?.actions?.dependencies; },
      borrow: (directory: PluginActionDirectory) => { plugin.borrowed.set(project.project_id, directory); },
      invoke: (run: typeof plugin.state.work, mode: "command" | "query" = "command", caller: Partial<ActionCallContext> = {}) => {
        plugin.state.work = run;
        return client.invoke({ actor_id: "person-with-extra-rights", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["unrelated:admin"], ...caller },
          mode === "query" ? plugin.read : plugin.command, {});
      },
      stop: () => platform.runtime.stop(install!.install_id),
      /** The person switching every permission it declares off in the permission service (perm-11b). */
      revokeAll: () => switchServicesTo(home.host.permissions!.service, plugin.id, project.project_id, install!.grants, []),
    };
  };
  return { ...home, space, running, stored: () => stored, caller: () => last!, hold: (value: typeof hold) => { hold = value; } };
}

test("SYS-15-D1 PW-6 PW-4 S-15: dynamic dependencies use the real installation, project and plugin audience without borrowing the person's grants; another enabled plugin's action in the same space is reached unless the person denied it", { timeout: 60_000 }, async t => {
  const plugins = [dependent("source"), dependent("limited", true, false)];
  const f = await fixture(t, plugins), project = await f.space("Plugin dependencies");
  const source = await f.running(plugins[0]!, project), limited = await f.running(plugins[1]!, project);
  await source.invoke(async directory => {
    const views = await directory.discover();
    assert.ok(views.some(view => view.capability_id === target.capability_id));
    assert.ok(!views.some(view => view.capability_id === userOnly.capability_id));
    await directory.check(target, { text: "kept" });
    await assert.rejects(directory.check(target, { text: 4 }), { code: "actions.input_invalid" });
    assert.equal(await directory.invoke(target, { text: "kept" }), "kept");
  });
  const caller = f.caller();
  assert.equal(caller.audience, "plugin"); assert.equal(caller.project_id, project.project_id);
  assert.equal(caller.plugin_install_id, source.install.install_id);
  assert.equal(caller.host_plugin?.plugin_id, source.id); assert.equal(caller.host_plugin?.install_id, source.install.install_id);
  assert.ok(!caller.permissions.includes("unrelated:admin")); assert.equal(f.stored(), "kept");
  // PW-6: the target's own permission strings are not what decides another plugin's call. An enabled plugin in the same space that holds
  // none of them reaches it by the permission service's in-space default, as itself and without the person's grants.
  await limited.invoke(async directory => { assert.ok((await directory.discover()).some(view => view.capability_id === target.capability_id)); });
  assert.equal(await limited.invoke(directory => directory.invoke(target, { text: "in space" })), "in space");
  assert.equal(f.caller().host_plugin?.plugin_id, limited.id); assert.ok(!f.caller().permissions.includes("unrelated:admin"));
  // PW-4: the person's explicit deny for this plugin and this action refuses it, and nothing is written.
  await f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "plugin:" + limited.id, capability: capability.action(target.capability_id), origin: "explicit_grant", effect: "deny" });
  await assert.rejects(limited.invoke(directory => directory.invoke(target, { text: "denied" })), { code: "actions.plugin_permission" });
  assert.equal(f.stored(), "in space");
  assert.equal(await source.invoke(directory => directory.invoke(target, { text: "kept" })), "kept", "the deny names one plugin only");
  await assert.rejects(source.invoke(directory => directory.invoke(userOnly, { text: "forbidden" })), { code: "actions.dependency_missing" });
  await assert.rejects(source.invoke(directory => directory.invoke({ ...target, capability_id: "missing.target" }, { text: "forbidden" })), { code: "actions.dependency_missing" });
  assert.equal(f.stored(), "kept");
});

test("SYS-15-D2: outside, undeclared, foreign installation/project, query writes and expired calls are refused", { timeout: 60_000 }, async t => {
  const plugins = [dependent("source"), dependent("borrower"), dependent("absent", false)];
  const f = await fixture(t, plugins), project = await f.space("Plugin dependencies"), elsewhere = await f.space("Plugin dependencies elsewhere");
  const [a, b, absent] = [await f.running(plugins[0]!, project), await f.running(plugins[1]!, project), await f.running(plugins[2]!, project)];
  assert.equal(absent.directory, undefined); await assert.rejects(a.directory!.discover(), { code: "actions.forbidden" });
  b.borrow(a.directory!); await assert.rejects(b.invoke(directory => directory.discover()), { code: "actions.forbidden" });
  const foreign = await f.running(plugins[0]!, elsewhere); foreign.borrow(a.directory!);
  await assert.rejects(foreign.invoke(directory => directory.discover()), { code: "actions.forbidden" });
  await a.invoke(async directory => { assert.ok((await directory.discover()).some(view => view.capability_id === target.capability_id)); }, "query");
  await assert.rejects(a.invoke(directory => directory.invoke(target, { text: "query write" }), "query"), { code: "actions.dependency_missing" });
  // BL-411: once stopped, the refusal throws nothing outside every call: the call never answers.
  await a.stop(); assert.equal(await within(a.directory!.discover()), PENDING);
  assert.equal(f.stored(), "");
});

for (const reason of ["cancel", "stop", "revoke"] as const) test("SYS-15-D2: " + reason + " while a target waits prevents its final write", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>(), controller = new AbortController();
  t.after(() => released.resolve());
  const plugin = dependent("source"), f = await fixture(t, [plugin]), source = await f.running(plugin, await f.space("Plugin dependencies"));
  f.hold({ entered: () => entered.resolve(), release: released.promise });
  const pending = source.invoke(directory => directory.invoke(target, { text: "late" }), "command", { signal: controller.signal });
  const rejected = assert.rejects(pending, reason === "cancel" ? { name: "AbortError" } : { code: "actions.plugin_unavailable" }); await entered.promise;
  if (reason === "cancel") controller.abort();
  else if (reason === "stop") await source.stop();
  else { await source.stop(); await source.revokeAll(); }
  released.resolve(); await rejected; assert.equal(f.stored(), "");
});
