import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { EventEmitter } from "node:events";
import { ActionError, requireSynchronous, retainActionAuthority, type ActionCallContext, type ActionClient, type ActionExecutionContext,
  type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsDeclaration, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { blueprintsErrors, type BlueprintAdoptionTarget } from "@molis-ai/molis-work-contracts/services/blueprints";
import { resolveEffectiveSetting } from "@molis-ai/molis-work-plugin-sdk";
import { blueprintProvider, type AdoptionProgress, type DiscoveredSetting, type SettingBinding, type SettingsAccess } from "@molis-ai/molis-work-service-blueprints";
import { projectRuntimeSettingOwner, runtimeSettingSnapshot } from "./project-runtime-setting-actions.js";
import { restrictLocalCallerToHome } from "./local-web-actions.js";
import { systemSettingOwners } from "./system-setting-owners.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { projectOrNull } from "./catalog-lookup.js";
import { appearanceLocale } from "@molis-ai/molis-work-host-base";

const changes = new WeakMap<HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, EventEmitter>();
export function onBlueprintProgress(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, actor: string, previewId: string, notify: (progress: AdoptionProgress) => void) {
  const events = changes.get(host);
  if (!events) throw blueprintsErrors.dependency_unmet("Scene service not configured", { key: "common.error.unavailable" });
  const key = JSON.stringify([actor, previewId]);
  events.on(key, notify);
  return () => events.off(key, notify);
}

function binding(providerId: string, projectScoped: boolean, declaration: SettingsDeclaration, install?: { install_id: string; installation_generation: string }): SettingBinding {
  return { provider_id: providerId, project_scoped: projectScoped,
    read: { ...declaration.read, provider_id: providerId }, write: { ...declaration.write, provider_id: providerId },
    ...(install && { install_id: install.install_id, generation: install.installation_generation }) };
}

function validateCaller(caller: ActionExecutionContext) {
  requireSynchronous(caller.assert_authority_current?.(), "Final blueprint authority check must be synchronous");
  caller.signal?.throwIfAborted();
}

export function hostBlueprints(home: string, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, catalog: () => LocalWebCatalogRunner | undefined,
  clientFor: (caller: ActionCallContext) => ActionClient, runtimes: () => Promise<readonly AgentRuntimeDescriptor[]>) {
  const events = new EventEmitter();
  changes.set(host, events);
  async function access(caller: ActionExecutionContext, project: string | null, preview?: BlueprintAdoptionTarget): Promise<SettingsAccess> {
    if (project && project !== caller.project_id) throw new ActionError("actions.scope_mismatch", "Project does not match adoption target", { text_key: "workbench.blueprints.error.target" });
    const origin = retainActionAuthority(caller, caller.current_action!);
    // A personal target, or a preview before its project exists, reads at Home. Keep the origin's restrictions and
    // check the actual Home authority too: identical installation ids in a project and at Home have separate grants.
    const nested: ActionCallContext = !project && caller.project_id ? await restrictLocalCallerToHome(host, origin)
      : { ...origin, project_id: project, user_action: undefined };
    const client = clientFor(nested);
    const reference = project ? host.projects().find(item => item.project_id === project) : undefined;
    const directory = await client.discover(nested);
    const state = reference && await host.projectActionInstallations(reference);
    const installation = (candidate: SettingBinding) => {
      const id = candidate.install_id;
      return id ? candidate.project_scoped ? state?.get(id) : host.shelf?.installation(id) : undefined;
    };
    const assertOwner = (candidate: SettingBinding) => {
      validateCaller(caller);
      if (!candidate.install_id) return;
      const current = installation(candidate);
      if (!current || current.state !== "running" || current.installation_generation !== candidate.generation)
        throw blueprintsErrors.dependency_unmet("Original settings provider no longer supports adoption", { key: "workbench.blueprints.error.owner-unavailable" });
    };
    const discovered: DiscoveredSetting[] = [];
    const add = (owner: SettingBinding, declaration: SettingsDeclaration, text_owner: string, unavailable?: string, unavailable_reason?: DiscoveredSetting["unavailable_reason"]) => {
      for (const entry of declaration.entries) discovered.push({ entry, binding: owner, text_owner, ...(unavailable && { unavailable, unavailable_reason }) });
    };
    const listed = new Set<string>();
    for (const view of directory) {
      const { provider } = view, id = provider.provider_id;
      const providerKey = JSON.stringify([id, provider.project_id ?? null]);
      if (provider.project_id && provider.project_id !== project || listed.has(providerKey)) continue;
      listed.add(providerKey);
      let declaration: SettingsDeclaration | undefined, owner: SettingBinding | undefined;
      if (provider.kind === "system") {
        declaration = systemSettingOwners.find(record => record.provider_id === id)?.settings_entries;
        if (declaration) owner = binding(id, Boolean(provider.project_id), declaration);
      } else if (provider.kind === "plugin" && provider.plugin_install_id && provider.plugin_id) {
        const projectScoped = !!provider.project_id;
        const install = projectScoped ? state?.get(provider.plugin_install_id) : host.shelf?.installation(provider.plugin_install_id);
        const manifest = projectScoped ? state?.manifest(provider.plugin_install_id) : host.shelf?.manifestOf(provider.plugin_id);
        declaration = manifest?.settings_entries;
        const declaredRead = declaration?.read;
        const readScope = declaredRead && manifest?.actions?.find(action => action.capability_id === declaredRead.capability_id)?.action.scope;
        if (declaration && readScope !== (projectScoped ? "project" : "home")) continue;
        if (install?.state === "running" && install.plugin_id === provider.plugin_id && declaration)
          owner = binding(id, projectScoped, declaration, install);
      }
      if (!declaration || !owner) continue;
      const unavailable = (action: ExactActionReference) => {
        const view = directory.find(v => v.provider.provider_id === id && v.provider.project_id === provider.project_id
          && v.capability_id === action.capability_id);
        if (!view) return "actions.unavailable";
        return view.availability.available ? undefined : view.availability.code;
      };
      add(owner, declaration, provider.plugin_id ?? "workbench", unavailable(owner.read) ?? unavailable(owner.write));
    }
    // A stopped provider has no actions in the live directory. Its installed declaration still explains the preview.
    if (preview) {
      const inactive = (records: ReturnType<NonNullable<typeof state>["list"]>, projectScoped: boolean) => {
        for (const install of records) {
          if (install.state === "uninstalled" || install.state === "running") continue;
          const manifest = projectScoped ? state?.manifest(install.install_id) : host.shelf?.manifestOf(install.plugin_id);
          const declaration = manifest?.settings_entries;
          if (!declaration) continue;
          const { capability_id } = declaration.read;
          const read = manifest?.actions?.find(action => action.capability_id === capability_id);
          if (read?.action.scope !== (projectScoped ? "project" : "home")) continue;
          const provider = resolveActionProviderId(install);
          const reason = "owner_disabled";
          add(binding(provider, projectScoped, declaration, install), declaration, install.plugin_id, reason, reason);
        }
      };
      if (host.shelf && !host.shelf.records().length) {
        inactive([{ ...host.shelf.record, state: "disabled" }], false);
      }
      if (state) inactive(state.list(), true);
    }
    const defaults = preview?.kind === "new_project" ? await runtimes() : null;
    if (defaults) add(binding(projectRuntimeSettingOwner.provider_id, true, projectRuntimeSettingOwner.settings_entries), projectRuntimeSettingOwner.settings_entries, "workbench");
    const invoke = async (candidate: SettingBinding, action: ExactActionReference, input: unknown): Promise<SettingsValues> => {
      assertOwner(candidate);
      const guarded = { ...nested, assert_authority_current: (ref?: Parameters<NonNullable<ActionCallContext["assert_authority_current"]>>[0], required?: readonly string[]) => {
        nested.assert_authority_current?.(ref, required); assertOwner(candidate);
      } };
      const result = await client.invoke(guarded, action, input) as SettingsValues;
      assertOwner(candidate);
      return result;
    };
    return {
      discover: async () => discovered,
      read: async (owner, keys) => defaults && owner.provider_id === projectRuntimeSettingOwner.provider_id
        ? keys.map(key => resolveEffectiveSetting(runtimeSettingSnapshot(key, undefined, defaults))) : (await invoke(owner, owner.read, { keys })).values,
      write: async (owner, input) => (await invoke(owner, owner.write, input)).values[0]!,
    };
  }
  return blueprintProvider({ home, locale: () => appearanceLocale().tag, access,
    notify: (actor, progress) => {
      events.emit(JSON.stringify([actor, progress.preview_id]), progress);
      events.emit(JSON.stringify([actor, progress.adoption_id]), progress);
    },
    projectExists: async id => {
      const run = catalog();
      if (!run) throw blueprintsErrors.dependency_unmet("Project directory unavailable", { key: "common.error.unavailable" });
      return run({ homeDirectory: home }, db => projectOrNull(db, id) !== null);
    },
    ensureProject: async (caller, id, displayName) => {
      const run = catalog();
      if (!run) throw blueprintsErrors.dependency_unmet("Project directory unavailable", { key: "common.error.unavailable" });
      await run({ homeDirectory: home }, db => db.createProject({ project_id: id, display_name: displayName, actor_id: caller.actor_id }, () => validateCaller(caller)));
    },
  });
}
