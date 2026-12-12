import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Only evidence belongs here. The Host handles a long request separately from the handoff or model's own wording. */
export function questionSource(source: "form-clarification" | "form-handoff", fields: object) {
  const materials = { ...fields, source };
  const text = promptCallData({ data: "", materials });
  if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return { materials };
  const title = source === "form-clarification" ? "Clarification questions and selected labels" : "Form handoff";
  return { materials: { source, material_id: source },
    text_materials: [{ material_id: source, title, text, delivery: "on-demand" as const }] };
}
