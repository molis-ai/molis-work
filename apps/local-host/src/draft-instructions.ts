import { definePlatformPrompt, internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

export const DRAFT_RESULT = internalPrompt("system:agent-host", "draft-result",
  "Draft what the instructions ask for from the supplied material. Return only the requested result without commentary.");

const asideLabel = { literal: "conversation.aside" };
export const CONVERSATION_ASIDE = definePlatformPrompt({ owner_id: "system:agent-host", prompt_id: "conversation.aside", kind: "instruction", class: "internal",
  reply_language: "follow", title: asideLabel, purpose: asideLabel,
  body: "The person asks a question beside a conversation that may still be running. Answer it briefly from the conversation, its tasks and the earlier questions below. Say so when they do not hold the answer. You can change nothing and pass nothing on. If the person wants something done, tell them to say it in the conversation." });
