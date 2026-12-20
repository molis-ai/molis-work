/**
 * What the install preview says about the prompts a code package ships (`prompts/`, S-105): each one its Manifest declares, under the name
 * the person will see it by in “Prompt 与 Character”, with its body's opening, and in an upgrade what changed against the installed package.
 * A change anywhere in a body is named even when the opening reads the same (RAC-2643). An internal one is shown here too: the person is
 * deciding what to let in. The preview writes nothing: the installed bodies stay registered until the person confirms.
 */
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { SKILL_EXCERPT_CHARS } from '@molis-ai/molis-work-contracts/services/skills';
import type { PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { agentRegistration } from './agent-definitions/agent-definitions.js';
import { bindAgentDisplayWords, promptWords } from './agent-definitions/display-words.js';
import { pluginPrompts } from './plugin-instructions.js';

export interface AgentPromptInstallPreview {
  prompt_id: string;
  /** The name “Prompt 与 Character” lists it by, in the person's language. Publisher text. */
  title: string;
  /** The places it is used in: the roles it makes up, or what it declares. */
  used_by: string[];
  /** The opening of the body, as much as a Skill's (`SKILL_EXCERPT_CHARS` characters). */
  excerpt: string;
  /** The full body, so install confirmation cards can expand the complete prompt text on demand. */
  body: string;
  change?: 'added' | 'body_changed' | 'removed';
}

/** A package's prompts as the Host reads them: its Manifest, the bodies it ships and its own words. */
export interface PackagedAgentPrompts {
  readonly manifest: PluginManifest;
  readonly promptBodies?: Readonly<Record<string, string>>;
  readonly localePacks?: PluginLocaleReader | null;
}

type Listed = { preview: Omit<AgentPromptInstallPreview, 'change'>; body: string };

function listed(pkg: PackagedAgentPrompts, locale: string | undefined): Map<string, Listed> {
  const { manifest } = pkg;
  if (!manifest.prompts?.length || !pkg.promptBodies) return new Map();
  const declared = agentRegistration(manifest.plugin_uuid, { kind: 'plugin', plugin_id: manifest.plugin_uuid, title: manifest.name }, manifest.agent,
    pluginPrompts({ manifest, prompt_bodies: pkg.promptBodies }));
  const owner = pkg.localePacks ? bindAgentDisplayWords(declared, pkg.localePacks) : declared;
  return new Map(owner.prompts.map(prompt => {
    const { title, used_by } = promptWords(owner, prompt, locale);
    return [prompt.prompt_id, { preview: { prompt_id: prompt.prompt_id, title, used_by, excerpt: Array.from(prompt.body).slice(0, SKILL_EXCERPT_CHARS).join(''), body: prompt.body }, body: prompt.body }];
  }));
}

/** The preview's `agent_prompts`: each prompt of `next`, and in an upgrade (`installed` given) each one's change and each one it removes. */
export function agentPromptInstallPreviews(next: PackagedAgentPrompts, installed: PackagedAgentPrompts | undefined, locale: string | undefined): AgentPromptInstallPreview[] {
  const prompts = listed(next, locale), before = installed ? listed(installed, locale) : undefined;
  const previews: AgentPromptInstallPreview[] = [...prompts.values()].map(({ preview, body }) => {
    if (!before) return preview;
    const held = before.get(preview.prompt_id);
    return !held ? { ...preview, change: 'added' } : body === held.body ? preview : { ...preview, change: 'body_changed' };
  });
  for (const [id, held] of before ?? []) if (!prompts.has(id)) previews.push({ ...held.preview, change: 'removed' });
  return previews;
}
