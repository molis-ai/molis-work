import { DEFAULT_ASSISTANT_IDENTITY } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import type { AssistantAcquaintance } from "@molis-ai/molis-work-service-assistant";
import { homePrompts } from "../agent-definitions/instructions.js";
import { ASSISTANT_MANNER_PROMPTS } from "../agent-definitions/system-prompts.js";
import { assistantIdentity } from "./assistant-identity.js";

/**
 * What the Assistant is told of the two of them in each of its rounds with the person (117-6). It is the person's own setting, so it is given
 * every time, unlike a memory, which a model may pass over (decision 133). Null while all of it is as it was before the person set anything.
 */
export function assistantAcquaintance(home: string): AssistantAcquaintance | null {
  const { name, call, manner, face, picture } = assistantIdentity(home);
  if (!name && !call && !face && manner === DEFAULT_ASSISTANT_IDENTITY.manner) return null;
  const { owner_id, prompt_id } = ASSISTANT_MANNER_PROMPTS[manner];
  return { ...(name ? { your_name: name } : {}), ...(picture ? { your_look: "a picture the person chose" } : face ? { your_look: `${face.color} ${face.shape}` } : {}), ...(call ? { call_the_person: call } : {}), how_you_talk: homePrompts(home).inForce(owner_id, prompt_id).body };
}
