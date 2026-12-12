import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** The Host supplies the role and resolves any instruction. This envelope carries only the source and its data. */
export function codingData(source: string, data: unknown): string {
  return fencedMaterials({ source, data }, globalThis.crypto.randomUUID());
}
