import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object, arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
export const identity = { id } as const;
export const color = { ...text, pattern: "^#[0-9a-fA-F]{6}$" } as const;
export const outlineSlide = { ...object({ title: text, bullets: array(text), notes: text }), additionalProperties: false } as const;
export const slideFields = { id: text, ...outlineSlide.properties } as const;

export const createInput = object({ title: text }, []);
export type PptCreate = InferActionInput<typeof createInput>;
/**
 * `read_version` is the deck version the page or tool read; slides saved with it keep what was added or changed after it.
 * `edited` names the slides the person added or changed since that read; without it, every sent slide that differs counts.
 */
export const updateInput = object({ ...identity, read_version: version, edited: array(text), title: text, description: text, color_primary: color, color_background: color, color_text: color,
  /** In the order they stand here. */
  slides: { ...array(object(slideFields, [])), minItems: 1 } }, ["id"]);
export type PptUpdate = InferActionInput<typeof updateInput>;
