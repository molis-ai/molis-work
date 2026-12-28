import type { PromptReplyLanguage } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { activeUiIntlLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SHELF_PLUGIN_ID, type ShelfItemKind, type ShelfMethodRecipe, type ShelfRecipeAvailability } from "./contract.js";

interface ButtonInstruction {
  readonly prompt_id: string;
  readonly reply_language: PromptReplyLanguage;
  readonly options?: readonly string[];
}

export type ShelfButton = Omit<ShelfRecipeAvailability<{ readonly key: string }>, "available" | "reason" | "recipe" | "requires_agent"> & (
  | {
    recipe: ShelfMethodRecipe; requires_agent: true; skill: SkillRef; instructions: readonly ButtonInstruction[];
    /**
     * The whole of `methods/<skill_id>.md` in the reader's language: what the person starts from when they change the action. Change the
     * two together.
     */
    method: { readonly key: string };
    /** What each choice asks for, told to the model beside the person's own words, which may not say it. */
    choice_meanings: Readonly<Record<string, string>>;
  }
  | { recipe: "extract_text"; requires_agent: false; skill: null; instructions: readonly [] }
);

// The methods are Shelf's own, listed by the Host as its content (`shelfMethods`).
const source = { kind: "plugin", plugin_id: SHELF_PLUGIN_ID } as const;
const TEXT: readonly ShelfItemKind[] = ["markdown", "text"];

/** Default bar order. Display words are Shelf locale keys. */
export const SHELF_BUTTONS: readonly ShelfButton[] = [
  {
    recipe: "summarize",
    skill: { source, skill_id: "summarize" },
    instructions: [{ prompt_id: "shelf.summarize", reply_language: "follow" }],
    method: { key: "shelf.recipe.summarize.method" },
    choice_meanings: {
      short: "One brief paragraph.",
      medium: "A few short paragraphs.",
      long: "A detailed summary with a section for each main theme.",
      outline: "An outline only, without paragraphs.",
    },
    label: { key: "shelf.recipe.summarize.title" },
    short_title: { key: "shelf.recipe.summarize.short-title" },
    blurb: { key: "shelf.recipe.summarize.description" },
    tone: "slate",
    accepts: ["pdf", "image", ...TEXT, "url", "website", "folder", "file"],
    output_file: "summary.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.summarize.choice-label" },
    choices: [
      { id: "short", title: { key: "shelf.recipe.summarize.choice.short" } },
      { id: "medium", title: { key: "shelf.recipe.summarize.choice.medium" } },
      { id: "long", title: { key: "shelf.recipe.summarize.choice.long" } },
      { id: "outline", title: { key: "shelf.recipe.summarize.choice.outline" } },
    ],
    default_choice: "medium",
  },
  {
    recipe: "extract_structure",
    skill: { source, skill_id: "extract-structure" },
    instructions: [
      { prompt_id: "shelf.extract-structure", reply_language: "follow", options: ["points", "todos"] },
      { prompt_id: "shelf.extract-structure.source", reply_language: "none", options: ["quotes", "json"] },
    ],
    method: { key: "shelf.recipe.extract-structure.method" },
    choice_meanings: {
      points: "The main points, as a Markdown list.",
      todos: "The action items, as a Markdown list.",
      quotes: "Quotations and figures in their original wording, in Markdown.",
      json: "The facts, as one JSON object.",
    },
    label: { key: "shelf.recipe.extract-structure.title" },
    short_title: { key: "shelf.recipe.extract-structure.short-title" },
    blurb: { key: "shelf.recipe.extract-structure.description" },
    tone: "blue",
    accepts: ["pdf", "image", ...TEXT, "website", "file"],
    output_file: "extracted.json",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.extract-structure.choice-label" },
    choices: [
      { id: "points", title: { key: "shelf.recipe.extract-structure.choice.points" } },
      { id: "todos", title: { key: "shelf.recipe.extract-structure.choice.todos" } },
      { id: "quotes", title: { key: "shelf.recipe.extract-structure.choice.quotes" } },
      { id: "json", title: { key: "shelf.recipe.extract-structure.choice.json" } },
    ],
    default_choice: "json",
  },
  {
    recipe: "extract_text",
    skill: null,
    instructions: [],
    label: { key: "shelf.recipe.extract-text.title" },
    short_title: { key: "shelf.recipe.extract-text.short-title" },
    blurb: { key: "shelf.recipe.extract-text.description" },
    tone: "clay",
    // A web page file is of the kind `text` and still has text to take out; what is text already is not (`unfit`).
    accepts: ["pdf", "image", "text", "file"],
    output_file: "pdf.md",
    needs_network: false,
    requires_agent: false,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.extract-text.choice-label" },
    choice_hint: { key: "shelf.recipe.extract-text.choice-hint" },
    choices: [{ id: "auto", title: { key: "shelf.recipe.extract-text.choice.auto" } }],
    default_choice: "auto",
  },
  {
    recipe: "translate",
    skill: { source, skill_id: "translate" },
    instructions: [{ prompt_id: "shelf.translate", reply_language: "none" }],
    method: { key: "shelf.recipe.translate.method" },
    choice_meanings: {
      zh: "Translate into Simplified Chinese.",
      en: "Translate into English.",
      ja: "Translate into Japanese.",
      ko: "Translate into Korean.",
    },
    label: { key: "shelf.recipe.translate.title" },
    short_title: { key: "shelf.recipe.translate.short-title" },
    blurb: { key: "shelf.recipe.translate.description" },
    tone: "blue",
    accepts: [...TEXT, "pdf", "website", "file"],
    output_file: "translated.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.translate.choice-label" },
    choice_hint: { key: "shelf.recipe.translate.choice-hint" },
    choices: [
      { id: "zh", title: { key: "shelf.recipe.translate.choice.zh" } },
      { id: "en", title: { key: "shelf.recipe.translate.choice.en" } },
      { id: "ja", title: { key: "shelf.recipe.translate.choice.ja" } },
      { id: "ko", title: { key: "shelf.recipe.translate.choice.ko" } },
    ],
    default_choice: "zh",
  },
  {
    recipe: "redact",
    skill: { source, skill_id: "redact" },
    // One instruction per scope: the model gets only the scope the person chose, never the other two to pick from.
    instructions: [
      { prompt_id: "shelf.redact.contact", reply_language: "none", options: ["contact"] },
      { prompt_id: "shelf.redact.ids", reply_language: "none", options: ["ids"] },
      { prompt_id: "shelf.redact.all", reply_language: "none", options: ["all"] },
    ],
    method: { key: "shelf.recipe.redact.method" },
    choice_meanings: {
      contact: "Redact contact details only: phone numbers, email addresses and postal addresses.",
      ids: "Redact only sums of money, identity document numbers, account numbers and similar identifiers. Times, dates, headcounts and numbers of things are not in the scope.",
      all: "Redact sensitive names, phone numbers, email addresses, secrets and sums of money. Times, dates, headcounts and numbers of things are not in the scope.",
    },
    label: { key: "shelf.recipe.redact.title" },
    short_title: { key: "shelf.recipe.redact.short-title" },
    blurb: { key: "shelf.recipe.redact.description" },
    tone: "clay",
    accepts: [...TEXT, "pdf", "website", "file"],
    output_file: "redacted.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.redact.choice-label" },
    choices: [
      { id: "contact", title: { key: "shelf.recipe.redact.choice.contact" }, hint: { key: "shelf.recipe.redact.scope.contact" } },
      { id: "ids", title: { key: "shelf.recipe.redact.choice.ids" }, hint: { key: "shelf.recipe.redact.scope.ids" } },
      { id: "all", title: { key: "shelf.recipe.redact.choice.all" }, hint: { key: "shelf.recipe.redact.scope.all" } },
    ],
    default_choice: "all",
  },
  {
    recipe: "to_markdown",
    skill: { source, skill_id: "to-markdown" },
    instructions: [{ prompt_id: "shelf.to-markdown", reply_language: "none" }],
    method: { key: "shelf.recipe.to-markdown.method" },
    choice_meanings: {
      structure: "Preserve the original structure.",
      body: "Convert only the body, without navigation, headers and footers.",
      toc: "Organize the content with clear headings and include a table of contents.",
    },
    label: { key: "shelf.recipe.to-markdown.title" },
    short_title: { key: "shelf.recipe.to-markdown.short-title" },
    blurb: { key: "shelf.recipe.to-markdown.description" },
    tone: "plum",
    accepts: ["pdf", "image", "url", ...TEXT, "website", "file"],
    output_file: "converted.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: { key: "shelf.recipe.to-markdown.choice-label" },
    choices: [
      { id: "structure", title: { key: "shelf.recipe.to-markdown.choice.structure" } },
      { id: "body", title: { key: "shelf.recipe.to-markdown.choice.body" } },
      { id: "toc", title: { key: "shelf.recipe.to-markdown.choice.toc" } },
    ],
    default_choice: "structure",
  },
  {
    recipe: "combine",
    skill: { source, skill_id: "combine" },
    instructions: [{ prompt_id: "shelf.combine", reply_language: "follow" }],
    method: { key: "shelf.recipe.combine.method" },
    choice_meanings: {
      page: "About one page.",
      full: "A complete document with the relevant content of every source.",
    },
    label: { key: "shelf.recipe.combine.title" },
    short_title: { key: "shelf.recipe.combine.short-title" },
    blurb: { key: "shelf.recipe.combine.description" },
    tone: "ochre",
    accepts: ["pdf", "image", ...TEXT, "url", "website", "folder", "file"],
    output_file: "brief.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 2,
    choice_label: { key: "shelf.recipe.combine.choice-label" },
    choices: [
      { id: "page", title: { key: "shelf.recipe.combine.choice.page" } },
      { id: "full", title: { key: "shelf.recipe.combine.choice.full" } },
    ],
    default_choice: "full",
  },
];

/** The choice an action stands on until the person picks one: a translation goes into the reader's own language, when it is on the list. */
export function defaultChoice(button: ShelfButton): string {
  const reader = button.recipe === "translate" ? activeUiIntlLocale()?.split("-")[0] : undefined;
  return button.choices.find(choice => choice.id === reader)?.id ?? button.default_choice;
}
