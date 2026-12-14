import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

export const DRAFT_RESULT = internalPrompt("system:agent-host", "draft-result",
  "Draft what the instructions ask for from the supplied material. Return only the requested result without commentary.");
