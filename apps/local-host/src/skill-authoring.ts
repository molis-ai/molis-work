import { randomUUID } from "node:crypto";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { lstatSync, realpathSync } from "node:fs";
import type { CharacterImportRuntimeId, CharacterImportSkill } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { type ContentPackageDraft, type PluginAgentBody, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDeclaration, SkillAppliesTo } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import {
  SKILL_AUTHORED_PLUGIN_UUIDS, SKILL_EXCERPT_CHARS, skillErrors,
  type SkillAuthoredFields, type SkillAuthoredRemoveRequest, type SkillAuthoredRemoveResult,
  type SkillAuthoredSaveRequest, type SkillAuthoredSaveResult, type SkillFieldsProposal,
  type SkillImportCandidate, type SkillImportConfirmRequest, type SkillImportConfirmResult,
  type SkillImportPreview, type SkillImportPreviewRequest, type SkillImportSource,
  type SkillInstallPreview, type SkillScope,
} from "@molis-ai/molis-work-contracts/services/skills";
import { activeLocale, hostLog, localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { contentPackageDraft, mintAssetUuid, skillBodyPath, skillFromFolder, stripSkillFrontmatter, type FolderSkill } from "@molis-ai/molis-work-plugin-sdk";
import { matchLocale, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters, cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { skillDisplayWords } from "./agent-definitions/display-words.js";
import { SKILL_DRAFT_OUTPUT, type SkillFieldReply, type SkillModel } from "./agent-definitions/skill-catalog-host.js";
import type { SkillCaseStore } from "./agent-definitions/skill-settings.js";
import { SKILL_DRAFT } from "./agent-definitions/system-prompts.js";
import { CharacterScan, createCharacterDiscovery } from "./character-import-discovery.js";
import { localizedToolName } from "./sessions-tool-name.js";
import { pickLocalDirectory } from "./directory-picker.js";
import { textModelRequired, type HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import type { InstalledRelease } from "./installed-release.js";
import { builtinActiveSkillScenes, skillAudienceActive, skillSceneChoicesOf, type ActiveSkillScene } from "./plugin-scenes.js";
import type { PluginInstallService } from "./plugin-install-service.js";

/** The package's own name; the settings page shows its own words for this plugin id. */
const packageName = () => readWorkbenchText("workbench.skill-authoring.package-name");
const SUMMARY_CHARS = 300;

interface Who { project_id: string; actor_id: string }

// ---- Skill import directory picker grants ----

const DIRECTORY_TTL = 5 * 60_000;
const refusedDirectory = () => skillErrors.import_source_unavailable("Skill directory grant expired or used", { key: "workbench.settings-skills.directory-expired" });

/** A picker result is read-only, bound to one person/project and consumed by one preview. It is never a plugin directory grant. */
export class SkillImportDirectories {
  private readonly grants = new Map<string, Who & { root: string; expires: number; dev: number; ino: number }>();
  constructor(private readonly pick = pickLocalDirectory, private readonly now = Date.now) {}

  async select(who: Who, beforeEffect: () => Promise<void>, signal?: AbortSignal) {
    await beforeEffect();
    const result = await this.pick(readWorkbenchText("workbench.settings-skills.directory-prompt"), signal);
    await beforeEffect();
    signal?.throwIfAborted();
    for (const [id, grant] of this.grants) if (grant.expires <= this.now() || grant.actor_id === who.actor_id && grant.project_id === who.project_id) this.grants.delete(id);
    if (result.status === "cancelled") return { status: "cancelled" as const };
    if (result.status !== "picked") throw skillErrors.import_source_unavailable("Skill directory picker unavailable", { key: "workbench.settings-skills.directory-unavailable" });
    const root = realpathSync(result.path), stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw refusedDirectory();
    const directory_id = randomUUID();
    if (this.grants.size >= 32) this.grants.delete(this.grants.keys().next().value!);
    this.grants.set(directory_id, { ...who, root, expires: this.now() + DIRECTORY_TTL, dev: stat.dev, ino: stat.ino });
    return { status: "picked" as const, directory_id };
  }

  read(id: string, who: Who) {
    const grant = this.grants.get(id);
    if (!grant || grant.actor_id !== who.actor_id || grant.project_id !== who.project_id) throw refusedDirectory();
    this.grants.delete(id);
    const stat = lstatSync(grant.root, { throwIfNoEntry: false });
    if (grant.expires <= this.now() || !stat?.isDirectory() || stat.isSymbolicLink() || stat.dev !== grant.dev || stat.ino !== grant.ino || realpathSync(grant.root) !== grant.root) throw refusedDirectory();
    const scan = new CharacterScan("codex", { followSkillRootLinks: false });
    scan.allow(grant.root);
    scan.scanSkills(grant.root);
    if (scan.outsideSelectedRoots || scan.incomplete || scan.skills.some(skill => skill.incomplete)) throw skillErrors.import_source_unavailable("Skill directory scan incomplete or outside selection", { key: "workbench.settings-skills.directory-incomplete" });
    return { root: grant.root, skills: scan.skills };
  }
}

// ---- Skill import from local runtimes and chosen directories ----

const MAX_PREVIEWS = 32;

export function suggestedAppliesTo(_source: SkillImportSource): SkillAppliesTo {
  return "both";
}

export interface SkillImportPorts {
  directories?: SkillImportDirectories;
  scan(runtime: CharacterImportRuntimeId): { root: string; skills: CharacterImportSkill[] } | null;
  installed(pluginId: string, scope: SkillScope, projectId: string): Promise<InstalledRelease["packaged"] | undefined>;
  retainedOf(pluginId: string): NonNullable<InstalledRelease["packaged"]>[];
  preview(input: ContentPackageDraft, who: { actor_id: string; project_id: string }, caller: ActionExecutionContext): Promise<{ preview_id: string }>;
  install: Pick<PluginInstallService, "confirm">;
  activeScenes?(scope: SkillScope, projectId: string, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>>;
}

export function localSkillScan(userHome: string, env: NodeJS.ProcessEnv = process.env): SkillImportPorts["scan"] {
  return runtime => {
    const [found] = createCharacterDiscovery({ userHome, env }).discover({ runtime_id: runtime });
    return found ? { root: found.snapshot.config_root, skills: found.snapshot.skills } : null;
  };
}

interface HeldSkill { read: FolderSkill; files: Map<string, Uint8Array> }
interface Held { who: Who; plugin_id: string; name: string; skills: Map<string, HeldSkill> }

const runsScripts = (skill: CharacterImportSkill) => skill.files.some(file => file.path.startsWith("scripts/"));
const bytesOf = (file: CharacterImportSkill["files"][number]) => Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8");

function importedFolderSkill(skill: CharacterImportSkill, suggested: SkillAppliesTo): HeldSkill | string {
  if (lstatSync(skill.path, { throwIfNoEntry: false })?.isSymbolicLink()) return readWorkbenchText("workbench.skill-import.error.symlink");
  const files = new Map(skill.files.map((file): [string, Uint8Array] => [file.path, bytesOf(file)]));
  try {
    const read = skillFromFolder(files, { applies_to: suggested });
    if (skill.compatibility === "native-only") read.declaration.native_only_reason = skill.reason ?? readWorkbenchText("workbench.skill-import.native-only-default");
    return { read, files };
  }
  catch (error) {
    if (!(error instanceof ActionError)) throw error;
    const problems = (error.details as { problems?: Array<{ path?: string; reason: string }> } | undefined)?.problems;
    if (!problems?.length) return localizeWebErrorMessage(error, "common.error.invalid");
    const reasons = problems.map(problem => problem.path ? readWorkbenchText("workbench.skill-import.error.problem-at", undefined, [
      { name: "file", kind: "text", text: problem.path }, { name: "reason", kind: "text", text: problem.reason },
    ]) : problem.reason);
    // The reasons are the parser's own, in English, for whoever wrote the file: the sentence around them says what they are about.
    return readWorkbenchText("workbench.skill-import.error.problems", undefined, [{ name: "problems", kind: "list", items: reasons }]);
  }
}

function sourcePluginUuid(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${"89ab"[parseInt(hex[16]!, 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export class SkillImportService {
  private readonly directories: SkillImportDirectories;
  private readonly held = new Map<string, Held>();
  constructor(private readonly ports: SkillImportPorts) { this.directories = ports.directories ?? new SkillImportDirectories(); }

  selectDirectory(who: Who, beforeEffect: () => Promise<void>, signal?: AbortSignal) { return this.directories.select(who, beforeEffect, signal); }

  async preview(input: SkillImportPreviewRequest, who: Who, locale?: string): Promise<SkillImportPreview> {
    const source = input.source;
    const found = source.kind === "runtime" ? this.ports.scan(source.runtime_id) : this.directories.read(source.directory_id, who);
    const sourceName = source.kind === "runtime"
      ? localizedToolName(source.runtime_id, externalTool(source.runtime_id).display_name, locale)
      : readWorkbenchText("workbench.settings-skills.project-directory", locale);
    if (!found) throw skillErrors.import_source_unavailable("Skill source unavailable", { key: "workbench.settings-skills.no-skills-found-in-this-source" });
    const plugin_id = sourcePluginUuid(sha256Hex(`${source.kind}\0${source.kind === "runtime" ? source.runtime_id : ""}\0${found.root}`));
    const isPersonal = who.project_id === PERSONAL_SPACE_PROJECT_ID;
    const installed = (isPersonal ? undefined : await this.ports.installed(plugin_id, "project", who.project_id)) ?? await this.ports.installed(plugin_id, "home", who.project_id);
    const active = this.ports.activeScenes ? await this.ports.activeScenes(isPersonal ? "home" : "project", who.project_id, locale) : builtinActiveSkillScenes();
    const applies_to = suggestedAppliesTo(input.source), skills = new Map<string, HeldSkill>(), candidates: SkillImportCandidate[] = [];
    for (const skill of found.skills) {
      const read = importedFolderSkill(skill, applies_to), id = typeof read === "string" ? skill.name : read.read.declaration.skill_id;
      const refused = typeof read === "string" ? read : skills.has(id) ? readWorkbenchText("workbench.skill-import.error.duplicate", undefined, [{ name: "skill", kind: "text", text: id }]) : undefined;
      if (!refused) skills.set(id, read as HeldSkill);
      const folder = typeof read === "string" ? undefined : read.read, declaration = folder?.declaration;
      candidates.push({ skill_id: id, name: declaration?.name ?? skill.name, description: declaration?.description ?? skill.description, file_count: skill.files.length,
        bytes: skill.files.reduce((sum, file) => sum + bytesOf(file).length, 0), importable: !refused,
        ...(!refused && folder ? { applies_to: folder.declaration.applies_to, applies_to_from: folder.applies_to_written ? "file" as const : "suggested" as const } : {}),
        compatibility: skill.compatibility,
        ...(refused ? { reason: refused } : skill.reason ? { reason: skill.reason } : {}), runs_scripts: runsScripts(skill),
        change: installed?.manifest.methods?.some(method => method.skill_id === id) ? "upgrade" : "new" });
    }
    const preview_id = randomUUID();
    if (this.held.size >= MAX_PREVIEWS) this.held.delete(this.held.keys().next().value!);
    this.held.set(preview_id, { who, plugin_id, name: source.kind === "runtime" ? readWorkbenchText("workbench.skill-import.imported-name", locale, [{ name: "source", kind: "text", text: sourceName }]) : sourceName, skills });
    const installed_skills = (installed?.manifest.methods ?? []).map(method => ({ skill_id: method.skill_id, name: method.name }));
    return { preview_id, package: { plugin_id, installed: installed !== undefined && installed !== null }, applies_to, candidates, installed_skills, scenes: skillSceneChoicesOf(active) };
  }

  async confirm(input: SkillImportConfirmRequest, who: Who, caller: ActionExecutionContext): Promise<SkillImportConfirmResult> {
    if (input.scope === "project" && who.project_id === PERSONAL_SPACE_PROJECT_ID) {
      throw skillErrors.scope_mismatch("Cannot import to project scope in personal space", { key: "workbench.skill-authoring.error.personal-scope" });
    }
    const held = this.held.get(input.preview_id);
    if (!held || held.who.actor_id !== who.actor_id || held.who.project_id !== who.project_id) {
      throw skillErrors.import_preview_unknown("Skill preview missing, used or outside scope", { key: "workbench.skill-import.error.preview-expired" });
    }
    this.held.delete(input.preview_id);
    const found = input.skill_ids.map(id => [id, held.skills.get(id) ?? (() => { throw skillErrors.import_skill_unknown("Skill not in this import preview", { key: "workbench.skill-import.error.not-in-preview", args: { skill: id } }); })()] as const);
    const choices = new Map<string, SkillAppliesTo>();
    for (const item of input.applies_to ?? []) {
      if (choices.has(item.skill_id) || !input.skill_ids.includes(item.skill_id)) throw skillErrors.import_applies_to_invalid("Duplicate target or unselected skill", { key: "workbench.skill-import.error.target-duplicate", args: { skill: item.skill_id } });
      choices.set(item.skill_id, item.applies_to);
    }
    const chosen = found.map(([id, skill]) => {
      const choice = choices.get(id);
      if (skill.read.applies_to_written) {
        if (choice) throw skillErrors.import_applies_to_invalid("Skill declares its own audience", { key: "workbench.skill-import.error.target-fixed", args: { skill: id } });
        return skill.read;
      }
      if (!choice) throw skillErrors.import_applies_to_invalid("Skill import requires an audience", { key: "workbench.skill-import.error.target-required", args: { skill: id } });
      const selected = skillFromFolder(skill.files, { applies_to: choice });
      if (skill.read.declaration.native_only_reason) selected.declaration.native_only_reason = skill.read.declaration.native_only_reason;
      return selected;
    });
    const active = this.ports.activeScenes ? await this.ports.activeScenes(input.scope, who.project_id, caller.locale) : builtinActiveSkillScenes();
    await caller.beforeEffect();
    for (const skill of chosen) {
      if (!skillAudienceActive(skill.declaration.applies_to, active)) {
        throw skillErrors.import_applies_to_invalid("Selected skill scene unavailable", { key: "workbench.skill-import.error.target-unavailable", args: { skill: skill.declaration.skill_id } });
      }
    }
    const draft = contentPackageDraft({ plugin_uuid: held.plugin_id, name: held.name, scope: input.scope, skills: chosen });
    const { preview_id } = await this.ports.preview(draft, who, caller);
    return this.ports.install.confirm({ preview_id, consent: true }, who, caller);
  }
}

// ---- User-authored skills ----

type SkillSave = SkillAuthoredFields & { scope: SkillScope; skill_id?: string };

export interface SkillAuthoringPorts extends Pick<SkillImportPorts, "installed" | "retainedOf" | "preview" | "install" | "activeScenes"> {
  uninstall(scope: SkillScope, who: Who, caller: ActionExecutionContext): Promise<void>;
  mayEdit?(skillId: string, caller: ActionExecutionContext): boolean;
  holdEdit?(skillId: string, caller: ActionExecutionContext): () => boolean;
}

function assertScopeInPartition(scope: SkillScope, who: Who): void {
  if (scope === "project" && who.project_id === PERSONAL_SPACE_PROJECT_ID) {
    throw skillErrors.authored_invalid("Personal skills cannot be project-only", { key: "workbench.skill-authoring.error.personal-scope" }, { field: "scope" });
  }
}


function checkedFields(input: SkillAuthoredFields): SkillAuthoredFields {
  const name = input.name.trim(), description = input.description.trim(), body = input.body.trim();
  const whenNot = input.when_not_to_use?.trim(), hint = input.argument_hint?.trim();
  if (!name) throw skillErrors.authored_invalid("Empty skill name", { key: "workbench.skill-authoring.error-name" }, { field: "name" });
  if (/[\r\n]/u.test(name)) throw skillErrors.authored_invalid("Multiline skill name", { key: "workbench.skill-authoring.error.name-line" }, { field: "name" });
  if (!description) throw skillErrors.authored_invalid("Empty skill description", { key: "workbench.skill-authoring.error-description" }, { field: "description" });
  if (!body) throw skillErrors.authored_invalid("Empty skill instructions", { key: "workbench.skill-authoring.error-body" }, { field: "body" });
  return { name, description, applies_to: input.applies_to, body, ...(whenNot ? { when_not_to_use: whenNot } : {}), ...(hint ? { argument_hint: hint } : {}) };
}

const declarationOf = (skillId: string, fields: SkillAuthoredFields): PluginMethodDeclaration => ({
  skill_id: skillId, name: fields.name, summary: cutHead(fields.description, SUMMARY_CHARS), tools: [], description: fields.description,
  ...(fields.when_not_to_use ? { when_not_to_use: fields.when_not_to_use } : {}), applies_to: fields.applies_to,
  ...(fields.argument_hint ? { argument_hint: fields.argument_hint } : {}), body: skillBodyPath(skillId),
}) as PluginMethodDeclaration;

const authoredFolderSkill = (declaration: PluginMethodDeclaration, body: string | Uint8Array): FolderSkill =>
  ({ declaration, applies_to_written: true, files: new Map([[declaration.body!, typeof body === "string" ? new TextEncoder().encode(body) : body]]) });

export class SkillAuthoringService {
  constructor(private readonly ports: SkillAuthoringPorts) {}

  private held(installed: Awaited<ReturnType<SkillImportPorts["installed"]>>): FolderSkill[] {
    return (installed?.manifest.methods ?? []).map(method => {
      const body = (installed!.agentBodies as readonly PluginAgentBody[] | undefined)?.find(item => item.entry_id === method.skill_id)?.body;
      if (body === undefined || method.resources?.length) throw skillErrors.authored_unknown("Skill package was not authored here", { key: "workbench.skill-authoring.error.edit-in-settings" });
      return authoredFolderSkill(method, body);
    });
  }

  private draftOf(skills: readonly FolderSkill[], scope: SkillScope) {
    return contentPackageDraft({ plugin_uuid: SKILL_AUTHORED_PLUGIN_UUIDS[scope], name: packageName(), scope, skills });
  }

  private holdMayEdit(skillId: string, caller: ActionExecutionContext): () => void {
    const check = this.ports.holdEdit
      ? this.ports.holdEdit(skillId, caller)
      : () => Boolean(this.ports.mayEdit?.(skillId, caller));
    return () => {
      if (!check()) throw new ActionError("actions.forbidden", "No grant to edit this skill", { text_key: "workbench.skill-authoring.error.edit-denied" });
    };
  }

  private async publish(draft: ReturnType<typeof contentPackageDraft>, who: Who, caller: ActionExecutionContext, assertEdit: () => void, complete?: () => void) {
    assertEdit();
    const { preview_id } = await this.ports.preview(draft, who, caller);
    assertEdit();
    return this.ports.install.confirm({ preview_id, consent: true }, who, caller, () => {
      assertEdit();
      complete?.();
    });
  }

  async save(input: SkillSave, who: Who, caller: ActionExecutionContext, complete?: (skillId: string) => void): Promise<SkillAuthoredSaveResult> {
    assertScopeInPartition(input.scope, who);
    const fields = checkedFields(input);
    const targetSkillId = input.skill_id ?? mintAssetUuid();
    const assertEdit = this.holdMayEdit(targetSkillId, caller);
    const active = this.ports.activeScenes ? await this.ports.activeScenes(input.scope, who.project_id, caller.locale) : builtinActiveSkillScenes();
    if (!skillAudienceActive(fields.applies_to, active)) {
      throw skillErrors.authored_invalid("Skill target scene unavailable", { key: "workbench.skill-authoring.error.scene-unavailable" }, { field: "applies_to" });
    }
    const installed = await this.ports.installed(SKILL_AUTHORED_PLUGIN_UUIDS[input.scope], input.scope, who.project_id), held = this.held(installed);
    const current = held.find(skill => skill.declaration.skill_id === input.skill_id)?.declaration;
    if (input.skill_id !== undefined && !current) throw skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.missing" });
    const others = held.filter(skill => skill.declaration.skill_id !== input.skill_id);
    const declaration = declarationOf(current?.skill_id ?? targetSkillId, fields);
    assertEdit();
    const draft = this.draftOf([...others, authoredFolderSkill(declaration, fields.body)], input.scope);
    const result = await this.publish(draft, who, caller, assertEdit,
      complete && (() => complete(declaration.skill_id)));
    return { ...result, skill_id: declaration.skill_id };
  }

  async remove(input: SkillAuthoredRemoveRequest, who: Who, caller: ActionExecutionContext): Promise<SkillAuthoredRemoveResult> {
    assertScopeInPartition(input.scope, who);
    const assertEdit = this.holdMayEdit(input.skill_id, caller);
    const installed = await this.ports.installed(SKILL_AUTHORED_PLUGIN_UUIDS[input.scope], input.scope, who.project_id), held = this.held(installed);
    const current = held.find(skill => skill.declaration.skill_id === input.skill_id)?.declaration;
    if (!current) throw skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.missing" });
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

export async function saveOwnSkill(service: SkillAuthoringService, cases: SkillCaseStore, input: SkillAuthoredSaveRequest, who: Who, caller: ActionExecutionContext): Promise<SkillAuthoredSaveResult> {
  const lineage = input.lineage, scopeRef = input.scope === "home" ? "home" : who.project_id;
  return service.save({ ...input.fields, scope: input.scope, ...(input.skill_id !== undefined ? { skill_id: input.skill_id } : {}) }, who, caller, lineage && (skillId => {
    try { cases.recordLineage(scopeRef, skillId, lineage); }
    catch (error) {
      hostLog.error("skills", "lineage_record_failed", error, { skill_id: skillId });
      throw new ActionError("actions.execution_failed", "Skill draft generation failed", { cause: error, text_key: "common.error.internal" });
    }
  }));
}

export async function draftSkill(intent: string, complete: SkillModel | undefined, authority: HostTextRequestOptions | undefined,
  declared: (appliesTo: unknown) => boolean = appliesTo => skillAudienceActive(appliesTo, builtinActiveSkillScenes())): Promise<SkillFieldsProposal> {
  const asked = intent.trim();
  if (!asked) throw skillErrors.authored_invalid("Empty skill draft intent", { key: "workbench.skill-authoring.error.intent-required" }, { field: "intent" });
  if (!complete) throw textModelRequired();
  await authority?.beforeDispatch?.();
  const answer = await complete(SKILL_DRAFT, { intent: asked }, { ...authority, structured: SKILL_DRAFT_OUTPUT });
  await authority?.beforeDispatch?.();
  answer.validateResult();
  const truncated = answer.kept === "truncated";
  const fields = answer.structured as SkillFieldReply | undefined;
  const name = fields?.name?.trim().replace(/\s+/gu, " ") ?? "", description = fields?.description?.trim() ?? "";
  const body = fields?.body?.trim().replace(/\r\n?/gu, "\n") ?? "";
  if (!name && !description && !body) return { name: "", description: "", applies_to: "assistant", body: answer.value, truncated, json_invalid: true };
  const whenNot = fields?.when_not_to_use?.trim(), audience = fields?.applies_to?.trim();
  const applies = audience && declared(audience) ? audience : "assistant";
  return { name, description, applies_to: applies, body, truncated, ...(whenNot ? { when_not_to_use: whenNot } : {}) };
}

// ---- Skill install previews ----

export interface PackagedSkillSet {
  readonly manifest: Pick<PluginManifest, "plugin_uuid" | "methods"> & Partial<Pick<PluginManifest, "entrypoints">>;
  readonly localePacks?: PluginLocaleReader | null;
  readonly agentBodies?: readonly PluginAgentBody[];
}

type Skill = { declaration: PluginMethodDeclaration; body: string; written: boolean; reader: PluginLocaleReader | null };

const skillsOf = (pkg: PackagedSkillSet): Map<string, Skill> => {
  const written = Object.values<string>(SKILL_AUTHORED_PLUGIN_UUIDS).includes(pkg.manifest.plugin_uuid);
  return new Map((pkg.manifest.methods ?? []).map(declaration => [declaration.skill_id,
    { declaration, body: pkg.agentBodies?.find(item => item.entry_id === declaration.skill_id)?.body ?? "", written, reader: pkg.localePacks ?? null }]));
};

const resourceKey = (skill: Skill) => JSON.stringify((skill.declaration.resources ?? []).map(item => [item.path, item.sha256]).sort());

function changeOf(next: Skill, installed: Skill): "body_changed" | "resources_changed" | undefined {
  return next.body !== installed.body ? "body_changed" : resourceKey(next) !== resourceKey(installed) ? "resources_changed" : undefined;
}

function previewSkill(skill: Skill, change?: SkillInstallPreview["change"]): SkillInstallPreview {
  const { declaration } = skill, resources = declaration.resources ?? [];
  const locale = skill.reader ? matchLocale(activeLocale(), skill.reader.available, skill.reader.default) : null;
  const words = skillDisplayWords(declaration, skill.reader, locale);
  return { skill_id: declaration.skill_id, name: words.name, description: words.description,
    ...(words.when_to_use ? { when_to_use: words.when_to_use } : {}), ...(words.when_not_to_use ? { when_not_to_use: words.when_not_to_use } : {}),
    applies_to: declaration.applies_to, user_invocable: declaration.user_invocable ?? true,
    ...(declaration.native_only_reason ? { native_only_reason: declaration.native_only_reason } : {}),
    ...(words.argument_hint ? { argument_hint: words.argument_hint } : {}), tools: [...declaration.tools],
    resources: resources.map(item => ({ path: item.path, role: item.role, bytes: item.bytes })), runs_scripts: resources.some(item => item.role === "script"),
    connector_categories: [...declaration.connector_categories ?? []], excerpt: cutCharacters(skill.written ? skill.body : stripSkillFrontmatter(skill.body), SKILL_EXCERPT_CHARS),
    ...(change ? { change } : {}),
    state: "auto" };
}

export function skillInstallPreviews(next: PackagedSkillSet, installed?: PackagedSkillSet): SkillInstallPreview[] {
  const skills = skillsOf(next), before = installed ? skillsOf(installed) : undefined;
  const previews = [...skills.values()].map(skill => {
    if (!before) return previewSkill(skill);
    const held = before.get(skill.declaration.skill_id);
    if (!held) return previewSkill(skill, "added");
    return previewSkill(skill, changeOf(skill, held));
  });
  for (const held of before?.values() ?? []) if (!skills.has(held.declaration.skill_id)) previews.push(previewSkill(held, "removed"));
  return previews;
}
