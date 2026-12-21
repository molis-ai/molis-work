/**
 * Importing Skills from this machine (specs/skill-packs/contract-design.md §6, batch 08, 08-8): a local Agent's Skills folder, read by
 * Character import's scan (its roots, its link and size limits), made into one content package with the same packer as CLI
 * `pack` uses for a Skill pack, and installed by confirming its ordinary preview. The package is the copy made at
 * the preview; the folder changing afterwards changes nothing installed. Importing the same source again replaces the same plugin's
 * content under the same UUID, each Skill's version counted up where its body, resources or 「给谁用」 changed (§4.3).
 *
 * Who a Skill is for (`applies_to`) is its SKILL.md's when it writes one, kept and never overridden; otherwise the person's, chosen at
 * the confirmation, the preview only pre-selecting it from the source (spec §9, 2026-11-08 用户定). The Host never fills it in itself.
 */
import { SkillImportDirectories } from "./skill-import-directory.js";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { externalTool } from '@molis-ai/molis-work-contracts/platform/external-tools';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from '@molis-ai/molis-work-contracts/platform/actions';
import type { CharacterImportRuntimeId, CharacterImportSkill } from '@molis-ai/molis-work-contracts/modules/characters';
import type { SkillAppliesTo } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import type { ContentPackageDraft } from "@molis-ai/molis-work-contracts/platform/plugin";
import { skillErrors, type SkillImportCandidate, type SkillImportConfirmRequest, type SkillImportConfirmResult, type SkillImportPreview, type SkillImportPreviewRequest,
  type SkillImportSource, type SkillScope } from '@molis-ai/molis-work-contracts/services/skills';
import { contentPackageDraft, skillFromFolder, type FolderSkill } from '@molis-ai/molis-work-plugin-sdk';
import { createCharacterDiscovery } from './character-import-discovery.js';
import type { InstalledRelease } from './installed-release.js';
import { builtinActiveSkillScenes, skillAudienceActive, skillSceneChoicesOf, type ActiveSkillScene } from './memory/memory-plugin-scene.js';
import type { PluginInstallService } from './plugin-install-service.js';

/** At most this many unconfirmed import previews wait in memory at once (FIFO eviction, no wall-clock TTL under Decision 70). */
const MAX_PREVIEWS = 32;
/**
 * The 「给谁用」 an import pre-selects: `both`, from any source. Only a suggestion; the platform names no plugin scene, so a coding tool's
 * Skills folder no longer pre-selects Coding (BL-b44-coding-scene-enum).
 */
export function suggestedAppliesTo(_source: SkillImportSource): SkillAppliesTo {
  return 'both';
}

export interface SkillImportPorts {
  /** The Skills one local Runtime's folders hold, read by Character import's scan, and the folder it was read from; `null` when there is none here. */
  directories?: SkillImportDirectories;
  scan(runtime: CharacterImportRuntimeId): { root: string; skills: CharacterImportSkill[] } | null;
  /** The package of `pluginId` installed in the scope, as kept and checked again; the one an import of the same source upgrades. */
  installed(pluginId: string, scope: SkillScope, projectId: string): Promise<InstalledRelease['packaged'] | undefined>;
  retainedOf(pluginId: string): NonNullable<InstalledRelease['packaged']>[];
  preview(input: ContentPackageDraft, who: { actor_id: string; project_id: string }, caller: ActionExecutionContext): Promise<{ preview_id: string }>;
  install: Pick<PluginInstallService, 'confirm'>;
  /** Active plugin scenes currently registered in the target scope; without it, built-in scenes only. */
  activeScenes?(scope: SkillScope, projectId: string, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>>;
}

/** The person's own local Agents under `userHome`, read as Character import reads them: the Skills only, the rules are not this import's. */
export function localSkillScan(userHome: string, env: NodeJS.ProcessEnv = process.env): SkillImportPorts['scan'] {
  return runtime => {
    const [found] = createCharacterDiscovery({ userHome, env }).discover({ runtime_id: runtime });
    return found ? { root: found.snapshot.config_root, skills: found.snapshot.skills } : null;
  };
}

interface Who { project_id: string; actor_id: string }
/** A Skill the preview found importable: as read with the suggestion, and its folder's files, read again with the person's choice. */
interface HeldSkill { read: FolderSkill; files: Map<string, Uint8Array> }
interface Held { who: Who; plugin_id: string; name: string; skills: Map<string, HeldSkill> }

/** Which file of a Skill's folder is a script, as `skillFromFolder` places it. */
const runsScripts = (skill: CharacterImportSkill) => skill.files.some(file => file.path.startsWith('scripts/'));
const bytesOf = (file: CharacterImportSkill['files'][number]) => Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8');

/**
 * A Skill read from its folder, `applies_to` taken as suggested where SKILL.md writes none, or why it cannot be imported: each Skill
 * stands alone, so one that cannot leaves the others importable.
 */
function folderSkill(skill: CharacterImportSkill, suggested: SkillAppliesTo): HeldSkill | string {
  if (lstatSync(skill.path, { throwIfNoEntry: false })?.isSymbolicLink()) return readWorkbenchText("workbench.skill-import.error.symlink");
  const files = new Map(skill.files.map((file): [string, Uint8Array] => [file.path, bytesOf(file)]));
  try {
    const read = skillFromFolder(files, { applies_to: suggested });
    if (skill.compatibility === 'native-only') read.declaration.native_only_reason = skill.reason ?? readWorkbenchText("workbench.skill-import.native-only-default");
    return { read, files };
  }
  catch (error) {
    if (!(error instanceof ActionError)) throw error;
    const problems = (error.details as { problems?: Array<{ path?: string; reason: string }> } | undefined)?.problems;
    if (!problems?.length) return localizeWebErrorMessage(error, "common.error.invalid");
    const reasons = problems.map(problem => problem.path ? readWorkbenchText("workbench.skill-import.error.problem-at", undefined, [
      { name: "file", kind: "text", text: problem.path }, { name: "reason", kind: "text", text: problem.reason },
    ]) : problem.reason);
    return reasons.length === 1 ? reasons[0]! : readWorkbenchText("workbench.skill-import.error.problems", undefined, [{ name: "problems", kind: "list", items: reasons }]);
  }
}

export class SkillImportService {
  private readonly directories: SkillImportDirectories;
  selectDirectory(who: Who, beforeEffect: () => Promise<void>, signal?: AbortSignal) { return this.directories.select(who, beforeEffect, signal); }
  private readonly held = new Map<string, Held>();
  constructor(private readonly ports: SkillImportPorts) { this.directories = ports.directories ?? new SkillImportDirectories(); }

  /** Reads the source and says what importing it would make, with the 「给谁用」 it pre-selects; performs no writes. */
  async preview(input: SkillImportPreviewRequest, who: Who, locale?: string): Promise<SkillImportPreview> {
    const source = input.source;
    const found = source.kind === "runtime" ? this.ports.scan(source.runtime_id) : this.directories.read(source.directory_id, who);
    const sourceName = source.kind === "runtime" ? externalTool(source.runtime_id).display_name : readWorkbenchText("workbench.settings-skills.project-directory");
    if (!found) throw skillErrors.import_source_unavailable('Skill source unavailable', { key: 'workbench.settings-skills.no-skills-found-in-this-source' });
    // The source's kind and root name the plugin, so importing the same source again is its upgrade: its UUID is derived from them
    // (an RFC 9562 version 8 UUID over their SHA-256), not minted.
    const plugin_id = sourcePluginUuid(createHash('sha256').update(`${source.kind}\0${source.kind === "runtime" ? source.runtime_id : ""}\0${found.root}`).digest('hex'));
    const isPersonal = who.project_id === PERSONAL_SPACE_PROJECT_ID;
    const installed = (isPersonal ? undefined : await this.ports.installed(plugin_id, 'project', who.project_id)) ?? await this.ports.installed(plugin_id, 'home', who.project_id);
    const active = this.ports.activeScenes ? await this.ports.activeScenes(isPersonal ? 'home' : 'project', who.project_id, locale) : builtinActiveSkillScenes();
    const applies_to = suggestedAppliesTo(input.source), skills = new Map<string, HeldSkill>(), candidates: SkillImportCandidate[] = [];
    for (const skill of found.skills) {
      const read = folderSkill(skill, applies_to), id = typeof read === 'string' ? skill.name : read.read.declaration.skill_id;
      const refused = typeof read === 'string' ? read : skills.has(id) ? readWorkbenchText("workbench.skill-import.error.duplicate", undefined, [{ name: "skill", kind: "text", text: id }]) : undefined;
      if (!refused) skills.set(id, read as HeldSkill);
      const folder = typeof read === 'string' ? undefined : read.read, declaration = folder?.declaration;
      candidates.push({ skill_id: id, name: declaration?.name ?? skill.name, description: declaration?.description ?? skill.description, file_count: skill.files.length,
        bytes: skill.files.reduce((sum, file) => sum + bytesOf(file).length, 0), importable: !refused,
        ...(!refused && folder ? { applies_to: folder.declaration.applies_to, applies_to_from: folder.applies_to_written ? 'file' as const : 'suggested' as const } : {}),
        compatibility: skill.compatibility,
        ...(refused ? { reason: refused } : skill.reason ? { reason: skill.reason } : {}), runs_scripts: runsScripts(skill),
        change: installed?.manifest.methods?.some(method => method.skill_id === id) ? 'upgrade' : 'new' });
    }
    const preview_id = randomUUID();
    if (this.held.size >= MAX_PREVIEWS) this.held.delete(this.held.keys().next().value!);
    this.held.set(preview_id, { who, plugin_id, name: source.kind === "runtime" ? readWorkbenchText("workbench.skill-import.imported-name", locale, [{ name: "source", kind: "text", text: sourceName }]) : sourceName, skills });
    const installed_skills = (installed?.manifest.methods ?? []).map(method => ({ skill_id: method.skill_id, name: method.name }));
    return { preview_id, package: { plugin_id, installed: installed !== undefined && installed !== null }, applies_to, candidates, installed_skills, scenes: skillSceneChoicesOf(active) };
  }

  /**
   * Makes the chosen Skills into one package and installs it in the scope through the
   * install service's own preview and confirmation. A preview is used once, by the
   * person it was made for, in the project it was made in; a Skill it did not find importable is refused. A chosen Skill whose SKILL.md
   * writes no `applies_to` takes the person's choice and is refused without one; one that writes its own keeps it, and a choice for it is refused.
   */
  async confirm(input: SkillImportConfirmRequest, who: Who, caller: ActionExecutionContext): Promise<SkillImportConfirmResult> {
    if (input.scope === 'project' && who.project_id === PERSONAL_SPACE_PROJECT_ID) {
      throw skillErrors.scope_mismatch('Cannot import to project scope in personal space', { key: 'workbench.skill-authoring.error.personal-scope' });
    }
    const held = this.held.get(input.preview_id);
    if (!held || held.who.actor_id !== who.actor_id || held.who.project_id !== who.project_id) {
      throw skillErrors.import_preview_unknown('Skill preview missing, used or outside scope', { key: 'workbench.skill-import.error.preview-expired' });
    }
    this.held.delete(input.preview_id);
    const found = input.skill_ids.map(id => [id, held.skills.get(id) ?? (() => { throw skillErrors.import_skill_unknown('Skill not in this import preview', { key: 'workbench.skill-import.error.not-in-preview', args: { skill: id } }); })()] as const);
    const choices = new Map<string, SkillAppliesTo>();
    for (const item of input.applies_to ?? []) {
      if (choices.has(item.skill_id) || !input.skill_ids.includes(item.skill_id)) throw skillErrors.import_applies_to_invalid('Duplicate target or unselected skill', { key: 'workbench.skill-import.error.target-duplicate', args: { skill: item.skill_id } });
      choices.set(item.skill_id, item.applies_to);
    }
    const chosen = found.map(([id, skill]) => {
      const choice = choices.get(id);
      if (skill.read.applies_to_written) {
        if (choice) throw skillErrors.import_applies_to_invalid('Skill declares its own audience', { key: 'workbench.skill-import.error.target-fixed', args: { skill: id } });
        return skill.read;
      }
      if (!choice) throw skillErrors.import_applies_to_invalid('Skill import requires an audience', { key: 'workbench.skill-import.error.target-required', args: { skill: id } });
      const selected = skillFromFolder(skill.files, { applies_to: choice });
      if (skill.read.declaration.native_only_reason) selected.declaration.native_only_reason = skill.read.declaration.native_only_reason;
      return selected;
    });
    const active = this.ports.activeScenes ? await this.ports.activeScenes(input.scope, who.project_id, caller.locale) : builtinActiveSkillScenes();
    await caller.beforeEffect();
    for (const skill of chosen) {
      if (!skillAudienceActive(skill.declaration.applies_to, active)) {
        throw skillErrors.import_applies_to_invalid('Selected skill scene unavailable', { key: 'workbench.skill-import.error.target-unavailable', args: { skill: skill.declaration.skill_id } });
      }
    }
    const packageFields = { plugin_uuid: held.plugin_id, name: held.name, scope: input.scope };
    const draft = contentPackageDraft({ ...packageFields, skills: chosen });
    const { preview_id } = await this.ports.preview(draft, who, caller);
    return this.ports.install.confirm({ preview_id, consent: true }, who, caller);
  }
}


/** A plugin UUID derived from a SHA-256 in hex: version 8, standard variant, so the same source always names the same plugin. */
function sourcePluginUuid(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${'89ab'[parseInt(hex[16]!, 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
