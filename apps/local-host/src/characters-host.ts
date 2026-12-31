import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CHARACTER_PLUGIN_ID, characterErrors, type CharacterChoiceRef, type CharacterRoleCatalog, type CharacterRoleRef } from "@molis-ai/molis-work-contracts/modules/characters";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { bindCharactersActions, bindOriginalUsages, CHARACTERS_ACTIONS, charactersActions, createCharactersActionHandlers, originalUsagesAction, type CharactersActionPorts, type CharactersAgentCatalog, type PluginRoleSource } from "@molis-ai/molis-work-module-characters";
import { charactersManageLink } from "./agent-definitions/kit-report.js";
import { holdAssetEditPermission, type RevocationTrackedPermissionService } from "./board-permission.js";
import { createCharacterDiscovery } from "./character-import-discovery.js";
import { characterRuns, charactersOwner, type CharacterTerminal } from "./character-runs.js";
import { LOCAL_JSON_CONTROL_BYTES, matchesNativePluginPrefix, readNativePluginJsonBody, writeNativePluginJsonResponse } from "./native-plugin-http.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { projectPluginRoles } from "./plugin-local-tools-service.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { ProjectRuntimeSettings } from "@molis-ai/molis-work-module-projects";
import { invokePersonPageAction } from "./side-files-http.js";
import { openTerminal, terminalPanelId } from "./terminal-launch.js";

// ---- Characters host provider & role resolution ----

export type CharactersHostOptions = Pick<MolisWorkLocalHostOptions, "workspacesFor" | "workspaceFor" | "directoriesFor" | "prepareDirectory"> & { readonly homeDirectory: string };

export function charactersActionProvider(runtime: MolisWorkProjectRuntime, options: CharactersHostOptions, agent: () => Omit<CharactersAgentCatalog, "pickedRuntime"> | undefined, homeRows: () => readonly PluginInstanceRecord[], permissions: UnifiedPermissionService | undefined): ActionProviderRegistration {
  const catalog = () => agent() ?? (() => { throw new ActionError("actions.service_unavailable", "Built-in agent directory not configured", { text_key: "common.error.unavailable" }); })();
  const pluginRoles = projectPluginRoles(options.homeDirectory, runtime.project_id, pluginInstallRecords(runtime.store.db), homeRows);
  return charactersProvider(runtime, characterActionPorts(options, LOCAL_PERSON_ACTOR_ID, runtime.project_id, pluginRoles), {
    listRuntimes: () => catalog().listRuntimes(),
    pickedRuntime: () => new ProjectRuntimeSettings(runtime.store.db).read(runtime.project_id),
    listActions: runtimeId => catalog().listActions(runtimeId),
  }, permissions);
}

const PROVIDER = { provider_id: CHARACTER_PLUGIN_ID, title: "Characters", title_text: { owner: "workbench", key: "workbench.provider.characters" }, kind: "system" } as const;

/** What belongs to the person and to no project. */
export const characterOriginalsProvider = (homeDirectory: string): ActionProviderRegistration => ({ provider: PROVIDER, definitions: [originalUsagesAction],
  handlers: [bindOriginalUsages(LOCAL_PERSON_ACTOR_ID, () => charactersOwner.open(resolveConfiguredHome(homeDirectory), LOCAL_PERSON_ACTOR_ID))] });

export type CharactersProject = Pick<MolisWorkProjectRuntime, "project_id">;

export function charactersProvider(project: CharactersProject, actionPorts: CharactersActionPorts, agent?: CharactersAgentCatalog, permissions?: UnifiedPermissionService): ActionProviderRegistration {
  const trackedPermissions = permissions as RevocationTrackedPermissionService | undefined;
  return {
    provider: { ...PROVIDER, project_id: project.project_id },
    definitions: CHARACTERS_ACTIONS,
    handlers: bindCharactersActions(actionPorts.actorId, (caller, guard, effect) => {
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

function characterActionPorts(options: CharactersHostOptions, actorId: string, projectId: string, pluginRoles: PluginRoleSource): CharactersActionPorts {
  const home = resolveConfiguredHome(options.homeDirectory);
  const discovery = createCharacterDiscovery({ userHome: homedir() });
  const owner = { install_id: CHARACTER_PLUGIN_ID, project_id: projectId, actor_id: actorId };
  const terminal: CharacterTerminal = {
    panelId: requestId => terminalPanelId(owner, requestId),
    async open({ request_id: key, title, tool, executable, args, cwd }, control) {
      // The folder is the run's: linked, read-write and made by its own checks right before this.
      await openTerminal({ home, owner, key, subject: null, title, program: { tool, executable, args }, directory: async () => cwd, check: () => control?.assert_current() });
    },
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
      ...characterRuns({ home, actorId, projectId, workspaces, terminal, executable: runtime => discovery.executable(runtime),
        writable: async workspaceId => options.directoriesFor
          ? (await options.directoriesFor(projectId)).directories.some(item => item.workspace_id === workspaceId && item.access === "read_write")
          : (options.workspaceFor ? await options.workspaceFor(projectId) : null)?.workspace_id === workspaceId,
        prepare: async workspaceId => { await options.prepareDirectory?.(projectId, workspaceId, "write"); } }),
    },
    open: () => charactersOwner.open(home, actorId, pluginRoles),
  };
}

export function resolveRoleCharacter(homeDirectory: string | undefined, actorId: string, projectId: string,
  choice: CharacterChoiceRef, pluginRoles: PluginRoleSource): AgentFrozenCharacter {
  const handle = charactersOwner.open(resolveConfiguredHome(homeDirectory), actorId, pluginRoles);
  try {
    const resolved = handle.service.roles.effective(projectId, choice);
    if (resolved.kind !== "role") throw characterErrors.invalid("Missing role selection", { key: "workbench.characters.error.select-role" });
    return handle.service.roles.snapshot(projectId, resolved.role);
  } finally { handle.close(); }
}

/** The roles of a space as they are now, each with whether it can be chosen. */
export function spaceRoles(homeDirectory: string | undefined, actorId: string, projectId: string, pluginRoles: PluginRoleSource): CharacterRoleCatalog {
  const handle = charactersOwner.open(resolveConfiguredHome(homeDirectory), actorId, pluginRoles);
  try { return handle.service.roles.catalog(projectId, handle.service.list()); } finally { handle.close(); }
}

export function readCurrentRole(homeDirectory: string | undefined, actorId: string, projectId: string, ref: CharacterRoleRef, pluginRoles: PluginRoleSource): AgentFrozenCharacter {
  const handle = charactersOwner.open(resolveConfiguredHome(homeDirectory), actorId, pluginRoles);
  try { return handle.service.roles.snapshot(projectId, ref); } finally { handle.close(); }
}

// ---- Characters HTTP routes ----

const PREFIX = "/api/platform/characters";

type Body = Record<string, unknown>;
interface CharacterRoute {
  readonly method: "GET" | "POST" | "PUT";
  readonly path: RegExp;
  readonly action: ActionDefinition;
  input(body: () => Body, id: string): unknown;
}

const a = charactersActions;
const creationKey = ({ request_id }: Body) => request_id === undefined ? {} : { request_id };
const editable = (body: Body) => ({ title: body.title, instructions: body.instructions,
  host_tools: body.host_tools, ...(body.action_tools === undefined ? {} : { action_tools: body.action_tools }),
  ...(body.skills === undefined ? {} : { skills: body.skills }) });
const ROUTES: readonly CharacterRoute[] = [
  { method: "GET", path: /^\/actions$/u, action: a.actions, input: () => ({}) },
  { method: "POST", path: /^\/imports\/discover$/u, action: a.discover, input: body => body() },
  { method: "POST", path: /^\/imports$/u, action: a.import, input: body => body() },
  { method: "POST", path: /^\/imports\/file$/u, action: a.importFile, input: body => body() },
  { method: "POST", path: /^\/originals\/([^/]+)\/file$/u, action: a.sourceFile, input: (body, id) => ({ ...body(), id }) },
  { method: "POST", path: /^\/execution$/u, action: a.execution, input: body => ({ character_id: body().character_id }) },
  { method: "POST", path: /^\/execution\/native$/u, action: a.launch, input: body => body() },
  { method: "GET", path: /^\/originals\/([^/]+)\/runs$/u, action: a.runs, input: (_body, id) => ({ id }) },
  { method: "POST", path: /^\/originals$/u, action: a.create, input: body => ({ ...editable(body()), ...creationKey(body()) }) },
  { method: "POST", path: /^\/roles\/plugins\/state$/u, action: a.pluginRoleState, input: body => body() },
  { method: "POST", path: /^\/roles\/templates\/adopt$/u, action: a.adoptPluginTemplate, input: body => body() },
  { method: "GET", path: /^\/roles$/u, action: a.rolesList, input: () => ({}) },
  { method: "POST", path: /^\/roles\/content$/u, action: a.content, input: body => ({ role: body().role }) },
  { method: "POST", path: /^\/roles\/defaults$/u, action: a.defaults, input: body => body() },
  { method: "POST", path: /^\/members$/u, action: a.memberAdd, input: body => ({ character_id: body().character_id, ...creationKey(body()) }) },
  { method: "PUT", path: /^\/members\/([^/]+)$/u, action: a.memberSave, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "POST", path: /^\/members\/([^/]+)\/section$/u, action: a.memberSection, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "POST", path: /^\/members\/([^/]+)\/state$/u, action: a.memberState, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "PUT", path: /^\/originals\/([^/]+)$/u, action: a.update, input: (body, id) => ({ id, ...editable(body()) }) },
  { method: "POST", path: /^\/originals\/([^/]+)\/state$/u, action: a.state, input: (body, id) => ({ id, state: body().state }) },
];

function matchRoute(method: string | undefined, path: string): { route: CharacterRoute; id: string } | undefined {
  for (const route of ROUTES) {
    const match = route.method === method ? route.path.exec(path) : null;
    if (match) return { route, id: match[1] ?? "" };
  }
  return undefined;
}

export type CharactersInvoke = (signal: AbortSignal, definition: ActionDefinition, input: unknown) => Promise<unknown>;

export function hostCharactersInvoke(localHost: HostPersonEntry, projectRef: LocalHostProjectReference): CharactersInvoke {
  return (signal, definition, input) => invokePersonPageAction(localHost, projectRef, definition, input, signal);
}

export async function handleCharactersHttp(request: IncomingMessage, response: ServerResponse, url: URL, invoke: CharactersInvoke): Promise<boolean> {
  if (!matchesNativePluginPrefix(url.pathname, PREFIX)) return false;
  const matched = matchRoute(request.method, url.pathname.slice(PREFIX.length));
  if (!matched) return false;
  const abort = new AbortController();
  const stop = () => abort.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  request.once("aborted", stop); response.once("close", stop);
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Character management requires the person", { text_key: "workbench.characters.error.personal" });
    const raw = matched.route.method === "GET" ? {} : await readNativePluginJsonBody(request, LOCAL_JSON_CONTROL_BYTES);
    const body = (): Body => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ActionError("actions.input_invalid", "Invalid character request", { text_key: "common.error.invalid" });
      return raw;
    };
    const input = matched.route.input(body, decodeURIComponent(matched.id));
    const result = await invoke(abort.signal, { ...matched.route.action, provider_id: CHARACTER_PLUGIN_ID }, input);
    writeNativePluginJsonResponse(response, { status: 200, body: result });
  } catch (error) {
    writeNativePluginJsonResponse(response, localizeActionErrorResponse(error));
  } finally {
    request.off("aborted", stop); response.off("close", stop);
  }
  return true;
}
