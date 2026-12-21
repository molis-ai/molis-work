import { charactersStore } from "./characters-store.js";
import { charactersManageLink } from "./agent-definitions/kit-report.js";
import { bindCharactersActions, CHARACTERS_ACTIONS, createCharactersActionHandlers, type CharactersActionPorts, type CharactersAgentCatalog } from "@molis-ai/molis-work-module-characters";
import { ProjectRuntimeSettings } from "./project-runtime-settings.js";
import { CHARACTER_PLUGIN_ID, characterErrors, type CharacterRoleRef, type PersonalCharacterRef, type ProjectCharacterMemberRef } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { holdAssetEditPermission, type RevocationTrackedPermissionService } from "./board-permission.js";
import { resolveConfiguredHome } from "./product-home.js";
import { characterPluginTemplates } from "./plugin-role-offers.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homedir } from "node:os";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { createCharacterDiscovery } from "./character-import-discovery.js";
import { characterNativeExecution } from "./character-native-execution.js";
import type { PtySpawnRequest } from "@molis-ai/molis-work-contracts/services/runtime-host";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";

/** What the Host gives Characters in one project besides its own stores: the project's folders and the native terminal. */
export type CharactersHostOptions = Pick<MolisWorkLocalHostOptions, "characterSpawn" | "workspacesFor" | "workspaceFor" | "directoriesFor" | "prepareDirectory"> & { readonly homeDirectory: string };

/** The owner-bound Character provider for a project, including its Agent catalog and edit grants. */
export function charactersActionProvider(runtime: MolisWorkProjectRuntime, options: CharactersHostOptions, agent: () => Omit<CharactersAgentCatalog, "pickedRuntime"> | undefined, homeRows: () => readonly PluginInstanceRecord[], permissions: UnifiedPermissionService | undefined): ActionProviderRegistration {
  const catalog = () => agent() ?? (() => { throw new ActionError("actions.service_unavailable", "Built-in agent directory not configured", { text_key: "common.error.unavailable" }); })();
  return charactersProvider(runtime, { ...characterActionPorts(options, LOCAL_PERSON_ACTOR_ID, runtime.project_id),
    pluginTemplates: characterPluginTemplates(options.homeDirectory, runtime.project_id, pluginInstallRecords(runtime.store.db), homeRows) }, {
    listRuntimes: () => catalog().listRuntimes(),
    pickedRuntime: () => new ProjectRuntimeSettings(runtime.store.db).read(runtime.project_id),
    listActions: runtimeId => catalog().listActions(runtimeId),
  }, permissions);
}

/** The scope in which the role is being used. */
export type CharactersProject = Pick<MolisWorkProjectRuntime, "project_id">;

/**
 * The provider over the stores it is given. The handlers are Characters' own (modules/characters); the Host binds them for the
 * ports' owner (`bindCharactersActions`) and checks the current caller's edit grant.
 */
export function charactersProvider(project: CharactersProject, actionPorts: CharactersActionPorts, agent?: CharactersAgentCatalog, permissions?: UnifiedPermissionService): ActionProviderRegistration {
  const trackedPermissions = permissions as RevocationTrackedPermissionService | undefined;
  return {
    provider: { provider_id: CHARACTER_PLUGIN_ID, title: "Characters", title_text: { owner: "workbench", key: "workbench.provider.characters" }, kind: "system", project_id: project.project_id },
    definitions: CHARACTERS_ACTIONS,
    handlers: bindCharactersActions(actionPorts.actorId, (caller, guard, effect) => {
      // Capture revocation epoch at call entry (before any async `beforeWrite` / `beforeEffect`) so a revoke -> immediate re-grant
      // interleaving still refuses this pre-revocation in-flight write (C-09).
      const hold = holdAssetEditPermission(trackedPermissions, "character", trackedPermissions?.revocationEpoch?.());
      const held = new Map<string, () => boolean>();
      return createCharactersActionHandlers({
        ...actionPorts,
        mayEdit: id => {
          let check = held.get(id);
          if (!check) {
            check = hold(id, caller, effect);
            held.set(id, check);
          }
          return check();
        },
      }, { projectId: project.project_id, kitManage: charactersManageLink, ...(agent ? { agent } : {}) }, guard.beforeWrite, guard.current);
    }),
  };
}

function characterActionPorts(options: CharactersHostOptions, actorId: string, projectId: string): CharactersActionPorts {
  const home = resolveConfiguredHome(options.homeDirectory);
  const discovery = createCharacterDiscovery({ userHome: homedir() });
  const spawn = (request: PtySpawnRequest) => {
    if (!options.characterSpawn) throw characterErrors.invalid("Native terminal not configured", { key: "common.error.invalid" });
    return options.characterSpawn(request);
  };
  const workspaces = async () => options.workspacesFor ? await options.workspacesFor(projectId)
    : options.workspaceFor ? [await options.workspaceFor(projectId)].filter((value): value is ProjectWorkspaceRef => !!value) : [];
  return { actorId,
    imports: {
      previewFile: input => {
        const file = discovery.get(input.candidate_id)?.skills.find(skill => skill.id === input.skill_id)?.files.find(file => file.path === input.path);
        if (!file) throw characterErrors.invalid("Import preview expired or missing file", { key: "workbench.characters.error.rescan-required" });
        return file.encoding === "utf8" ? file : { path: file.path, encoding: file.encoding, bytes: Buffer.byteLength(file.content, "base64") };
      },
      discover: input => discovery.discover(input),
      source: candidateId => {
        const snapshot = discovery.get(candidateId);
        if (!snapshot) throw characterErrors.invalid("Import preview expired or missing file", { key: "workbench.characters.error.rescan-required" });
        return snapshot;
      },
      ...characterNativeExecution({ home, actorId, projectId, workspaces, spawn, executable: runtime => discovery.executable(runtime),
        writable: async workspaceId => options.directoriesFor
          ? (await options.directoriesFor(projectId)).directories.some(item => item.workspace_id === workspaceId && item.access === "read_write")
          : (options.workspaceFor ? await options.workspaceFor(projectId) : null)?.workspace_id === workspaceId,
        prepare: async workspaceId => { await options.prepareDirectory?.(projectId, workspaceId, "write"); } }),
    },
    open: () => charactersStore.open(home, actorId),
  };
}

/**
 * The role a new choice gets for a round in this project (role-service-design §5): Characters resolves it now, so one turned off,
 * never saved or not in this project is refused here, and the round keeps the content read at startup. Never read for history.
 */
export function resolveRoleCharacter(homeDirectory: string | undefined, actorId: string, projectId: string,
  choice: PersonalCharacterRef | ProjectCharacterMemberRef): AgentFrozenCharacter {
  const handle = charactersStore.open(resolveConfiguredHome(homeDirectory), actorId);
  try {
    const resolved = handle.service.roles.effective(projectId, choice);
    if (resolved.kind !== "role") throw characterErrors.invalid("Missing role selection", { key: "workbench.characters.error.select-role" });
    return handle.service.roles.snapshot(projectId, resolved.role);
  } finally { handle.close(); }
}

/** Read current role content for a round's authority check. Removal ends access. */
export function readCurrentRole(homeDirectory: string | undefined, actorId: string, projectId: string, ref: CharacterRoleRef): AgentFrozenCharacter {
  const handle = charactersStore.open(resolveConfiguredHome(homeDirectory), actorId);
  try { return handle.service.roles.snapshot(projectId, ref); } finally { handle.close(); }
}
