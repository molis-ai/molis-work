import { type ActionCallContext, ActionError, type ActionUsagesInput, type SearchEntriesInput, type SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KitReport, KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { characterErrors, type CharacterDefaultSelection, type CharacterPatch, type CharacterImportSelection, type CharacterMemberAddInput,
  type CharacterMemberSaveInput, type CharacterMemberSectionInput, type CharacterMemberStateInput, type CharacterRoleReadInput,
  type CharacterRoleResolveInput, type CharacterState, type CharacterTemplateAdoptionInput, type PluginRoleTemplate, type PluginRoleTemplateRef, type CharacterContentReadInput } from "@molis-ai/molis-work-contracts/modules/characters";
import { pageCaller, searchEntriesPage, subjectContextPage, inspectCharacterTemplateAdoption } from "@molis-ai/molis-work-plugin-sdk";
import { agentActionCatalog, type CharactersAgentCatalog } from "./agent-actions.js";
import { characterBrowserPreview, characterFilePreview, characterSnapshotPreview } from "./import-preview.js";
import type { CharacterLaunchControl, CharactersImportPorts } from "./imports.js";
import type { CharactersService } from "./service.js";
import { projectLayerOf } from "./roles.js";
import { characterActionUsages } from "./usages.js";

/** The owner's role store, editor authorization and local Agent imports. */
export interface CharactersActionPorts {
  actorId: string;
  /** The person's Characters store, opened for one call and closed when it ends. */
  open(): { service: CharactersService; close(): void };
  mayEdit?(id: string): boolean;
  imports?: CharactersImportPorts;
  /**
   * The roles Plugins running in this project offer as templates, found by Plugin id and role id; `assertCurrent` holds while the
   * role is still offered under that Plugin id and role id.
   */
  pluginTemplates?: {
    list(): PluginRoleTemplate[];
    read(ref: PluginRoleTemplateRef): { origin: CharacterTemplateAdoptionInput["origin"]; name: string; body: string; assertCurrent(): void };
  };
}

/** The project and Agent capability catalog for this call. */
export interface CharactersActionRuntime {
  readonly projectId: string;
  readonly agent?: CharactersAgentCatalog;
}

export type CharacterCreateInput = CharacterPatch;
export type CharacterUpdateInput = CharacterPatch & { id: string };
export type CharacterLaunchInput = { character_id: string; workspace_id: string; task: string; request_id: string };

/** Characters the person owns, as System search and the subject reader show them (the reader returns the same current text). */
function recordHandlers(drafts: CharactersService) {
  return {
    searchEntries: (input: SearchEntriesInput, caller: ActionCallContext) => searchEntriesPage(drafts.list().filter(draft => draft.state !== "tombstoned").map(draft => ({
      subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || "未命名角色", summary: "",
      updated_at: draft.updated_at, content: "context" as const, open: { surface: "characters", id: draft.character_id } })), input, pageCaller(caller)),
    subject: (input: SubjectContextRequest, caller: ActionCallContext) => {
      const draft = drafts.get(input.subject_id);
      if (!draft || draft.state === "tombstoned") throw new ActionError("characters.not_found", "角色已删除");
      return subjectContextPage({ subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || "未命名角色",
        content: draft.instructions, open: { surface: "characters", id: draft.character_id } }, input, caller);
    },
  };
}

type WriteCharacter = <T>(operation: () => T, ...targets: (string | undefined)[]) => Promise<T>;

function originalHandlers(store: CharactersService, write: WriteCharacter) {
  return {
    create: (input: CharacterCreateInput) => write(() => ({ character: characterBrowserPreview(store.create(input)) })),
    update: ({ id, ...patch }: CharacterUpdateInput) => write(() => ({ character: characterBrowserPreview(store.update(id, patch)) }), id),
    state: ({ id, state }: { id: string; state: CharacterState }) => write(() => ({ character: characterBrowserPreview(store.setState(id, state)) }), id),
  };
}

function runHandlers(store: CharactersService, runtime: CharactersActionRuntime, imports: () => CharactersImportPorts) {
  return {
    actions: async () => ({ actions: [...await agentActionCatalog(runtime.agent)] }),
    execution: (input: { character_id: string }) => imports().execution(store.requireActive(input.character_id)),
    usages: (input: ActionUsagesInput) => ({ usages: characterActionUsages(store, runtime.projectId, input.action) }),
    launch: (input: CharacterLaunchInput, control: CharacterLaunchControl) => {
      const current = () => store.requireActive(input.character_id);
      return imports().launch(current(), input, { ...control, assert_current: () => { control.assert_current(); current(); } });
    },
  };
}

/** Characters taken from local Agent configuration, and the files of its saved snapshot. */
function importHandlers(drafts: CharactersService, projectId: string, imports: () => CharactersImportPorts, write: WriteCharacter) {
  return {
    runs: (input: { id: string }) => {
      if (!drafts.get(input.id)) throw characterErrors.not_found("角色不存在");
      return imports().runs(input.id).then(runs => ({ runs }));
    },
    discover: (input: Record<string, unknown>) => ({ candidates: imports().discover(input).map(candidate => ({ ...candidate, snapshot: characterSnapshotPreview(candidate.snapshot) })) }),
    importFile: (input: Record<string, unknown>) => imports().previewFile(input.candidate_id as string, input),
    import: async (input: Record<string, unknown>) => {
      const existing = input.existing as { character_id: string } | undefined;
      return write(() => {
        const snapshot = imports().source(String(input.candidate_id));
        const result = drafts.import(snapshot, input.selection as CharacterImportSelection, existing);
        return { ...result, character: characterBrowserPreview(result.character) };
      }, existing?.character_id);
    },
    sourceFile: (input: Record<string, unknown>) => characterFilePreview(drafts.get(String(input.id))?.import_snapshot, input),
    kitReport: async (): Promise<KitReport> => {
      const catalog = drafts.roles.catalog(projectId, drafts.list());
      const originals = await Promise.all(catalog.originals.map(entry => originalKitEntry(entry, imports)));
      return { entries: [...originals, ...catalog.members.map(memberKitEntry)] };
    },
  };
}

/**
 * The person's roles as the system pack reads them (role-service-design §3, ROLE-15), read once from the catalog: an original is
 * Home-wide and says how many projects use it; a member is this project's and says which section it changed.
 */
type CatalogOf = ReturnType<CharactersService["roles"]["catalog"]>;

/**
 * One original as an AI kit role (§4.8): who it is and the tools it declares, never how it works (its instructions
 * are its own content, not a registered prompt). Runs are all kept, so the usage says only the last one; the projects using it are
 * said in the description.
 */
async function originalKitEntry(entry: CatalogOf["originals"][number], imports: () => CharactersImportPorts): Promise<KitReportedEntry> {
  const tools = entry.host_tools ?? [], title = entry.title, role = entry.ref;
  const last = (await imports().runs(role.character_id))[0];
  return { kind: "role", entry_id: role.character_id, name: title, description: entry.use.projects ? `${entry.use.projects} 个项目在用` : "",
    declares: { tools, permissions: [], connector_categories: [] }, scope: "home", where: [],
    availability: entry.availability.available ? { available: true } : { available: false, reason: entry.availability.reason },
    usage: last ? { kind: "last_only", last_at: last.created_at } : { kind: "none" }, manage: { href: "/settings/characters", label: "角色" },
    export: "reference", ref: role, role: { subagent: false, host_tools: tools },
    source: { kind: "character", role, title }, pack: "system:characters" };
}

/** A member of this project as a kit role: this project's scope, and whether each section follows the original or is the project's own. */
function memberKitEntry(entry: CatalogOf["members"][number]): KitReportedEntry {
  const tools = entry.host_tools ?? [], title = entry.title, current = entry.role.current;
  const role = { kind: "project" as const, member_id: current.member_id };
  const changed = (["work_style", "capabilities"] as const).filter(section => entry.role.sections[section].mode === "override");
  return { kind: "role", entry_id: `member:${current.member_id}`, name: title,
    description: changed.length ? `本项目改过：${changed.map(section => section === "work_style" ? "做事方式" : "能用什么").join("、")}` : "跟随我的原件",
    declares: { tools, permissions: [], connector_categories: [] }, scope: "project", where: [],
    availability: entry.availability.available ? { available: true } : { available: false, reason: entry.availability.reason },
    usage: { kind: "none" }, manage: { href: "/settings/characters", label: "角色" },
    export: "reference", ref: role, role: { subagent: false, host_tools: tools },
    source: { kind: "character", role, title }, pack: "system:characters" };
}

/**
 * The person's roles (role-service-design §3): the catalog, the role a new task gets, current content, members of this project, defaults and
 * template adoption. Every write is made after the binding's checks (`beforeWrite`) in one transaction on the store.
 */
function roleHandlers(drafts: CharactersService, projectId: string, write: WriteCharacter, templates?: CharactersActionPorts["pluginTemplates"]) {
  const roles = drafts.roles;
  return {
    rolesList: () => roles.catalog(projectId, drafts.list()),
    resolve: (input: CharacterRoleResolveInput) => roles.resolve(projectId, input.selection),
    content: (input: CharacterContentReadInput) => roles.content(projectId, input.role).content,
    rolesRead: (input: CharacterRoleReadInput) => ({ results: roles.read(projectId, input.queries) }),
    memberAdd: (input: CharacterMemberAddInput) => write(() => ({ role: roles.addMember(requireProject(projectId), input.character_id) }), input.character_id),
    memberSave: (input: CharacterMemberSaveInput) => {
      const project = requireProject(projectId);
      const original = input.original ? roles.memberRole(project, input.member_id)?.current.original.character_id : undefined;
      return write(() => drafts.saveMember(project, input), input.member_id, original);
    },
    memberSection: (input: CharacterMemberSectionInput) => write(() => ({ role: roles.setSection(requireProject(projectId), input.member_id,
      input.section, input.to) }), input.member_id),
    memberState: (input: CharacterMemberStateInput) => write(() => ({ role: roles.setMemberState(requireProject(projectId), input.member_id,
      input.state) }), input.member_id),
    defaults: (input: CharacterDefaultSelection) => write(() => { roles.setDefault(projectId, input); return roles.defaultsWithEffective(projectId); }),
    pluginTemplates: () => ({ templates: templates?.list() ?? [] }),
    adoptPluginTemplate: async (input: PluginRoleTemplateRef & { request_id: string }) => {
      if (!templates) throw characterErrors.invalid("当前项目没有可用的随包角色");
      const selected = templates.read({ plugin_id: input.plugin_id, role_id: input.role_id });
      const adopted: CharacterTemplateAdoptionInput = { origin: selected.origin, layer: "project", selection: { kind: "create" },
        request_id: input.request_id, template: { title: { literal: selected.name }, instructions: selected.body } };
      const problems = inspectCharacterTemplateAdoption(adopted);
      if (problems.length) throw characterErrors.invalid(problems.map(problem => problem.reason).join("；"));
      return write(() => {
        selected.assertCurrent();
        return roles.adopt(requireProject(projectId), adopted, content => drafts.insertSaved(content));
      });
    },
    fromTemplate: async (input: CharacterTemplateAdoptionInput) => {
      const problems = inspectCharacterTemplateAdoption(input);
      if (problems.length) throw characterErrors.invalid(problems.map(problem => problem.reason).join("；"));
      return write(() => roles.adopt(projectId, input, content => drafts.insertSaved(content)));
    },
  };
}

/** Member actions need a partition (a project or the personal space); the 本人级 layer has no members. */
function requireProject(projectId: string): string {
  const project = projectLayerOf(projectId);
  if (!project) throw characterErrors.invalid("成员只能在项目或个人空间里管理");
  return project;
}

/**
 * Every Characters action as a plain function: the owner's logic, with the ports it needs and none of the binding. The Host's provider
 * binds each one to its registered action (action-bindings.ts: owner check and the final authority check); the second argument of a
 * command that writes is that binding's `beforeWrite`, and a launch is given the binding's launch control.
 */
export function createCharactersActionHandlers(ports: CharactersActionPorts, runtime: CharactersActionRuntime, beforeWrite: () => Promise<void> = async () => {}, current: () => void = () => {}) {
  const store = ports.open(), drafts = store.service;
  const imports = (): CharactersImportPorts => { if (!ports.imports) throw new Error("外部 AI 工具导入服务尚未就绪"); return ports.imports; };
  const write: WriteCharacter = async (operation, ...targets) => {
    const check = () => {
      current();
      for (const id of targets) {
        if (id && !ports.mayEdit?.(id)) throw new ActionError("actions.forbidden", "当前调用方没有修改这个角色的权限");
      }
    };
    await beforeWrite();
    return drafts.transaction(() => {
      check();
      const result = operation();
      check();
      return result;
    });
  };
  return { dispose: () => store.close(), ...recordHandlers(drafts), ...originalHandlers(drafts, write),
    ...roleHandlers(drafts, runtime.projectId, write, ports.pluginTemplates), ...runHandlers(drafts, runtime, imports),
    ...importHandlers(drafts, runtime.projectId, imports, write) };
}

export type CharactersActionHandlers = ReturnType<typeof createCharactersActionHandlers>;
