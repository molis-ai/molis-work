import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Cognia tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const cogniaPrompts: readonly PromptDeclaration[] = [
  // A knowledge answer or synthesis from fixed material versions: the task, then the materials fenced under the fixed notice.
  { prompt_id: "cognia.answer", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "cognia.agent-prompt.cognia-answer.title" }, purpose: { key: "cognia.agent-prompt.cognia-answer.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-answer.used-by-1" }, { key: "cognia.agent-prompt.cognia-answer.used-by-2" }] },
  // A question's materials, chosen by the model from the catalog (decision 90: relevance is the model's judgment, not a word list).
  { prompt_id: "cognia.pick", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "cognia.agent-prompt.cognia-pick.title" }, purpose: { key: "cognia.agent-prompt.cognia-pick.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-pick.used-by-1" }] },
  // Shared by selection and drafting. The main instruction determines the reply language.
  { prompt_id: "cognia-evidence", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "cognia.agent-prompt.cognia-evidence.title" }, purpose: { key: "cognia.agent-prompt.cognia-evidence.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-evidence.used-by-1" }, { key: "cognia.agent-prompt.cognia-evidence.used-by-2" }] },
];
