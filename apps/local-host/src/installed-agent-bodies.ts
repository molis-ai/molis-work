import type { PluginDefinition } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { InstalledRelease } from './installed-release.js';

/**
 * The methods and Agent prompts an installed package ships, with the bodies its kept files hold: what its definition offers before it
 * starts, as a built-in plugin's definition carries its own.
 */
export function packageAgentBodies(release: Pick<InstalledRelease, 'packaged'>): Pick<PluginDefinition, 'methods' | 'prompt_bodies' | 'agent_skills'> {
  const packaged = release.packaged, bodies = packaged.agentBodies, ownBodies = packaged.agentSkillBodies;
  return {
    ...(bodies ? {
      methods: packaged.manifest.methods?.map(({ body: _path, ...declared }) => ({
        ...declared, body: bodies.find(item => item.entry_id === declared.skill_id)?.body ?? '',
      })) ?? [],
    } : {}),
    ...(ownBodies?.length ? {
      agent_skills: packaged.manifest.agent?.skills
        ?.filter(declared => ownBodies.some(item => item.entry_id === declared.skill_id))
        .map(({ body: _path, ...declared }) => ({
          ...declared,
          body: ownBodies.find(item => item.entry_id === declared.skill_id)!.body,
        })),
    } : {}),
    ...(packaged.promptBodies ? { prompt_bodies: packaged.promptBodies } : {}),
  };
}
