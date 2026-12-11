import { readFileSync } from "node:fs";
import { extractFencedMaterials } from "./fenced-materials.js";
import { onlyAnswerTool } from "./structured-answer-request.js";

// Background memory extraction runs on the Home's configured model after a completed turn (sweep-07 / P1-21).
// The Host sends its complete registered instruction (memory.extract) and one fenced JSON payload in a single user message.
// Like isKnowledgeOrganize, this is protocol shape matching rather than caller authentication: quoted phrases are not matched.
const INSTRUCTIONS = [
  readFileSync(new URL("../../apps/local-host/prompts/memory.extract.md", import.meta.url), "utf8").trim() + "\n\n",
  readFileSync(new URL("../../apps/local-host/prompts/memory.extract.en.md", import.meta.url), "utf8").trim() + "\n\n",
] as const;

const ALLOWED_KEYS = new Set(["work_title", "sources", "existing", "pending", "destinations"]);

/** Empty valid extraction answer for tests that script foreground turns rather than background memory learning. */
export const MEMORY_EXTRACT_EMPTY = JSON.stringify({ drafts: [] });

export function isMemoryExtract(raw: string): boolean {
  try {
    const body = JSON.parse(raw);
    if (!body || body.system !== undefined || body.instructions !== undefined || !onlyAnswerTool(body.tools)
      || !Array.isArray(body.messages) || body.messages.length !== 1) return false;
    const message = body.messages[0];
    if (message?.role !== "user") return false;
    // Anthropic prompt caching represents the same text as a single text block with cache_control.
    const content = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) && message.content.length === 1 && message.content[0]?.type === "text" ? message.content[0].text : undefined;
    if (typeof content !== "string") return false;
    const prefix = INSTRUCTIONS.find(instruction => content.startsWith(instruction));
    if (!prefix) return false;
    const payload = content.slice(prefix.length);
    const fenced = extractFencedMaterials(payload);
    if (!fenced || payload !== fenced.block) return false;
    const data = fenced.data as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    if (!Object.keys(data).every(key => ALLOWED_KEYS.has(key))) return false;
    return ("work_title" in data) && (data.work_title === null || typeof data.work_title === "string")
      && Array.isArray(data.sources) && data.sources.every((source: unknown) => !!source && typeof source === "object"
        && typeof (source as { id?: unknown }).id === "string" && typeof (source as { text?: unknown }).text === "string")
      && Array.isArray(data.destinations) && data.destinations.every((dest: unknown) => !!dest && typeof dest === "object"
        && typeof (dest as { scope?: unknown }).scope === "string"
        && !!(dest as { slots?: unknown }).slots && typeof (dest as { slots?: unknown }).slots === "object");
  } catch { return false; }
}
