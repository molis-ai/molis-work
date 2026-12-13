import type { PluginAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentSkillDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import type { PackagedSkillBody } from '@molis-ai/molis-work-plugin-sdk';

/** Each declared method with the body its package ships, read and checked by `readPackagedSkills`: a code package's and a content package's alike. */
export function packagedMethodBodies(methods: readonly AgentSkillDeclaration[], bodies: readonly PackagedSkillBody[]): PluginAgentBody[] {
  const byId = new Map(bodies.map(body => [body.skill_id, body]));
  return methods.map(method => {
    const { body, body_by_locale } = byId.get(method.skill_id)!;
    return { entry_id: method.skill_id, name: method.name, purpose: method.summary, body, ...(body_by_locale ? { body_by_locale } : {}) };
  });
}
