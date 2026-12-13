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

const PROMPT_TEXT: Readonly<Record<string, readonly [string, string]>> = {
  "shelf.summarize.short": ["shelf.agent-prompt.shelf-summarize-short.title", "shelf.agent-prompt.shelf-summarize-short.purpose"],
  "shelf.summarize.medium": ["shelf.agent-prompt.shelf-summarize-medium.title", "shelf.agent-prompt.shelf-summarize-medium.purpose"],
  "shelf.summarize.long": ["shelf.agent-prompt.shelf-summarize-long.title", "shelf.agent-prompt.shelf-summarize-long.purpose"],
  "shelf.summarize.outline": ["shelf.agent-prompt.shelf-summarize-outline.title", "shelf.agent-prompt.shelf-summarize-outline.purpose"],
  "shelf.extract-structure.points": ["shelf.agent-prompt.shelf-extract-structure-points.title", "shelf.agent-prompt.shelf-extract-structure-points.purpose"],
  "shelf.extract-structure.todos": ["shelf.agent-prompt.shelf-extract-structure-todos.title", "shelf.agent-prompt.shelf-extract-structure-todos.purpose"],
  "shelf.extract-structure.quotes": ["shelf.agent-prompt.shelf-extract-structure-quotes.title", "shelf.agent-prompt.shelf-extract-structure-quotes.purpose"],
  "shelf.extract-structure.json": ["shelf.agent-prompt.shelf-extract-structure-json.title", "shelf.agent-prompt.shelf-extract-structure-json.purpose"],
  "shelf.translate.zh": ["shelf.agent-prompt.shelf-translate-zh.title", "shelf.agent-prompt.shelf-translate-zh.purpose"],
  "shelf.translate.en": ["shelf.agent-prompt.shelf-translate-en.title", "shelf.agent-prompt.shelf-translate-en.purpose"],
  "shelf.translate.ja": ["shelf.agent-prompt.shelf-translate-ja.title", "shelf.agent-prompt.shelf-translate-ja.purpose"],
  "shelf.translate.ko": ["shelf.agent-prompt.shelf-translate-ko.title", "shelf.agent-prompt.shelf-translate-ko.purpose"],
  "shelf.redact.contact": ["shelf.agent-prompt.shelf-redact-contact.title", "shelf.agent-prompt.shelf-redact-contact.purpose"],
  "shelf.redact.ids": ["shelf.agent-prompt.shelf-redact-ids.title", "shelf.agent-prompt.shelf-redact-ids.purpose"],
  "shelf.redact.all": ["shelf.agent-prompt.shelf-redact-all.title", "shelf.agent-prompt.shelf-redact-all.purpose"],
  "shelf.to-markdown.structure": ["shelf.agent-prompt.shelf-to-markdown-structure.title", "shelf.agent-prompt.shelf-to-markdown-structure.purpose"],
  "shelf.to-markdown.body": ["shelf.agent-prompt.shelf-to-markdown-body.title", "shelf.agent-prompt.shelf-to-markdown-body.purpose"],
  "shelf.to-markdown.toc": ["shelf.agent-prompt.shelf-to-markdown-toc.title", "shelf.agent-prompt.shelf-to-markdown-toc.purpose"],
  "shelf.combine.page": ["shelf.agent-prompt.shelf-combine-page.title", "shelf.agent-prompt.shelf-combine-page.purpose"],
  "shelf.combine.full": ["shelf.agent-prompt.shelf-combine-full.title", "shelf.agent-prompt.shelf-combine-full.purpose"],
  "shelf.shortcut": ["shelf.agent-prompt.shelf-shortcut.title", "shelf.agent-prompt.shelf-shortcut.purpose"],
} as const;

const RECIPE_TITLES = {
  combine: "shelf.recipe.combine.title",
  extract_structure: "shelf.recipe.extract-structure.title",
  extract_text: "shelf.recipe.extract-text.title",
  redact: "shelf.recipe.redact.title",
  summarize: "shelf.recipe.summarize.title",
  to_markdown: "shelf.recipe.to-markdown.title",
  translate: "shelf.recipe.translate.title",
  shortcut: "shelf.recipe.shortcut.title",
} as const;

function declare(prompt_id: string, reply_language: PromptReplyLanguage, recipeKey: string): PromptDeclaration {
  const [title, purpose] = PROMPT_TEXT[prompt_id]!;
  return { prompt_id, kind: "instruction", class: "editable", reply_language, title: { key: title }, purpose: { key: purpose }, used_by: usedBy(recipeKey) };
}

/** What each recipe that asks a model tells it, as Shelf's Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const SHELF_PREAMBLE = "shelf.preamble";
export const SHELF_COMBINE = "shelf.combine";

export const shelfPrompts: readonly PromptDeclaration[] = [
  { prompt_id: SHELF_PREAMBLE, kind: "instruction", class: "internal", reply_language: "none",
    title: { literal: "Shelf source handling" }, purpose: { literal: "Keep the source intact and return only the deliverable." } },
  { prompt_id: SHELF_COMBINE, kind: "instruction", class: "internal", reply_language: "none",
    title: { literal: "Combine materials" }, purpose: { literal: "Combine sources at the requested length without losing attribution." } },
  ...SHELF_RECIPES.filter(recipe => recipe.requires_agent).flatMap(recipe => recipe.choices.map(choice => {
    const id = shelfPromptId(recipe.recipe as Exclude<ShelfRecipeId, "extract_text">, choice.id);
    return declare(id, KEEPING_RECIPES.has(recipe.recipe) || KEEPS_LANGUAGE.has(id) ? "none" : "follow", RECIPE_TITLES[recipe.recipe]);
  })),
  declare("shelf.shortcut", "follow", RECIPE_TITLES.shortcut),
];

export function shelfPromptId(recipe: Exclude<ShelfRecipeId, "extract_text">, optionId: string | null): string {
  return recipe === "shortcut" ? "shelf.shortcut" : `shelf.${recipe.replaceAll("_", "-")}.${optionId}`;
}
