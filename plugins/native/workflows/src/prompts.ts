import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Workflows tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const workflowsPrompts: readonly PromptDeclaration[] = [
  // One AI handoff between two steps of a workflow. The steps, this link's requirements and the handed content are the data.
  { prompt_id: "workflows.ai-handoff", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "workflows.agent-prompt.workflows-ai-handoff.title" }, purpose: { key: "workflows.agent-prompt.workflows-ai-handoff.purpose" },
    used_by: [{ key: "workflows.agent-prompt.workflows-ai-handoff.used-by-1" }] },
];
