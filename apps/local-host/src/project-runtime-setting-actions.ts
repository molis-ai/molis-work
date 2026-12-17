import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionHandlerBinding, type ActionProviderRegistration, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { defaultAgentRuntime, resolveProjectRuntime, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { bindSettingsHandlers, defineSettingsActions, type SettingsOwner, type SettingsOwnerScope, type SettingSnapshot } from "@molis-ai/molis-work-plugin-sdk";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { hostErrors } from "./host-errors.js";
import { ProjectRuntimeSettings } from "./project-runtime-settings.js";

export const PROJECT_RUNTIME_KEY = "projects.runtime";
const ownerId = "system.project-runtime";

export const runtimeSettingsActions = defineSettingsActions({
  scope: "project",
  read: { capability_id: "projects.settings.read", 
    title: "读取项目设置", description: "Read the project runtime setting, where it comes from and the revision used when updating it.", permissions: [] },
  write: { capability_id: "projects.settings.write", effect: "local_write",
    title: "修改项目设置", description: "根据已查看的版本选择或恢复项目运行时", permissions: ["projects:settings"] },
});
export const projectRuntimeDeclaration: SettingsDeclaration = {
  entries: [{ key: PROJECT_RUNTIME_KEY, title: { key: "workbench.project-settings-folds.agent-runtime" },
    layers: ["project"], schema: { type: "string", minLength: 1 }, consequence: ["reach"] }],
  read: { capability_id: runtimeSettingsActions.read.capability_id },
  write: { capability_id: runtimeSettingsActions.write.capability_id },
};

export const projectRuntimeSettingOwner = {
  provider_id: ownerId, settings_entries: projectRuntimeDeclaration,
};

export function runtimeSettingSnapshot(key: string, pick: ReturnType<ProjectRuntimeSettings["selection"]>, runtimes: readonly AgentRuntimeDescriptor[]): SettingSnapshot {
  const fallback = defaultAgentRuntime(runtimes)?.runtime_id;
  const selected = pick?.runtime_id ?? null, current = resolveProjectRuntime(runtimes, selected);
  const revision = JSON.stringify([pick?.revision ?? 0, fallback ?? null, current.runtime?.runtime_id ?? null]);
  if (!current.runtime && selected === null) return { key, revision, state: "unavailable", reason: current.reason };
  return { key, revision, state: "ok", layer_revisions: { project: String(pick?.revision ?? 0) }, ...(!current.runtime && { value_unavailable: current.reason }), layers: {
    ...(selected === null ? {} : { project: selected }), ...(fallback ? { provider_default: fallback } : {}),
  } };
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
    owner_id: ownerId, errors: hostErrors,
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
  const afterDirectoryReady = (binding: ActionHandlerBinding): ActionHandlerBinding => ({ ...binding,
    async handle(caller, input) {
      if (binding === handlers.write && (caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.audience !== "user" ||
        caller.principal.kind !== "human" || caller.host_plugin || caller.delegated_by)) {
        throw new ActionError("actions.forbidden", "Runtime selection requires the project user", { text_key: "workbench.project.error.settings-owner" });
      }
      await ready();
      return binding.handle(caller, input);
    },
  });
  return { provider: { provider_id: ownerId, title: "项目运行时", title_text: { owner: "workbench", key: "workbench.provider.project-runtime" }, kind: "system", project_id: projectId },
    definitions: RUNTIME_SETTING_DEFINITIONS,
    handlers: [afterDirectoryReady(handlers.read), afterDirectoryReady(handlers.write)] };
}
