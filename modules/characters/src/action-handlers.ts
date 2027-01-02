import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { actionErrorFromAvailability, ActionError, bindActionHandler, type ActionAvailability, type ActionCallContext,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionLocale, type ActionUsage,
  type ActionUsagesInput, type ActionView, type EffectClass, type SearchEntriesInput, type SubjectContextRequest, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KitManageLink, KitReport, KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { resolveProjectRuntime, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { characterErrors, characterRefKey, roleUsageParts, type CharacterChange, type CharacterContent, type CharacterContentReadInput, type CharacterDefaultSelection, type CharacterImportCandidate,
  type CharacterImportRuntimeId, type CharacterImportSnapshot, type CharacterMemberAddInput, type CharacterMemberSaveInput,
  type CharacterMemberSectionInput, type CharacterMemberStateInput, type CharacterRecord, type CharacterRoleReadInput, type CharacterRoleResolveInput,
  type CharacterTemplateAdoptionInput, type CharacterTemplateRevertInput, type CharacterTemplateRevertResult, type CharacterPluginRoleStateInput, type PersonalCharacterRef, type PluginRoleTemplateRef,
  type ProjectCharacterMemberRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { pageCaller, searchEntriesPage, subjectContextPage, inspectCharacterTemplateAdoption } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { charactersActions, originalUsagesAction, type CharacterCreateInput, type CharacterDeleteInput, type CharacterExecutionInput, type CharacterImportFileInput, type CharacterImportInput,
  type CharacterLaunchInput, type CharacterRunsInput, type CharacterSourceFileInput, type CharacterStateInput, type CharacterUpdateInput } from "./actions.js";
import type { CharacterNativeRun } from "./open.js";
import type { CharactersService } from "./service.js";

/** What Characters asks the built-in Agent about: which engines exist and which actions an engine may call, as the platform answers it. */
export interface CharactersAgentCatalog {
  listRuntimes(): Promise<readonly AgentRuntimeDescriptor[]>;
  /** The Runtime the person picked in the project's settings, or null for the Home default. */
  pickedRuntime(): Promise<string | null> | string | null;
  listActions(runtimeId: string): Promise<readonly ActionView[]>;
}

/** How the page reaches a run's terminal: its panel, attached only, so reopening never starts the task again. */
export interface CharacterTerminalAttach { panelId: string; attachOnly: true }
export interface CharacterLaunchControl { beforeStart(): Promise<void>; assert_current(): void }
export interface CharactersImportPorts {
  previewFile(input: CharacterImportFileInput): unknown;
  discover(input: { runtime_id?: CharacterImportRuntimeId; config_root?: string; project_root?: string }): CharacterImportCandidate[];
  source(candidateId: string): CharacterImportSnapshot;
  execution(content: CharacterContent): Promise<{ executable: string | null; workspaces: Array<{ workspace_id: string; canonical_path: string }>; notice: string }>;
  launch(content: CharacterContent, input: Omit<CharacterLaunchInput, "character_id">, control?: CharacterLaunchControl): Promise<{ run: CharacterNativeRun; spawn: CharacterTerminalAttach; folder_busy?: PluginFolderBusyNotice }>;
  runs(characterId: string): Promise<CharacterNativeRun[]>;
}

/** The owner's role store, editor authorization and local Agent imports. */
export interface CharactersActionPorts {
  actorId: string;
  /** The person's Characters store with the roles this project's Plugins bring, opened for one call and closed when it ends. */
  open(): { service: CharactersService; close(): void };
  mayEdit?(id: string): boolean;
  imports?: CharactersImportPorts;
}

/** The project and Agent capability catalog for this call. */
export interface CharactersActionRuntime {
  readonly projectId: string;
  readonly agent?: CharactersAgentCatalog;
  /** Where the kit page sends the person to manage a role, in the caller's language: the words are the Host's. */
  readonly kitManage?: (locale?: ActionLocale) => KitManageLink;
}

/**
 * The checks a write makes in the caller's own turn: `current` (still running, still authorized, synchronously) right before the
 * write itself, and `beforeWrite`, which first waits for the dispatcher's own checks (`beforeEffect`) and then makes it.
 */
export interface CharacterCallGuard { beforeWrite(): Promise<void>; current(): void }

export function characterCallGuard(caller: ActionExecutionContext): CharacterCallGuard {
  const current = () => {
    assertCallerCurrent(caller);
  };
  return { current, beforeWrite: async () => { caller.signal?.throwIfAborted(); await caller.beforeEffect(); current(); } };
}

/** The actions the built-in Agent may be given: those of the project's engine (its pick, else the Home default); empty when unsupported or missing. */
async function agentActionCatalog(agent: CharactersAgentCatalog | undefined): Promise<readonly ActionView[]> {
  if (!agent) throw new ActionError("actions.unavailable", "Built-in agent action catalog unavailable", { text_key: "common.error.unavailable" });
  const { runtime } = resolveProjectRuntime(await agent.listRuntimes(), await agent.pickedRuntime());
  if (!runtime?.supports_action_tools) return [];
  return agent.listActions(runtime.runtime_id);
}

/** File bodies stay in the Host until a person opens that exact preview. */
function characterSnapshotPreview(snapshot: CharacterImportSnapshot) {
  return { ...snapshot, skills: snapshot.skills.map(skill => ({ ...skill, files: skill.files.map(file => ({ path: file.path, encoding: file.encoding,
    bytes: Buffer.byteLength(file.content, file.encoding === "base64" ? "base64" : "utf8"),
    content_digest: createHash("sha256").update(file.content).digest("hex") })) })) };
}
function characterBrowserPreview<T extends CharacterContent | CharacterRecord>(value: T) {
  return value.import_snapshot ? { ...value, import_snapshot: characterSnapshotPreview(value.import_snapshot) } : value;
}
function characterFilePreview(snapshot: CharacterImportSnapshot | undefined, input: { skill_id: string; path: string }) {
  const file = snapshot?.skills.find(skill => skill.id === input.skill_id)?.files.find(file => file.path === input.path);
  if (!file) throw characterErrors.invalid("Skill file missing from the selected snapshot", { key: "workbench.characters.error.skill-file-missing" });
  return file.encoding === "utf8" ? file : { path: file.path, encoding: file.encoding, bytes: Buffer.byteLength(file.content, "base64") };
}

/** Where an action, or anything of a plugin, sits in the person's own roles (role-service-design §3). */
function originalUsages(drafts: CharactersService, asked: ActionUsagesInput): ActionUsage[] {
  return drafts.roles.catalog(null, drafts.list()).originals.flatMap((entry): ActionUsage[] => {
    const uses = roleUsageParts(entry, asked);
    return uses.length ? [{
      usage_id: `original:${entry.ref.character_id}`,
      title: tryUiText("workbench.characters.usage-original-title", { title: entry.title }) ?? `Role "${entry.title}"`,
      detail: tryUiText("workbench.characters.usage-original-detail") ?? "Available when running a task with this role",
      enabled: entry.availability.available,
      uses,
    }] : [];
  });
}

/** The same in this project: each member, and a role of the plugin that new tasks here take by default. */
function projectRoleUsages(drafts: CharactersService, projectId: string, asked: ActionUsagesInput): ActionUsage[] {
  const { members, plugin_roles, defaults } = drafts.roles.catalog(projectId, drafts.list()), chosen = defaults.project;
  const usages = members.flatMap((entry): ActionUsage[] => {
    const uses = roleUsageParts(entry, asked);
    return uses.length ? [{
      usage_id: `member:${entry.role.current.member_id}`,
      title: tryUiText("workbench.characters.usage-member-title", { title: entry.title }) ?? `Role "${entry.title}" (this project)`,
      detail: tryUiText("workbench.characters.usage-member-detail") ?? "Available when running a task with this role in this project",
      enabled: entry.availability.available,
      uses,
    }] : [];
  });
  if (chosen?.kind !== "plugin" || chosen.plugin_id !== asked.plugin_id) return usages;
  // Its name is the plugin's to give, and is not there while the plugin is off.
  const role = plugin_roles.find(entry => characterRefKey(entry.ref) === characterRefKey(chosen));
  return [...usages, { usage_id: "default", title: tryUiText("workbench.characters.usage-default-title") ?? "Default role of this project", ...(role ? { detail: role.title } : {}),
    enabled: role?.availability.available ?? false, uses: [{ kind: "role", id: chosen.role_id }] }];
}

const untitledRole = () => tryUiText("workbench.characters.untitled") || "Untitled role";

/** Characters the person owns, as System search and the subject reader show them (the reader returns the same current text). */
function recordHandlers(drafts: CharactersService) {
  return {
    searchEntries: (input: SearchEntriesInput, caller: ActionCallContext) => searchEntriesPage(drafts.list().filter(draft => draft.state !== "tombstoned").map(draft => ({
      subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || untitledRole(), summary: "",
      updated_at: draft.updated_at, content: "context" as const, open: { surface: "characters", id: draft.character_id } })), input, pageCaller(caller)),
    subject: (input: SubjectContextRequest, caller: ActionCallContext) => {
      // S-15: plugins may list or resolve roles, never read full character instructions via subject context.
      if (caller.audience === "plugin" || caller.principal?.kind === "plugin") {
        throw new ActionError("actions.forbidden", "Plugins may not read character content", { text_key: "workbench.characters.error.plugin-read-denied" });
      }
      const draft = drafts.get(input.subject_id);
      if (!draft || draft.state === "tombstoned") throw new ActionError("characters.not_found", "Character deleted", { text_key: "workbench.characters.error.deleted" });
      return subjectContextPage({ subject: { kind: "character", id: draft.character_id }, revision: draft.updated_at, title: draft.title || untitledRole(),
        content: draft.instructions, open: { surface: "characters", id: draft.character_id } }, input, caller);
    },
  };
}

type WriteCharacter = <T>(operation: (alsoAuthorize: (id: string) => void) => T, ...targets: (string | undefined)[]) => Promise<T>;
type CatalogOf = ReturnType<CharactersService["roles"]["catalog"]>;

/**
 * One original or project member as an AI kit role (§4.8): who it is and the tools it declares, never how it works (its instructions
 * are its own content, not a registered prompt). Runs report only the last one; no description line is synthesized here.
 */
function kitRoleEntry(entry: Pick<CatalogOf["members"][number], "title" | "host_tools" | "skills" | "availability">, scope: "home" | "project",
  entry_id: string, role: PersonalCharacterRef | ProjectCharacterMemberRef, usage: KitReportedEntry["usage"],
  manage: Pick<KitReportedEntry, "manage">): KitReportedEntry {
  const tools = entry.host_tools ?? [];
  return { kind: "role", entry_id, name: entry.title, description: "",
    declares: { tools, permissions: [], connector_categories: [] }, scope, where: [],
    availability: entry.availability.available ? { available: true } : { available: false, reason: entry.availability.reason },
    usage, ...manage, export: "reference", ref: role, role: { subagent: false, host_tools: tools, ...(entry.skills?.length ? { skills: entry.skills } : {}) },
    source: { kind: "character", role, title: entry.title }, pack: "system:characters" };
}

/** Member actions need a partition (a project or the personal space); the 本人级 layer has no members. */
function requireProject(projectId: string): string {
  if (!projectId) throw characterErrors.invalid("Member management requires a project or personal space", { key: "workbench.characters.error.project-required" });
  return projectId;
}

/** The person's roles (role-service-design §3): catalog, resolution, content, members, defaults and template adoption. */
function roleHandlers(drafts: CharactersService, projectId: string, write: WriteCharacter) {
  const roles = drafts.roles;
  /** What a write answers, with how the member it changed is put back. */
  const changing = <T extends object>(memberId: string, change: () => T): T & { undo?: CharacterChange } => {
    const was = roles.kept(projectId, memberId), result = change(), now = roles.kept(projectId, memberId);
    return !was || !now || was.updated_at === now.updated_at ? result : { ...result, undo: { member: { member_id: memberId, updated_at: now.updated_at, before: was.before } } };
  };
  return {
    rolesList: () => roles.catalog(projectId, drafts.list()),
    resolve: (input: CharacterRoleResolveInput) => roles.resolve(projectId, input.selection),
    content: ({ role }: CharacterContentReadInput) => {
      if (role.kind !== "plugin") return roles.content(projectId, role).content;
      // Whoever reads it works as it (a workflow's step does), so one that cannot be chosen here is refused as a choice is.
      roles.effective(projectId, role);
      return roles.readablePluginContent(projectId, role);
    },
    rolesRead: (input: CharacterRoleReadInput) => ({ results: roles.read(projectId, input.queries) }),
    memberAdd: (input: CharacterMemberAddInput) => write(() => {
      const role = roles.addMember(requireProject(projectId), input.character_id, null, input.request_id), member_id = role.current.member_id;
      return { role, undo: { member: { member_id, updated_at: roles.kept(projectId, member_id)!.updated_at, before: null } } };
    }, input.character_id),
    memberSave: (input: CharacterMemberSaveInput) => {
      const project = requireProject(projectId);
      const original = input.original ? roles.memberRole(project, input.member_id)?.current.original.character_id : undefined;
      return write(() => {
        const was = original ? drafts.get(original) : null, saved = changing(input.member_id, () => drafts.saveMember(project, input)), change = was && drafts.changeOf(was, drafts.get(original!)!);
        return change ? { ...saved, undo: { ...saved.undo, ...change } } : saved;
      }, input.member_id, original);
    },
    memberSection: (input: CharacterMemberSectionInput) => write(() => changing(input.member_id, () => ({ role: roles.setSection(requireProject(projectId), input.member_id,
      input.section, input.to) })), input.member_id),
    memberState: (input: CharacterMemberStateInput) => write(() => {
      const project = requireProject(projectId), original = input.state === "removed" ? roles.memberRole(project, input.member_id)?.current.original.character_id : undefined;
      const title = original && drafts.get(original)?.title;
      return { ...changing(input.member_id, () => ({ role: roles.setMemberState(project, input.member_id, input.state, input.restore) })), ...(title === undefined ? {} : { title }) };
    }, input.member_id),
    restore: ({ change }: { change: CharacterChange }) => write(() => { drafts.putBack(projectId || null, change); return { restored: true as const }; },
      change.original?.character_id, change.member?.member_id, change.default && (change.default.layer === "personal" ? "defaults:personal" : `defaults:${projectId || "personal"}`)),
    defaults: (input: CharacterDefaultSelection) => write(
      () => {
        const { layer } = input, before = roles.defaults(projectId)[layer];
        roles.setDefault(projectId, input);
        const after = roles.defaults(projectId)[layer];
        return { ...roles.defaultsWithEffective(projectId), ...(isDeepStrictEqual(before, after) ? {} : { undo: { default: { layer, before, after } } }) };
      },
      input.layer === "personal" ? "defaults:personal" : `defaults:${projectId || "personal"}`,
    ),
    pluginRoleState: ({ plugin_id, role_id, state }: CharacterPluginRoleStateInput) => write(
      () => ({ role: roles.setPluginRoleState(requireProject(projectId), { kind: "plugin", plugin_id, role_id }, state) }),
      characterRefKey({ kind: "plugin", plugin_id, role_id }),
    ),
    adoptPluginTemplate: async (input: PluginRoleTemplateRef & { request_id: string }) => {
      const { plugin_id, role_id } = input, { title, instructions } = roles.readablePluginContent(requireProject(projectId), { kind: "plugin", plugin_id, role_id });
      const adopted: CharacterTemplateAdoptionInput = { origin: { source: { kind: "package", plugin_id }, part_id: role_id }, layer: "project", selection: { kind: "create" },
        request_id: input.request_id, template: { title: { literal: title }, instructions } };
      if (inspectCharacterTemplateAdoption(adopted).length) throw characterErrors.invalid("Invalid character template for adoption", { key: "workbench.characters.error.template-invalid" });
      return write(() => {
        // The wait before the write may have outlived the Plugin.
        const current = roles.readablePluginContent(projectId, { kind: "plugin", plugin_id, role_id });
        if (current.title !== title || current.instructions !== instructions) throw characterErrors.conflict("Plugin role changed during adoption", { key: "common.error.conflict" });
        return roles.adopt(projectId, adopted, content => drafts.insertSaved(content));
      }, "create");
    },
    revertTemplate: async (input: CharacterTemplateRevertInput): Promise<CharacterTemplateRevertResult> => {
      const { found, role } = roles.createdBy(projectId, input);
      if (!role) return { outcome: found ? "kept" : "missing", role: null };
      return write(alsoAuthorize => roles.revertAdoption(projectId, input, role, id => {
        alsoAuthorize(id);
        drafts.setState(id, "tombstoned");
      }), role.kind === "personal" ? role.character_id : role.member_id);
    },
    fromTemplate: async (input: CharacterTemplateAdoptionInput) => {
      if (inspectCharacterTemplateAdoption(input).length) throw characterErrors.invalid("Invalid character template for adoption", { key: "workbench.characters.error.template-invalid" });
      const target = input.selection.kind === "reuse"
        ? (input.selection.role.kind === "personal" ? input.selection.role.character_id : input.selection.role.member_id)
        : "create";
      return write(alsoAuthorize => roles.adopt(projectId, input, content => drafts.insertSaved(content), { records: drafts.list(), authorize: alsoAuthorize }), target);
    },
  };
}

/**
 * Every Characters action as a plain function: the owner's logic, with the ports it needs and none of the binding. The Host's provider
 * binds each one to its registered action (`bindCharactersActions`: owner check and final authority check).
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
      // A template may identify an existing original only once the transaction sees the current library.
      const result = operation(id => {
        if (!requiredTargets.includes(id)) { requiredTargets.push(id); check(); }
      });
      check();
      return result;
    });
  };
  const changed = (before: CharacterRecord | null, after: CharacterRecord) => {
    const undo = drafts.changeOf(before, after);
    return { character: characterBrowserPreview(after), ...(undo ? { undo } : {}) };
  };
  return {
    dispose: () => store.close(),
    ...recordHandlers(drafts),
    create: (input: CharacterCreateInput) => write(authorize => changed(null, drafts.create(input, authorize)), "create"),
    update: ({ id, ...patch }: CharacterUpdateInput) => write(() => changed(drafts.get(id), drafts.update(id, patch)), id),
    state: ({ id, state }: CharacterStateInput) => write(() => {
      const previous_state = drafts.get(id)?.state ?? "active";
      return { character: characterBrowserPreview(drafts.setState(id, state)), previous_state };
    }, id),
    restoreState: ({ id, state }: CharacterStateInput) => write(() => ({ character: characterBrowserPreview(drafts.setState(id, state)) }), id),
    delete: ({ id }: CharacterDeleteInput) => write(() => ({ character: characterBrowserPreview(drafts.setState(id, "tombstoned")) }), id),
    ...roleHandlers(drafts, runtime.projectId, write),
    actions: async () => ({ actions: [...await agentActionCatalog(runtime.agent)] }),
    execution: (input: CharacterExecutionInput) => imports().execution(drafts.requireActive(input.character_id)),
    usages: (input: ActionUsagesInput) => ({ usages: projectRoleUsages(drafts, runtime.projectId, input) }),
    launch: (input: CharacterLaunchInput, control: CharacterLaunchControl) => {
      const current = () => drafts.requireActive(input.character_id);
      return imports().launch(current(), input, { ...control, assert_current: () => { control.assert_current(); current(); } });
    },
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
    sourceFile: (input: CharacterSourceFileInput) => characterFilePreview(drafts.roles.content(null, { kind: "personal", character_id: input.id }).content.import_snapshot, input),
    kitReport: async (locale?: ActionLocale): Promise<KitReport> => {
      const catalog = drafts.roles.catalog(runtime.projectId, drafts.list()), link = runtime.kitManage?.(locale), manage = link ? { manage: link } : {};
      const originals = await Promise.all(catalog.originals.map(async entry => {
        const last = (await imports().runs(entry.ref.character_id))[0];
        return kitRoleEntry(entry, "home", entry.ref.character_id, entry.ref, last ? { kind: "last_only", last_at: last.created_at } : { kind: "none" }, manage);
      }));
      const members = catalog.members.map(entry => kitRoleEntry(entry, "project", `member:${entry.role.current.member_id}`,
        { kind: "project", member_id: entry.role.current.member_id }, { kind: "none" }, manage));
      return { entries: [...originals, ...members] };
    },
  };
}

export type CharactersActionHandlers = ReturnType<typeof createCharactersActionHandlers>;

/** Originals and project roles are the person's own: another caller is refused, never served as that person. */
const ownerAvailability = (actorId: string) => (caller: ActionCallContext): ActionAvailability => caller.actor_id === actorId ? { available: true }
  : { available: false, code: "actions.owner_mismatch", reason: "Character actions require the local owner", text_key: "common.error.forbidden" };

/** Work this person let run with nobody there reads the role its step names; the grant it runs under says so (S-unattended-work). */
const readerAvailability = (actorId: string) => (caller: ActionCallContext): ActionAvailability => caller.principal?.kind === "workflow" ? { available: true } : ownerAvailability(actorId)(caller);

/** What the person's own roles use, bound for its owner like the project's actions, for a provider no project has to be open for. */
export function bindOriginalUsages(actorId: string, open: CharactersActionPorts["open"]): ActionHandlerBinding {
  const availability = ownerAvailability(actorId);
  return bindActionHandler(originalUsagesAction, (input, caller) => {
    const owner = availability(caller);
    if (!owner.available) throw actionErrorFromAvailability(owner);
    characterCallGuard(caller).current();
    const store = open();
    try { return { usages: originalUsages(store.service, input) }; } finally { store.close(); }
  }, { availability });
}

/**
 * Every Characters action bound for its owner, for the Host's provider: a command makes its write checks before the handler runs
 * and hands them on (a handler that waits again checks again), and a launch keeps them up to the start of the native Agent.
 */
export function bindCharactersActions(actorId: string, handlersFor: (caller: ActionExecutionContext, guard: CharacterCallGuard, effect: EffectClass) => CharactersActionHandlers): ActionHandlerBinding[] {
  const own = <I, O>(definition: ActionDefinition<I, O>, handle: (handlers: CharactersActionHandlers, input: I, guard: CharacterCallGuard, caller: ActionExecutionContext) => O | Promise<O>, availability = ownerAvailability(actorId)): ActionHandlerBinding =>
    bindActionHandler(definition, async (input, caller) => {
      const owner = availability(caller);
      if (!owner.available) throw actionErrorFromAvailability(owner);
      const guard = characterCallGuard(caller);
      guard.current();
      const handlers = handlersFor(caller, guard, definition.action.effect);
      try {
        if (definition.operation !== "query") await guard.beforeWrite();
        return await handle(handlers, input, guard, caller);
      } finally { handlers.dispose(); }
    }, { availability });
  const a = charactersActions;
  return [
    own(a.searchEntries, (h, input, _guard, caller) => h.searchEntries(input, caller)),
    own(a.subject, (h, input, _guard, caller) => h.subject(input, caller)),
    own(a.rolesList, h => h.rolesList()),
    own(a.resolve, (h, input) => h.resolve(input)),
    own(a.content, (h, input, _guard, caller) => {
      if (caller.principal?.kind === "workflow" && !caller.role_visible?.(characterRefKey(input.role))) {
        throw new ActionError("actions.forbidden", "This work was not turned on for that role", { text_key: "common.error.forbidden" });
      }
      return h.content(input);
    }, readerAvailability(actorId)),
    own(a.rolesRead, (h, input) => h.rolesRead(input)),
    own(a.memberAdd, (h, input) => h.memberAdd(input)),
    own(a.memberSave, (h, input) => h.memberSave(input)),
    own(a.memberSection, (h, input) => h.memberSection(input)),
    own(a.memberState, (h, input) => h.memberState(input)),
    own(a.defaults, (h, input) => h.defaults(input)),
    own(a.restore, (h, input) => h.restore(input)),
    own(a.pluginRoleState, (h, input) => h.pluginRoleState(input)),
    own(a.adoptPluginTemplate, (h, input) => h.adoptPluginTemplate(input)),
    own(a.fromTemplate, (h, input) => h.fromTemplate(input)),
    own(a.revertTemplate, (h, input) => h.revertTemplate(input)),
    own(a.actions, h => h.actions()),
    own(a.create, (h, input) => h.create(input)),
    own(a.update, (h, input) => h.update(input)),
    own(a.state, (h, input) => h.state(input)),
    own(a.restoreState, (h, input) => h.restoreState(input)),
    own(a.delete, (h, input) => h.delete(input)),
    own(a.runs, (h, input) => h.runs(input)),
    own(a.discover, (h, input) => h.discover(input)),
    own(a.importFile, (h, input) => h.importFile(input)),
    own(a.import, (h, input) => h.import(input)),
    own(a.sourceFile, (h, input) => h.sourceFile(input)),
    own(a.execution, (h, input) => h.execution(input)),
    own(a.usages, (h, input) => h.usages(input)),
    own(a.kitReport, (h, _input, _guard, caller) => h.kitReport(caller.locale)),
    own(a.launch, (h, input, guard) => h.launch(input, { beforeStart: guard.beforeWrite, assert_current: guard.current })),
  ];
}
