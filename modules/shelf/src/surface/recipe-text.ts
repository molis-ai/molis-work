import type { ShelfRecipeId } from "../contract.js";

const RECIPE_KEYS = {
  combine: {
    "choice-label": "shelf.recipe.combine.choice-label",
    "choice.full": "shelf.recipe.combine.choice.full",
    "choice.page": "shelf.recipe.combine.choice.page",
    description: "shelf.recipe.combine.description",
    "short-title": "shelf.recipe.combine.short-title",
    title: "shelf.recipe.combine.title",
  },
  extract_structure: {
    "choice-label": "shelf.recipe.extract-structure.choice-label",
    "choice.json": "shelf.recipe.extract-structure.choice.json",
    "choice.points": "shelf.recipe.extract-structure.choice.points",
    "choice.quotes": "shelf.recipe.extract-structure.choice.quotes",
    "choice.todos": "shelf.recipe.extract-structure.choice.todos",
    description: "shelf.recipe.extract-structure.description",
    "short-title": "shelf.recipe.extract-structure.short-title",
    title: "shelf.recipe.extract-structure.title",
  },
  extract_text: {
    "choice-hint": "shelf.recipe.extract-text.choice-hint",
    "choice-label": "shelf.recipe.extract-text.choice-label",
    "choice.auto": "shelf.recipe.extract-text.choice.auto",
    description: "shelf.recipe.extract-text.description",
    "short-title": "shelf.recipe.extract-text.short-title",
    title: "shelf.recipe.extract-text.title",
  },
  redact: {
    "choice-label": "shelf.recipe.redact.choice-label",
    "choice.all": "shelf.recipe.redact.choice.all",
    "choice.contact": "shelf.recipe.redact.choice.contact",
    "choice.ids": "shelf.recipe.redact.choice.ids",
    description: "shelf.recipe.redact.description",
    "short-title": "shelf.recipe.redact.short-title",
    title: "shelf.recipe.redact.title",
  },
  shortcut: {},
  summarize: {
    "choice-label": "shelf.recipe.summarize.choice-label",
    "choice.long": "shelf.recipe.summarize.choice.long",
    "choice.medium": "shelf.recipe.summarize.choice.medium",
    "choice.outline": "shelf.recipe.summarize.choice.outline",
    "choice.short": "shelf.recipe.summarize.choice.short",
    description: "shelf.recipe.summarize.description",
    "short-title": "shelf.recipe.summarize.short-title",
    title: "shelf.recipe.summarize.title",
  },
  to_markdown: {
    "choice-label": "shelf.recipe.to-markdown.choice-label",
    "choice.body": "shelf.recipe.to-markdown.choice.body",
    "choice.structure": "shelf.recipe.to-markdown.choice.structure",
    "choice.toc": "shelf.recipe.to-markdown.choice.toc",
    description: "shelf.recipe.to-markdown.description",
    "short-title": "shelf.recipe.to-markdown.short-title",
    title: "shelf.recipe.to-markdown.title",
  },
  translate: {
    "choice-hint": "shelf.recipe.translate.choice-hint",
    "choice-label": "shelf.recipe.translate.choice-label",
    "choice.en": "shelf.recipe.translate.choice.en",
    "choice.ja": "shelf.recipe.translate.choice.ja",
    "choice.ko": "shelf.recipe.translate.choice.ko",
    "choice.zh": "shelf.recipe.translate.choice.zh",
    description: "shelf.recipe.translate.description",
    "short-title": "shelf.recipe.translate.short-title",
    title: "shelf.recipe.translate.title",
  },
} as const satisfies Record<ShelfRecipeId, Record<string, string>>;

export function shelfRecipeText(
  readText: (key: string, values?: Record<string, string | number>) => string,
  recipe: ShelfRecipeId,
  field: string,
  original: string,
): string {
  const fields: Readonly<Record<string, string>> = RECIPE_KEYS[recipe];
  const key = Object.hasOwn(fields, field) ? fields[field] : undefined;
  return key ? readText(key) : original;
}
