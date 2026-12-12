// Compiled as the probe package's plugin.ts, only in the test's copy of the build.
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindActionHandler, createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { probeManifest } from "./manifest.js";
import { service, serviceCalls } from "./service.js";

const read = createActionDefinition<Record<string, never>, { ready: boolean }>("probe.service.read", "query", {
  title: "Check notebook", description: "Check the notebook service", audiences: ["user"], subject_kinds: [],
  permissions: [], input_schema: objectSchema({}), output_schema: objectSchema({ ready: { type: "boolean" } }),
});

export function createProbePlugin(): PluginDefinition {
  const { plugin_uuid, publisher, entrypoints, name, name_text, ui } = probeManifest;
  const manifest: PluginManifest = { plugin_uuid, publisher, entrypoints, name, name_text, ui: { locales: ui.locales, contributions: [] },
    permissions: [], runtime: { scope: "home" }, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ...service, actions: [read] };
  return { manifest, async start() {
    return { ...serviceCalls(manifest), actions: [bindActionHandler(read, () => ({ ready: true }))] };
  } };
}
