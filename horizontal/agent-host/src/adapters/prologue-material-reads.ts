import { isDeepStrictEqual } from "node:util";
import { materialsActions, MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { knowledgeActions, KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionToolRefs } from "./prologue-action-tools.js";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Project only a completed content read of an exact frozen material. Never put general tool arguments in activity. */
export function roundMaterialReads(frozen: AgentFrozenStart) {
  const materials = frozen.text_materials.flatMap(item => [item, ...(item.overflow_materials ?? [])]);
  const tools = frozen.action_tools?.length ? actionToolRefs(frozen.action_tools) : undefined;
  type Receipt = Record<string, unknown>;
  type Match = (receipt: Receipt) => string | undefined;
  const pending = new Map<number, string | Match>();

  function materialRead(input: Receipt, receipt: Receipt): string | undefined {
    if (input.mode !== "text" || receipt.state !== "ok" || typeof receipt.text !== "string") return;
    const ref = record(input.ref);
    if (!ref) return;
    return materials.find(item => isDeepStrictEqual(item.material_ref, receipt.ref)
      && isDeepStrictEqual(item.material_ref?.subject, ref.subject) && isDeepStrictEqual(item.material_ref?.range, ref.range)
      && item.read_revision === receipt.read_revision)?.material_id;
  }

  function knowledgeRead(input: Receipt, receipt: Receipt): string | undefined {
    if (typeof receipt.text !== "string" || !receipt.subject || !receipt.revision) return;
    const matches = typeof input.subject === "string" ? input.subject === receipt.ref : isDeepStrictEqual(input.subject, receipt.subject);
    if (!matches) return;
    return materials.find(item => !item.material_ref?.range && isDeepStrictEqual(item.material_ref?.subject ?? item.subject, receipt.subject)
      && item.read_revision === receipt.revision)?.material_id;
  }

  return {
    start(sequence: number, name: string, args?: Receipt) {
      if (!args) return;
      if (name === ROUND_TEXT_READER) {
        const material = materials.find(item => item.material_id === args.id);
        if (material?.material_id) pending.set(sequence, material.material_id);
        return;
      }
      const gateway = name === GATEWAY_TOOLS.read;
      const action = gateway ? args : tools?.get(name);
      const input = gateway ? record(args.input) : args;
      if (!action || !input) return;
      if (action.provider_id === MATERIALS_PROVIDER_ID && action.capability_id === materialsActions.read.capability_id) {
        pending.set(sequence, receipt => materialRead(input, receipt));
      } else if (action.provider_id === KNOWLEDGE_PROVIDER_ID && action.capability_id === knowledgeActions.read.capability_id) {
        pending.set(sequence, receipt => knowledgeRead(input, receipt));
      }
    },
    finish(sequence: number, content: string, completed: boolean) {
      const read = pending.get(sequence);
      pending.delete(sequence);
      if (!read || !completed) return;
      if (typeof read === "string") return read;
      // Owner reads identify the exact reference and revision in their JSON receipt.
      try {
        const receipt = record(JSON.parse(content));
        return receipt && read(receipt);
      } catch { return; }
    },
  };
}
