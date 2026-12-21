/**
 * Writing Skills of one's own in settings (specs/prologue-strategies/skill.md §10, batch 41 item 2; 定样 docs/design/skill-authoring, scheme
 * B). A scope's own Skills are one content package (`SKILL_AUTHORED_PLUGIN_UUIDS`), made by the same packer as an import and installed through the install service's own preview and
 * confirmation: a Skill written here is treated exactly as one imported from this machine. Saving one updates the scope's package in place
 * with every other Skill as it was, and takes effect at once (decision 70: only the latest is kept, same-name skills allowed);
 * taking the last one away takes the package off. Only text: no resources, no scripts.
 */
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SkillModel } from './agent-definitions/skill-catalog-host.js';
import { CONTENT_PACKAGE_FILES, type PluginAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
import { type PluginMethodDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { SKILL_AUTHORED_PLUGIN_UUIDS, skillErrors, type SkillAuthoredFields, type SkillAuthoredRemoveRequest, type SkillAuthoredRemoveResult,
  type SkillAuthoredSaveRequest, type SkillAuthoredSaveResult, type SkillFieldsProposal, type SkillScope } from '@molis-ai/molis-work-contracts/services/skills';
import type { SkillCaseStore } from './agent-definitions/skill-settings.js';
import { builtinActiveSkillScenes, skillAudienceActive } from './memory/memory-plugin-scene.js';
import { contentPackageDraft, mintAssetUuid, type FolderSkill } from '@molis-ai/molis-work-plugin-sdk';
import { cutHead } from '@molis-ai/molis-work-plugin-sdk/whole-units';
import { SKILL_DRAFT } from './agent-definitions/system-prompts.js';
import { SKILL_DRAFT_OUTPUT, type SkillFieldReply } from './agent-definitions/skill-catalog-host.js';
import { textModelRequired, type HostTextRequestOptions } from './host-complete-text.js';
import { hostLog } from './host-log.js';
import { readWorkbenchText } from './ui-error-words.js';
import type { SkillImportPorts } from './skill-import.js';

/** The package's own name; the settings page shows its own words for this plugin id. */
const packageName = () => readWorkbenchText('workbench.skill-authoring.package-name');
const SUMMARY_CHARS = 300;

interface Who { project_id: string; actor_id: string }
/** What a save writes: the fields, in a scope, as a new Skill or replacing one of the person's own. */
type SkillSave = SkillAuthoredFields & { scope: SkillScope; skill_id?: string };

export interface SkillAuthoringPorts extends Pick<SkillImportPorts, 'installed' | 'retainedOf' | 'preview' | 'install' | 'activeScenes'> {
  /** Takes the scope's package of own Skills off, as the settings door's uninstall does; the caller has asked that door's entry. */
  uninstall(scope: SkillScope, who: Who, caller: ActionExecutionContext): Promise<void>;
  /**
   * Who may change this Skill (`asset:edit:skill:<id>`), as the Home's permission service answers it (decision 70: guarding against
   * unwanted changes is the permission service's, not the package's origin). Absent, nobody may.
   */
  mayEdit?(skillId: string, caller: ActionExecutionContext): boolean;
  /**
   * Epoch-pinned `asset:edit:skill:<id>` guard (`holdAssetEditPermission`), captured before async awaits so a revoke -> immediate re-grant
   * still invalidates this pre-revocation save or removal (C-09).
   */
  holdEdit?(skillId: string, caller: ActionExecutionContext): () => boolean;
}

/** Personal-space authoring targets the person's content pack. Its enablement is independently scoped by SkillCatalog. */
function assertScopeInPartition(scope: SkillScope, who: Who): void {
  if (scope === 'project' && who.project_id === PERSONAL_SPACE_PROJECT_ID) {
    throw skillErrors.authored_invalid('Personal skills cannot be project-only', { key: 'workbench.skill-authoring.error.personal-scope' }, { field: 'scope' });
  }
}

const bodyPath = (skillId: string) => `${CONTENT_PACKAGE_FILES.skills}/${skillId}/${CONTENT_PACKAGE_FILES.body}`;

/**
 * The fields as they are kept: as written, only trimmed, the body's own line ends included (decision 91). Only structural
 * emptiness and a single-line name are checked. Delivery budgets never restrict saving.
 */
function checkedFields(input: SkillAuthoredFields): SkillAuthoredFields {
  const name = input.name.trim(), description = input.description.trim(), body = input.body.trim();
  const whenNot = input.when_not_to_use?.trim(), hint = input.argument_hint?.trim();
  if (!name) throw skillErrors.authored_invalid('Empty skill name', { key: 'workbench.skill-authoring.error-name' }, { field: 'name' });
  if (/[\r\n]/u.test(name)) throw skillErrors.authored_invalid('Multiline skill name', { key: 'workbench.skill-authoring.error.name-line' }, { field: 'name' });
  if (!description) throw skillErrors.authored_invalid('Empty skill description', { key: 'workbench.skill-authoring.error-description' }, { field: 'description' });
  if (!body) throw skillErrors.authored_invalid('Empty skill instructions', { key: 'workbench.skill-authoring.error-body' }, { field: 'body' });
  return { name, description, applies_to: input.applies_to, body, ...(whenNot ? { when_not_to_use: whenNot } : {}), ...(hint ? { argument_hint: hint } : {}) };
}

// `summary` is the package's short listing line: display-only, the description is kept whole
// next to it, and the form, the catalog and the model read that.
const declarationOf = (skillId: string, fields: SkillAuthoredFields): PluginMethodDeclaration => ({
  skill_id: skillId, name: fields.name, summary: cutHead(fields.description, SUMMARY_CHARS), tools: [], description: fields.description,
  ...(fields.when_not_to_use ? { when_not_to_use: fields.when_not_to_use } : {}), applies_to: fields.applies_to,
  ...(fields.argument_hint ? { argument_hint: fields.argument_hint } : {}), body: bodyPath(skillId),
}) as PluginMethodDeclaration;

const folderSkill = (declaration: PluginMethodDeclaration, body: string | Uint8Array): FolderSkill =>
  ({ declaration, applies_to_written: true, files: new Map([[declaration.body!, typeof body === 'string' ? new TextEncoder().encode(body) : body]]) });

export class SkillAuthoringService {
  constructor(private readonly ports: SkillAuthoringPorts) {}

  /** The scope's own Skills as kept, read back from the installed package; none when the scope has no such package. */
  private held(installed: Awaited<ReturnType<SkillImportPorts['installed']>>): FolderSkill[] {
    return (installed?.manifest.methods ?? []).map(method => {
      const body = (installed!.agentBodies as readonly PluginAgentBody[] | undefined)?.find(item => item.entry_id === method.skill_id)?.body;
      if (body === undefined || method.resources?.length) throw skillErrors.authored_unknown('Skill package was not authored here', { key: 'workbench.skill-authoring.error.edit-in-settings' });
      return folderSkill(method, body);
    });
  }

  /** The package holding `skills`, as it will be installed. */
  private draftOf(skills: readonly FolderSkill[], scope: SkillScope) {
    return contentPackageDraft({ plugin_uuid: SKILL_AUTHORED_PLUGIN_UUIDS[scope], name: packageName(), scope, skills });
  }

  private holdMayEdit(skillId: string, caller: ActionExecutionContext): () => void {
    const check = this.ports.holdEdit
      ? this.ports.holdEdit(skillId, caller)
      : () => Boolean(this.ports.mayEdit?.(skillId, caller));
    return () => {
      if (!check()) throw new ActionError('actions.forbidden', 'No grant to edit this skill', { text_key: 'workbench.skill-authoring.error.edit-denied' });
    };
  }

  /** Commit the chosen Skills through the ordinary install preview, re-checking held edit authority across every async yield (C-09). */
  private async publish(draft: ReturnType<typeof contentPackageDraft>, who: Who, caller: ActionExecutionContext, assertEdit: () => void, complete?: () => void) {
    assertEdit();
    const { preview_id } = await this.ports.preview(draft, who, caller);
    assertEdit();
    return this.ports.install.confirm({ preview_id, consent: true }, who, caller, () => {
      assertEdit();
      complete?.();
    });
  }

  /**
   * Saves a new Skill or replaces one of the person's own in place; every other Skill of the scope stays as it was.
   * Only the latest content is kept, same-name Skills are allowed (distinct UUIDs), and the later save always wins (decision 70).
   * `complete` settles what goes with the save inside the install's own commit (`saveOwnSkill`'s source record).
   */
  async save(input: SkillSave, who: Who, caller: ActionExecutionContext, complete?: (skillId: string) => void): Promise<SkillAuthoredSaveResult> {
    assertScopeInPartition(input.scope, who);
    const fields = checkedFields(input);
    // Removed Skills can still have drafts and usage records after their package bytes are gone.
    const targetSkillId = input.skill_id ?? mintAssetUuid();
    const assertEdit = this.holdMayEdit(targetSkillId, caller);
    const active = this.ports.activeScenes ? await this.ports.activeScenes(input.scope, who.project_id, caller.locale) : builtinActiveSkillScenes();
    if (!skillAudienceActive(fields.applies_to, active)) {
      throw skillErrors.authored_invalid('Skill target scene unavailable', { key: 'workbench.skill-authoring.error.scene-unavailable' }, { field: 'applies_to' });
    }
    const installed = await this.ports.installed(SKILL_AUTHORED_PLUGIN_UUIDS[input.scope], input.scope, who.project_id), held = this.held(installed);
    const current = held.find(skill => skill.declaration.skill_id === input.skill_id)?.declaration;
    if (input.skill_id !== undefined && !current) throw skillErrors.authored_unknown('Authored skill missing in this scope', { key: 'workbench.skill-authoring.error.missing' });
    const others = held.filter(skill => skill.declaration.skill_id !== input.skill_id);
    const declaration = declarationOf(current?.skill_id ?? targetSkillId, fields);
    assertEdit();
    const draft = this.draftOf([...others, folderSkill(declaration, fields.body)], input.scope);
    const result = await this.publish(draft, who, caller, assertEdit,
      complete && (() => complete(declaration.skill_id)));
    return { ...result, skill_id: declaration.skill_id };
  }

  /** Takes one of the person's own Skills away, updating the package in place or uninstalling it when it was the last. */
  async remove(input: SkillAuthoredRemoveRequest, who: Who, caller: ActionExecutionContext): Promise<SkillAuthoredRemoveResult> {
    assertScopeInPartition(input.scope, who);
    const assertEdit = this.holdMayEdit(input.skill_id, caller);
    const installed = await this.ports.installed(SKILL_AUTHORED_PLUGIN_UUIDS[input.scope], input.scope, who.project_id), held = this.held(installed);
    const current = held.find(skill => skill.declaration.skill_id === input.skill_id)?.declaration;
    if (!current) throw skillErrors.authored_unknown('Authored skill missing in this scope', { key: 'workbench.skill-authoring.error.missing' });
    assertEdit();
    const rest = held.filter(skill => skill.declaration.skill_id !== input.skill_id);
    if (rest.length) await this.publish(this.draftOf(rest, input.scope), who, caller, assertEdit);
    else {
      assertEdit();
      await this.ports.uninstall(input.scope, who, caller);
    }
    return { skill_id: input.skill_id, remaining: rest.length };
  }
}

/**
 * Saving the form (`skills.authored.save`, the person's own act alone): the fields as the Skill's content now. A copy's source, and the
 * placeholders it replaced, are recorded in the same commit as the install, so a refused record leaves the Skill as it was.
 */
export async function saveOwnSkill(service: SkillAuthoringService, cases: SkillCaseStore, input: SkillAuthoredSaveRequest, who: Who, caller: ActionExecutionContext): Promise<SkillAuthoredSaveResult> {
  const lineage = input.lineage, scopeRef = input.scope === 'home' ? 'home' : who.project_id;
  return service.save({ ...input.fields, scope: input.scope, ...(input.skill_id !== undefined ? { skill_id: input.skill_id } : {}) }, who, caller, lineage && (skillId => {
    try { cases.recordLineage(scopeRef, skillId, lineage); }
    catch (error) {
      hostLog.error('skills', 'lineage_record_failed', error, { skill_id: skillId });
      throw new ActionError('actions.execution_failed', 'Skill draft generation failed', { cause: error, text_key: 'common.error.internal' });
    }
  }));
}

/**
 * One sentence into the form's fields, by the configured text model under the registered instructions (`skills.draft`). It proposes
 * only and writes nothing. The answer that came back is handed to the person whole, for the form to show and saving to check (decision
 * 70, D-34): nothing is cut to the form's limits, and an answer that is not the fields as JSON opens as the body of an empty form,
 * marked `json_invalid`. Only a cancel or a withdrawn model connection (C-09) ends it without an answer.
 */
export async function draftSkill(intent: string, complete: SkillModel | undefined, authority: HostTextRequestOptions | undefined,
  declared: (appliesTo: unknown) => boolean = appliesTo => skillAudienceActive(appliesTo, builtinActiveSkillScenes())): Promise<SkillFieldsProposal> {
  const asked = intent.trim();
  if (!asked) throw skillErrors.authored_invalid('Empty skill draft intent', { key: 'workbench.skill-authoring.error.intent-required' }, { field: 'intent' });
  if (!complete) throw textModelRequired();
  await authority?.beforeDispatch?.();
  const answer = await complete(SKILL_DRAFT, { intent: asked }, { ...authority, structured: SKILL_DRAFT_OUTPUT });
  await authority?.beforeDispatch?.();
  answer.validateResult();
  const truncated = answer.kept === 'truncated';
  const fields = answer.structured as SkillFieldReply | undefined;
  const name = fields?.name?.trim().replace(/\s+/gu, ' ') ?? '', description = fields?.description?.trim() ?? '';
  const body = fields?.body?.trim().replace(/\r\n?/gu, '\n') ?? '';
  if (!name && !description && !body) return { name: '', description: '', applies_to: 'assistant', body: answer.value, truncated, json_invalid: true };
  const whenNot = fields?.when_not_to_use?.trim(), audience = fields?.applies_to?.trim();
  // A well-formed name is not enough: the model may only pick someone this Home has (BL-b44-coding-scene-enum).
  const applies = audience && declared(audience) ? audience : 'assistant';
  return { name, description, applies_to: applies, body, truncated, ...(whenNot ? { when_not_to_use: whenNot } : {}) };
}
