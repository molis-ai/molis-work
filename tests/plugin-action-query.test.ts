import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_PLUGIN_ID, pagesActions as pagesPluginActions, pagesContentActions as pagesPluginContentActions } from "@molis-ai/molis-work-plugin-pages";
import { openTestHome } from "./fixtures/test-home.js";
import { queryProbe } from "./fixtures/action-query.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { switchServicesTo } from "./fixtures/runtime-grants.js";

// W1-f: an allow-list entry without a provider admits only platform providers, so every plugin ref here names its plugin.
const pinPages = <T extends object>(actions: T) =>
  Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, { ...action, provider_id: PAGES_PLUGIN_ID }])) as { readonly [K in keyof T]: T[K] & { readonly provider_id: string } };
const pagesActions = pinPages(pagesPluginActions), pagesContentActions = pinPages(pagesPluginContentActions);

/**
 * The probe runs in the project's partition (batch 109-3: no Home runtime runs an ordinary plugin), installed holding what it declares;
 * without `grant` the person switched everything but its private storage off (not `pages:read`) in the permission service.
 */
async function setup(t: TestContext, probe = queryProbe(undefined, "project"), grant = true) {
  const served = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await served.createProject("Query material", [builtinPluginUuid("pages")]);
  const { platform, install } = await grantPartitionFixture(served.host, project, probe.id,
    grant ? probe.definition.manifest.permissions.map(row => row.permission) : ["storage:private"]);
  const client = served.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["storage:private", "pages:read", "pages:write"] };
  const page = await client.invoke(caller, pagesActions.create, { title: "Original material", markdown: "Actual Pages body" }) as { document: { id: string } };
  return { ...served, project, platform, install, client, caller, page: page.document, probe,
    read: (current: ActionCallContext = caller) => client.invoke(current, probe.action, { item_id: page.document.id }) };
}

test("AQD-01/AQD-06 real Runtime delegation reads Pages content and nested get/list with the original actor, project and audience", async t => {
  const s = await setup(t);
  const refs = [{ ...s.probe.action, provider_id: s.probe.id }, pagesContentActions.read, pagesActions.get, pagesContentActions.list, pagesActions.list];
  const result = await s.read({ ...s.caller, actor_id: "runtime:query", audience: "agent", allowed_actions: refs }) as { body: string };
  assert.match(result.body, /Actual Pages body/);
  assert.equal(s.probe.seen.at(-1)!.actor_id, "runtime:query"); assert.equal(s.probe.seen.at(-1)!.project_id, s.project.project_id); assert.equal(s.probe.seen.at(-1)!.audience, "agent");
  s.probe.target.current = pagesContentActions.list;
  const listed = await s.client.invoke({ ...s.caller, allowed_actions: refs }, s.probe.action, {}) as { items: Array<{ item_id: string }> };
  assert.ok(listed.items.some(row => row.item_id === s.page.id));
  const noPages = { ...s.caller, permissions: ["storage:private"], allowed_actions: [{ ...s.probe.action, provider_id: s.probe.id }] };
  assert.equal(await s.client.invoke(noPages, s.probe.action, { text: "Direct input" }), "Direct input");
});

test("T405-FULL17-D query delegation removes stage metadata before target availability and execution", async t => {
  const s = await setup(t), views: ActionCallContext[] = [], targetsSeen: ActionCallContext[] = [];
  const target: ActionDefinition = { capability_id: "query.target", operation: "query", action: { title: "Nested metadata probe", description: "Keep execution and metadata separate",
    kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: ["pages:read"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "boolean" } } };
  s.host.actionRegistry(s.project.reference).registerProvider({ provider: { provider_id: "query-target", kind: "system", title: "Nested query" }, definitions: [target],
    handlers: [{ ...target, availability(caller) { views.push(caller); return { available: true }; }, handle(caller) { targetsSeen.push(caller); return true; } }] });
  s.probe.behavior.handle = context => context.services!.actions!.invokeQuery(target, {});
  const entry = (await s.client.discover(s.caller)).find(view => view.capability_id === s.probe.action.capability_id)!;
  const original: ActionCallContext = { ...s.caller, stage_scene_metadata: { actor_id: s.caller.actor_id, audience: s.caller.audience, project_id: s.caller.project_id,
    entry: { capability_id: entry.capability_id, provider_id: entry.provider.provider_id },
    owner: { plugin_id: s.probe.id, install_id: s.install.install_id, installation_generation: s.install.installation_generation, scope: "project" }, scenes: [],
    actions: [{ capability_id: target.capability_id, provider_id: "query-target" }] } };
  views.length = 0; assert.equal(await s.read(original), true);
  const downstream = views.filter(caller => caller.query_only === true);
  assert.ok(downstream.length > 0, "the nested query target availability was checked");
  assert.ok(targetsSeen.length > 0); assert.ok(s.probe.seen.length > 0);
  for (const caller of [...downstream, ...targetsSeen, ...s.probe.seen]) assert.equal(Object.hasOwn(caller, "stage_scene_metadata"), false);
  // B2R-01: a permitted query keeps its plugin origin through both provider checks and execution.
  for (const caller of [...downstream, ...targetsSeen]) {
    assert.equal(caller.delegated_by, s.probe.id);
    assert.equal(caller.delegated_audience, "user");
    assert.equal(caller.acting_for, undefined);
  }
});

// Batch 113 W1-f ①b: each refusal names its reason. A target the nested caller may not see (the person's own permission, the run's allow-list,
// the plugin's grant, now the permission service's answer, perm-11b, or its declared permission) is not in its directory at all, so it is
// the missing dependency (S-43); one it sees but may not keep is forbidden.
const QUERY_REFUSALS = { "caller-permission": "actions.dependency_missing", "direct-ref": "actions.dependency_missing", "nested-ref": "actions.forbidden",
  "source-grant": "actions.dependency_missing", "source-declaration": "actions.dependency_missing" } as const;
for (const missing of Object.keys(QUERY_REFUSALS) as Array<keyof typeof QUERY_REFUSALS>) {
  test(`AQD-01 ${missing} refuses query delegation without delivering or storing content`, async t => {
    const probe = queryProbe(`query-${missing}`, "project", missing !== "source-declaration");
    const s = await setup(t, probe, missing !== "source-grant");
    const caller = { ...s.caller, permissions: missing === "caller-permission" ? ["storage:private"] : s.caller.permissions,
      allowed_actions: [{ ...probe.action, provider_id: probe.id }, ...(missing === "direct-ref" ? [] : [pagesContentActions.read]), ...(missing === "nested-ref" ? [] : [pagesActions.get])] };
    await assert.rejects(s.read(caller), { code: QUERY_REFUSALS[missing] });
    assert.equal(probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
  });
}

test("AQD-02/AQD-07 no action scope, a finished inherited scope, and a different installation cannot delegate", async t => {
  const probe = queryProbe(undefined, "project"), other = queryProbe("otherquery", "project");
  const served = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition, other.definition] } } });
  const project = await served.createProject("Query scope", [builtinPluginUuid("pages")]), client = served.host.actionClient(project.reference);
  for (const id of [probe.id, other.id]) await grantPartitionFixture(served.host, project, id);
  await assert.rejects(probe.contexts.at(-1)!.services!.actions!.invokeQuery(pagesContentActions.list, {}), { code: "actions.forbidden" });
  const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["storage:private"] };
  probe.behavior.handle = async () => other.contexts.at(-1)!.services!.actions!.invokeQuery(pagesContentActions.list, {});
  await assert.rejects(client.invoke(caller, probe.action, {}), { code: "actions.forbidden" });
  const release = Promise.withResolvers<void>(); let late: Promise<unknown> | undefined;
  probe.behavior.handle = async context => { late = release.promise.then(() => context.services!.actions!.invokeQuery(pagesContentActions.list, {})); return "done"; };
  assert.equal(await client.invoke(caller, probe.action, {}), "done");
  release.resolve(); await assert.rejects(late!, { code: "actions.expired" });
});

for (const [mutation, expected] of [["source-stop", { code: "actions.plugin_unavailable" }], ["source-grant", { code: "actions.plugin_unavailable" }],
  ["target-replace", { code: "actions.provider_changed" }], ["parent-revoke", { code: "actions.forbidden" }], ["cancel", { name: "AbortError" }]] as const) {
  test(`AQD-02 ${mutation} while query waits prevents result delivery`, async t => {
    const s = await setup(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const target: ActionDefinition = { capability_id: "query.target", operation: "query", action: { title: "Held query", description: "Read while authority changes", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp"], permissions: ["pages:read"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "string" } } };
    s.probe.target.current = target;
    const registration = { provider: { provider_id: "query-provider", title: "Query provider", kind: "system" as const }, definitions: [target], handlers: [{ ...target, handle: async () => { entered.resolve(); await release.promise; return "late content"; } }] };
    let remove = s.host.actionRegistry(s.project.reference).registerProvider(registration), active = true;
    const abort = new AbortController();
    const pending = s.read({ ...s.caller, signal: abort.signal, assert_authority_current: () => { if (!active) throw new ActionError("actions.forbidden", "Origin revoked", { text_key: "" }); } });
    const rejected = assert.rejects(pending, expected);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Missed query wait"); })]);
      if (mutation === "source-stop") await s.platform.runtime.stop(s.install.install_id);
      if (mutation === "source-grant") { await s.platform.runtime.stop(s.install.install_id);
        await switchServicesTo(s.host.permissions!.service, s.probe.id, s.project.project_id, s.install.grants, ["storage:private"]); }
      if (mutation === "target-replace") { remove(); remove = s.host.actionRegistry(s.project.reference).registerProvider(registration); }
      if (mutation === "parent-revoke") active = false;
      if (mutation === "cancel") abort.abort();
    } finally { release.resolve(); }
    await rejected; remove();
    if (mutation === "source-stop" || mutation === "source-grant") await s.platform.supervisor.restart(s.probe.id);
    assert.equal(s.probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
  });
}

for (const target of ["query.command", "query.missing", "provider", "schema"] as const) test(`AQD-03 ${target} cannot redirect or alter the registered query contract`, async t => {
  const s = await setup(t); let commands = 0;
  const command: ActionDefinition = { capability_id: "query.command", operation: "command", action: { title: "Command", description: "Must never execute via delegation", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "mcp"], permissions: ["pages:read"], subject_kinds: [], input_schema: { type: "object" } } };
  s.host.actionRegistry(s.project.reference).registerProvider({ provider: { provider_id: "command", title: "Command", kind: "system" }, definitions: [command], handlers: [{ ...command, handle: () => ++commands }] });
  if (target === "provider") s.probe.target.current = { ...pagesContentActions.read, provider_id: "wrong" };
  else if (target === "schema") s.probe.target.current = { ...pagesContentActions.read, action: { ...pagesContentActions.read.action, input_schema: {} } } as typeof pagesContentActions.read;
  else s.probe.target.current = { ...command, capability_id: target, operation: "query" } as typeof s.probe.target.current;
  if (target === "schema") await assert.rejects(s.client.invoke(s.caller, s.probe.action, {}), { code: "actions.input_invalid" }); else await assert.rejects(s.read(), { code: "actions.dependency_missing" });
  assert.equal(commands, 0); assert.equal(s.probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
});


// The probe starts in a partition (batch 109-3); its start awaiting discovery must not wait on the activation that is starting it.
test("AQD-07 Home start may await action discovery without re-entering its own ready operation", { timeout: 15_000 }, async t => {
  const probe = queryProbe("querystart", "project"), original = probe.definition.start; let discovered = false;
  probe.definition.start = async context => { await context.services!.actions!.discover(); discovered = true; return original(context); };
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const { platform } = await grantPartitionFixture(s.host, await s.createProject("Query start"), probe.id); assert.equal(discovered, true);
  assert.equal(platform.supervisor.state(probe.id)!.status, "running");
});


test("AQD-01/AQD-06 113 P 0b PW-6 autonomous own invocation reads only as the plugin itself, never with the person's query authority", async t => {
  const probe = queryProbe("queryautonomous", "project");
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Autonomous query", [builtinPluginUuid("pages")]);
  const page = await s.host.actionClient(project.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["pages:write"] },
    pagesActions.create, { title: "Available material", markdown: "Must not borrow the owner" }) as { document: { id: string } };
  const context = probe.contexts.at(-1)!;
  assert.ok(context.grants.includes("pages:read")); assert.equal(probe.action.action.required_actions, undefined);
  // Flip (113 P 0b PW-6): the plugin's own call reads Pages as the plugin, on its own granted `pages:read` in its space, decided by the
  // permission service; it is never the person's call (audience and principal stay the plugin's).
  const read = await context.services!.actions!.invoke(probe.action, { item_id: page.document.id }) as { body: string };
  assert.match(read.body, /Must not borrow the owner/);
  const seen = probe.seen.at(-1)!;
  assert.equal(seen.project_id, project.project_id); assert.equal(seen.audience, "plugin"); assert.deepEqual(seen.principal, { kind: "plugin", plugin_uuid: probe.id });
  assert.ok(seen.allowed_actions?.every(item => item.capability_id === probe.action.capability_id));
  assert.equal(await context.services!.actions!.invoke(probe.action, { text: "Autonomous direct text" }), "Autonomous direct text");
});
