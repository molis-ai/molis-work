import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PLATFORM_PLUGIN_REGISTRATIONS, PluginHostExecutor } from "@molis-ai/molis-work-app-local-host";
import { datasetManifest } from "@molis-ai/molis-work-plugin-dataset";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

export const probeAction = createActionDefinition<Record<string, never>, unknown>("dataset.fixture.artifact-join", "local_write", {
  title: "Fixture pin", description: "Exercises a fixed version through a registered plugin action.", scheduling: "concurrent",
  audiences: ["user"], permissions: ["dataset:read", "dataset:write", "artifact:write"], subject_kinds: ["dataset"],
  input_schema: objectSchema({}), output_schema: objectSchema({ ok: { type: "boolean" } }),
}, 1);

/** The normal project start list opens this exact declared library (the project's own partition library) and dispatches this additional test action. */
export function registerProbe(t: TestContext, body: () => unknown, started: (context: PluginStartContext) => void,
  schema: (sql: string) => string) {
  const registrations = PLATFORM_PLUGIN_REGISTRATIONS as PluginRegistration[];
  const index = registrations.findIndex(entry => entry.project_plugin_id === "dataset");
  const original = registrations[index], runtime = original?.project_runtime;
  assert.ok(original && runtime);
  // Dataset's library in each partition (U2), whose rows record their pins (`pinned_rows`), with the schema the test asks for.
  const base = datasetManifest.databases!.partition!;
  assert.ok(base.pinned_rows);
  const library = { ...base, schema: schema(base.schema) };
  const manifest = { ...datasetManifest, databases: { partition: library }, actions: [...datasetManifest.actions ?? [], probeAction] };
  registrations[index] = { ...original, manifest };
  const origStart = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, definition: Parameters<PluginHostExecutor["start"]>[0], context: Parameters<PluginHostExecutor["start"]>[1]) {
    if (definition.manifest.plugin_uuid !== datasetManifest.plugin_uuid) return origStart.call(this, definition, context);
    const inner = definition.start;
    definition.start = async sessionContext => {
      definition.start = inner;
      const contribution = await inner.call(definition, sessionContext);
      assert.equal(contribution.kind, "app");
      started(sessionContext);
      return { ...contribution, actions: [...contribution.actions ?? [], bindActionHandler(probeAction, body)] };
    };
    try { return await origStart.call(this, definition, context); }
    finally { definition.start = inner; }
  });
  t.after(() => { registrations[index] = original; });
  return manifest;
}
