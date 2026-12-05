import type { PluginDefinition } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { InstalledRelease } from './installed-release.js';

/**
 * The methods and Agent prompts an installed package ships, with the bodies its kept files hold: what its definition offers before it
 * starts, as a built-in plugin's definition carries its own.
 */
export function packageAgentBodies(release: InstalledRelease): Pick<PluginDefinition, 'methods' | 'agent_prompts'> {
  const packaged = release.packaged, bodies = packaged.agentBodies;
  return {
    ...(bodies ? {
      methods: packaged.manifest.methods?.map(({ body: _path, ...declared }) => ({
        ...declared, body: bodies.find(item => item.entry_id === declared.skill_id)?.body ?? '',
      })) ?? [],
    } : {}),
    ...(packaged.agentPrompts?.length ? { agent_prompts: packaged.agentPrompts } : {}),
  };
}
