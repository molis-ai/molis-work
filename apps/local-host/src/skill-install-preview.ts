import { matchLocale, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-sdk/ui';
import { activeLocale } from '@molis-ai/molis-work-host-base';
import { stripSkillFrontmatter } from '@molis-ai/molis-work-plugin-sdk';
import { cutCharacters } from '@molis-ai/molis-work-plugin-sdk/whole-units';
import { skillDisplayWords } from './agent-definitions/skill-display-words.js';
/**
 * What the install preview says about a package's Skills (specs/skill-packs/contract-design.md §4.3, §5): every Skill its Manifest's
 * `methods` declare, in the declaration's own words with its body's opening, and in an upgrade what changed against the installed
 * package. A sandbox package's methods and a content package's Skills are listed the same way: a method is a Skill.
 */
import type { PluginManifest, PluginAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginMethodDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { SKILL_AUTHORED_PLUGIN_UUIDS, SKILL_EXCERPT_CHARS, type SkillInstallPreview } from '@molis-ai/molis-work-contracts/services/skills';

/** A package's Skills as the Host reads them: the Manifest's declarations and each method's body (`PluginAgentBody` of kind `method`). */
export interface PackagedSkillSet {
  readonly manifest: Pick<PluginManifest, 'plugin_uuid' | 'methods'> & Partial<Pick<PluginManifest, 'entrypoints'>>;
  readonly localePacks?: PluginLocaleReader | null;
  readonly agentBodies?: readonly PluginAgentBody[];
}

/** `written`: the person's own Skill, a package under a personal UUID (decision 70); its body is their text, not a SKILL.md with a header. */
type Skill = { declaration: PluginMethodDeclaration; body: string; written: boolean; reader: PluginLocaleReader | null };

const skillsOf = (pkg: PackagedSkillSet): Map<string, Skill> => {
  const written = Object.values<string>(SKILL_AUTHORED_PLUGIN_UUIDS).includes(pkg.manifest.plugin_uuid);
  return new Map((pkg.manifest.methods ?? []).map(declaration => [declaration.skill_id,
    { declaration, body: pkg.agentBodies?.find(item => item.entry_id === declaration.skill_id)?.body ?? '', written, reader: pkg.localePacks ?? null }]));
};

const resourceKey = (skill: Skill) => JSON.stringify((skill.declaration.resources ?? []).map(item => [item.path, item.sha256]).sort());

/** What a Skill replacement changed: its body, else its resources (path or digest), else nothing (Decision 70: Skills are versionless). */
function changeOf(next: Skill, installed: Skill): 'body_changed' | 'resources_changed' | undefined {
  return next.body !== installed.body ? 'body_changed' : resourceKey(next) !== resourceKey(installed) ? 'resources_changed' : undefined;
}

function preview(skill: Skill, change?: SkillInstallPreview['change']): SkillInstallPreview {
  const { declaration } = skill, resources = declaration.resources ?? [];
  const locale = skill.reader ? matchLocale(activeLocale(), skill.reader.available, skill.reader.default) : null;
  const words = skillDisplayWords(declaration, skill.reader, locale);
  return { skill_id: declaration.skill_id, name: words.name, description: words.description,
    ...(words.when_to_use ? { when_to_use: words.when_to_use } : {}), ...(words.when_not_to_use ? { when_not_to_use: words.when_not_to_use } : {}),
    // Not written means it can be named (§4.2).
    applies_to: declaration.applies_to, user_invocable: declaration.user_invocable ?? true,
    ...(declaration.native_only_reason ? { native_only_reason: declaration.native_only_reason } : {}),
    ...(words.argument_hint ? { argument_hint: words.argument_hint } : {}), tools: [...declaration.tools],
    resources: resources.map(item => ({ path: item.path, role: item.role, bytes: item.bytes })), runs_scripts: resources.some(item => item.role === 'script'),
    connector_categories: [...declaration.connector_categories ?? []], excerpt: cutCharacters(skill.written ? skill.body : stripSkillFrontmatter(skill.body), SKILL_EXCERPT_CHARS),
    ...(change ? { change } : {}),
    // No Skill has a setting yet: settings, kept through an upgrade and dropped with a removed Skill, come with the catalog (batch 08, 08-7).
    state: 'off' };
}

/**
 * The preview's `skills`: each Skill of `next`, and when replacing an installed package (`installed` given) each one's change and each
 * installed Skill the replacement removes. Under Decision 70 Skills are versionless (latest wins on install/replace; no monotonic version gate).
 */
export function skillInstallPreviews(next: PackagedSkillSet, installed?: PackagedSkillSet): SkillInstallPreview[] {
  const skills = skillsOf(next), before = installed ? skillsOf(installed) : undefined;
  const previews = [...skills.values()].map(skill => {
    if (!before) return preview(skill);
    const held = before.get(skill.declaration.skill_id);
    if (!held) return preview(skill, 'added');
    return preview(skill, changeOf(skill, held));
  });
  for (const held of before?.values() ?? []) if (!skills.has(held.declaration.skill_id)) previews.push(preview(held, 'removed'));
  return previews;
}
