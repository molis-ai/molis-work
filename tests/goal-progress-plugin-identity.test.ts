import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";
import { hostOwnCall } from "./fixtures/principals.js";

/** Formal Goal writes keep caller identity; a plugin caller the Host did not issue is refused at the gateway. */
test("W3-07-8-02 Goal progress refuses a plugin caller the Host did not issue and keeps formal receipts scoped to their actual actor", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-progress-plugin-identity-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Identity", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }), goal_id = "IDENTITY-GOAL";
  const caller = { actor_id: "web-user", actor_kind: "user" as const, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] };
  const person = bindActionClient(host.actionClient(ref), () => caller);
  try {
    await person.invoke(goalsActions.create, { goal_id, title: "实际身份", idempotency_key: "create" });
    const before = (await person.invoke(goalsActions.state, { goal_id })).goal_event_cursor;
    const progress = { goal_id, based_on_cursor: before, summary: "报告已固定", idempotency_key: "progress-1" };
    const forged: HostPluginCaller = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1", actor_id: caller.actor_id, project_id: caller.project_id,
      declaration: { manifest: {} as HostPluginCaller["declaration"]["manifest"] }, assertActive: () => {} };
    const plugin = { ...caller, audience: "plugin" as const, plugin_install_id: "install-1", host_plugin: forged };
    for (const definition of [goalPluginActions.contract, goalPluginActions.state, goalPluginActions.progress, goalPluginActions.receipt]) {
      const input = definition.capability_id === goalPluginActions.progress.capability_id ? progress : definition.capability_id === goalPluginActions.receipt.capability_id ? { goal_id, idempotency_key: progress.idempotency_key } : { goal_id };
      await assert.rejects(host.actionClient(ref).invoke(plugin, definition, input), { code: "host.plugin_caller_invalid" });
      await assert.rejects(host.actionClient(ref).invoke({ ...plugin, host_plugin: undefined }, definition, input), { code: "host.plugin_caller_invalid" });
    }
    assert.equal((await person.invoke(goalsActions.state, { goal_id })).goal_event_cursor, before, "refusals append no Goal event");
    const recorded = await person.invoke(goalPluginActions.progress, progress);
    assert.equal(recorded.progress_summary.actor_id, caller.actor_id);
    assert.equal((await person.invoke(goalPluginActions.progress, progress)).event_id, recorded.event_id);
    // An identity named in the input is dropped before Goals sees the call: the caller's own report replays, and the receipt is the caller's own.
    for (const identity of [{ actor_id: "intruder" }, { actor_kind: "runtime" }]) {
      const again = await person.invoke(goalPluginActions.progress, { ...progress, ...identity } as never);
      assert.deepEqual([again.event_id, again.progress_summary.actor_id], [recorded.event_id, caller.actor_id], JSON.stringify(identity));
    }
    assert.equal((await person.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key, actor_id: "intruder" } as never))?.event_id, recorded.event_id);
    assert.equal((await person.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key }))?.event_id, recorded.event_id);
    const other = bindActionClient(host.actionClient(ref), () => ({ ...caller, actor_id: "another-person" }));
    assert.equal(await other.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key }), null);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("a plugin reaches an action as the plugin audience, so an action not offered to plugins stays out of its reach", async t => {
  const plugin = callerPlugin("typedport", "project");
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const { host } = home, { reference, project_id } = await home.createProject("Typed port");
  await host.withProject(reference, () => undefined);
  const probe = registerProbe(host.actionRegistry(reference), "project");
  await startProjectPlugins(host, reference);
  let deletes = 0;
  const remove = { capability_id: "fixture.items.delete", version: 1, operation: "command" as const, action: { title: "Delete", description: "Delete an item permanently", kind: "operation" as const, effect: "destructive" as const,
    scope: "project" as const, audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const offered = { ...remove, capability_id: "fixture.items.list", action: { ...remove.action, title: "List", kind: "query" as const, effect: "read" as const, audiences: ["user" as const, "plugin" as const] }, operation: "query" as const };
  host.actionRegistry(reference).registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions: [remove, offered],
    handlers: [{ capability_id: remove.capability_id, version: 1, handle: () => { deletes++; return { ok: true }; } }, { capability_id: offered.capability_id, version: 1, handle: () => ({ items: [] }) }] });
  const issued = await issuedCaller(probe, plugin, project_id);
  // A command leaves one row in the Home's call log however it ended; a read leaves one only when it failed.
  const settled = async (run: () => Promise<unknown>) => {
    const callId = newCallId();
    await withCallId(callId, run);
    return host.callLog!.find(callId).map(row => [row.title, row.ok, row.code, row.refused]);
  };
  const refused = (run: () => Promise<unknown>) => () => assert.rejects(run(), { code: "actions.forbidden" });
  assert.deepEqual(await settled(refused(() => host.actionClient(reference).invoke(callAs(issued, []), remove, {}))), [["Delete", false, "actions.forbidden", true]],
    "the action client settles the refusal once, by the action service, and never enters the handler");
  assert.equal(deletes, 0);
  assert.deepEqual(await host.actionClient(reference).invoke(callAs(issued, []), offered, {}), { items: [] }, "an action offered to plugins is still reachable");
  assert.deepEqual(await settled(async () => assert.deepEqual(await host.actionClient(reference).invoke(hostOwnCall(reference), remove, {}), { ok: true })), [["Delete", true, undefined, undefined]],
    "the Host's own call (principal system) reaches the handler");
  assert.equal(deletes, 1);
});
