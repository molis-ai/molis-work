import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostTextGeneration, hostTextOrigin, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { ASSISTANT_INTRODUCTION } from "../agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";

/** One note of what the person said of themselves, and the passage of their own words it rests on. */
export interface IntroductionNote { readonly text: string; readonly said: string }

const NOTES_SCHEMA = { type: "object", additionalProperties: false, required: ["notes"], properties: { notes: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "said"],
  properties: { text: { type: "string", description: "The note" }, said: { type: "string", description: "The passage it rests on, copied word for word" } } } } } } as const;

/**
 * The person's introduction taken apart by the text model (117-6). Null without a model or an answer. A note whose passage they did not say is left
 * out, so what is kept of them is always something they said; none may be left. `all`: with one left out there is none, for when nobody is there to
 * see what is missing.
 */
export async function introductionNotes(home: string, introduction: string, signal: AbortSignal, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home }),
  { beforeDispatch, all }: { beforeDispatch?: (() => void | Promise<void>) | undefined; all?: true } = {}): Promise<readonly IntroductionNote[] | null> {
  const generate = generation();
  if (!generate) return null;
  const prompt = materialPrompt(home, ASSISTANT_INTRODUCTION, fencedMaterials({ introduction }, `INTRODUCTION_${randomUUID().replaceAll("-", "")}`));
  const result = await generate(prompt.user, promptRequest(prompt, { signal, maxOutputTokens: "model-window", structured: { name: "introduction_notes", schema: NOTES_SCHEMA }, ...(beforeDispatch ? { beforeDispatch } : {}),
    origin: hostTextOrigin({ actor_id: LOCAL_PERSON_ACTOR_ID }) }));
  result.validateResult();
  signal.throwIfAborted();
  const { notes } = (result.structured ?? {}) as { notes?: readonly Partial<IntroductionNote>[] };
  if (!Array.isArray(notes)) return null;
  const kept = (notes as readonly Partial<IntroductionNote>[]).flatMap(({ text, said }) => typeof text === "string" && text.trim() && typeof said === "string" && said.trim() && introduction.includes(said.trim())
    ? [{ text: text.trim(), said: said.trim() }] : []);
  return all && kept.length < notes.length ? [] : kept;
}
