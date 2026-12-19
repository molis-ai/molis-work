import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AsideMaterial } from "@molis-ai/molis-work-service-agent-host";
import { materialPrompt, promptRequest } from "./agent-definitions/instructions.js";
import { CONVERSATION_ASIDE } from "./draft-instructions.js";
import { hostTextGeneration, textModelRequired, type HostTextOptions, type HostTextRequestOptions } from "./host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "./host-text-observation.js";
import { draftMaterials } from "./model-draft.js";

/** Answers a question beside a conversation: one call of the configured model over what the conversation holds, kept nowhere. */
export async function answerAside(options: HostTextOptions & { homeDirectory: string }, { conversation, ...aside }: AsideMaterial,
  execution: Pick<HostTextRequestOptions, "signal" | "beforeDispatch">): Promise<string> {
  const generate = hostTextGeneration(options);
  if (!generate) throw textModelRequired();
  const { materials, deliver } = draftMaterials();
  const prompt = materialPrompt(options.homeDirectory, CONVERSATION_ASIDE,
    fencedMaterials({ source: "conversation", conversation: deliver(conversation, "Conversation so far"), ...aside }, "ASIDE_" + randomUUID()));
  const onReceipt = observeHostTextUsage(options.homeDirectory, hostTextOrigin(), CONVERSATION_ASIDE.prompt_id);
  return (await generate(prompt.user, promptRequest(prompt, { ...execution, ...(materials.length ? { text_materials: materials } : {}), ...(onReceipt ? { onReceipt } : {}) }))).value;
}
