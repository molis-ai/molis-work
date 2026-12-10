import readNativeMarkdown from "../native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt, type PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ShelfRecipeId } from "../contract.js";
import { SHELF_RECIPES } from "../index.js";
import { SHELF_PLUGIN_ID } from "./manifest.js";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


const recipePromptVersions: Readonly<Record<string, number>> = {
  "shelf.summarize.short": 2,
  "shelf.summarize.medium": 2,
  "shelf.summarize.long": 2,
  "shelf.summarize.outline": 2,
  "shelf.extract-structure.points": 2,
  "shelf.extract-structure.todos": 2,
  "shelf.extract-structure.quotes": 2,
  "shelf.extract-structure.json": 3,
  "shelf.translate.zh": 2,
  "shelf.translate.en": 2,
  "shelf.translate.ja": 2,
  "shelf.translate.ko": 2,
  "shelf.redact.contact": 2,
  "shelf.redact.ids": 2,
  "shelf.redact.all": 2,
  "shelf.to-markdown.structure": 2,
  "shelf.to-markdown.body": 2,
  "shelf.to-markdown.toc": 2,
  "shelf.combine.page": 2,
  "shelf.combine.full": 2,
};
const recipePlace = (recipeKey: string, fallback: string): readonly PromptPlaceText[] => [{
  key: "shelf.agent-prompt.used-by-recipe",
  args: [{ name: "recipe", kind: "ref", ref: { key: recipeKey } }],
  fallback,
}];

export const SHELF_INSTRUCTIONS: readonly InstructionPrompt[] = [
  ...SHELF_RECIPES.filter(recipe => recipe.requires_agent).flatMap(recipe => recipe.choices.map(choice => {
    const slug = recipe.recipe.replaceAll("_", "-");
    const promptId = `shelf.${slug}.${choice.id}`;
    return defineInstructionPrompt({
      owner_id: SHELF_PLUGIN_ID, prompt_id: promptId, version: recipePromptVersions[promptId]!,
      title: `${recipe.label} · ${choice.title}`, purpose: recipe.blurb,
      used_by: recipePlace(`shelf.recipe.${slug}.title`, recipe.label),
      ...promptBody(promptId),
    });
  })),
  defineInstructionPrompt({ owner_id: SHELF_PLUGIN_ID, prompt_id: "shelf.shortcut", version: 2,
    title: "置物架快捷动作", purpose: "按用户选择的快捷动作处理材料",
    used_by: recipePlace("shelf.recipe.shortcut.title", "快捷动作"),
    ...promptBody("shelf.shortcut") }),
];
export function shelfInstruction(recipe: Exclude<ShelfRecipeId, "extract_text">, optionId: string | null): InstructionPrompt {
  const id = recipe === "shortcut" ? "shelf.shortcut" : `shelf.${recipe.replaceAll("_", "-")}.${optionId}`;
  const prompt = SHELF_INSTRUCTIONS.find(item => item.prompt_id === id);
  if (!prompt) throw new Error("Shelf 指令不存在");
  return prompt;
}
