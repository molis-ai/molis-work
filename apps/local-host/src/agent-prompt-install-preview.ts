/**
 * What the install preview says about the Agent prompts a code package ships (`prompts/`, S-105): each prompt its Manifest's `agent`
 * block declares and each child role's own, under the names the person will see them by in “Prompt 与 Character”, with its body's
 * opening, and in an upgrade what changed against the installed package. A change anywhere in a body or one of its translations is
 * named even when the opening reads the same (RAC-2643). The preview writes nothing: the installed bodies stay registered until the
 * person confirms.
 */
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentPromptText } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { agentBodyIn, type PromptPlaceText } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import { SKILL_EXCERPT_CHARS } from '@molis-ai/molis-work-contracts/services/skills';
import { agentRegistration } from './agent-definitions/agent-definitions.js';

export interface AgentPromptInstallPreview {
  prompt_id: string;
  /** The name “Prompt 与 Character” lists it by: the role it makes up, else its id. Publisher text. */
  title: string;
  /** The places it is used in (the roles it makes up), as stored text translated when shown (`PromptPlaceText`). */
  used_by: PromptPlaceText[];
  /** The opening of the body in the person's language, as much as a Skill's (`SKILL_EXCERPT_CHARS` characters). */
  excerpt: string;
  change?: 'added' | 'body_changed' | 'removed';
}

/** A package's Agent prompts as the Host reads them: its Manifest and the bodies it ships. */
export interface PackagedAgentPrompts {
  readonly manifest: Pick<PluginManifest, 'plugin_uuid' | 'version' | 'name' | 'agent'>;
  readonly agentPrompts?: readonly AgentPromptText[];
}

type Listed = { preview: Omit<AgentPromptInstallPreview, 'change'>; text: AgentPromptText };

function listed(pkg: PackagedAgentPrompts, locale: string | undefined): Map<string, Listed> {
  const { manifest } = pkg, texts = pkg.agentPrompts ?? [];
  if (!manifest.agent || !texts.length) return new Map();
  const source = { kind: 'plugin' as const, plugin_id: manifest.plugin_uuid, plugin_version: manifest.version, title: manifest.name };
  return new Map(agentRegistration(manifest.plugin_uuid, source, manifest.agent, texts).prompts.map(prompt => [prompt.prompt_id, {
    preview: { prompt_id: prompt.prompt_id, title: prompt.title, used_by: [...prompt.used_by],
      excerpt: Array.from(agentBodyIn(prompt, locale)).slice(0, SKILL_EXCERPT_CHARS).join('') },
    text: texts.find(text => text.prompt_id === prompt.prompt_id)!,
  }]));
}

const sameBody = (a: AgentPromptText, b: AgentPromptText) =>
  a.body === b.body && JSON.stringify(Object.entries(a.body_by_locale ?? {}).sort()) === JSON.stringify(Object.entries(b.body_by_locale ?? {}).sort());

/** The preview's `agent_prompts`: each prompt of `next`, and in an upgrade (`installed` given) each one's change and each one it removes. */
export function agentPromptInstallPreviews(next: PackagedAgentPrompts, installed: PackagedAgentPrompts | undefined, locale: string | undefined): AgentPromptInstallPreview[] {
  const prompts = listed(next, locale), before = installed ? listed(installed, locale) : undefined;
  const previews: AgentPromptInstallPreview[] = [...prompts.values()].map(({ preview, text }) => {
    if (!before) return preview;
    const held = before.get(preview.prompt_id);
    return !held ? { ...preview, change: 'added' } : sameBody(text, held.text) ? preview : { ...preview, change: 'body_changed' };
  });
  for (const [id, held] of before ?? []) if (!prompts.has(id)) previews.push({ ...held.preview, change: 'removed' });
  return previews;
}
