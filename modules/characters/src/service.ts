import { runImmediateTransaction } from "@molis-ai/molis-work-storage";
import type { DatabaseSync } from "node:sqlite";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { characterErrors, selectCharacterImportSnapshot, type CharacterImportSnapshot, type CharacterImportSelection, type CharacterRecord,
  type CharacterChange, type CharacterMemberSaveInput, type CharacterRoleContent, type CharacterState, type CharactersCommand, type CharactersQuery } from "@molis-ai/molis-work-contracts/modules/characters";
import type { OwnPromptTextStore } from "@molis-ai/molis-work-contracts/services/prompts";
import type { CharacterCreateInput, CharacterUpdateInput } from "./actions.js";
import { changedSince, normalizeCapabilities, normalizeMemberSections, optionalCapabilities, roleRequestId, sameRole, type CharacterRoles } from "./roles.js";

// A Character's instructions are the person's own prompt: the store the Host hands in keeps their text, the record here holds everything else.
export const CHARACTER_TEXTS_OWNER = "system:characters";
export const originalText = (characterId: string): string => `character.${characterId}`;

/** The stored record with its text, whole again. */
export function characterFromRow(texts: OwnPromptTextStore, id: string, record: string): CharacterRecord {
  return { ...JSON.parse(record) as Omit<CharacterRecord, "instructions">, instructions: texts.read(originalText(id)) };
}

/** The two halves of a save, written inside the caller's transaction. */
export function characterToRow(texts: OwnPromptTextStore, { instructions, ...record }: CharacterRecord): string {
  texts.write(originalText(record.character_id), instructions);
  return JSON.stringify(record);
}

/** The single current record for each personal role. */
export class CharactersRepository {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly texts: OwnPromptTextStore) {}

  list(): CharacterRecord[] {
    return (this.db.prepare("SELECT character_id, record FROM character_records WHERE owner_actor_id = ? ORDER BY updated_at DESC, character_id")
      .all(this.actorId) as { character_id: string; record: string }[]).map(row => characterFromRow(this.texts, row.character_id, row.record));
  }

  get(id: string): CharacterRecord | null {
    const row = this.db.prepare("SELECT record FROM character_records WHERE character_id = ? AND owner_actor_id = ?")
      .get(id, this.actorId) as { record: string } | undefined;
    return row ? characterFromRow(this.texts, id, row.record) : null;
  }

  insert(record: CharacterRecord): void {
    this.immediate(() => this.db.prepare("INSERT INTO character_records (character_id, owner_actor_id, updated_at, record) VALUES (?, ?, ?, ?)")
      .run(record.character_id, this.actorId, record.updated_at, characterToRow(this.texts, record)));
  }

  replace(record: CharacterRecord): void {
    this.immediate(() => this.db.prepare("UPDATE character_records SET updated_at = ?, record = ? WHERE character_id = ? AND owner_actor_id = ?")
      .run(record.updated_at, characterToRow(this.texts, record), record.character_id, this.actorId));
  }

  /** Keep edits to an original and its project sections atomic, including nested saves. */
  immediate<T>(operation: () => T): T {
    return runImmediateTransaction(this.db, operation, { savepointPrefix: "_char_tx" });
  }
}

export class CharactersService implements CharactersQuery, CharactersCommand {
  constructor(private readonly repository: CharactersRepository, private readonly actorId: string, readonly roles: CharacterRoles,
    private readonly now: () => string = () => new Date().toISOString()) {}

  list(): CharacterRecord[] { return this.repository.list(); }
  get(id: string): CharacterRecord | null { return this.repository.get(id); }

  create(patch: CharacterCreateInput, authorize?: (id: string) => void): CharacterRecord {
    const content = this.content(patch);
    return this.repository.immediate(() => {
      if (patch.request_id === undefined) return this.insertSaved(content);
      const id = roleRequestId(this.actorId, patch.request_id), prior = this.get(id);
      if (!prior) return this.insertSaved(content, id);
      authorize?.(id);
      if (prior.state !== "active" || prior.updated_at !== prior.created_at || !sameRole(prior, content))
        throw characterErrors.conflict("Original changed after creation", { key: "common.error.conflict" });
      return prior;
    });
  }

  /** Create the original within the caller's transaction. */
  insertSaved(content: CharacterRoleContent, character_id: string = crypto.randomUUID()): CharacterRecord {
    const at = this.now();
    const record: CharacterRecord = { character_id, owner_actor_id: this.actorId, state: "active",
      title: content.title, instructions: content.instructions, host_tools: content.host_tools,
      ...optionalCapabilities(content), ...(content.import_snapshot ? { import_snapshot: content.import_snapshot } : {}), created_at: at, updated_at: at };
    this.repository.insert(record);
    return record;
  }

  /** Runs inside one immediate transaction on the Characters store (adoption writes an original and its receipt together). */
  transaction<T>(operation: () => T): T { return this.repository.immediate(operation); }

  import(snapshot: CharacterImportSnapshot, selection: CharacterImportSelection,
    existing?: { character_id: string }): { character: CharacterRecord; replayed: boolean } {
    let selected: CharacterImportSnapshot;
    try { selected = selectCharacterImportSnapshot(snapshot, selection); }
    catch { throw characterErrors.invalid("Invalid character import snapshot or selection", { key: "workbench.characters.error.import-selection-invalid" }); }
    const sameSource = (source: CharacterImportSnapshot | undefined) => source && source.runtime_id === selected.runtime_id
      && source.config_root === selected.config_root && source.project_root === selected.project_root;
    return this.repository.immediate(() => {
      if (existing) {
        const current = this.current(existing.character_id);
        if (!sameSource(current.import_snapshot)) throw characterErrors.invalid("Character import source changed", { key: "workbench.characters.error.source-changed" });
        return { character: this.save({ ...current, import_snapshot: selected }), replayed: false };
      }
      const previous = this.list().find(draft => draft.state !== "tombstoned" && sameSource(draft.import_snapshot));
      if (previous) return { character: previous, replayed: true };
      const at = this.now();
      const draft: CharacterRecord = { character_id: crypto.randomUUID(), owner_actor_id: this.actorId, state: "active",
        // Imported rules already belong to the snapshot. Only the person's own additions go in instructions.
        title: externalTool(selected.runtime_id).display_name, instructions: "",
        host_tools: null, created_at: at, updated_at: at, import_snapshot: selected };
      this.repository.insert(draft);
      return { character: draft, replayed: false };
    });
  }

  /** Replace the current content in one write. */
  update(id: string, patch: Omit<CharacterUpdateInput, "id">): CharacterRecord {
    return this.repository.immediate(() => {
      const current = this.current(id), content = this.content(patch, current.action_tools, current.skills);
      const { action_tools: _previous, skills: _skills, ...rest } = current;
      return this.save({ ...rest, title: content.title, instructions: content.instructions, host_tools: content.host_tools, ...optionalCapabilities(content) });
    });
  }

  saveMember(projectId: string, input: CharacterMemberSaveInput) {
    return this.transaction(() => {
      if (input.original) {
        const member = this.roles.memberRole(projectId, input.member_id);
        if (!member) throw characterErrors.not_found("Project role not found", { key: "workbench.characters.error.member-missing" });
        const original = this.current(member.current.original.character_id), patch = normalizeMemberSections(input.original);
        const next = { ...original, ...patch.work_style, ...patch.capabilities };
        if (patch.capabilities && patch.capabilities.action_tools === undefined) delete next.action_tools;
        if (patch.capabilities && !patch.capabilities.skills?.length) delete next.skills;
        this.save(next);
      }
      return { role: this.roles.saveMember(projectId, input.member_id, input, input.follow) };
    });
  }

  private content(patch: CharacterCreateInput, previousActions?: CharacterRecord["action_tools"], previousSkills?: CharacterRecord["skills"]): CharacterRoleContent {
    const title = patch.title.trim();
    if (!title) throw characterErrors.invalid("Character name is empty", { key: "workbench.characters.error.name-required" });
    return { title, instructions: patch.instructions, ...normalizeCapabilities(patch, { action_tools: previousActions, skills: previousSkills }, "character") };
  }

  setState(id: string, state: CharacterState): CharacterRecord {
    const current = this.current(id);
    return current.state === state ? current : this.save({ ...current, state });
  }

  /** How one write changed an original, for `putBack`; nothing when it left it as it was. */
  changeOf(before: CharacterRecord | null, after: CharacterRecord): Pick<CharacterChange, "original"> | undefined {
    if (before?.updated_at === after.updated_at) return undefined;
    return { original: { character_id: after.character_id, updated_at: after.updated_at, before: before && { title: before.title, instructions: before.instructions, host_tools: before.host_tools,
      ...optionalCapabilities(before), state: before.state } } };
  }

  /** Puts back what one write changed, every part or none, and refuses once a part of it was changed again. */
  putBack(projectId: string | null, change: CharacterChange): void {
    this.transaction(() => {
      if (change.member) {
        if (!projectId) throw characterErrors.invalid("Member management requires a project or personal space", { key: "workbench.characters.error.project-required" });
        this.roles.putBack(projectId, change.member);
      }
      if (change.default) this.roles.putDefaultBack(projectId, change.default);
      if (!change.original) return;
      const { character_id, updated_at, before } = change.original, current = this.get(character_id);
      if (!current || current.updated_at !== updated_at) throw changedSince();
      if (!before) {
        // One that a project or the person's default uses by now is theirs.
        if (this.roles.memberUse().has(character_id) || this.roles.defaults(null).personal?.character_id === character_id) throw changedSince();
        this.save({ ...current, state: "tombstoned" });
        return;
      }
      const { action_tools: _actions, skills: _skills, ...rest } = current;
      this.save({ ...rest, ...this.content(before), state: before.state });
    });
  }

  /** Disabled/deleted profiles cannot start new tasks; old frozen Runs need no lookup here. */
  requireActive(id: string): CharacterRecord {
    const current = this.current(id);
    if (current.state !== "active") throw characterErrors.disabled("Character disabled", { key: "workbench.characters.must-enable" });
    return current;
  }

  private current(id: string): CharacterRecord {
    const current = this.get(id);
    if (!current) throw characterErrors.not_found("Personal character not found", { key: "workbench.characters.error.not-found" });
    if (current.state === "tombstoned") throw characterErrors.deleted("Character deleted", { key: "workbench.characters.error.deleted" });
    return current;
  }

  private save(record: CharacterRecord): CharacterRecord {
    const at = this.now();
    const next = { ...record, updated_at: at > record.updated_at ? at : new Date(Date.parse(record.updated_at) + 1).toISOString() };
    this.repository.replace(next);
    return next;
  }
}
