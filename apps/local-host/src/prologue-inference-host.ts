import { definePlatformPrompt, internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PrologueInferenceError, type PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";
import { homeKey } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";

/** References the existing Home owner. This registry never constructs a Runtime. */
const bindings = new Map<string, PrologueInferenceClient>();

export function bindPrologueInference(home: string, inference: PrologueInferenceClient): () => void {
  const key = homeKey(home);
  if (bindings.has(key) && bindings.get(key) !== inference) throw new PrologueInferenceError("agent.inference.home_in_use", "Inference service already bound to this Home");
  bindings.set(key, inference);
  return () => { if (bindings.get(key) === inference) bindings.delete(key); };
}

export async function resolvePrologueInference(homeDirectory = resolveConfiguredHome()): Promise<PrologueInferenceClient> {
  const client = bindings.get(homeKey(homeDirectory));
  if (!client) throw new PrologueInferenceError("agent.inference.unbound", "Inference service not bound to this Home");
  return client;
}

export const DRAFT_RESULT = internalPrompt("system:agent-host", "draft-result",
  "Draft what the instructions ask for from the supplied material. Return only the requested result without commentary.");

const asideLabel = { literal: "conversation.aside" };
export const CONVERSATION_ASIDE = definePlatformPrompt({
  owner_id: "system:agent-host", prompt_id: "conversation.aside", kind: "instruction", class: "internal",
  reply_language: "follow", title: asideLabel, purpose: asideLabel,
  body: "The person asks a question beside a conversation that may still be running. Answer it briefly from the conversation, its tasks and the earlier questions below. Say so when they do not hold the answer. You can change nothing and pass nothing on. If the person wants something done, tell them to say it in the conversation.",
});
