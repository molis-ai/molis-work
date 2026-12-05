import { parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { CharacterImportSnapshot, CharacterImportSelection, CharacterRecord, CharacterPatch, CharacterMemberSaveInput, CharacterRoleContent, CharacterState, CharactersCommand, CharactersQuery } from "@molis-ai/molis-work-contracts/modules/characters";
import { parseCharacterTools, selectCharacterImportSnapshot } from "@molis-ai/molis-work-contracts/modules/characters";
import type { CharactersRepository } from "./repository.js";
import { normalizeMemberSections, type CharacterRoles } from "./roles.js";
import { characterErrors } from "@molis-ai/molis-work-contracts/modules/characters";

export class CharactersService implements CharactersQuery, CharactersCommand {
  constructor(private readonly repository: CharactersRepository, private readonly actorId: string, readonly roles: CharacterRoles,
    private readonly now: () => string = () => new Date().toISOString()) {}

  list(): CharacterRecord[] { return this.repository.list(); }
  get(id: string): CharacterRecord | null { return this.repository.get(id); }

  create(patch: CharacterPatch): CharacterRecord {
    const content = this.content(patch);
    return this.repository.immediate(() => this.insertSaved(content));
  }

  /** Create the original within the caller's transaction. */
  insertSaved(content: CharacterRoleContent): CharacterRecord {
    const at = this.now();
    const record: CharacterRecord = { character_id: crypto.randomUUID(), owner_actor_id: this.actorId, state: "active",
      title: content.title, instructions: content.instructions, host_tools: content.host_tools,
      ...(content.action_tools === undefined ? {} : { action_tools: content.action_tools }), ...(content.import_snapshot ? { import_snapshot: content.import_snapshot } : {}),
      created_at: at, updated_at: at };
    this.repository.insert(record);
    return record;
  }

  /** Runs inside one immediate transaction on the Characters store (adoption writes an original and its receipt together). */
  transaction<T>(operation: () => T): T { return this.repository.immediate(operation); }

  import(snapshot: CharacterImportSnapshot, selection: CharacterImportSelection,
    existing?: { character_id: string }): { character: CharacterRecord; replayed: boolean } {
    let selected: CharacterImportSnapshot;
    try { selected = selectCharacterImportSnapshot(snapshot, selection); }
    catch (error) { throw characterErrors.invalid((error as Error).message); }
    const sameSource = (source: CharacterImportSnapshot | undefined) => source && source.runtime_id === selected.runtime_id
      && source.config_root === selected.config_root && source.project_root === selected.project_root;
    return this.repository.immediate(() => {
      if (existing) {
        const current = this.current(existing.character_id);
        if (!sameSource(current.import_snapshot)) throw characterErrors.invalid("更新来源与原角色不同，请创建新的导入角色");

        return { character: this.save({ ...current, import_snapshot: selected }), replayed: false };
      }
      const previous = this.list().find(draft => draft.state !== "tombstoned" && sameSource(draft.import_snapshot));
      if (previous) return { character: previous, replayed: true };
      const at = this.now();
      const draft: CharacterRecord = { character_id: crypto.randomUUID(), owner_actor_id: this.actorId, state: "active",
        title: `${externalTool(selected.runtime_id).display_name} 角色`, instructions: "遵循已导入规则的适用范围，按选定技能的方法完成任务。可在这里补充个人要求。",
        host_tools: null, created_at: at, updated_at: at, import_snapshot: selected };
      this.repository.insert(draft);
      return { character: draft, replayed: false };
    });
  }

  /** Replace the current content in one write. */
  update(id: string, patch: CharacterPatch): CharacterRecord {
    return this.repository.immediate(() => {
      const current = this.current(id), content = this.content(patch, current.action_tools);
      const { action_tools: _previous, ...rest } = current;

      return this.save({ ...rest, title: content.title, instructions: content.instructions, host_tools: content.host_tools,
        ...(content.action_tools === undefined ? {} : { action_tools: content.action_tools }) });
    });
  }

  saveMember(projectId: string, input: CharacterMemberSaveInput) {
    return this.transaction(() => {
      if (input.original) {
        const member = this.roles.memberRole(projectId, input.member_id);
        if (!member) throw characterErrors.not_found("本项目里没有这个角色");
        const original = this.current(member.current.original.character_id), patch = normalizeMemberSections(input.original);
        const next = { ...original, ...patch.work_style, ...patch.capabilities };
        if (patch.capabilities && patch.capabilities.action_tools === undefined) delete next.action_tools;
        this.save(next);
      }
      return { role: this.roles.saveMember(projectId, input.member_id, input, input.follow) };
    });
  }

  private content(patch: CharacterPatch, previousActions?: CharacterRecord["action_tools"]): CharacterRoleContent {
    if (!patch || typeof patch.title !== "string" || !patch.title.trim() || patch.title.length > 120
      || typeof patch.instructions !== "string" || patch.instructions.length > 20_000) {
      throw characterErrors.invalid("角色名称不能为空且最多 120 字符，指令最多 20000 字符");
    }
    let host_tools: string[] | null;
    try { host_tools = parseCharacterTools(patch.host_tools); }
    catch (error) { throw characterErrors.invalid((error as Error).message); }
    let action_tools = previousActions;
    try { if (patch.action_tools !== undefined) action_tools = patch.action_tools === null ? null : parseExactActionReferences(patch.action_tools); }
    catch (error) { throw characterErrors.invalid((error as Error).message); }
    return { title: patch.title.trim(), instructions: patch.instructions, host_tools, ...(action_tools === undefined ? {} : { action_tools }) };
  }

  setState(id: string, state: CharacterState): CharacterRecord {
    if (!["active", "disabled", "tombstoned"].includes(state)) throw characterErrors.invalid("角色状态无效");
    const current = this.current(id);
    if (current.state === state) return current;
    return this.save({ ...current, state });
  }

  /** Disabled/deleted profiles cannot start new tasks; old frozen Runs need no lookup here. */
  requireActive(id: string): CharacterRecord {
    const current = this.current(id);
    if (current.state !== "active") throw characterErrors.disabled("角色已停用，请启用或明确选择其他角色");
    return current;
  }

  private current(id: string): CharacterRecord {
    const current = this.get(id);
    if (!current) throw characterErrors.not_found("找不到本人的角色");
    if (current.state === "tombstoned") throw characterErrors.deleted("角色已删除");
    return current;
  }

  private save(record: CharacterRecord): CharacterRecord {
    const next = { ...record, updated_at: this.now() };
    this.repository.replace(next);
    return next;
  }
}
