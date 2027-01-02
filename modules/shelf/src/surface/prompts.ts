import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { SHELF_BUTTONS } from "../buttons.js";
import { methodBody } from "../native-markdown.js";

export const SHELF_PREAMBLE = "shelf.preamble";

/** The request is fixed, or an action the person wrote down before: nothing is said to the AI with the call (`person_words`). */
const internal = (prompt_id: string, reply_language: PromptDeclaration["reply_language"], title: string, purpose: string): PromptDeclaration =>
  ({ prompt_id, kind: "instruction", class: "internal", reply_language, person_words: false, title: { literal: title }, purpose: { literal: purpose } });

/**
 * None of these is edited in Settings > Prompts: they only join a request to a method. What an action does is changed as a whole in Settings >
 * Shelf, where the person's words take the method's place (`ShelfShortcutAction.replaces`).
 */
export const shelfPrompts: readonly PromptDeclaration[] = [
  internal(SHELF_PREAMBLE, "none", "Shelf source handling", "Keep the source intact and return only the deliverable."),
  ...SHELF_BUTTONS.filter(button => button.requires_agent).flatMap(button =>
    button.instructions.map(({ prompt_id, reply_language }): PromptDeclaration => ({
      ...internal(prompt_id, reply_language, `Shelf ${button.recipe}`, "Join the request to the method the action follows."), skills: [button.skill],
    }))),
  internal("shelf.shortcut", "follow", "Shelf action in the person's words", "Carry out the instructions the person wrote for an action."),
  internal("shelf.shortcut.source", "none", "Shelf action in the person's words, in the source's language", "Carry out the instructions the person wrote, when the result keeps the source language or names its own."),
];

/**
 * The methods Shelf's buttons run, written once (specs/prompt-governance §3.14): each button's instruction follows one of them, and an Agent
 * reads the same text from the Skill catalog, where the Host lists them as its own (`host-methods.ts`). Bodies are `methods/<skill_id>.md`.
 */
export const shelfMethods: readonly PluginMethodDefinition[] = [
  { skill_id: "summarize", name: "Summarize materials",
    summary: "Summarize source materials in Markdown at the requested length.",
    description: "Condense the main findings and evidence into a paragraph, several paragraphs, a detailed summary or an outline.",
    when_to_use: "The reader needs a shorter account of the material or an outline of its main themes.",
    when_not_to_use: "The reader needs a translation, a full conversion or a list of exact quotations.",
    applies_to: "both", tools: [], body: methodBody("summarize") },
  { skill_id: "extract-structure", name: "Extract structured information",
    summary: "Extract key points, action items, quotations and data, or structured facts.",
    description: "Select specific information from the materials and organize it as a Markdown list, action items, quotations with data or a JSON object.",
    when_to_use: "The reader needs a particular kind of information pulled out of the source.",
    when_not_to_use: "The reader wants a narrative summary or the entire document reformatted.",
    applies_to: "both", tools: [], body: methodBody("extract-structure") },
  { skill_id: "translate", name: "Translate materials",
    summary: "Translate materials into the requested language while preserving their structure.",
    description: "Detect the source language and translate into Simplified Chinese, English, Japanese or Korean in Markdown.",
    when_to_use: "The reader needs the source in one of the supported target languages.",
    when_not_to_use: "The reader wants a change of format alone or a translation into another language.",
    applies_to: "both", tools: [], body: methodBody("translate") },
  { skill_id: "redact", name: "Redact sensitive details",
    summary: "Replace sensitive details in the selected scope with [REDACTED].",
    description: "Mask only the selected categories in a Markdown copy. The five-category preset covers sensitive names, phone numbers, email addresses, secrets and amounts of money.",
    when_to_use: "The reader needs a copy with selected sensitive details removed.",
    when_not_to_use: "The material must be sanitized locally before any model can receive it.",
    applies_to: "both", tools: [], body: methodBody("redact") },
  { skill_id: "to-markdown", name: "Convert to Markdown",
    summary: "Convert source materials into editable Markdown.",
    description: "Preserve the original structure, keep only the body or add a table of contents when converting to Markdown.",
    when_to_use: "The reader wants the source content in Markdown with a particular layout.",
    when_not_to_use: "The reader wants the content shortened, translated or rewritten.",
    applies_to: "both", tools: [], body: methodBody("to-markdown") },
  { skill_id: "combine", name: "Combine materials into one document",
    summary: "Combine several sources into one Markdown document with attribution.",
    description: "Merge duplicate content, preserve important details and show conflicting accounts side by side in a one-page brief or a full document.",
    when_to_use: "The reader wants a single document drawn from multiple materials.",
    when_not_to_use: "Only one source is available or each source needs its own deliverable.",
    applies_to: "both", tools: [], body: methodBody("combine") },
];
