import assert from "node:assert/strict";
import test from "node:test";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertPluginActionCurrent, runInPluginAction } from "../packages/plugin-runtime/dist/action-scope.js";
import { pluginReadOnlyCallback } from "../packages/plugin-runtime/dist/action-availability.js";

// S-task-grant-subjects (2026-12-10): a read-only round's report command may write its own installation's data; a read-only callback
// run for that same command (availability, subject state) carries no report binding and stays read-only.
test("S-task-grant-subjects a read-only callback inside the report command cannot write, while the report command itself can", () => {
  const instance = { install_id: "install-1", installation_generation: "1" };
  const report = { capability_id: "probe.round.report", provider_id: "provider-1" };
  const definition = { capability_id: report.capability_id, operation: "command" } as unknown as ActionDefinition;
  const caller = { actor_id: "agent:prologue", project_id: "p1", permissions: [], query_only: true, plugin_round_report: report,
    current_action: { capability_id: report.capability_id, provider_id: report.provider_id } } as unknown as ActionCallContext;

  runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller },
    () => assert.doesNotThrow(() => assertPluginActionCurrent(instance, "private-storage"), "the report command writes its own storage"));

  assert.throws(() => pluginReadOnlyCallback(instance, definition, caller, () => assertPluginActionCurrent(instance, "private-storage")),
    { code: "actions.forbidden" }, "a read-only callback of the same command writes nothing");
});
