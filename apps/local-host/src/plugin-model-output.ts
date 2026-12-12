import { compileActionSchema } from "@molis-ai/molis-work-kernel";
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

// The SDK supports primitive enum members. JSON Schema also permits arrays and objects, compared by value.
function includesCompositeChoice(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(includesCompositeChoice);
  if (!isRecord(node)) return false;
  return (Array.isArray(node.enum) && node.enum.some(item => typeof item === "object" && item !== null))
    || Object.values(node).some(includesCompositeChoice);
}

/** Both plugin model entry points ask the same way (decision Q7, routed by the Agent Host) under the same default provider-facing name. */
export function pluginModelStructure(output: PluginModelSchemaOutput): PrologueStructuredRequest {
  const request = { name: output.name ?? "plugin_output", schema: output.schema };
  if (!includesCompositeChoice(output.schema)) return request;
  const validate = compileActionSchema(output.schema);
  return { ...request, accepts: value => validate(value) === true };
}

/** Only an absent checked value signals a mismatch. JSON null is a valid answer (decision 70). */
export function pluginModelValue(structured: PrologueStructuredRequest | undefined, value: unknown): Pick<PluginModelResult, "value" | "json_invalid"> {
  if (!structured) return {};
  return value === undefined ? { json_invalid: true } : { value };
}
