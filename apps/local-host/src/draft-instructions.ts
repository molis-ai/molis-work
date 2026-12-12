import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

export const DRAFT_RESULT = internalPrompt("system:agent-host", "draft-result",
  "Use the supplied purpose to draft from the material. Return only the requested result without commentary.");
