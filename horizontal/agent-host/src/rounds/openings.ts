import { createHash } from "node:crypto";
import type { ExactRef } from "@prologue/sdk";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What a round is told as it opens, beside its task, and the name each text has in the conversation. A conversation only grows until it is
 * compacted: a service reads at its cached price, and takes a model's own reasoning back, only as far as a request says what the last one
 * said. So every text has a name here and stays where it was said, and under a name the newest text holds: how things are now is given every
 * round, said again only when it changed, and said to hold no more once a round has nothing to give (`OPENING_NONE`), but not because it
 * could not be read (`unread`). What is true for good
 * (`told_once`) goes by its own words and is given in its round alone. Nothing is taken out because its round is over, except what was lent
 * to that round alone (`this_round_only`: an outside session's content, a terminal, words nobody saved). What has to vanish later is taken
 * out by its source (`quotes`).
 */
export const OPENING = {
  /** Where the conversation's plan stands. */ plan: "round:plan",
  /** The board as the round starts on it. */ board: "round:board",
  /** Which boards there are. */ boards: "round:boards",
  goal: "round:goal",
  /** Files the person put back by hand. */ rewinds: "round:rewinds",
} as const;

/** Ids of the materials the Host itself adds to a round, each at most once in it; `plugin` starts the id of each one a plugin's action gives. */
export const HOST_MATERIALS = { bindings: "method-bindings", questions: "subtask-questions", undone: "undone", plugin: "plugin-" } as const;

const NAME = /^[\w.:-]{1,64}$/;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * A material's name in the conversation is its id. One the runtime cannot take as a name goes by its digest, between how it starts and which
 * part of the text it is: what goes under an id is found by how its name starts.
 */
export function materialOpening(material_id: string): string {
  const name = `given:${material_id}`, [, id, part] = /^(.*?)(\.\d{1,4})?$/su.exec(material_id)!;
  return NAME.test(name) ? name : `given:${id!.slice(0, 12).replace(/[^\w.:-]/g, "-")}:${digest(id!).slice(0, 40)}${part ?? ""}`;
}

/**
 * Whether a name in the conversation is of what goes under an id: its text, or a part of it. What a plugin gives (`HOST_MATERIALS.plugin`) has no one
 * id: every one that starts so is under it.
 */
export function goesUnder(under: string, name: string): boolean {
  const whole = materialOpening(under);
  return name.startsWith(whole) && (under === HOST_MATERIALS.plugin || /^(\.\d{1,4})?$/u.test(name.slice(whole.length)));
}

/** What is told once goes by its own words, so the next of its kind does not take its place. */
export const recordOpening = (text: string): string => `record:${digest(text).slice(0, 40)}`;

/** One text as a round opened with it: where the runtime keeps it, and whose content it repeats. Without a name it was lent to that round alone. */
export interface ToldOpening { name?: string; /** True for good (`AgentTextMaterial.told_once`). */ once?: true; /** Given by whoever started that round (`AgentTextMaterial.stands`). */ stands?: true; /** `AgentTextMaterial.during_round`. */ during_round?: "archived" | "never"; digest: string; ref: ExactRef<"resource">; /** The text it only points to, by the id a round reads that by: kept for one that goes on from this round. */ whole?: { readonly id: string; readonly header: number; readonly ref: ExactRef<"resource"> }; quotes?: readonly MaterialRef[] }

/**
 * Data in a fence named by its own digest: the same data is the same bytes, so a text given again is known for the one already said, and
 * no text can hold the end of its own fence (S-13).
 */
export const fencedByDigest = (data: unknown, prefix = "MATERIALS_") => fencedMaterialText(data, prefix + sha256Json(data));
