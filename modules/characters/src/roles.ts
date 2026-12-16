import { createHash, randomUUID } from "node:crypto";
import { parseSkillRefs } from "@molis-ai/molis-work-contracts/services/skills";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { BlueprintPartOrigin } from "@molis-ai/molis-work-contracts/modules/characters";
import { parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterErrors, parseCharacterTools, type CharacterDefaultSelection, type CharacterDefaults, type CharacterRecord, type CharacterMemberEntry, type CharacterOriginalEntry,
  type CharacterRole, type CharacterRoleAvailability, type CharacterRoleCatalog, type CharacterRoleContent, type CharacterRoleReadQuery, type CharacterRoleReadResult, type CharacterRoleSection,
  type CharacterTemplateAdoptionResult, type CharacterRoleSnapshot, type CharacterRoleResolution,
  type CharacterRoleRef, type CharacterSectionStatus, type CharacterTaskSelection, type CharacterTemplateAdoptionInput, type EffectiveCharacterSelection, type PersonalCharacterRef,
  type ProjectCharacterMemberRef, type ProjectCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnPromptTextStore } from "@molis-ai/molis-work-contracts/services/prompts";
import { memberText } from "./repository.js";

/** What a section holds: the way of working, or what it may use. The title always comes from the original. */
type SectionValue = { work_style: { instructions: string }; capabilities: Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills"> };
/**
 * A section the member changed, with what the original said at that time (`acknowledged`), to tell when it has moved on since. The member's own way of
 * working is a prompt of the person's: its text is kept by the prompt package (`memberText`), and the original's is only compared, so by hash.
 */
type StoredSections = {
  work_style: { mode: "follow" } | { mode: "override"; acknowledged: string };
  capabilities: { mode: "follow" } | { mode: "override"; acknowledged: SectionValue["capabilities"]; value: SectionValue["capabilities"] };
};
const SECTIONS: readonly CharacterRoleSection[] = ["work_style", "capabilities"];
const FOLLOW: StoredSections = { work_style: { mode: "follow" }, capabilities: { mode: "follow" } };

interface MemberRow { member_id: string; project_id: string; character_id: string; state: "active" | "disabled" | "removed"; updated_at: string;
  sections: StoredSections; origin: BlueprintPartOrigin | null }

export const sectionOf = <S extends CharacterRoleSection>(content: CharacterRoleContent, section: S): SectionValue[S] => (section === "work_style"
  ? { instructions: content.instructions }
  : { host_tools: content.host_tools, ...(content.action_tools === undefined ? {} : { action_tools: content.action_tools }),
    ...(content.skills?.length ? { skills: content.skills } : {}) }) as SectionValue[S];
const withSection = (content: CharacterRoleContent, section: CharacterRoleSection, value: SectionValue[CharacterRoleSection]): CharacterRoleContent => {
  if (section === "work_style") return { ...content, instructions: (value as SectionValue["work_style"]).instructions };
  const { action_tools: _dropped, skills: _skills, ...rest } = content, caps = value as SectionValue["capabilities"];
  return { ...rest, host_tools: caps.host_tools, ...(caps.action_tools === undefined ? {} : { action_tools: caps.action_tools }),
    ...(caps.skills?.length ? { skills: caps.skills } : {}) };
};
export const roleContentOf = (draft: Pick<CharacterRecord, "title" | "instructions" | "host_tools" | "action_tools" | "skills" | "import_snapshot">): CharacterRoleContent => ({
  title: draft.title, instructions: draft.instructions, host_tools: draft.host_tools,
  ...(draft.action_tools === undefined ? {} : { action_tools: draft.action_tools }), ...(draft.skills?.length ? { skills: draft.skills } : {}),
  ...(draft.import_snapshot ? { import_snapshot: draft.import_snapshot } : {}) });

/** What a member records of the original when it changes a section: the tools as they were, the instructions by their hash. */
const acknowledgedOf = (content: CharacterRoleContent, section: CharacterRoleSection): unknown =>
  section === "work_style" ? createHash("sha256").update(content.instructions).digest("hex") : sectionOf(content, section);

/** Resolves roles only within the caller's owner and project. */
export class CharacterRoles {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly records: { get(id: string): CharacterRecord | null },
    private readonly texts: OwnPromptTextStore, private readonly now: () => string = () => new Date().toISOString()) {}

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

  private memberRow(projectId: string, memberId: string): MemberRow | null {
    const row = this.db.prepare("SELECT member_id, project_id, character_id, state, updated_at, sections, origin FROM character_members WHERE member_id = ? AND owner_actor_id = ? AND project_id = ?")
      .get(memberId, this.actorId, projectId) as (Omit<MemberRow, "sections" | "origin"> & { sections: string; origin: string | null }) | undefined;
    return row ? { ...row, sections: JSON.parse(row.sections) as StoredSections, origin: row.origin ? JSON.parse(row.origin) as BlueprintPartOrigin : null } : null;
  }

  /** A live member of this project, or `not_found`: another project's member is not told apart from one that never existed. */
  private liveMember(projectId: string, memberId: string): MemberRow {
    const row = this.memberRow(projectId, memberId);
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
    const row = this.memberRow(projectId, memberId), original = row && row.state !== "removed" ? this.personalRole(row.character_id) : null;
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
  addMember(projectId: string, characterId: string, origin: BlueprintPartOrigin | null = null): Extract<CharacterRole, { layer: "project" }> {
    if (!this.personalRole(characterId)) throw characterErrors.not_found("Character not found", { key: "workbench.characters.error.not-found" });
    if (this.db.prepare("SELECT 1 FROM character_members WHERE owner_actor_id = ? AND project_id = ? AND character_id = ? AND state != 'removed'").get(this.actorId, projectId, characterId)) {
      throw characterErrors.conflict("Character is already a project member", { key: "workbench.characters.error.already-member" });
    }
    const memberId = randomUUID(), at = this.now();
    this.db.prepare("INSERT INTO character_members (member_id, owner_actor_id, project_id, character_id, state, sections, origin, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)")
      .run(memberId, this.actorId, projectId, characterId, JSON.stringify(FOLLOW), origin ? JSON.stringify(origin) : null, at, at);
    return this.memberRole(projectId, memberId)!;
  }

  private writeMember(row: MemberRow, sections: StoredSections, state = row.state): void {
    this.db.prepare("UPDATE character_members SET sections = ?, state = ?, updated_at = ? WHERE member_id = ? AND owner_actor_id = ? AND project_id = ?")
      .run(JSON.stringify(sections), state, this.now(), row.member_id, this.actorId, row.project_id);
  }

  saveMember(projectId: string, memberId: string, values: Partial<SectionValue>, follow: readonly CharacterRoleSection[] = []): Extract<CharacterRole, { layer: "project" }> {
    const row = this.liveMember(projectId, memberId), original = this.records.get(row.character_id);
    if (!original || original.state === "tombstoned") throw characterErrors.not_found("The original for this role was deleted", { key: "workbench.characters.error.original-deleted" });
    values = normalizeMemberSections(values);
    const sections = { ...row.sections }, { work_style, capabilities } = values;
    // The caller's transaction holds the member row and its text together (`CharactersService.transaction`).
    if (follow.includes("work_style")) { sections.work_style = { mode: "follow" }; this.texts.remove(memberText(memberId)); }
    else if (work_style) {
      sections.work_style = { mode: "override", acknowledged: acknowledgedOf(original, "work_style") as string };
      this.texts.write(memberText(memberId), work_style.instructions);
    }
    if (follow.includes("capabilities")) sections.capabilities = { mode: "follow" };
    else if (capabilities) sections.capabilities = { mode: "override", acknowledged: sectionOf(original, "capabilities"), value: capabilities };
    this.writeMember(row, sections);
    return this.memberRole(projectId, memberId)!;
  }

  /** What the member changed in one section, or undefined while it follows the original. */
  private sectionValue(row: MemberRow, section: CharacterRoleSection): SectionValue[CharacterRoleSection] | undefined {
    if (section === "work_style") return row.sections.work_style.mode === "override" ? { instructions: this.texts.read(memberText(row.member_id)) } : undefined;
    return row.sections.capabilities.mode === "override" ? row.sections.capabilities.value : undefined;
  }

  setSection(projectId: string, memberId: string, section: CharacterRoleSection, to: "follow" | "keep"): Extract<CharacterRole, { layer: "project" }> {
    const row = this.liveMember(projectId, memberId), stored = row.sections[section];
    if (stored.mode === "follow") {
      const role = this.memberRole(projectId, memberId);
      if (!role) throw characterErrors.not_found("Character deleted", { key: "workbench.characters.error.deleted" });
      return role;
    }
    return to === "follow" ? this.saveMember(projectId, memberId, {}, [section]) : this.saveMember(projectId, memberId, { [section]: this.sectionValue(row, section) });
  }

  setMemberState(projectId: string, memberId: string, state: MemberRow["state"], restore = false): Extract<CharacterRole, { layer: "project" }> | null {
    const row = restore ? this.memberRow(projectId, memberId) : this.liveMember(projectId, memberId);
    if (!row) throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
    if (restore) {
      if (row.state !== "removed" || state === "removed" || !this.personalRole(row.character_id)
        || this.db.prepare("SELECT 1 FROM character_members WHERE owner_actor_id = ? AND project_id = ? AND character_id = ? AND state != 'removed'").get(this.actorId, projectId, row.character_id))
        throw characterErrors.conflict("Role changed after removal", { key: "workbench.characters.error.undo-unavailable" });
    }
    if (row.state !== state) this.writeMember(row, row.sections, state);
    return state === "removed" ? null : this.memberRole(projectId, memberId);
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

  defaults(project: string | null): { personal: PersonalCharacterRef | null; project: ProjectCharacterMemberRef | { kind: "assistant" } | null } {
    const read = (key: string) => {
      const row = this.db.prepare("SELECT selection FROM character_defaults WHERE owner_actor_id = ? AND project_id = ?").get(this.actorId, key) as { selection: string } | undefined;
      return row ? JSON.parse(row.selection) as never : null;
    };
    return { personal: read(""), project: project ? read(project) : null };
  }

  /** The personal layer takes an original only; the project layer a member of this project, the Assistant itself, or null to inherit. */
  setDefault(project: string | null, selection: CharacterDefaultSelection): void {
    if (selection.layer === "project" && !project) throw characterErrors.invalid("Project default role needs a project", { key: "workbench.characters.error.project-required" });
    const chosen = selection.selection;
    if (chosen?.kind === "personal" && !this.personalRole(chosen.character_id)) throw characterErrors.not_found("Character not found", { key: "workbench.characters.error.not-found" });
    if (chosen?.kind === "project") this.liveMember(project!, chosen.member_id);
    const key = selection.layer === "personal" ? "" : project!;
    if (chosen === null) this.db.prepare("DELETE FROM character_defaults WHERE owner_actor_id = ? AND project_id = ?").run(this.actorId, key);
    else this.db.prepare("INSERT INTO character_defaults (owner_actor_id, project_id, selection, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner_actor_id, project_id) DO UPDATE SET selection = excluded.selection, updated_at = excluded.updated_at")
      .run(this.actorId, key, JSON.stringify(chosen), this.now());
  }

  /**
   * The role a new task gets: the task's own choice, else the project's default, else the person's, else the Assistant itself. A project
   * default whose member or original is turned off gives the Assistant and names it, without falling back to the person's default (user
   * 2026-11-08). A task's own choice that cannot run is refused, never replaced.
   */
  effective(project: string | null, selection?: CharacterTaskSelection): EffectiveCharacterSelection {
    if (selection) {
      if (selection.kind === "assistant") return { kind: "assistant", source: "task" };
      const role = this.roleFor(project, selection);
      if (!role) throw characterErrors.disabled("Selected role removed or deleted", { key: "common.error.character-removed" });
      if (role.state !== "active") throw characterErrors.disabled("Selected role disabled", { key: "common.error.character-disabled" });
      return { kind: "role", source: "task", role: role.current };
    }
    const defaults = this.defaults(project);
    if (project && defaults.project) {
      if (defaults.project.kind === "assistant") return { kind: "assistant", source: "project" };
      const role = this.activeRole(project, defaults.project) as ProjectCharacterRef | null;
      return role ? { kind: "role", source: "project", role } : { kind: "assistant", source: "assistant", stopped_project_default: defaults.project };
    }
    const personal = defaults.personal ? this.activeRole(project, defaults.personal) as PersonalCharacterRef | null : null;
    return personal ? { kind: "role", source: "personal", role: personal } : { kind: "assistant", source: "assistant" };
  }

  /** The current identity of a selectable role. */
  activeRole(project: string | null, ref: PersonalCharacterRef | ProjectCharacterMemberRef): CharacterRoleRef | null {
    const role = this.roleFor(project, ref);
    return role?.state === "active" ? role.current : null;
  }

  private roleFor(project: string | null, ref: PersonalCharacterRef | ProjectCharacterMemberRef): CharacterRole | null {
    if (ref.kind === "personal") return this.personalRole(ref.character_id);
    return project ? this.memberRole(project, ref.member_id) : null;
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
    return { in_project: Boolean(project), originals, members, defaults: this.defaults(project), effective: this.effective(project) };
  }

  defaultsWithEffective(projectId: string | null): { defaults: CharacterDefaults; effective: EffectiveCharacterSelection } {
    return { defaults: this.defaults(projectId), effective: this.effective(projectId) };
  }

  /** Capture the current role for one round with its owner and project. */
  snapshot(projectId: string | null, ref: CharacterRoleRef): CharacterRoleSnapshot {
    const built = this.content(projectId, ref);
    return { ...built.content, ref: structuredClone(ref), character_id: built.character_id, project_id: ref.kind === "project" ? projectId : null,
      owner_actor_id: this.actorId, saved_at: built.saved_at };
  }

  /** The role a new task gets (`roles.resolve`): the effective value, the stable choice to keep on the task, and its title. */
  resolve(projectId: string | null, selection?: CharacterTaskSelection): CharacterRoleResolution {
    const effective = this.effective(projectId, selection);
    if (effective.kind === "assistant") return { effective, selection: { kind: "assistant" } };
    return { effective, selection: stableRefOf(effective.role), title: this.content(projectId, effective.role).content.title };
  }

  // ---- template adoption (role-scope-contract §3) ---------------------------------------------------------------------------------

  /**
   * Creates or reuses a role for a template, once per request: the same request id with the same request replays the receipt, with
   * another request is `conflict`. Reusing a member transfers its release claim, so the earlier creator can no longer release it.
   * `createOriginal` saves the current role in the caller's transaction.
   */
  adopt(project: string | null, input: CharacterTemplateAdoptionInput, createOriginal: (content: CharacterRoleContent) => CharacterRecord): CharacterTemplateAdoptionResult {
    if (input.layer === "project" && !project) throw characterErrors.invalid("Project role adoption needs a project", { key: "workbench.characters.error.project-required" });
    const scope = input.layer === "personal" ? "" : project!, digest = requestDigest(input);
    const stored = this.db.prepare("SELECT request_digest, receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?")
      .get(this.actorId, scope, input.request_id) as { request_digest: string; receipt: string } | undefined;
    if (stored) {
      if (stored.request_digest !== digest) throw characterErrors.conflict("Adoption request reused for different content", { key: "common.error.conflict" });
      return JSON.parse(stored.receipt) as CharacterTemplateAdoptionResult;
    }
    let role: CharacterRole;
    // Only a creation carries a template: the action service keeps no field its branch does not declare.
    if ("template" in input) {
      const { template } = input;
      if (!("literal" in template.title)) throw characterErrors.invalid("Template title was not localized by the caller", { key: "common.error.invalid" });
      const skills = template.skills ?? [];
      const draft = createOriginal({ title: template.title.literal.trim(), instructions: template.instructions, host_tools: template.host_tools ?? null,
        ...(template.action_tools === undefined ? {} : { action_tools: template.action_tools }), ...(skills.length ? { skills } : {}) });
      this.recordOrigin(draft.character_id, input.origin);
      role = input.layer === "personal" ? this.personalRole(draft.character_id)! : this.addMember(project!, draft.character_id, input.origin);
    } else {
      // A reuse names its layer in its reference: a personal role for the personal layer, a member for the project's.
      const chosen = input.selection.role;
      if (chosen.kind === "personal") {
        const current = this.personalRole(chosen.character_id);
        if (!current) throw characterErrors.not_found("Personal character not found", { key: "workbench.characters.error.not-found" });
        role = current;
      } else {
        const current = this.memberRole(project!, chosen.member_id);
        if (!current) throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
        role = current;
      }
    }
    const receipt: CharacterTemplateAdoptionResult = { outcome: input.selection.kind === "create" ? "created" : "reused", origin: input.origin, role };
    this.db.prepare("INSERT INTO character_adoptions (owner_actor_id, scope, request_id, request_digest, receipt, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(this.actorId, scope, input.request_id, digest, JSON.stringify(receipt), this.now());
    return receipt;
  }

  /** Batch read of roles and adoption receipts, in the order asked; another project's or person's is `missing`. */
  read(project: string | null, queries: readonly CharacterRoleReadQuery[]): CharacterRoleReadResult[] {
    const roleOf = (ref: PersonalCharacterRef | ProjectCharacterMemberRef): CharacterRole | null => ref.kind === "personal" ? this.personalRole(ref.character_id)
      : project ? this.memberRole(project, ref.member_id) : null;
    return queries.map((query): CharacterRoleReadResult => {
      if (query.by === "role") { const role = roleOf(query.role); return role ? { kind: "role", role } : { kind: "missing" }; }
      const scope = query.layer === "personal" ? "" : project || null;
      const row = scope !== null ? this.db.prepare("SELECT receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?").get(this.actorId, scope, query.request_id) as { receipt: string } | undefined : undefined;
      if (!row) return { kind: "missing" };
      const receipt = JSON.parse(row.receipt) as CharacterTemplateAdoptionResult;
      const ref = receipt.role.layer === "personal" ? { kind: "personal" as const, character_id: receipt.role.current.character_id } : { kind: "project" as const, member_id: receipt.role.current.member_id };
      return { kind: "receipt", receipt, current: roleOf(ref) };
    });
  }
}

const toolsOf = (content: CharacterRoleContent): Pick<CharacterOriginalEntry, "host_tools" | "action_tools" | "imported_skills"> =>
  ({ host_tools: content.host_tools, ...(content.action_tools === undefined ? {} : { action_tools: content.action_tools }),
    ...(content.import_snapshot ? { imported_skills: content.import_snapshot.skills.map(skill => ({ id: skill.id, name: skill.name, compatibility: skill.compatibility,
      ...(skill.reason ? { reason: skill.reason } : {}) })) } : {}) });

/** Validate member section inputs with the same rules as `CharactersService` (`parseCharacterTools` / `parseExactActionReferences`). */
export function normalizeMemberSections(values: Partial<SectionValue>): Partial<SectionValue> {
  const result: Partial<SectionValue> = {};
  if (values.work_style !== undefined) {
    if (!values.work_style || typeof values.work_style.instructions !== "string") {
      throw characterErrors.invalid("Role instructions must be text", { key: "common.error.invalid" });
    }
    result.work_style = { instructions: values.work_style.instructions };
  }
  if (values.capabilities !== undefined) {
    if (!values.capabilities || typeof values.capabilities !== "object") {
      throw characterErrors.invalid("Invalid role capabilities", { key: "common.error.invalid" });
    }
    let host_tools: string[] | null;
    try { host_tools = parseCharacterTools(values.capabilities.host_tools); }
    catch { throw characterErrors.invalid("Invalid role tool selection", { key: "workbench.characters.error.tools-invalid" }); }
    let action_tools: CharacterRoleContent["action_tools"];
    try {
      if (values.capabilities.action_tools !== undefined) {
        action_tools = values.capabilities.action_tools === null ? null : parseExactActionReferences(values.capabilities.action_tools);
      }
    } catch { throw characterErrors.invalid("Invalid role action references", { key: "workbench.characters.error.actions-invalid" }); }
    let skills: CharacterRoleContent["skills"];
    try { if (values.capabilities.skills !== undefined) skills = parseSkillRefs(values.capabilities.skills); }
    catch { throw characterErrors.invalid("Invalid role skill references", { key: "workbench.characters.error.skills-invalid" }); }
    result.capabilities = { host_tools, ...(action_tools === undefined ? {} : { action_tools }), ...(skills?.length ? { skills } : {}) };
  }
  return result;
}

/** The request's own content, so a replay with other content under the same id is told apart. Key order does not matter. */
function requestDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJsonText(value) ?? "").digest("hex");
}

/** The task selection for an original or a project member. */
export const stableRefOf = (ref: CharacterRoleRef): PersonalCharacterRef | ProjectCharacterMemberRef =>
  ref.kind === "personal" ? { kind: "personal", character_id: ref.character_id } : { kind: "project", member_id: ref.member_id };

/**
 * The project is deleted: its members, its default and its adoption receipts go, whoever owns them. The person's
 * originals and personal default name no project, so they stay. Inside the caller's transaction.
 */
export function purgeRoleProjectRows(db: DatabaseSync, projectId: string, texts: OwnPromptTextStore): void {
  for (const { member_id } of db.prepare("SELECT member_id FROM character_members WHERE project_id = ?").all(projectId) as Array<{ member_id: string }>) texts.remove(memberText(member_id));
  db.prepare("DELETE FROM character_members WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_defaults WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_adoptions WHERE scope = ?").run(projectId);
}
