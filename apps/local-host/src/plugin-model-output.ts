import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";

/** In-process plugins can reuse their request while the action client is still looking up the provider. */
export function snapshotDraftInput<T>(reference: ActionReference, input: T): T {
  if (reference.capability_id !== agentHostCapabilities.draftText.capability_id || !isRecord(input)) return input;
  return { ...input, ...(isRecord(input.output) && { output: structuredClone(input.output) }) };
}

/** Both plugin model entry points use Prologue's local check and the same default provider-facing name (#2855). */
export function pluginModelStructure(output: PluginModelSchemaOutput): PrologueStructuredRequest {
  return { mode: "local", name: output.name ?? "plugin_output", schema: output.schema };
}

/** Only an absent checked value signals a mismatch. JSON null is a valid answer (decision 70). */
export function pluginModelValue(structured: PrologueStructuredRequest | undefined, value: unknown): Pick<PluginModelResult, "value" | "json_invalid"> {
  if (!structured) return {};
  return value === undefined ? { json_invalid: true } : { value };
}
