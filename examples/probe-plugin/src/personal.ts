// Compiled as the probe package's plugin.ts, only in the test's copy of the build.
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindActionHandler, createActionDefinition, objectSchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { probeManifest } from "./manifest.js";
import { service, serviceCalls } from "./service.js";

const input = objectSchema({});
const read = createActionDefinition<InferActionInput<typeof input>, { ready: boolean }>("probe.service.read", "query", {
  title: "Check notebook", description: "Check the notebook service", audiences: ["user"], subject_kinds: [],
  permissions: [], input_schema: input, output_schema: objectSchema({ ready: { type: "boolean" } }),
});

export function createProbePlugin(): PluginDefinition {
  const { plugin_uuid, publisher, entrypoints, name, name_text, ui } = probeManifest;
  const manifest: PluginManifest = { plugin_uuid, publisher, entrypoints, name, name_text, ui: { locales: ui.locales, contributions: [] },
    permissions: [{ permission: "sources:pull_public_feed", reason: "读取你选择的公开笔记", reason_text: { key: "probe.read" } }], runtime: { scope: "home" }, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ...service, actions: [read] };
  return { manifest, async start() {
    return { ...serviceCalls(manifest), actions: [bindActionHandler(read, () => ({ ready: true }))] };
  } };
}
