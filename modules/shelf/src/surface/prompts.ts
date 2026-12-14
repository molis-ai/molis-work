import type { PromptDeclaration, PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { SHELF_BUTTONS } from "../buttons.js";

const usedBy = (label: { readonly key: string }): readonly PromptPlaceText[] => [{
  key: "shelf.agent-prompt.used-by-recipe",
  args: [{ name: "recipe", kind: "ref", ref: label }],
}];

export const SHELF_PREAMBLE = "shelf.preamble";

export const shelfPrompts: readonly PromptDeclaration[] = [
  { prompt_id: SHELF_PREAMBLE, kind: "instruction", class: "internal", reply_language: "none",
    title: { literal: "Shelf source handling" }, purpose: { literal: "Keep the source intact and return only the deliverable." } },
  ...SHELF_BUTTONS.filter(button => button.requires_agent).flatMap(button =>
    button.instructions.map(({ prompt_id, reply_language, title }): PromptDeclaration => ({
      prompt_id, kind: "instruction", class: "editable", reply_language, skills: [button.skill],
      title: title ?? button.label, purpose: button.blurb, used_by: usedBy(button.label),
    }))),
  { prompt_id: "shelf.shortcut", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "shelf.agent-prompt.shelf-shortcut.title" }, purpose: { key: "shelf.agent-prompt.shelf-shortcut.purpose" },
    used_by: usedBy({ key: "shelf.recipe.shortcut.title" }) },
];
