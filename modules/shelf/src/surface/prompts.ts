import type { PromptDeclaration, PromptPlaceText, PromptReplyLanguage } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ShelfRecipeId } from "../contract.js";
import { SHELF_RECIPES } from "../index.js";

const usedBy = (recipeKey: string): readonly PromptPlaceText[] => [{
  key: "shelf.agent-prompt.used-by-recipe",
  args: [{ name: "recipe", kind: "ref", ref: { key: recipeKey } }],
}];

/**
 * A recipe that writes something new for the person does it in their language. One that carries the material over (a redaction, a change of
 * format, quotations, data) keeps the material's, and a translation names its own.
 */
const KEEPS_LANGUAGE: ReadonlySet<string> = new Set(["shelf.extract-structure.quotes", "shelf.extract-structure.json"]);
const KEEPING_RECIPES: ReadonlySet<ShelfRecipeId> = new Set(["translate", "redact", "to_markdown"]);

function declare(prompt_id: string, reply_language: PromptReplyLanguage, recipeKey: string): PromptDeclaration {
  const words = `shelf.agent-prompt.${prompt_id.replaceAll(".", "-")}`;
  return { prompt_id, kind: "instruction", class: "editable", reply_language, title: { key: `${words}.title` }, purpose: { key: `${words}.purpose` }, used_by: usedBy(recipeKey) };
}

/** What each recipe that asks a model tells it, as Shelf's Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const shelfPrompts: readonly PromptDeclaration[] = [
  ...SHELF_RECIPES.filter(recipe => recipe.requires_agent).flatMap(recipe => recipe.choices.map(choice => {
    const id = shelfPromptId(recipe.recipe as Exclude<ShelfRecipeId, "extract_text">, choice.id);
    return declare(id, KEEPING_RECIPES.has(recipe.recipe) || KEEPS_LANGUAGE.has(id) ? "none" : "follow", `shelf.recipe.${recipe.recipe.replaceAll("_", "-")}.title`);
  })),
  declare("shelf.shortcut", "follow", "shelf.recipe.shortcut.title"),
];

export function shelfPromptId(recipe: Exclude<ShelfRecipeId, "extract_text">, optionId: string | null): string {
  return recipe === "shortcut" ? "shelf.shortcut" : `shelf.${recipe.replaceAll("_", "-")}.${optionId}`;
}
