import { MATERIALS_NOTICE, type PromptCall, type PromptDeclaration, type PromptDefinition, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import { COORDINATION_PROMPTS } from "@molis-ai/molis-work-service-agent-host";
import { promptHash, type ProjectGuidancePromptEntry, type PromptEditor } from "@molis-ai/molis-work-service-prompts";

/** One role's prompt as a definition hands it to the Host: declared, with its body. */
export function agentPrompt(prompt_id: string, body: string, extra: Partial<PromptDefinition> = {}): PromptDefinition {
  return { prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { literal: prompt_id }, body, ...extra };
}

/** One direct call's instructions, the same. */
export function instructionPrompt(prompt_id: string, body: string, extra: Partial<PromptDefinition> = {}): PromptDefinition {
  return { prompt_id, kind: "instruction", class: "editable", reply_language: "none", person_words: false, title: { literal: prompt_id }, purpose: { literal: prompt_id }, body, ...extra };
}

/** The same text once the Host resolved it, as a runtime adapter is given it. */
export function resolvedPrompt(prompt_id: string, body: string, extra: Partial<AgentPromptText> = {}): AgentPromptText {
  return { prompt_id, body, hash: promptHash(body), ...extra };
}

/** A confirmed project guidance entry, as the Host's read gives the Agent Host for a round's project layer. */
export const guidanceEntry = (content: string, position = 1): ProjectGuidancePromptEntry => ({ guidance_id: `g${position}`, kind: "constraint", content, position });

/** What a Manifest's `prompts` says of these, without their bodies. */
export const declarationsOf = (prompts: readonly PromptDefinition[]): PromptDeclaration[] => prompts.map(({ body: _body, ...declaration }) => declaration);

/** What a package's `prompts/` holds for these. */
export const bodiesOf = (prompts: readonly PromptDefinition[]): Record<string, string> => Object.fromEntries(prompts.map(prompt => [prompt.prompt_id, prompt.body]));

/** What a plugin hands `services.model` for one of its prompts. */
export const promptCall = (prompt: Pick<PromptDefinition, "prompt_id">, data: string): PromptCall => ({ prompt_id: prompt.prompt_id, data });

/** What the Host tells a round under way, and the words that go with it. */
const HOST_NOTES = [...COORDINATION_PROMPTS, MATERIALS_NOTICE];
const hostNote = (owner: string, id: string) => HOST_NOTES.find(note => note.owner_id === owner && note.prompt_id === id);

/**
 * The register of a Host test that keeps none: each round runs what its own definition declares. The Host's own notes are there as in every Home, for they
 * are looked up by name alone, and a round told of one nobody registered is stopped.
 */
export const declaredPrompts = {
  inForce(owner: string, id: string, declared: PromptDefinition | undefined = hostNote(owner, id)): { body: string; use: PromptUse } {
    if (!declared) throw promptErrors.not_found("Prompt not registered", { key: "workbench.prompts.error.not-found" }, { key: `${owner}/${id}` });
    return { body: declared.body, use: { key: `${owner}/${id}`, hash: promptHash(declared.body), user_revision: null } };
  },
  recordUse(): void {},
};

/** Someone the Home lets change every prompt: for a test of what an edit does, not of who may make it. */
export const allowedEditor = (actor_id: string): PromptEditor => ({ actor_id, mayEdit: () => true });

/** Resolve a granted action in an actual SDK request. Display titles and mentions in prose cannot identify it. */
export function offeredAction(tools: readonly { name: string; description?: string }[] | undefined, provider: string, capability: string) {
  const identity = `[${provider} / ${capability}]`;
  return tools?.find(tool => tool.name.startsWith("act__") && tool.description?.split("\n", 1)[0]?.endsWith(identity));
}

/** Find a child by the tools the real SDK request offers, independent of the page's language. */
export function offeredChild(system: unknown, accepts: (tools: string[]) => boolean) {
  const blocks = Array.isArray(system) ? system : [system];
  for (const block of blocks) {
    for (const line of String(block?.text ?? block).split("\n")) {
      if (!line.startsWith("{")) continue;
      let data;
      try { data = JSON.parse(line); } catch { continue; }
      if (!Array.isArray(data?.roles)) continue;
      for (const role of data.roles) {
        if (role.character && role.duty && Array.isArray(role.tools) && accepts(role.tools)) return String(role.character);
      }
    }
  }
  throw new Error("No matching role in the SDK request");
}
