import type { HostActionClients } from "./project-host-ports.js";
import { PROJECT_GUIDANCE_PROVIDER_ID, PROJECT_GUIDANCE_READ_PERMISSION, projectGuidanceActions as a, type ProjectGuidanceEntryRecord, type ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { defaultAgentRuntime, resolveProjectRuntime, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createProjectGuidance } from "@molis-ai/molis-work-module-projects";
import { bindSettingsHandlers, defineSettingsActions, type SettingsOwner, type SettingsOwnerScope, type SettingSnapshot, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal, readDatabaseSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { hostErrors, hostLog } from "@molis-ai/molis-work-host-base";
import { ProjectRuntimeSettings } from "@molis-ai/molis-work-module-projects";

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const PROJECT_GUIDANCE_DEFINITIONS: readonly ActionDefinition[] = Object.values(a);

/**
 * A project's guidance (specs/plugin-equal-standing/contract-design.md §9): the platform's own provider over the project library, whichever
 * plugins the project enables. Who acts is the caller's audit identity, as Goals took it before the move, so a receipt written then by the same
 * caller still replays.
 */
export function projectGuidanceActionProvider(projectId: string, db: SqliteDatabase, now: () => Date = () => new Date()): ActionProviderRegistration {
  const store = createProjectGuidance({
    db, journal: new LocalSqliteJournal(db), now, trackTeamDrafts: readDatabaseSpace(db)?.kind === "team",
    requestHash: value => sha256CanonicalJson(value, "omit"),
  });
  const actor = (caller: ActionCallContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Call belongs to another project", { text_key: "common.error.forbidden" });
    return caller.audit_actor_id ?? caller.actor_id;
  };
  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(a.read, (_input, caller) => { actor(caller); return store.read(projectId); }),
    bindActionHandler(a.add, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.add(projectId, who, input); }),
    bindActionHandler(a.update, async (input, caller) => {
      const who = actor(caller);
      // Only undo reads the preceding revision. Keep the same history access the settings page uses through the last await.
      const history = input.action === "undo" ? caller.retainAuthority?.([pinnedProjectGuidanceRead]) : undefined;
      if (input.action === "undo" && !history) throw new ActionError("actions.forbidden", "Guidance history access unavailable", { text_key: "common.error.forbidden" });
      if (history) await history();
      await caller.beforeEffect();
      history?.assertCurrent();
      return store.update(projectId, who, input);
    }),
    // The Assistant, an Agent or a workflow only proposes; the person's decide writes (user 2026-12-06, C-05).
    bindActionHandler(a.propose, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.propose(projectId, who, input); }),
    bindActionHandler(a.withdraw, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.withdraw(projectId, who, input); }),
    bindActionHandler(a.decide, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.decide(projectId, who, input); }),
  ];
  return {
    provider: { provider_id: PROJECT_GUIDANCE_PROVIDER_ID, title: "项目长期说明", title_text: { owner: "workbench", key: "workbench.provider.project-guidance" }, kind: "system", project_id: projectId },
    definitions: PROJECT_GUIDANCE_DEFINITIONS, handlers,
  };
}

/** The platform's guidance read, pinned to its own provider: every Host reader uses this, never the bare definition (S-project-guidance). */
export const pinnedProjectGuidanceRead = { ...a.read, provider_id: PROJECT_GUIDANCE_PROVIDER_ID };

export async function readProjectGuidance(client: ActionClient, reference: LocalHostProjectReference): Promise<ProjectGuidanceView> {
  const provider_id = PROJECT_GUIDANCE_PROVIDER_ID;
  const caller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id,
    permissions: [PROJECT_GUIDANCE_READ_PERMISSION], allowed_actions: [{ capability_id: a.read.capability_id, provider_id }],
  };
  return await client.invoke(caller, { ...a.read, provider_id }, {}) as ProjectGuidanceView;
}

/**
 * The project's confirmed guidance, for the project layer of every round (`AgentProjectGuidance`): the Agent Host reads it for the
 * round's own project, whoever starts the round. Null when it could not be read: the round goes on, and is told that it lacks them.
 */
export async function projectGuidanceEntries(localHost: Pick<HostActionClients, "actionClient">, reference: LocalHostProjectReference): Promise<ProjectGuidanceEntryRecord[] | null> {
  try { return (await readProjectGuidance(localHost.actionClient(reference), reference)).entries; }
  catch (error) { hostLog.warn("projects", "guidance_unread", error, { project_id: reference.project_id }); return null; }
}

export const PROJECT_RUNTIME_KEY = "projects.runtime";
const runtimeOwnerId = "system.project-runtime";

export const runtimeSettingsActions = defineSettingsActions({
  scope: "project",
  read: {
    capability_id: "projects.settings.read",
    title: "读取项目设置", description: "Read the project runtime setting, where it comes from and the revision used when updating it.", permissions: [],
  },
  write: {
    capability_id: "projects.settings.write", effect: "local_write",
    title: "修改项目设置", description: "根据已查看的版本选择或恢复项目运行时", permissions: ["projects:settings"],
  },
});

export const projectRuntimeDeclaration: SettingsDeclaration = {
  entries: [{
    key: PROJECT_RUNTIME_KEY, title: { key: "workbench.project-settings-folds.agent-runtime" },
    layers: ["project"], schema: { type: "string", minLength: 1 }, consequence: ["reach"],
  }],
  read: { capability_id: runtimeSettingsActions.read.capability_id },
  write: { capability_id: runtimeSettingsActions.write.capability_id },
};

export const projectRuntimeSettingOwner = {
  provider_id: runtimeOwnerId, settings_entries: projectRuntimeDeclaration,
};

export function runtimeSettingSnapshot(key: string, pick: ReturnType<ProjectRuntimeSettings["selection"]>, runtimes: readonly AgentRuntimeDescriptor[]): SettingSnapshot {
  const fallback = defaultAgentRuntime(runtimes)?.runtime_id;
  const selected = pick?.runtime_id ?? null, current = resolveProjectRuntime(runtimes, selected);
  const revision = JSON.stringify([pick?.revision ?? 0, fallback ?? null, current.runtime?.runtime_id ?? null]);
  if (!current.runtime && selected === null) return { key, revision, state: "unavailable", reason: current.reason };
  return {
    key, revision, state: "ok", layer_revisions: { project: String(pick?.revision ?? 0) }, ...(!current.runtime && { value_unavailable: current.reason }),
    layers: { ...(selected === null ? {} : { project: selected }), ...(fallback ? { provider_default: fallback } : {}) },
  };
}

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const RUNTIME_SETTING_DEFINITIONS: readonly ActionDefinition[] = [runtimeSettingsActions.read, runtimeSettingsActions.write];

export function projectRuntimeSettingProvider(projectId: string, db: SqliteDatabase,
  directory: () => readonly AgentRuntimeDescriptor[], ready: () => Promise<unknown> | undefined): ActionProviderRegistration {
  const store = new ProjectRuntimeSettings(db);
  const checkScope = (scope: SettingsOwnerScope) => {
    if (scope.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Runtime settings belong to another project", { text_key: "common.error.forbidden" });
  };
  const snapshot = (key: string) => runtimeSettingSnapshot(key, store.selection(projectId), directory());
  const owner: SettingsOwner = {
    owner_id: runtimeOwnerId, errors: hostErrors,
    read(scope, keys) { checkScope(scope); return keys.map(snapshot); },
    transaction(scope, run) {
      checkScope(scope);
      return db.transaction(() => run({
        readCurrent: snapshot,
        readReceipt: identity => store.receipt(projectId, scope.actor_id, identity.request_id),
        writeChange({ change }, restoringOriginal) {
          const value = "set" in change ? change.set : null;
          if (value !== null && typeof value !== "string") throw hostErrors.setting_invalid("Runtime id must be a string", { key: "common.error.invalid" });
          if (value !== null && !restoringOriginal) {
            const choice = resolveProjectRuntime(directory(), value);
            if (!choice.runtime) throw hostErrors.setting_invalid("Selected runtime is unavailable", { key: "workbench.project.error.runtime-unavailable" });
          }
          store.select(projectId, value);
        },
        saveReceipt: (identity, receipt) => store.saveReceipt(projectId, scope.actor_id, identity.request_id, receipt),
      })).immediate();
    },
  };
  const handlers = bindSettingsHandlers(runtimeSettingsActions, projectRuntimeDeclaration, owner);
  const afterDirectoryReady = (binding: ActionHandlerBinding): ActionHandlerBinding => ({
    ...binding,
    async handle(caller, input) {
      if (binding === handlers.write && !isDirectLocalPerson(caller)) {
        throw new ActionError("actions.forbidden", "Runtime selection requires the project user", { text_key: "workbench.project.error.settings-owner" });
      }
      await ready();
      return binding.handle(caller, input);
    },
  });
  return {
    provider: { provider_id: runtimeOwnerId, title: "项目运行时", title_text: { owner: "workbench", key: "workbench.provider.project-runtime" }, kind: "system", project_id: projectId },
    definitions: RUNTIME_SETTING_DEFINITIONS,
    handlers: [afterDirectoryReady(handlers.read), afterDirectoryReady(handlers.write)],
  };
}
