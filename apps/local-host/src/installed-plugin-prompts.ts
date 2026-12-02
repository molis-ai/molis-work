/**
 * What an installed sandbox plugin tells the model. Its release carries the prompts it declared and it calls them by
 * id (`model.generate` with `{ prompt: id, input }`); a call that names nothing declared is refused, and the prompts are
 * registered with the rest of the Home's prompts, where the person sees and edits them.
 */
import { defineInstructionPrompt, type InstructionPrompt } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import type { AgentDefinitionRegistration } from '@molis-ai/molis-work-contracts/services/agent-definitions';
import type { AgentRelease } from './installed-release-shape.js';
import { agentDefinitionsFor } from './agent-definitions/agent-definitions.js';
import { builtinRegistrations } from './agent-definitions/builtin-agents.js';

export const PROMPT_ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The version the register counts a prompt at: the release where its current text first appeared. An unchanged prompt
 * keeps its version across releases, so only a changed default tells the person “默认已更新”.
 */
export function promptVersions(release: AgentRelease, releases: readonly AgentRelease[]): Map<string, number> {
  const versions = new Map<string, number>();
  const ordered = [...releases].filter(item => item.version <= release.version).sort((a, b) => a.version - b.version);
  for (const prompt of release.prompts) {
    let since = release.version;
    for (let index = ordered.length - 1; index >= 0; index--) {
      const earlier = ordered[index]!.prompts?.find(item => item.id === prompt.id);
      if (earlier?.body !== prompt.body) break;
      since = ordered[index]!.version;
    }
    versions.set(prompt.id, since);
  }
  return versions;
}

/** The same verified release instructions serve the broker, the definition and the Home's register. */
export function releaseInstructions(release: AgentRelease, releases: readonly AgentRelease[]): readonly InstructionPrompt[] {
  const versions = promptVersions(release, releases);
  return Object.freeze(release.prompts.map(prompt => defineInstructionPrompt({ owner_id: release.pluginId, prompt_id: prompt.id,
    version: versions.get(prompt.id) ?? release.version, title: prompt.title, purpose: prompt.purpose, used_by: [release.design.title], body: prompt.body })));
}

export type PluginPromptSource = { kind: 'installed'; registration: AgentDefinitionRegistration };

/** Resolve only what this execution declares. */
export function resolvePluginPrompt(home: string, pluginId: string, promptId: string, source: PluginPromptSource): { body: string; version: string } {
  const prompt = source.registration.owner_id === pluginId && source.registration.prompts.find(item => item.prompt_id === promptId);
  if (prompt) {
    const resolved = agentDefinitionsFor(home, builtinRegistrations).instructionForDeclaration(pluginId, prompt, 'plugin:' + pluginId);
    return { body: resolved.body, version: `${promptId}@${resolved.version}${resolved.user_revision === null ? '' : '+user.' + resolved.user_revision}` };
  }
  throw new Error('插件调用了没有声明的模型要求：' + promptId);
}
