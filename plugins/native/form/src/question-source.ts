import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";

/** The same source travels inline or as one complete, call-scoped material. The Host supplies the reader's instructions. */
export function questionSource(source: "form-request" | "form-handoff", fields: object) {
  const materials = { ...fields, source };
  const text = promptCallData({ data: "", materials });
  if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return { materials };
  const title = source === "form-request" ? "Form request and answers" : "Form handoff";
  return { materials: { source, material_id: source },
    text_materials: [{ material_id: source, title, text, delivery: "on-demand" as const }] };
}
