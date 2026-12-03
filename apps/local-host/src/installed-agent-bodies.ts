import type { PluginDefinition } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { InstalledRelease } from './installed-release.js';

/** The Agent roles and methods an installed package ships, with the bodies its signed files hold: what its definition offers before it starts. */
export function packageAgentBodies(release: InstalledRelease): Pick<PluginDefinition, "agent_prompt_names" | "agent_prompts" | "methods"> {
  const packaged = release.packaged, bodies = packaged?.agentBodies;
  if (!bodies) return {};
  const roles = bodies.filter(item => item.kind === 'role');
  return {
    agent_prompt_names: Object.fromEntries(roles.map(item => [item.prompt_id!, { title: item.name, purpose: item.purpose }])),
    agent_prompts: roles.map(item => ({ prompt_id: item.prompt_id!, version: 1, layer: 'role', body: item.body })),
    methods: packaged!.manifest.methods?.map(({ body: _path, ...declared }) => ({
      ...declared, body: bodies.find(item => item.kind === 'method' && item.entry_id === declared.skill_id)?.body ?? '',
    })) ?? [],
  };
}
