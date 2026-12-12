import { KNOWLEDGE_ORGANIZE } from "../../apps/local-host/dist/agent-definitions/system-prompts.js";
import { composeInstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fenced-materials.js";
import { onlyAnswerTool } from "./structured-answer-request.js";

// Match the entire shipped request in any locale. A foreground task can quote an instruction or its materials.
const bodies = [KNOWLEDGE_ORGANIZE.body, ...Object.values(KNOWLEDGE_ORGANIZE.body_by_locale ?? {})];

export function isKnowledgeOrganize(raw: string): boolean {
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
    const fenced = extractFencedMaterials(content);
    if (!fenced || !bodies.some(body => composeInstructedPrompt(body, fenced.block) === content)) return false;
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
 * asks of a clear one: a catalog a test reads after organizing still names each piece by it. The organizer's input follows the
 * instruction as `{"title":…}`.
 */
export function organizedCardFor(raw: string): string {
  for (const text of strings(JSON.parse(raw))) {
    const data = extractFencedMaterials(text)?.data as { title?: unknown } | undefined;
    if (typeof data?.title === "string") return JSON.stringify({ ...JSON.parse(organizedCard), title: data.title });
  }
  return organizedCard;
}
