import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PAGES_PLUGIN_ID } from "./contract.js";

/** Everything Pages tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const pagesPrompts: readonly PromptDeclaration[] = [
  // The editor's writing helper: one command applied to the selected text, which keeps its own language. The command and the text are the call's data.
  { prompt_id: "pages.writing-assistant", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "pages.agent-prompt.pages-writing-assistant.title" }, purpose: { key: "pages.agent-prompt.pages-writing-assistant.purpose" },
    used_by: [{ key: "pages.agent-prompt.pages-writing-assistant.used-by-1" }],
    skills: [{ source: { kind: "plugin", plugin_id: PAGES_PLUGIN_ID }, skill_id: "pages-writing" }] },
  // A document drafted from materials the person picked in Inbox. Title, their requirements and the materials are the data.
  { prompt_id: "pages.generate-from-materials", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "pages.agent-prompt.pages-generate-from-materials.title" }, purpose: { key: "pages.agent-prompt.pages-generate-from-materials.purpose" },
    used_by: [{ key: "pages.agent-prompt.pages-generate-from-materials.used-by-1" }] },
];
