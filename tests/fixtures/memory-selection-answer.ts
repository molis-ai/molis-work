import { extractFencedMaterials } from "./fenced-materials.js";

/** Distinguish the round's selection request from its normal conversation in scripted providers. */
export function memorySelectionAnswer(request: { messages?: readonly { content?: string | readonly { type?: string; text?: string }[] }[] }) {
  for (const message of request.messages ?? []) {
    const content = message.content;
    const texts = typeof content === "string" ? [content] : (content ?? []).flatMap(block => block.text ?? []);
    for (const text of texts) {
      const data = extractFencedMaterials(text)?.data as { candidates?: Array<{ position: number }> } | undefined;
      if (Array.isArray(data?.candidates)) return { positions: data.candidates.map(candidate => candidate.position) };
    }
  }
  return undefined;
}
