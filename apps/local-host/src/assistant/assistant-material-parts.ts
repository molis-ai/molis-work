import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** The most UTF-16 units one material part carries: with its header it stays inside the runtime's 20,000 per material. */
export const MATERIAL_PART_UNITS = 18_000;

/**
 * `text` in parts of at most `size` UTF-16 units, cut only between whole characters: a 🟢 (two units) that would straddle a
 * boundary goes whole into the next part. Every part decodes on its own and the parts joined in order are `text` exactly. An
 * empty text is one empty part; `size` is at least 2. Ordinary rounds and comment-thread rounds both split their materials here.
 */
export function materialParts(text: string, size = MATERIAL_PART_UNITS): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    const part = cutHead(text.slice(at, at + size + 1), size) || text.slice(at, at + size);
    parts.push(part);
    at += part.length;
  }
  return parts.length ? parts : [""];
}

/** A long text as the materials the runtime accepts (each at most 20,000 UTF-16 units with its header), whole characters per part, numbered when there are several. */
export function chunked(base: Pick<AgentTextMaterial, "title">, id: string, text: string): AgentTextMaterial[] {
  const parts = materialParts(text);
  return parts.map((part, index) => ({ material_id: parts.length === 1 ? id : `${id}.${index + 1}`,
    title: parts.length === 1 ? base.title : `${base.title}（${index + 1}/${parts.length}）`, text: part }));
}

/** Keep short sources inline. Longer originals stay available to this run through its scoped reader. */
export function roundTextMaterial(material_id: string, title: string, text: string, remaining = MATERIAL_PART_UNITS): AgentTextMaterial {
  if (title.length <= 2000 && JSON.stringify({ title, material_id }).length + 2 + text.length <= remaining) return { material_id, title, text };
  return { material_id, title, text, read_by_range: true, delivery: "on-demand", total_chars: text.length, delivered_chars: 0 };
}
