import type { PromptCall, PromptDeclaration, PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { promptHash } from "@molis-ai/molis-work-service-prompts";

/** One role's prompt as a definition hands it to the Host: declared, with its body. */
export function agentPrompt(prompt_id: string, body: string, extra: Partial<PromptDefinition> = {}): PromptDefinition {
  return { prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { literal: prompt_id }, body, ...extra };
}

/** One direct call's instructions, the same. */
export function instructionPrompt(prompt_id: string, body: string, extra: Partial<PromptDefinition> = {}): PromptDefinition {
  return { prompt_id, kind: "instruction", class: "editable", reply_language: "none", title: { literal: prompt_id }, purpose: { literal: prompt_id }, body, ...extra };
}

/** The same text once the Host resolved it, as a runtime adapter is given it. */
export function resolvedPrompt(prompt_id: string, body: string, extra: Partial<AgentPromptText> = {}): AgentPromptText {
  return { prompt_id, body, hash: promptHash(body), ...extra };
}

/** What a Manifest's `prompts` says of these, without their bodies. */
export const declarationsOf = (prompts: readonly PromptDefinition[]): PromptDeclaration[] => prompts.map(({ body: _body, ...declaration }) => declaration);

/** What a package's `prompts/` holds for these. */
export const bodiesOf = (prompts: readonly PromptDefinition[]): Record<string, string> => Object.fromEntries(prompts.map(prompt => [prompt.prompt_id, prompt.body]));

/** What a plugin hands `services.model` for one of its prompts. */
export const promptCall = (prompt: Pick<PromptDefinition, "prompt_id">, data: string): PromptCall => ({ prompt_id: prompt.prompt_id, data });
