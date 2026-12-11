import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { actionReachesAudience, type ActionCallContext, type ActionDefinition, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
const input = { type: "object", properties: {} };
const action = (capability_id: string, effect: EffectClass, extra: Partial<ActionDefinition["action"]> = {}, audiences: ActionDefinition["action"]["audiences"] = ["user", "agent", "mcp"]): ActionDefinition => ({
  capability_id, operation: effect === "read" ? "query" : "command",
  action: { title: capability_id, description: capability_id, kind: effect === "read" ? "query" : "operation", effect, scope: "project", audiences, permissions: [], subject_kinds: [], input_schema: input, ...extra },
});
const definitions = [
  action("goals.list", "read"),
  action("goals.note", "local_write"),
  action("goals.trash", "destructive"),
  action("projects.delete", "destructive"),
  action("goals.archive", "external_send"),
  action("goals.secret", "read", { plugin: false }),
  action("goals.user-only", "read", {}, ["user"]),
  action("lingguang.capture", "local_write", {}, ["plugin"]),
];
const user: ActionCallContext = { actor_id: "alice", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const plugin: ActionCallContext = { actor_id: "plugin:studio.x", project_id: "p", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [] };

test("generated plugins reach what agents reach, except what cannot be undone or opts out; others see no change", async () => {
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  service.registerProvider({ provider: { provider_id: "goals", title: "Goals", kind: "plugin", plugin_id: builtinPluginUuid("goals") }, definitions,
    handlers: definitions.map(definition => ({ capability_id: definition.capability_id, handle: () => ({ ok: definition.capability_id }) })) });
  assert.deepEqual(service.discover(plugin).map(view => view.capability_id).sort(), ["goals.list", "goals.note", "lingguang.capture"],
    "reads and reversible writes offered to agents, plus what is offered to plugins directly");
  assert.deepEqual(service.discover(user).map(view => view.capability_id).sort(),
    ["goals.archive", "goals.list", "goals.note", "goals.secret", "goals.trash", "goals.user-only", "projects.delete"], "the user sees exactly what they saw before");
  assert.deepEqual(await service.invoke(plugin, { capability_id: "goals.note" }, {}), { ok: "goals.note" });
  await assert.rejects(service.invoke(plugin, { capability_id: "goals.trash" }, {}), { code: "actions.forbidden" }, "a plugin can never delete");
  // The install grant still decides: with exact grants, only what the person approved can be called.
  // W1-f: a grant without a provider admits only platform providers, so it names the plugin that provides it.
  const granted = { ...plugin, allowed_actions: [{ capability_id: "goals.list", provider_id: "goals" }] };
  assert.deepEqual(service.discover(granted).map(view => view.capability_id), ["goals.list"]);
  await assert.rejects(service.invoke(granted, { capability_id: "goals.note" }, {}), { code: "actions.forbidden" });
});

test("W1-d an action's effect is what its definition says: nothing is read from its id", () => {
  const reaches = (capability_id: string, effect: EffectClass) => actionReachesAudience(action(capability_id, effect).action, "plugin");
  assert.equal(reaches("tags.remove", "local_write"), true, "a removal declared as an ordinary write reaches plugins");
  assert.equal(reaches("goals.note", "destructive"), false, "an ordinary name declared destructive does not");
  assert.equal(reaches("goals.run", "exec"), true, "running a program on this computer is not, by itself, irreversible");
  assert.equal(reaches("goals.send", "external_send"), false);
});
