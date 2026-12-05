import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { BlueprintPartOrigin } from "@molis-ai/molis-work-contracts/modules/characters";
import { PERSONAL_SPACE_PROJECT_ID, parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterErrors, parseCharacterTools, type CharacterDefaultSelection, type CharacterDefaults, type CharacterRecord, type CharacterMemberEntry, type CharacterOriginalEntry,
  type CharacterRole, type CharacterRoleAvailability, type CharacterRoleCatalog, type CharacterRoleContent, type CharacterRoleReadQuery, type CharacterRoleReadResult, type CharacterRoleSection,
  type CharacterTemplateAdoptionResult, type CharacterRoleSnapshot, type CharacterRoleResolution,
  type CharacterRoleRef, type CharacterSectionStatus, type CharacterTaskSelection, type CharacterTemplateAdoptionInput, type EffectiveCharacterSelection, type PersonalCharacterRef,
  type ProjectCharacterMemberRef, type ProjectCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";

/** What a section holds: the way of working, or what it may use. The title always comes from the original. */
type SectionValue = { work_style: { instructions: string }; capabilities: Pick<CharacterRoleContent, "host_tools" | "action_tools"> };
type StoredSection<S extends CharacterRoleSection> = { mode: "follow" }
  | { mode: "override"; acknowledged: SectionValue[S]; value: SectionValue[S] };
type StoredSections = { [S in CharacterRoleSection]: StoredSection<S> };
const SECTIONS: readonly CharacterRoleSection[] = ["work_style", "capabilities"];
const FOLLOW: StoredSections = { work_style: { mode: "follow" }, capabilities: { mode: "follow" } };

interface MemberRow { member_id: string; project_id: string; character_id: string; state: "active" | "disabled" | "removed"; updated_at: string;
  sections: StoredSections; origin: BlueprintPartOrigin | null }

/** The project a call is in, or none: personal work starts at the personal layer and has no members. */
export const projectLayerOf = (projectId: string | null): string | null => projectId && projectId !== PERSONAL_SPACE_PROJECT_ID ? projectId : null;

export const sectionOf = <S extends CharacterRoleSection>(content: CharacterRoleContent, section: S): SectionValue[S] => (section === "work_style"
  ? { instructions: content.instructions }
  : { host_tools: content.host_tools, ...(content.action_tools === undefined ? {} : { action_tools: content.action_tools }) }) as SectionValue[S];
const withSection = (content: CharacterRoleContent, section: CharacterRoleSection, value: SectionValue[CharacterRoleSection]): CharacterRoleContent => {
  if (section === "work_style") return { ...content, instructions: (value as SectionValue["work_style"]).instructions };
  const { action_tools: _dropped, ...rest } = content, caps = value as SectionValue["capabilities"];
  return { ...rest, host_tools: caps.host_tools, ...(caps.action_tools === undefined ? {} : { action_tools: caps.action_tools }) };
};
export const roleContentOf = (draft: Pick<CharacterRecord, "title" | "instructions" | "host_tools" | "action_tools" | "import_snapshot">): CharacterRoleContent => ({
  title: draft.title, instructions: draft.instructions, host_tools: draft.host_tools,
  ...(draft.action_tools === undefined ? {} : { action_tools: draft.action_tools }), ...(draft.import_snapshot ? { import_snapshot: draft.import_snapshot } : {}) });

/** Resolves roles only within the caller's owner and project. */
export class CharacterRoles {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly records: { get(id: string): CharacterRecord | null },
    private readonly now: () => string = () => new Date().toISOString()) {}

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
    if (!row || row.state === "removed") throw characterErrors.not_found("本项目里没有这个角色");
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
      return { mode: "override", original_changed: !isDeepStrictEqual(stored.acknowledged, sectionOf(latest, section)) };
    };
    return { layer: "project", state: row.state === "active" && original.state === "active" ? "active" : "disabled",
      current: { kind: "project", member_id: memberId, original: original.current }, origin: row.origin,
      sections: { work_style: status("work_style"), capabilities: status("capabilities") } };
  }

  /** A new member of this project following the original in both sections. One live member per original per project. */
  addMember(projectId: string, characterId: string, origin: BlueprintPartOrigin | null = null): Extract<CharacterRole, { layer: "project" }> {
    if (!this.personalRole(characterId)) throw characterErrors.not_found("找不到这个角色");
    if (this.db.prepare("SELECT 1 FROM character_members WHERE owner_actor_id = ? AND project_id = ? AND character_id = ? AND state != 'removed'").get(this.actorId, projectId, characterId)) {
      throw characterErrors.conflict("这个角色已经在本项目里");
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
    if (!original || original.state === "tombstoned") throw characterErrors.not_found("这个角色跟随的原件已删除");
    values = normalizeMemberSections(values);
    const sections = { ...row.sections };
    for (const section of SECTIONS) {
      if (follow.includes(section)) sections[section] = { mode: "follow" };
      else if (values[section] !== undefined) Object.assign(sections, {
        [section]: { mode: "override", acknowledged: sectionOf(original, section), value: values[section] },
      });
    }
    this.writeMember(row, sections);
    return this.memberRole(projectId, memberId)!;
  }

  setSection(projectId: string, memberId: string, section: CharacterRoleSection, to: "follow" | "keep"): Extract<CharacterRole, { layer: "project" }> {
    const row = this.liveMember(projectId, memberId), stored = row.sections[section];
    if (stored.mode === "follow") {
      const role = this.memberRole(projectId, memberId);
      if (!role) throw characterErrors.not_found("角色已删除");
      return role;
    }
    return to === "follow" ? this.saveMember(projectId, memberId, {}, [section]) : this.saveMember(projectId, memberId, { [section]: stored.value });
  }

  setMemberState(projectId: string, memberId: string, state: MemberRow["state"]): Extract<CharacterRole, { layer: "project" }> | null {
    const row = this.liveMember(projectId, memberId);
    if (row.state !== state) this.writeMember(row, row.sections, state);
    return state === "removed" ? null : this.memberRole(projectId, memberId);
  }

  /** Read current content for management or for freezing one execution. An asserted original must match the member. */
  content(projectId: string | null, ref: PersonalCharacterRef | ProjectCharacterMemberRef | ProjectCharacterRef): { content: CharacterRoleContent; saved_at: string; character_id: string } {
    const project = projectLayerOf(projectId);
    const member = ref.kind === "project" && project ? this.liveMember(project, ref.member_id) : null;
    if (ref.kind === "project" && (!member || ("original" in ref && ref.original.character_id !== member.character_id)))
      throw characterErrors.not_found("本项目里没有这个角色");
    const original = this.records.get(ref.kind === "personal" ? ref.character_id : member!.character_id);
    if (!original || original.state === "tombstoned") throw characterErrors.not_found("找不到本人的角色");
    let content = roleContentOf(original);
    if (member) for (const section of SECTIONS) {
      const stored = member.sections[section];
      if (stored.mode === "override") content = withSection(content, section, stored.value);
    }
    return { content, saved_at: member && member.updated_at > original.updated_at ? member.updated_at : original.updated_at, character_id: original.character_id };
  }

  // ---- defaults and the effective role --------------------------------------------------------------------------------------------

  defaults(projectId: string | null): { personal: PersonalCharacterRef | null; project: ProjectCharacterMemberRef | { kind: "assistant" } | null } {
    const read = (key: string) => {
      const row = this.db.prepare("SELECT selection FROM character_defaults WHERE owner_actor_id = ? AND project_id = ?").get(this.actorId, key) as { selection: string } | undefined;
      return row ? JSON.parse(row.selection) as never : null;
    };
    const project = projectLayerOf(projectId);
    return { personal: read(""), project: project ? read(project) : null };
  }

  /** The personal layer takes an original only; the project layer a member of this project, the Assistant itself, or null to inherit. */
  setDefault(projectId: string | null, selection: CharacterDefaultSelection): void {
    const project = projectLayerOf(projectId);
    if (selection.layer === "project" && !project) throw characterErrors.invalid("个人工作没有项目默认");
    const chosen = selection.selection;
    if (chosen?.kind === "personal" && !this.personalRole(chosen.character_id)) throw characterErrors.not_found("找不到这个角色");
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
  effective(projectId: string | null, selection?: CharacterTaskSelection): EffectiveCharacterSelection {
    const project = projectLayerOf(projectId);
    if (selection) {
      if (selection.kind === "assistant") return { kind: "assistant", source: "task" };
      const role = this.roleFor(project, selection);
      if (!role) throw characterErrors.disabled("所选角色已移出或删除，请重新选择。", undefined, { key: "common.error.character-removed" });
      if (role.state !== "active") throw characterErrors.disabled("所选角色已停用，请重新选择。", undefined, { key: "common.error.character-disabled" });
      return { kind: "role", source: "task", role: role.current };
    }
    const defaults = this.defaults(projectId);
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
  catalog(projectId: string | null, drafts: readonly CharacterRecord[]): CharacterRoleCatalog {
    const project = projectLayerOf(projectId), use = this.memberUse();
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
    return { in_project: project !== null, originals, members, defaults: this.defaults(projectId), effective: this.effective(projectId) };
  }

  defaultsWithEffective(projectId: string | null): { defaults: CharacterDefaults; effective: EffectiveCharacterSelection } {
    return { defaults: this.defaults(projectId), effective: this.effective(projectId) };
  }

  /** Capture the current role for one round with its owner and project. */
  snapshot(projectId: string | null, ref: CharacterRoleRef): CharacterRoleSnapshot {
    const built = this.content(projectId, ref);
    return { ...built.content, ref: structuredClone(ref), character_id: built.character_id, project_id: ref.kind === "project" ? projectLayerOf(projectId) : null,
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
  adopt(projectId: string | null, input: CharacterTemplateAdoptionInput, createOriginal: (content: CharacterRoleContent) => CharacterRecord): CharacterTemplateAdoptionResult {
    const project = projectLayerOf(projectId);
    if (input.layer === "project" && !project) throw characterErrors.invalid("个人工作没有项目层");
    const scope = input.layer === "personal" ? "personal" : project!, digest = requestDigest(input);
    const stored = this.db.prepare("SELECT request_digest, receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?")
      .get(this.actorId, scope, input.request_id) as { request_digest: string; receipt: string } | undefined;
    if (stored) {
      if (stored.request_digest !== digest) throw characterErrors.conflict("这个采用请求已用于另一份内容");
      return JSON.parse(stored.receipt) as CharacterTemplateAdoptionResult;
    }
    let role: CharacterRole;
    if (input.selection.kind === "create") {
      const template = (input as Extract<CharacterTemplateAdoptionInput, { selection: { kind: "create" } }>).template;
      if (!("literal" in template.title)) throw characterErrors.invalid("角色标题须先按调用方的语言取出文字");
      const draft = createOriginal({ title: template.title.literal.trim(), instructions: template.instructions, host_tools: template.host_tools ?? null,
        ...(template.action_tools === undefined ? {} : { action_tools: template.action_tools }) });
      this.recordOrigin(draft.character_id, input.origin);
      role = input.layer === "personal" ? this.personalRole(draft.character_id)! : this.addMember(project!, draft.character_id, input.origin);
    } else if (input.layer === "personal") {
      const chosen = input.selection.role as PersonalCharacterRef, current = this.personalRole(chosen.character_id);
      if (!current) throw characterErrors.not_found("找不到本人的角色");
      role = current;
    } else {
      const selection = input.selection.role as ProjectCharacterMemberRef;
      const current = this.memberRole(project!, selection.member_id);
      if (!current) throw characterErrors.not_found("本项目里没有这个角色");
      role = current;
    }
    const receipt: CharacterTemplateAdoptionResult = { outcome: input.selection.kind === "create" ? "created" : "reused", origin: input.origin, role };
    this.db.prepare("INSERT INTO character_adoptions (owner_actor_id, scope, request_id, request_digest, receipt, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(this.actorId, scope, input.request_id, digest, JSON.stringify(receipt), this.now());
    return receipt;
  }

  /** Batch read of roles and adoption receipts, in the order asked; another project's or person's is `missing`. */
  read(projectId: string | null, queries: readonly CharacterRoleReadQuery[]): CharacterRoleReadResult[] {
    const project = projectLayerOf(projectId);
    const roleOf = (ref: PersonalCharacterRef | ProjectCharacterMemberRef): CharacterRole | null => ref.kind === "personal" ? this.personalRole(ref.character_id)
      : project ? this.memberRole(project, ref.member_id) : null;
    return queries.map((query): CharacterRoleReadResult => {
      if (query.by === "role") { const role = roleOf(query.role); return role ? { kind: "role", role } : { kind: "missing" }; }
      const scope = query.layer === "personal" ? "personal" : project;
      const row = scope ? this.db.prepare("SELECT receipt FROM character_adoptions WHERE owner_actor_id = ? AND scope = ? AND request_id = ?").get(this.actorId, scope, query.request_id) as { receipt: string } | undefined : undefined;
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
    if (!values.work_style || typeof values.work_style.instructions !== "string" || values.work_style.instructions.length > 20_000) {
      throw characterErrors.invalid("角色指令最多 20000 字符");
    }
    result.work_style = { instructions: values.work_style.instructions };
  }
  if (values.capabilities !== undefined) {
    if (!values.capabilities || typeof values.capabilities !== "object") {
      throw characterErrors.invalid("角色能力配置无效");
    }
    let host_tools: string[] | null;
    try { host_tools = parseCharacterTools(values.capabilities.host_tools); }
    catch (error) { throw characterErrors.invalid((error as Error).message); }
    let action_tools: CharacterRoleContent["action_tools"];
    try {
      if (values.capabilities.action_tools !== undefined) {
        action_tools = values.capabilities.action_tools === null ? null : parseExactActionReferences(values.capabilities.action_tools);
      }
    } catch (error) { throw characterErrors.invalid((error as Error).message); }
    result.capabilities = { host_tools, ...(action_tools === undefined ? {} : { action_tools }) };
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
export function purgeRoleProjectRows(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM character_members WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_defaults WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_adoptions WHERE scope = ?").run(projectId);
}
