import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";

/**
 * The Host supplies the role and resolves any instruction. This envelope carries only the source and its data, in a fence named by the
 * data's own digest: the same data is the same bytes, so the Host need not say again what the conversation was already told.
 */
export function codingData(source: string, data: unknown): MaterialText {
  const all = { source, data };
  return fencedMaterialText(all, "MATERIALS_" + sha256Json(all));
}
