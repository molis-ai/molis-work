import { extractFencedMaterials } from "./fenced-materials.js";
import { directCallOf, platformPromptBody } from "./prompt-body.js";

// Project knowledge runs on the Home's configured model (specs/project-knowledge §5), apart from a fixture's foreground turn.
// The current Host sends its complete registered instruction as the system prompt and one piece's JSON as the user message. This is protocol
// shape matching, not caller authentication: an identical complete payload is indistinguishable. A quoted phrase is not enough.
const INSTRUCTION = platformPromptBody("knowledge.organize");

export function isKnowledgeOrganize(raw: string): boolean {
  try {
    const call = directCallOf(raw);
    if (!call?.system.startsWith(INSTRUCTION)) return false;
    const fenced = extractFencedMaterials(call.user);
    if (!fenced || call.user !== fenced.block) return false;
    const data = fenced.data as Record<string, unknown>;
    return !!data && typeof data === "object" && Object.keys(data).length === 4
      && typeof data.title === "string" && typeof data.summary === "string" && typeof data.text === "string"
      && Array.isArray(data.sections) && data.sections.every((section: unknown) => !!section && typeof section === "object"
        && Object.keys(section).length === 2 && "anchor" in section && typeof section.anchor === "string" && "title" in section && typeof section.title === "string");
  } catch { return false; }
}

/** A card the organizer accepts. */
export const organizedCard = JSON.stringify({ title: "夹具资料", brief: "夹具整理出的卡片。", keywords: [], sections: [] });

const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

/**
 * The card for the piece an organize request (`raw`, its JSON body) asks about, keeping the piece's own title as the instruction
 * asks of a clear one: a catalog a test reads after organizing still names each piece by it. The organizer's input is the
 * call's data, `{"title":…}`.
 */
export function organizedCardFor(raw: string): string {
  for (const text of strings(JSON.parse(raw))) {
    const data = extractFencedMaterials(text)?.data as { title?: unknown } | undefined;
    if (typeof data?.title === "string") return JSON.stringify({ ...JSON.parse(organizedCard), title: data.title });
  }
  return organizedCard;
}
