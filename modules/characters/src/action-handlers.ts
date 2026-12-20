import { type ActionCallContext, ActionError, type ActionLocale, type ActionUsagesInput, type SearchEntriesInput, type SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KitManageLink, KitReport, KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { characterErrors, type CharacterDefaultSelection, type CharacterMemberAddInput,
  type CharacterMemberSaveInput, type CharacterMemberSectionInput, type CharacterMemberStateInput, type CharacterRoleReadInput,
  type CharacterRoleResolveInput, type CharacterTemplateAdoptionInput, type PluginRoleTemplate, type PluginRoleTemplateRef, type CharacterContentReadInput } from "@molis-ai/molis-work-contracts/modules/characters";
import { pageCaller, searchEntriesPage, subjectContextPage, inspectCharacterTemplateAdoption } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentActionCatalog, type CharactersAgentCatalog } from "./agent-actions.js";
import { characterBrowserPreview, characterFilePreview, characterSnapshotPreview } from "./import-preview.js";
import type { CharacterLaunchControl, CharactersImportPorts } from "./imports.js";
import type { CharacterCreateInput, CharacterExecutionInput, CharacterImportFileInput, CharacterImportInput, CharacterLaunchInput, CharacterRunsInput, CharacterSourceFileInput, CharacterStateInput, CharacterUpdateInput } from "./action-schema.js";
import type { CharactersService } from "./service.js";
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
  /** Where the kit page sends the person to manage a role, in the caller's language: the words are the Host's. */
  readonly kitManage?: (locale?: ActionLocale) => KitManageLink;
}

/** Characters the person owns, as System search and the subject reader show them (the reader returns the same current text). */
function recordHandlers(drafts: CharactersService) {
  return {
    searchEntries: (input: SearchEntriesInput, caller: ActionCallContext) => searchEntriesPage(drafts.list().filter(draft => draft.state !== "tombstoned").map(draft => ({
      subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || tryUiText("workbench.characters.untitled") || "Untitled role", summary: "",
      updated_at: draft.updated_at, content: "context" as const, open: { surface: "characters", id: draft.character_id } })), input, pageCaller(caller)),
    subject: (input: SubjectContextRequest, caller: ActionCallContext) => {
      // S-15: plugins may list or resolve roles, never read full character instructions via subject context.
      if (caller.audience === "plugin" || caller.principal?.kind === "plugin") {
        throw new ActionError("actions.forbidden", "Plugins may not read character content", { text_key: "workbench.characters.error.plugin-read-denied" });
      }
      const draft = drafts.get(input.subject_id);
      if (!draft || draft.state === "tombstoned") throw new ActionError("characters.not_found", "Character deleted", { text_key: "workbench.characters.error.deleted" });
      return subjectContextPage({ subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || tryUiText("workbench.characters.untitled") || "Untitled role",
        content: draft.instructions, open: { surface: "characters", id: draft.character_id } }, input, caller);
    },
  };
}

type WriteCharacter = <T>(operation: () => T, ...targets: (string | undefined)[]) => Promise<T>;

function originalHandlers(store: CharactersService, write: WriteCharacter) {
  return {
    create: (input: CharacterCreateInput) => write(() => ({ character: characterBrowserPreview(store.create(input)) }), "create"),
    update: ({ id, ...patch }: CharacterUpdateInput) => write(() => ({ character: characterBrowserPreview(store.update(id, patch)) }), id),
    state: ({ id, state }: CharacterStateInput) => write(() => ({ character: characterBrowserPreview(store.setState(id, state)) }), id),
  };
}

function runHandlers(store: CharactersService, runtime: CharactersActionRuntime, imports: () => CharactersImportPorts) {
  return {
    actions: async () => ({ actions: [...await agentActionCatalog(runtime.agent)] }),
    execution: (input: CharacterExecutionInput) => imports().execution(store.requireActive(input.character_id)),
    usages: (input: ActionUsagesInput) => ({ usages: characterActionUsages(store, runtime.projectId, input.action) }),
    launch: (input: CharacterLaunchInput, control: CharacterLaunchControl) => {
      const current = () => store.requireActive(input.character_id);
      return imports().launch(current(), input, { ...control, assert_current: () => { control.assert_current(); current(); } });
    },
  };
}

/** Characters taken from local Agent configuration, and the files of its saved snapshot. */
function importHandlers(drafts: CharactersService, runtime: CharactersActionRuntime, imports: () => CharactersImportPorts, write: WriteCharacter) {
  const projectId = runtime.projectId;
  return {
    runs: (input: CharacterRunsInput) => {
      if (!drafts.get(input.id)) throw characterErrors.not_found("Character not found", { key: "workbench.characters.error.not-found" });
      return imports().runs(input.id).then(runs => ({ runs }));
    },
    discover: (input: Record<string, unknown>) => ({ candidates: imports().discover(input).map(candidate => ({ ...candidate, snapshot: characterSnapshotPreview(candidate.snapshot) })) }),
    importFile: (input: CharacterImportFileInput) => imports().previewFile(input),
    import: ({ candidate_id, selection, existing }: CharacterImportInput) => write(() => {
      const result = drafts.import(imports().source(candidate_id), selection, existing);
      return { ...result, character: characterBrowserPreview(result.character) };
    }, existing?.character_id ?? "create"),
    sourceFile: (input: CharacterSourceFileInput) => characterFilePreview(drafts.get(input.id)?.import_snapshot, input),
    kitReport: async (locale?: ActionLocale): Promise<KitReport> => {
      const catalog = drafts.roles.catalog(projectId, drafts.list()), link = runtime.kitManage?.(locale), manage = link ? { manage: link } : {};
      const originals = await Promise.all(catalog.originals.map(entry => originalKitEntry(entry, imports, manage)));
      return { entries: [...originals, ...catalog.members.map(entry => memberKitEntry(entry, manage))] };
    },
  };
}

/**
 * The person's roles as the system pack reads them (role-service-design §3, ROLE-15), read once from the catalog: an original is
 * Home-wide, a member is this project's.
 */
type CatalogOf = ReturnType<CharactersService["roles"]["catalog"]>;

/**
 * One original as an AI kit role (§4.8): who it is and the tools it declares, never how it works (its instructions
 * are its own content, not a registered prompt). Runs are all kept, so the usage says only the last one. It reports no description
 * line (user 2026-12-12): a sentence put together here could only be shown in the language it was written in.
 */
async function originalKitEntry(entry: CatalogOf["originals"][number], imports: () => CharactersImportPorts, manage: Pick<KitReportedEntry, "manage">): Promise<KitReportedEntry> {
  const tools = entry.host_tools ?? [], title = entry.title, role = entry.ref;
  const last = (await imports().runs(role.character_id))[0];
  return { kind: "role", entry_id: role.character_id, name: title, description: "",
    declares: { tools, permissions: [], connector_categories: [] }, scope: "home", where: [],
    availability: entry.availability.available ? { available: true } : { available: false, reason: entry.availability.reason },
    usage: last ? { kind: "last_only", last_at: last.created_at } : { kind: "none" }, ...manage,
    export: "reference", ref: role, role: { subagent: false, host_tools: tools },
    source: { kind: "character", role, title }, pack: "system:characters" };
}

/** A member of this project as a kit role: this project's scope, and whether each section follows the original or is the project's own. */
function memberKitEntry(entry: CatalogOf["members"][number], manage: Pick<KitReportedEntry, "manage">): KitReportedEntry {
  const tools = entry.host_tools ?? [], title = entry.title, current = entry.role.current;
  const role = { kind: "project" as const, member_id: current.member_id };
  return { kind: "role", entry_id: `member:${current.member_id}`, name: title,
    description: "",
    declares: { tools, permissions: [], connector_categories: [] }, scope: "project", where: [],
    availability: entry.availability.available ? { available: true } : { available: false, reason: entry.availability.reason },
    usage: { kind: "none" }, ...manage,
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
      input.state, input.restore) }), input.member_id),
    defaults: (input: CharacterDefaultSelection) => write(
      () => { roles.setDefault(projectId, input); return roles.defaultsWithEffective(projectId); },
      input.layer === "personal" ? "defaults:personal" : `defaults:${projectId || "personal"}`,
    ),
    pluginTemplates: () => ({ templates: templates?.list() ?? [] }),
    adoptPluginTemplate: async (input: PluginRoleTemplateRef & { request_id: string }) => {
      if (!templates) throw characterErrors.invalid("No character template provider in this project", { key: "workbench.characters.error.templates-missing" });
      const selected = templates.read({ plugin_id: input.plugin_id, role_id: input.role_id });
      const adopted: CharacterTemplateAdoptionInput = { origin: selected.origin, layer: "project", selection: { kind: "create" },
        request_id: input.request_id, template: { title: { literal: selected.name }, instructions: selected.body } };
      const problems = inspectCharacterTemplateAdoption(adopted);
      if (problems.length) throw characterErrors.invalid("Invalid character template for adoption", { key: "workbench.characters.error.template-invalid" });
      return write(() => {
        selected.assertCurrent();
        return roles.adopt(requireProject(projectId), adopted, content => drafts.insertSaved(content));
      }, "create");
    },
    fromTemplate: async (input: CharacterTemplateAdoptionInput) => {
      const problems = inspectCharacterTemplateAdoption(input);
      if (problems.length) throw characterErrors.invalid("Invalid character template for adoption", { key: "workbench.characters.error.template-invalid" });
      const target = input.selection.kind === "reuse"
        ? (input.selection.role.kind === "personal" ? input.selection.role.character_id : input.selection.role.member_id)
        : "create";
      return write(() => roles.adopt(projectId, input, content => drafts.insertSaved(content)), target);
    },
  };
}

/** Member actions need a partition (a project or the personal space); the 本人级 layer has no members. */
function requireProject(projectId: string): string {
  if (!projectId) throw characterErrors.invalid("Member management requires a project or personal space", { key: "workbench.characters.error.project-required" });
  return projectId;
}

/**
 * Every Characters action as a plain function: the owner's logic, with the ports it needs and none of the binding. The Host's provider
 * binds each one to its registered action (action-bindings.ts: owner check and the final authority check); the second argument of a
 * command that writes is that binding's `beforeWrite`, and a launch is given the binding's launch control.
 */
export function createCharactersActionHandlers(ports: CharactersActionPorts, runtime: CharactersActionRuntime, beforeWrite: () => Promise<void> = async () => {}, current: () => void = () => {}) {
  const store = ports.open(), drafts = store.service;
  const imports = (): CharactersImportPorts => { if (!ports.imports) throw new ActionError("actions.unavailable", "External character import service not ready", { text_key: "common.error.unavailable" }); return ports.imports; };
  const write: WriteCharacter = async (operation, ...targets) => {
    const requiredTargets = targets.filter((id): id is string => Boolean(id));
    const check = () => {
      current();
      // Every write must authorize at least one target through UPS (`asset:edit:character:*`); empty targets never bypass auth.
      if (requiredTargets.length === 0) throw new ActionError("actions.forbidden", "Caller cannot edit this character", { text_key: "workbench.characters.error.edit-denied" });
      for (const id of requiredTargets) {
        if (!ports.mayEdit?.(id)) throw new ActionError("actions.forbidden", "Caller cannot edit this character", { text_key: "workbench.characters.error.edit-denied" });
      }
    };
    check();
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
    ...importHandlers(drafts, runtime, imports, write) };
}

export type CharactersActionHandlers = ReturnType<typeof createCharactersActionHandlers>;
