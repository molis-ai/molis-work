import { extractFencedMaterials } from "./fenced-materials.js";
import { directCallOf, platformPromptBody } from "./prompt-body.js";

// Background memory extraction runs on the Home's configured model after a completed turn (sweep-07 / P1-21).
// The Host sends its complete registered instruction (memory.extract) as the system prompt and one fenced JSON payload as the user message.
// Like isKnowledgeOrganize, this is protocol shape matching rather than caller authentication: quoted phrases are not matched.
const INSTRUCTION = platformPromptBody("memory.extract");

const ALLOWED_KEYS = new Set(["sources", "earlier", "existing", "destinations", "cards"]);

/** Empty valid extraction answer for tests that script foreground turns rather than background memory learning. */
export const MEMORY_EXTRACT_EMPTY = JSON.stringify({ drafts: [] });

export function isMemoryExtract(raw: string): boolean {
  try {
    const call = directCallOf(raw);
    if (!call?.system.startsWith(INSTRUCTION)) return false;
    const fenced = extractFencedMaterials(call.user);
    if (!fenced || call.user !== fenced.block) return false;
    const data = fenced.data as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    if (!Object.keys(data).every(key => ALLOWED_KEYS.has(key))) return false;
    return Array.isArray(data.sources) && data.sources.every((source: unknown) => !!source && typeof source === "object"
        && typeof (source as { id?: unknown }).id === "string" && typeof (source as { text?: unknown }).text === "string")
      && Array.isArray(data.destinations) && data.destinations.every((dest: unknown) => !!dest && typeof dest === "object"
        && !!(dest as { slots?: unknown }).slots && typeof (dest as { slots?: unknown }).slots === "object");
  } catch { return false; }
}

// Upkeep asks its questions once a Home is back after more than a day, or was never tidied: soon after a restart, in the middle of whatever the test does then.
const NIGHT: readonly (readonly [string, object])[] = [["memory.tidy", { duplicates: [], conflicts: [] }], ["memory.patterns", { patterns: [], file: [], new_cards: [] }], ["memory.renames", {}], ["memory.matter", { accounts: [] }]];
const NOTHING = NIGHT.map(([id, found]) => [platformPromptBody(id), JSON.stringify(found)] as const);
/** The answer with nothing found to a question of upkeep's; undefined: it is none of those. */
export function memoryUpkeepNothing(raw: string): string | undefined {
  try { const system = directCallOf(raw)?.system; return system === undefined ? undefined : NOTHING.find(([body]) => system.startsWith(body))?.[1]; } catch { return undefined; }
}
