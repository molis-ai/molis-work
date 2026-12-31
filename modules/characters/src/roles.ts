import { createHash, randomUUID } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { parseSkillRefs } from "@molis-ai/molis-work-contracts/services/skills";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { BlueprintPartOrigin } from "@molis-ai/molis-work-contracts/modules/characters";
import { parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { characterErrors, stableRefOf, characterIdOf, characterRefKey, CHARACTER_UNAVAILABLE_KEYS, parseCharacterTools, type CharacterChoiceRef, type CharacterPluginRoleEntry, type CharacterRoleUnavailable, type PluginCharacterRef, type CharacterDefaultSelection, type CharacterDefaults, type CharacterRecord, type CharacterMemberEntry, type CharacterOriginalEntry,
  type CharacterRole, type CharacterRoleAvailability, type CharacterRoleCatalog, type CharacterRoleContent, type CharacterRoleReadQuery, type CharacterRoleReadResult, type CharacterRoleSection,
  type CharacterTemplateAdoptionResult, type CharacterTemplateRevertInput, type CharacterTemplateRevertResult, type CharacterRoleSnapshot, type CharacterRoleResolution,
  type CharacterChange, type CharacterMemberBefore, type CharacterMemberSections, type CharacterRoleRef, type CharacterSectionStatus, type CharacterTaskSelection, type CharacterTemplateAdoptionInput, type EffectiveCharacterSelection, type PersonalCharacterRef,
  type ProjectCharacterMemberRef, type ProjectCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { canonicalJsonText, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnPromptTextStore } from "@molis-ai/molis-work-contracts/services/prompts";

/** A project member's own way of working, while it does not follow the original's. */
const memberText = (memberId: string): string => `member.${memberId}`;

/** What a section holds: the way of working, or what it may use. The title always comes from the original. */
type SectionValue = { work_style: { instructions: string }; capabilities: Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills"> };
/**
 * A section the member changed, with what the original said at that time (`acknowledged`), to tell when it has moved on since. The member's own way of
 * working is a prompt of the person's: its text is kept by the prompt package (`memberText`), and the original's is only compared, so by hash.
 */
type StoredSections = CharacterMemberSections;
const SECTIONS: readonly CharacterRoleSection[] = ["work_style", "capabilities"];
const FOLLOW: StoredSections = { work_style: { mode: "follow" }, capabilities: { mode: "follow" } };

interface MemberRow { member_id: string; project_id: string; character_id: string; state: "active" | "disabled" | "removed"; created_at: string; updated_at: string;
  sections: StoredSections; origin: BlueprintPartOrigin | null }

export const optionalCapabilities = (value: Pick<CharacterRoleContent, "action_tools" | "skills">) => ({
  ...(value.action_tools === undefined ? {} : { action_tools: value.action_tools }),
  ...(value.skills?.length ? { skills: value.skills } : {}),
});
const sectionOf = <S extends CharacterRoleSection>(content: CharacterRoleContent, section: S): SectionValue[S] => (section === "work_style"
  ? { instructions: content.instructions } : { host_tools: content.host_tools, ...optionalCapabilities(content) }) as SectionValue[S];
const withSection = (content: CharacterRoleContent, section: CharacterRoleSection, value: SectionValue[CharacterRoleSection]): CharacterRoleContent => {
  if (section === "work_style") return { ...content, instructions: (value as SectionValue["work_style"]).instructions };
  const { action_tools: _dropped, skills: _skills, ...rest } = content, caps = value as SectionValue["capabilities"];
  return { ...rest, host_tools: caps.host_tools, ...optionalCapabilities(caps) };
};
const roleContentOf = (draft: Pick<CharacterRecord, "title" | "instructions" | "host_tools" | "action_tools" | "skills" | "import_snapshot">): CharacterRoleContent => ({
  title: draft.title, instructions: draft.instructions, host_tools: draft.host_tools, ...optionalCapabilities(draft),
  ...(draft.import_snapshot ? { import_snapshot: draft.import_snapshot } : {}) });

/** What two roles are the same by: what they are called and everything a model reads or may use. */
export const sameRole = (left: CharacterRoleContent, right: CharacterRoleContent): boolean => {
  const said = ({ title, instructions, host_tools, action_tools, skills }: CharacterRoleContent) => canonicalJsonText({ title, instructions, host_tools: host_tools ?? null, action_tools: action_tools ?? null, skills: skills ?? [] });
  // A template carries no imported files or rules. Those would add instructions the template never declared.
  return !left.import_snapshot && !right.import_snapshot && said(left) === said(right);
};
/** The owner alone keeps the exact original and member revisions at creation for undo. */
type AdoptionStamp = { original: string; member?: string; from_library: boolean };
const receiptIn = (json: string) => {
  const { stamp, ...receipt } = JSON.parse(json) as CharacterTemplateAdoptionResult & { stamp?: AdoptionStamp };
  return { receipt, stamp };
};
/** What a member records of the original when it changes a section: the tools as they were, the instructions by their hash. */
const acknowledgedOf = (content: CharacterRoleContent, section: CharacterRoleSection): unknown =>
  section === "work_style" ? createHash("sha256").update(content.instructions).digest("hex") : sectionOf(content, section);

const hasLiveMember = (db: DatabaseSync, actorId: string, projectId: string, characterId: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM character_members WHERE owner_actor_id = ? AND project_id = ? AND character_id = ? AND state != 'removed'")
    .get(actorId, projectId, characterId));

/** A named creation uses its own unchanged row as the receipt. Personal originals and project members have separate keys. */
export const roleRequestId = (actor: string, request: string, project: string | null = null) => uuidFromDigest(requestDigest(["characters", actor, project, request]));

const readMemberRow = (db: DatabaseSync, actorId: string, projectId: string, memberId: string): MemberRow | null => {
  const row = db.prepare("SELECT member_id, project_id, character_id, state, created_at, updated_at, sections, origin FROM character_members WHERE member_id = ? AND owner_actor_id = ? AND project_id = ?")
    .get(memberId, actorId, projectId) as (Omit<MemberRow, "sections" | "origin"> & { sections: string; origin: string | null }) | undefined;
  return row ? { ...row, sections: JSON.parse(row.sections) as StoredSections, origin: row.origin ? JSON.parse(row.origin) as BlueprintPartOrigin : null } : null;
};

const writeMemberRow = (db: DatabaseSync, actorId: string, row: MemberRow, sections: StoredSections, at: string, state = row.state): void => {
  db.prepare("UPDATE character_members SET sections = ?, state = ?, updated_at = ? WHERE member_id = ? AND owner_actor_id = ? AND project_id = ?")
    // Never the time it already had: a change is told from the one before by it.
    .run(JSON.stringify(sections), state, at > row.updated_at ? at : new Date(Date.parse(row.updated_at) + 1).toISOString(), row.member_id, actorId, row.project_id);
};

/** One role a Plugin installed in the project declares. `unavailable` says why it cannot be used now. */
export interface PluginRoleOffer {
  ref: PluginCharacterRef;
  title: string;
  purpose: string;
  plugin_title: string;
  /** The tools it declares; absent where it says nothing of them. */
  host_tools?: string[];
  unavailable?: Extract<CharacterRoleUnavailable, "plugin_stopped" | "plugin_duplicate">;
}

/** The roles the Plugins of one project bring, read from their declarations at every call: Characters keeps only which ones are turned off. */
export interface PluginRoleSource {
  readonly project_id: string;
  list(): PluginRoleOffer[];
  /**
   * What the role says now, in the person's edition when they edited the prompt, or null while no running Plugin of this project offers it. Asked again before every dispatch.
   * `internal`: its Plugin keeps the prompt to itself, so a round may work as the role and nobody is handed its text.
   */
  read(ref: PluginCharacterRef): (Pick<CharacterRoleContent, "title" | "instructions"> & Pick<AgentRoleDeclaration, "execution" | "host_tools" | "skills"> & { internal: boolean }) | null;
}

/** Resolves roles only within the caller's owner and project. */
export class CharacterRoles {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly records: { get(id: string): CharacterRecord | null },
    private readonly texts: OwnPromptTextStore, private readonly plugins: PluginRoleSource | null = null, private readonly now: () => string = () => new Date().toISOString()) {}

  originOf(characterId: string): BlueprintPartOrigin | null {
    const row = this.db.prepare("SELECT origin FROM character_origins WHERE character_id = ? AND owner_actor_id = ?").get(characterId, this.actorId) as { origin: string } | undefined;
    return row ? JSON.parse(row.origin) as BlueprintPartOrigin : null;
  }

  recordOrigin(characterId: string, origin: BlueprintPartOrigin): void {
    this.db.prepare("INSERT INTO character_origins (character_id, owner_actor_id, origin) VALUES (?, ?, ?)").run(characterId, this.actorId, JSON.stringify(origin));
  }

  personalRole(characterId: string): Extract<CharacterRole, { layer: "personal" }> | null {
    const current = this.records.get(characterId);
    return !current || current.state === "tombstoned" ? null : { layer: "personal", state: current.state,
      current: { kind: "personal", character_id: characterId }, origin: this.originOf(characterId) };
  }

  /** A live member of this project, or `not_found`: another project's member is not told apart from one that never existed. */
  private liveMember(projectId: string, memberId: string): MemberRow {
    const row = readMemberRow(this.db, this.actorId, projectId, memberId);
    if (!row || row.state === "removed") throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
    return row;
  }

  memberIds(projectId: string): string[] {
    return (this.db.prepare("SELECT member_id FROM character_members WHERE owner_actor_id = ? AND project_id = ? AND state != 'removed' ORDER BY created_at, member_id")
      .all(this.actorId, projectId) as Array<{ member_id: string }>).map(row => row.member_id);
  }

  /** How many live members of each original there are, and how many of them changed a section (the global list's 「几个项目在用」). */
  memberUse(): Map<string, { projects: number; changed: number }> {
    const use = new Map<string, { projects: number; changed: number }>();
    for (const row of this.db.prepare("SELECT character_id, sections FROM character_members WHERE owner_actor_id = ? AND state != 'removed'").all(this.actorId) as Array<{ character_id: string; sections: string }>) {
      const entry = use.get(row.character_id) ?? { projects: 0, changed: 0 }, sections = JSON.parse(row.sections) as StoredSections;
      use.set(row.character_id, { projects: entry.projects + 1, changed: entry.changed + Number(SECTIONS.some(section => sections[section].mode === "override")) });
    }
    return use;
  }

  /** The member as a role, or null when it is removed or the original it follows is deleted. */
  memberRole(projectId: string, memberId: string): Extract<CharacterRole, { layer: "project" }> | null {
    const row = readMemberRow(this.db, this.actorId, projectId, memberId), original = row && row.state !== "removed" ? this.personalRole(row.character_id) : null;
    if (!row || !original) return null;
    const latest = this.records.get(row.character_id)!;
    const status = (section: CharacterRoleSection): CharacterSectionStatus => {
      const stored = row.sections[section];
      if (stored.mode === "follow") return { mode: "follow" };
      return { mode: "override", original_changed: !isDeepStrictEqual(stored.acknowledged, acknowledgedOf(latest, section)) };
    };
    return { layer: "project", state: row.state === "active" && original.state === "active" ? "active" : "disabled",
      current: { kind: "project", member_id: memberId, original: original.current }, origin: row.origin,
      sections: { work_style: status("work_style"), capabilities: status("capabilities") } };
  }

  /** A new member of this project following the original in both sections. One live member per original per project. */
  addMember(projectId: string, characterId: string, origin: BlueprintPartOrigin | null = null, requestId?: string): Extract<CharacterRole, { layer: "project" }> {
    if (!this.personalRole(characterId)) throw characterErrors.not_found("Character not found", { key: "workbench.characters.error.not-found" });
    const memberId = requestId === undefined ? randomUUID() : roleRequestId(this.actorId, requestId, projectId);
    const prior = requestId === undefined ? null : readMemberRow(this.db, this.actorId, projectId, memberId);
    if (prior) {
      const role = this.memberRole(projectId, memberId);
      if (prior.character_id !== characterId || prior.updated_at !== prior.created_at || role?.state !== "active")
        throw characterErrors.conflict("Project role changed after joining", { key: "common.error.conflict" });
      return role;
    }
    if (hasLiveMember(this.db, this.actorId, projectId, characterId)) throw characterErrors.conflict("Character is already a project member", { key: "workbench.characters.error.already-member" });
    const at = this.now();
    this.db.prepare("INSERT INTO character_members (member_id, owner_actor_id, project_id, character_id, state, sections, origin, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)")
      .run(memberId, this.actorId, projectId, characterId, JSON.stringify(FOLLOW), origin ? JSON.stringify(origin) : null, at, at);
    return this.memberRole(projectId, memberId)!;
  }

  saveMember(projectId: string, memberId: string, values: Partial<SectionValue>, follow: readonly CharacterRoleSection[] = []): Extract<CharacterRole, { layer: "project" }> {
    const row = this.liveMember(projectId, memberId), original = this.records.get(row.character_id);
    if (!original || original.state === "tombstoned") throw characterErrors.not_found("The original for this role was deleted", { key: "workbench.characters.error.original-deleted" });
    const { work_style, capabilities } = normalizeMemberSections(values), sections = { ...row.sections };
    // The caller's transaction holds the member row and its text together (`CharactersService.transaction`).
    if (follow.includes("work_style")) { sections.work_style = { mode: "follow" }; this.texts.remove(memberText(memberId)); }
    else if (work_style) {
      sections.work_style = { mode: "override", acknowledged: acknowledgedOf(original, "work_style") as string };
      this.texts.write(memberText(memberId), work_style.instructions);
    }
    if (follow.includes("capabilities")) sections.capabilities = { mode: "follow" };
    else if (capabilities) sections.capabilities = { mode: "override", acknowledged: sectionOf(original, "capabilities"), value: capabilities };
    writeMemberRow(this.db, this.actorId, row, sections, this.now());
    return this.memberRole(projectId, memberId)!;
  }

  /** What the member changed in one section, or undefined while it follows the original. */
  private sectionValue(row: MemberRow, section: CharacterRoleSection): SectionValue[CharacterRoleSection] | undefined {
    if (section === "work_style") return row.sections.work_style.mode === "override" ? { instructions: this.texts.read(memberText(row.member_id)) } : undefined;
    return row.sections.capabilities.mode === "override" ? row.sections.capabilities.value : undefined;
  }

  setSection(projectId: string, memberId: string, section: CharacterRoleSection, to: "follow" | "keep"): Extract<CharacterRole, { layer: "project" }> {
    const row = this.liveMember(projectId, memberId);
    if (row.sections[section].mode === "follow") {
      const role = this.memberRole(projectId, memberId);
      if (!role) throw characterErrors.not_found("Character deleted", { key: "workbench.characters.error.deleted" });
      return role;
    }
    return to === "follow" ? this.saveMember(projectId, memberId, {}, [section]) : this.saveMember(projectId, memberId, { [section]: this.sectionValue(row, section) });
  }

  setMemberState(projectId: string, memberId: string, state: MemberRow["state"], restore = false): Extract<CharacterRole, { layer: "project" }> | null {
    const row = restore ? readMemberRow(this.db, this.actorId, projectId, memberId) : this.liveMember(projectId, memberId);
    if (!row) throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
    if (restore && (row.state !== "removed" || state === "removed" || !this.personalRole(row.character_id) || hasLiveMember(this.db, this.actorId, projectId, row.character_id)))
      throw characterErrors.conflict("Role changed after removal", { key: "workbench.characters.error.undo-unavailable" });
    if (row.state !== state) writeMemberRow(this.db, this.actorId, row, row.sections, this.now(), state);
    return state === "removed" ? null : this.memberRole(projectId, memberId);
  }

  /** A member as it is kept, for the write that is about to change it, and when it was last written. */
  kept(projectId: string, memberId: string): { updated_at: string; before: CharacterMemberBefore } | null {
    const row = readMemberRow(this.db, this.actorId, projectId, memberId);
    return row && { updated_at: row.updated_at, before: { state: row.state, sections: row.sections,
      ...(row.sections.work_style.mode === "override" ? { instructions: this.texts.read(memberText(memberId)) } : {}) } };
  }

  /** Puts a member back as one write found it, in the caller's transaction, and refuses once it was written again. */
  putBack(projectId: string, { member_id, updated_at, before }: NonNullable<CharacterChange["member"]>): void {
    const row = readMemberRow(this.db, this.actorId, projectId, member_id);
    if (!row || row.updated_at !== updated_at) throw changedSince();
    if (!before) {
      const chosen = this.defaults(projectId).project;
      if (row.state === "removed" || chosen?.kind === "project" && chosen.member_id === member_id) throw changedSince();
      writeMemberRow(this.db, this.actorId, row, row.sections, this.now(), "removed");
      return;
    }
    if (row.state === "removed" && before.state !== "removed" && (!this.personalRole(row.character_id) || hasLiveMember(this.db, this.actorId, projectId, row.character_id))) throw changedSince();
    const { work_style, capabilities } = before.sections;
    if (work_style.mode === "override") this.texts.write(memberText(member_id), before.instructions ?? ""); else this.texts.remove(memberText(member_id));
    writeMemberRow(this.db, this.actorId, row, { work_style, capabilities: capabilities.mode === "override" ? { ...capabilities, value: normalizeCapabilities(capabilities.value) } : capabilities }, this.now(), before.state);
  }

  putDefaultBack(projectId: string | null, { layer, before, after }: NonNullable<CharacterChange["default"]>): void {
    if (!isDeepStrictEqual(this.defaults(projectId)[layer], after)) throw changedSince();
    this.setDefault(projectId, { layer, selection: before } as CharacterDefaultSelection);
  }

  // ---- the roles this project's Plugins bring ---------------------------------------------------------------------------------------

  /** The project's own source, never another project's: a store opened for one project answers for that project alone. */
  private pluginSource(project: string | null): PluginRoleSource | null {
    return project && this.plugins?.project_id === project ? this.plugins : null;
  }

  /** The roles the person turned off in this project, by `characterRefKey`. */
  pluginRolesOff(project: string): Set<string> {
    return new Set((this.db.prepare("SELECT plugin_id, role_id FROM character_plugin_roles_off WHERE owner_actor_id = ? AND project_id = ?")
      .all(this.actorId, project) as Array<{ plugin_id: string; role_id: string }>).map(row => characterRefKey({ kind: "plugin", ...row })));
  }

  pluginRoles(project: string | null): CharacterPluginRoleEntry[] {
    const source = this.pluginSource(project);
    if (!source) return [];
    const off = this.pluginRolesOff(source.project_id);
    return source.list().map(({ ref, title, purpose, plugin_title, host_tools = null, unavailable }) => {
      const state = off.has(characterRefKey(ref)) ? "disabled" : "active", reason = unavailable ?? (state === "disabled" ? "disabled" : undefined);
      return { ref, title, purpose, plugin_title, state, availability: reason ? { available: false, reason } : { available: true }, host_tools };
    });
  }

  private pluginRole(project: string | null, ref: PluginCharacterRef): CharacterPluginRoleEntry | null {
    return this.pluginRoles(project).find(entry => characterRefKey(entry.ref) === characterRefKey(ref)) ?? null;
  }

  /** Turns a Plugin's role on or off in this project alone. */
  setPluginRoleState(project: string, ref: PluginCharacterRef, state: "active" | "disabled"): CharacterPluginRoleEntry {
    if (!this.pluginRole(project, ref)) throw pluginRoleMissing();
    if (state === "active") this.db.prepare("DELETE FROM character_plugin_roles_off WHERE owner_actor_id = ? AND project_id = ? AND plugin_id = ? AND role_id = ?")
      .run(this.actorId, project, ref.plugin_id, ref.role_id);
    else this.db.prepare("INSERT INTO character_plugin_roles_off (owner_actor_id, project_id, plugin_id, role_id) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .run(this.actorId, project, ref.plugin_id, ref.role_id);
    return this.pluginRole(project, ref)!;
  }

  /**
   * A Plugin's role as it is now: its words, and the tools and Skills it declares, with how far it acts. What it leaves out is the round's
   * own to say. The round it is chosen for holds none it did not hold before (`selectStartCharacter`), so choosing it opens nothing.
   */
  pluginContent(project: string | null, ref: PluginCharacterRef): CharacterRoleContent & Pick<CharacterRoleSnapshot, "execution"> {
    return this.readPluginRole(project, ref, "run");
  }

  private readPluginRole(project: string | null, ref: PluginCharacterRef, purpose: "run" | "copy") {
    const role = this.pluginSource(project)?.read(ref);
    if (!role) throw pluginRoleMissing();
    if (purpose === "copy" && role.internal) throw characterErrors.invalid("Plugin keeps this role's prompt internal", { key: "workbench.plugin-role-offers.error.internal" });
    return { title: role.title, instructions: role.instructions, host_tools: role.host_tools ?? null, ...(role.skills?.length ? { skills: role.skills } : {}), ...(role.execution ? { execution: role.execution } : {}) };
  }

  /** The same content handed out to be read or copied: refused for a role whose Plugin keeps its prompt internal. */
  readablePluginContent(project: string | null, ref: PluginCharacterRef): CharacterRoleContent {
    const { execution: _reach, ...content } = this.readPluginRole(project, ref, "copy");
    return content;
  }

  /** Read current content for management or for freezing one execution. An asserted original must match the member. */
  content(project: string | null, ref: PersonalCharacterRef | ProjectCharacterMemberRef | ProjectCharacterRef): { content: CharacterRoleContent; saved_at: string; character_id: string } {
    const member = ref.kind === "project" && project ? this.liveMember(project, ref.member_id) : null;
    if (ref.kind === "project" && (!member || ("original" in ref && ref.original.character_id !== member.character_id)))
      throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
    const original = this.records.get(ref.kind === "personal" ? ref.character_id : member!.character_id);
    if (!original || original.state === "tombstoned") throw characterErrors.not_found("Personal character not found", { key: "workbench.characters.error.not-found" });
    let content = roleContentOf(original);
    if (member) for (const section of SECTIONS) {
      const value = this.sectionValue(member, section);
      if (value) content = withSection(content, section, value);
    }
    return { content, saved_at: member && member.updated_at > original.updated_at ? member.updated_at : original.updated_at, character_id: original.character_id };
  }

  // ---- defaults and the effective role --------------------------------------------------------------------------------------------

  defaults(project: string | null): { personal: PersonalCharacterRef | null; project: ProjectCharacterMemberRef | PluginCharacterRef | { kind: "assistant" } | null } {
    const read = (key: string) => {
      const row = this.db.prepare("SELECT selection FROM character_defaults WHERE owner_actor_id = ? AND project_id = ?").get(this.actorId, key) as { selection: string } | undefined;
      return row ? JSON.parse(row.selection) as never : null;
    };
    return { personal: read(""), project: project ? read(project) : null };
  }

  /** The personal layer takes an original only; the project layer a member of this project, a role one of its Plugins brings, the Assistant itself, or null to inherit. */
  setDefault(project: string | null, selection: CharacterDefaultSelection): void {
    if (selection.layer === "project" && !project) throw characterErrors.invalid("Project default role needs a project", { key: "workbench.characters.error.project-required" });
    const chosen = selection.selection;
    if (chosen?.kind === "personal" && !this.personalRole(chosen.character_id)) throw characterErrors.not_found("Character not found", { key: "workbench.characters.error.not-found" });
    if (chosen?.kind === "project") this.liveMember(project!, chosen.member_id);
    if (chosen?.kind === "plugin" && !this.pluginRole(project, chosen)) throw pluginRoleMissing();
    const key = selection.layer === "personal" ? "" : project!;
    if (chosen === null) this.db.prepare("DELETE FROM character_defaults WHERE owner_actor_id = ? AND project_id = ?").run(this.actorId, key);
    else this.db.prepare("INSERT INTO character_defaults (owner_actor_id, project_id, selection, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner_actor_id, project_id) DO UPDATE SET selection = excluded.selection, updated_at = excluded.updated_at")
      .run(this.actorId, key, JSON.stringify(chosen), this.now());
  }

  /**
   * The role a new task gets: the task's own choice, else the project's default, else the person's, else the Assistant itself. A project
   * default whose member, original or Plugin's role is turned off or gone gives the Assistant and names it, without falling back to the person's default (user
   * 2026-11-08). A task's own choice that cannot run is refused, never replaced.
   */
  effective(project: string | null, selection?: CharacterTaskSelection): EffectiveCharacterSelection {
    if (selection) {
      if (selection.kind === "assistant") return { kind: "assistant", source: "task" };
      if (selection.kind === "plugin") {
        const entry = this.pluginRole(project, selection);
        if (!entry) throw characterErrors.disabled("Selected role removed or deleted", { key: "common.error.character-removed" });
        if (!entry.availability.available) throw characterErrors.disabled("Selected role disabled", { key: CHARACTER_UNAVAILABLE_KEYS[entry.availability.reason] });
        return { kind: "role", source: "task", role: entry.ref };
      }
      const role = this.roleFor(project, selection);
      if (!role) throw characterErrors.disabled("Selected role removed or deleted", { key: "common.error.character-removed" });
      if (role.state !== "active") throw characterErrors.disabled("Selected role disabled", { key: "common.error.character-disabled" });
      return { kind: "role", source: "task", role: role.current };
    }
    const defaults = this.defaults(project);
    if (project && defaults.project) {
      if (defaults.project.kind === "assistant") return { kind: "assistant", source: "project" };
      const role = this.activeRole(project, defaults.project) as ProjectCharacterRef | PluginCharacterRef | null;
      return role ? { kind: "role", source: "project", role } : { kind: "assistant", source: "assistant", stopped_project_default: defaults.project };
    }
    const personal = defaults.personal ? this.activeRole(project, defaults.personal) as PersonalCharacterRef | null : null;
    return personal ? { kind: "role", source: "personal", role: personal } : { kind: "assistant", source: "assistant" };
  }

  /** The current identity of a selectable role. */
  activeRole(project: string | null, ref: CharacterChoiceRef): CharacterRoleRef | null {
    if (ref.kind === "plugin") { const entry = this.pluginRole(project, ref); return entry?.availability.available ? entry.ref : null; }
    const role = this.roleFor(project, ref);
    return role?.state === "active" ? role.current : null;
  }

  private roleFor(project: string | null, ref: PersonalCharacterRef | ProjectCharacterMemberRef): CharacterRole | null {
    return ref.kind === "personal" ? this.personalRole(ref.character_id) : project ? this.memberRole(project, ref.member_id) : null;
  }

  // ---- what the picker and settings read ------------------------------------------------------------------------------------------

  /** One read for the picker and both settings pages (role-service-design §3 `roles.list`). */
  catalog(project: string | null, drafts: readonly CharacterRecord[]): CharacterRoleCatalog {
    const use = this.memberUse();
    const originals = drafts.filter(draft => draft.state !== "tombstoned").map((draft): CharacterOriginalEntry => {
      const content = roleContentOf(draft);
      const availability: CharacterRoleAvailability = draft.state === "active" ? { available: true } : { available: false, reason: "disabled" };
      return { ref: { kind: "personal", character_id: draft.character_id }, title: content.title, state: draft.state as "active" | "disabled",
        origin: this.originOf(draft.character_id), use: use.get(draft.character_id) ?? { projects: 0, changed: 0 }, availability, ...toolsOf(content) };
    });
    const members = project ? this.memberIds(project).flatMap((memberId): CharacterMemberEntry[] => {
      const role = this.memberRole(project, memberId);
      if (!role) return [];
      const content = this.content(project, role.current).content, original = this.personalRole(role.current.original.character_id)!;
      const availability: CharacterRoleAvailability = role.state === "active" ? { available: true } : { available: false, reason: original.state === "active" ? "disabled" : "original_disabled" };
      return [{ role, title: content.title, availability, ...toolsOf(content) }];
    }) : [];
    return { in_project: Boolean(project), originals, members, plugin_roles: this.pluginRoles(project), defaults: this.defaults(project), effective: this.effective(project) };
  }

  defaultsWithEffective(projectId: string | null): { defaults: CharacterDefaults; effective: EffectiveCharacterSelection } {
    return { defaults: this.defaults(projectId), effective: this.effective(projectId) };
  }

  /** Capture the current role for one round with its owner and project. */
  snapshot(projectId: string | null, ref: CharacterRoleRef): CharacterRoleSnapshot {
    if (ref.kind === "plugin") return { ...this.pluginContent(projectId, ref), ref: structuredClone(ref), character_id: characterIdOf(ref), project_id: projectId,
      owner_actor_id: this.actorId, saved_at: this.now() };
    const built = this.content(projectId, ref);
    return { ...built.content, ref: structuredClone(ref), character_id: built.character_id, project_id: ref.kind === "project" ? projectId : null,
      owner_actor_id: this.actorId, saved_at: built.saved_at };
  }

  /** The role a new task gets (`roles.resolve`): the effective value, the stable choice to keep on the task, and its title. */
  resolve(projectId: string | null, selection?: CharacterTaskSelection): CharacterRoleResolution {
    const effective = this.effective(projectId, selection);
    if (effective.kind === "assistant") return { effective, selection: { kind: "assistant" } };
    return { effective, selection: stableRefOf(effective.role), title: effective.role.kind === "plugin"
      ? this.pluginRole(projectId, effective.role)!.title : this.content(projectId, effective.role).content.title };
  }

  // ---- template adoption (role-scope-contract §3) ---------------------------------------------------------------------------------

  /**
   * Creates or reuses a role for a template, once per request: the same request id with the same request replays the receipt, with
   * another request is `conflict`. `createOriginal` saves the current role in the caller's transaction. A project role that says the same as one of
   * the person's own (`library`) is made from that one, so the same scene used in two projects leaves them one role, not two.
   */
  adopt(project: string | null, input: CharacterTemplateAdoptionInput, createOriginal: (content: CharacterRoleContent) => CharacterRecord,
    library?: { records: readonly CharacterRecord[]; authorize(id: string): void }): CharacterTemplateAdoptionResult {
    if (input.layer === "project" && !project) throw characterErrors.invalid("Project role adoption needs a project", { key: "workbench.characters.error.project-required" });
    const scope = input.layer === "personal" ? "" : project!, digest = requestDigest(input);
    const stored = this.db.prepare("SELECT request_digest, receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?")
      .get(this.actorId, scope, input.request_id) as { request_digest: string; receipt: string } | undefined;
    if (stored) {
      if (stored.request_digest !== digest) throw characterErrors.conflict("Adoption request reused for different content", { key: "common.error.conflict" });
      return receiptIn(stored.receipt).receipt;
    }
    let role: CharacterRole, stamp: AdoptionStamp | undefined;
    if ("template" in input) {
      const { template } = input;
      if (!("literal" in template.title)) throw characterErrors.invalid("Template title was not localized by the caller", { key: "common.error.invalid" });
      const content = { title: template.title.literal.trim(), instructions: template.instructions, host_tools: template.host_tools ?? null, ...optionalCapabilities(template) };
      const own = input.layer === "project" ? library?.records.find(one => one.state === "active" && sameRole(roleContentOf(one), content) && !hasLiveMember(this.db, this.actorId, project!, one.character_id)) : undefined;
      const draft = own ?? createOriginal(content);
      if (own) library!.authorize(own.character_id); else this.recordOrigin(draft.character_id, input.origin);
      role = input.layer === "personal" ? this.personalRole(draft.character_id)! : this.addMember(project!, draft.character_id, input.origin);
      stamp = { original: draft.updated_at, from_library: Boolean(own),
        ...(role.layer === "project" && { member: this.liveMember(project!, role.current.member_id).updated_at }) };
    } else {
      const chosen = input.selection.role, current = this.roleFor(project, chosen);
      if (!current) throw chosen.kind === "personal"
        ? characterErrors.not_found("Personal character not found", { key: "workbench.characters.error.not-found" })
        : characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
      if (current.state !== "active") throw characterErrors.disabled("Selected role disabled", { key: "common.error.character-disabled" });
      role = current;
    }
    const receipt: CharacterTemplateAdoptionResult = { outcome: input.selection.kind === "create" ? "created" : "reused", origin: input.origin, role };
    this.db.prepare("INSERT INTO character_adoptions (owner_actor_id, scope, request_id, request_digest, receipt, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(this.actorId, scope, input.request_id, digest, JSON.stringify({ ...receipt, stamp }), this.now());
    return receipt;
  }

  /** The role one adoption created here, or null when that request adopted nothing or only reused a role. */
  createdBy(project: string | null, { adopt_request_id, layer }: CharacterTemplateRevertInput): { found: boolean; role: CharacterRole["current"] | null; stamp?: AdoptionStamp } {
    const row = layer === "project" && !project ? undefined : this.db.prepare("SELECT receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?")
      .get(this.actorId, layer === "personal" ? "" : project, adopt_request_id) as { receipt: string } | undefined;
    if (!row) return { found: false, role: null };
    const { receipt: { outcome, role }, stamp } = receiptIn(row.receipt);
    return { found: true, role: outcome === "created" ? role.current : null, stamp };
  }

  /** A later, separate request selected this exact original or member. Its identity is stable across edits. */
  private reused(scope: string, role: PersonalCharacterRef | ProjectCharacterMemberRef): boolean {
    const personal = role.kind === "personal";
    return Boolean(this.db.prepare(`SELECT 1 FROM character_adoptions WHERE owner_actor_id = ? AND scope = ?
      AND json_extract(receipt, '$.outcome') = 'reused' AND json_extract(receipt, ?) = ? LIMIT 1`)
      .get(this.actorId, scope, personal ? "$.role.current.character_id" : "$.role.current.member_id",
        personal ? role.character_id : role.member_id));
  }

  /**
   * Takes back what one adoption created, in the caller's transaction. A role the person has edited, switched off, made a default or taken
   * into another project is theirs by now and stays. Asked again after it is gone, the answer is the same.
   */
  revertAdoption(project: string | null, input: CharacterTemplateRevertInput, expected: CharacterRole["current"], deleteOriginal: (characterId: string) => void): CharacterTemplateRevertResult {
    const { found, role, stamp } = this.createdBy(project, input);
    if (!role) return { outcome: found ? "kept" : "missing", role: null };
    if (!isDeepStrictEqual(role, expected)) throw characterErrors.conflict("Adoption changed during undo", { key: "common.error.conflict" });
    const ref = role.kind === "personal" ? role : role.original, characterId = ref.character_id;
    const original = this.records.get(characterId), live = original !== null && original.state !== "tombstoned";
    const member = role.kind === "project" ? readMemberRow(this.db, this.actorId, project!, role.member_id) : null;
    const removed = { outcome: "removed", role } as const, kept = { outcome: "kept", role: null } as const;
    if (role.kind === "project" ? !member || member.state === "removed" : !live) return removed;
    if (!stamp || live && (original.updated_at !== stamp.original || original.state !== "active")) return kept;
    const defaults = this.defaults(project);
    if (role.kind === "project") {
      if (member?.updated_at !== stamp.member || member?.state !== "active" || this.reused(project!, role)
        || defaults.project?.kind === "project" && defaults.project.member_id === role.member_id) return kept;
      this.setMemberState(project!, role.member_id, "removed");
    }
    // Removing an untouched member must not remove an original chosen independently as a personal role.
    if (stamp.from_library || !live || defaults.personal?.character_id === characterId || this.memberUse().has(characterId) || this.reused("", ref)) {
      return role.kind === "project" ? removed : kept;
    }
    deleteOriginal(characterId);
    return removed;
  }

  /** Batch read of roles and adoption receipts, in the order asked; another project's or person's is `missing`. */
  read(project: string | null, queries: readonly CharacterRoleReadQuery[]): CharacterRoleReadResult[] {
    return queries.map((query): CharacterRoleReadResult => {
      if (query.by === "role") { const role = this.roleFor(project, query.role); return role ? { kind: "role", role } : { kind: "missing" }; }
      const scope = query.layer === "personal" ? "" : project || null;
      const row = scope !== null ? this.db.prepare("SELECT receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?").get(this.actorId, scope, query.request_id) as { receipt: string } | undefined : undefined;
      if (!row) return { kind: "missing" };
      const { receipt } = receiptIn(row.receipt);
      return { kind: "receipt", receipt, current: this.roleFor(project, stableRefOf(receipt.role.current)) };
    });
  }
}

const toolsOf = (content: CharacterRoleContent): Pick<CharacterOriginalEntry, "host_tools" | "action_tools" | "skills" | "imported_skills"> =>
  ({ host_tools: content.host_tools, ...optionalCapabilities(content),
    ...(content.import_snapshot ? { imported_skills: content.import_snapshot.skills.map(skill => ({ id: skill.id, name: skill.name, compatibility: skill.compatibility,
      ...(skill.reason ? { reason: skill.reason } : {}) })) } : {}) });

/** Validate host tools, action references and skill references consistently for originals and member overrides. */
export function normalizeCapabilities(input: Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills">,
  previous?: Pick<CharacterRoleContent, "action_tools" | "skills">, scope: "character" | "role" = "role"): SectionValue["capabilities"] {
  let host_tools: string[] | null;
  try { host_tools = parseCharacterTools(input.host_tools); }
  catch { throw characterErrors.invalid(`Invalid ${scope} tool selection`, { key: "workbench.characters.error.tools-invalid" }); }
  let action_tools = previous?.action_tools;
  try { if (input.action_tools !== undefined) action_tools = input.action_tools === null ? null : parseExactActionReferences(input.action_tools); }
  catch { throw characterErrors.invalid(`Invalid ${scope} action references`, { key: "workbench.characters.error.actions-invalid" }); }
  let skills = previous?.skills;
  try { if (input.skills !== undefined) skills = parseSkillRefs(input.skills); }
  catch { throw characterErrors.invalid(`Invalid ${scope} skill references`, { key: "workbench.characters.error.skills-invalid" }); }
  return { host_tools, ...optionalCapabilities({ action_tools, skills }) };
}

/** Validate member section inputs with the same rules as `CharactersService`. */
export function normalizeMemberSections(values: Partial<SectionValue>): Partial<SectionValue> {
  const result: Partial<SectionValue> = {};
  if (values.work_style !== undefined) {
    if (!values.work_style || typeof values.work_style.instructions !== "string") throw characterErrors.invalid("Role instructions must be text", { key: "common.error.invalid" });
    result.work_style = { instructions: values.work_style.instructions };
  }
  if (values.capabilities !== undefined) {
    if (!values.capabilities || typeof values.capabilities !== "object") throw characterErrors.invalid("Invalid role capabilities", { key: "common.error.invalid" });
    result.capabilities = normalizeCapabilities(values.capabilities, undefined, "role");
  }
  return result;
}

/** The request's own content, so a replay with other content under the same id is told apart. Key order does not matter. */
function requestDigest(value: unknown): string {
  return sha256CanonicalJson(value, "omit");
}

export const changedSince = () => characterErrors.conflict("The role was changed again since", { key: "common.error.conflict" });
const pluginRoleMissing = () => characterErrors.not_found("Plugin role is no longer offered", { key: "workbench.plugin-role-offers.error.gone" });

/**
 * The project is deleted: its members, the Plugins' roles turned off in it, its default and its adoption receipts go, whoever owns them. The person's
 * originals and personal default name no project, so they stay. Inside the caller's transaction.
 */
export function purgeRoleProjectRows(db: DatabaseSync, projectId: string, texts: OwnPromptTextStore): void {
  for (const { member_id } of db.prepare("SELECT member_id FROM character_members WHERE project_id = ?").all(projectId) as Array<{ member_id: string }>) texts.remove(memberText(member_id));
  db.prepare("DELETE FROM character_members WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_plugin_roles_off WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_defaults WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_adoptions WHERE scope = ?").run(projectId);
}
