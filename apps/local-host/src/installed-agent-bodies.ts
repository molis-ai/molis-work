import type { PluginDefinition } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { InstalledRelease } from './installed-release.js';

/** The methods an installed package ships, with the bodies its packaged files hold: what its definition offers before it starts. */
export function packageAgentBodies(release: InstalledRelease): Pick<PluginDefinition, "methods"> {
  const packaged = release.packaged, bodies = packaged.agentBodies;
  if (!bodies) return {};
  return {
    methods: packaged.manifest.methods?.map(({ body: _path, ...declared }) => ({
      ...declared, body: bodies.find(item => item.entry_id === declared.skill_id)?.body ?? '',
    })) ?? [],
  };
}
