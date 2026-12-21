import { workspaceLanguageHandlers } from "./workspace-languages.js";
import path from "node:path";
import { ProjectRuntimeSettings } from "./project-runtime-settings.js";
import { personalPromptCommandsCapability, projectPromptCommandsCapability } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { personalPromptCommands, projectPromptCommands } from "./prompt-commands.js";
import { ActionError, bindActionHandler, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { isDirectHuman, type PermissionCaller, type PermissionDecision } from "@molis-ai/molis-work-contracts/platform/permissions";
import { projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseFilePath, workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { readWorkspaceFile, readWorkspaceWindow, type WorkspaceWindowPosition, type WorkspaceWindowResult } from "./workspace-files.js";
import type { LocalHost } from "./local-host.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";

/** Whether a folder of the project is on disk yet, checked before it is read (§3 「碰磁盘之前」); a folder the person chose always is. */
export type PrepareProjectDirectory = (projectId: string, workspaceId: string, mode: "read" | "write") => { exists: boolean } | Promise<{ exists: boolean }>;

/**
 * Synchronous Host check against `UnifiedPermissionService.check({ capability: dir:read:<workspaceId>, resourcePath })`
 * so the `C-03` credential and path floor applies to every non-`isDirectHuman` workspace read, window read, check, or listing.
 */
export type WorkspacePathCheck = (request: {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly folders: readonly ProjectWorkspaceRef[];
  readonly caller: PermissionCaller;
  readonly resourcePath: string;
}) => PermissionDecision | undefined;

export interface ProjectCapabilityPorts {
  /** Resolves the workspace a project is bound to. See `MolisWorkLocalHostOptions`. */
  workspacesFor?: (projectId: string) => readonly ProjectWorkspaceRef[] | Promise<readonly ProjectWorkspaceRef[]>;
  workspaceFor?: (projectId: string) => ProjectWorkspaceRef | null | Promise<ProjectWorkspaceRef | null>;
  /** See `MolisWorkLocalHostOptions.prepareDirectory`. Absent, every folder a port answers is taken to be there. */
  prepareDirectory?: PrepareProjectDirectory;
  /** Host UPS check with resolved `resourcePath` (`C-03`, Decision 88 / Ruling 28 D5). */
  checkWorkspacePath?: WorkspacePathCheck;
}

const c03Forbidden = () => new ActionError("actions.forbidden", "Workspace path failed C-03", { text_key: "common.error.forbidden", details: { floor: "C-03" } });

const upsPathForbidden = (decision: PermissionDecision) => {
  if (decision.verdict === "deny" && decision.floorId === "C-03") return c03Forbidden();
  if (decision.verdict === "deny") {
    return new ActionError("actions.forbidden", "Caller cannot read this workspace path", { text_key: "common.error.forbidden",
      details: { floor: decision.floorId, reason: decision.reasonKey },
    });
  }
  return new ActionError("actions.forbidden", "Caller cannot read this workspace path", { text_key: "common.error.forbidden",
    details: { verdict: decision.verdict },
  });
};

/**
 * Enforces UPS workspace read authorization (`C-03` credential & path floor, explicit `dir:read` denials, disabled subjects,
 * and cross-space isolation) for all non-`isDirectHuman` callers (assistant, workflow, plugin, external MCP, delegated/scene calls,
 * system). Direct human reads continue to succeed (Decision 88 / Ruling 28 D5; user 2026-12-01).
 */
export function workspacePathAuthorizer(
  checkWorkspacePath: WorkspacePathCheck | undefined,
  projectId: string,
  folders: readonly ProjectWorkspaceRef[],
  caller: PermissionCaller,
): (resourcePath: string, workspaceId: string) => void {
  const effectiveCaller: PermissionCaller = caller.principal ? caller : { ...caller, principal: { kind: "system" } };
  return (resourcePath, workspaceId) => {
    if (isDirectHuman(effectiveCaller)) return;
    if (checkWorkspacePath) {
      const decision = checkWorkspacePath({ projectId, workspaceId, folders, caller: effectiveCaller, resourcePath });
      if (decision) {
        if (decision.verdict !== "allow") throw upsPathForbidden(decision);
        return;
      }
    }
    if (isCredentialPath(resourcePath)) throw c03Forbidden();
  };
}

/** Prevents credential existence probing against an uncreated default output folder before answering `missing`. */
function assertUnmadePathAllowed(
  folder: ProjectWorkspaceRef,
  rawPath: readonly string[],
  allowEmpty: boolean,
  caller: PermissionCaller,
): void {
  const effectiveCaller: PermissionCaller = caller.principal ? caller : { ...caller, principal: { kind: "system" } };
  if (isDirectHuman(effectiveCaller)) return;
  const segments = parseFilePath(rawPath, allowEmpty);
  const candidate = segments.length === 0 ? folder.canonical_path : path.resolve(folder.canonical_path, ...segments);
  if (isCredentialPath(candidate)) throw c03Forbidden();
}

/** Reads in the project's folders by the same folder authority the workspace read action uses: a whole file or directory, or one window of a long text file. */
export interface ProjectWorkspaceFiles {
  read(projectId: string, query: WorkspaceFileQuery, caller?: PermissionCaller): Promise<WorkspaceFileResult>;
  window(projectId: string, query: { workspace_id: string; path: readonly string[] }, from: WorkspaceWindowPosition | null, caller?: PermissionCaller): Promise<WorkspaceWindowResult>;
}

/**
 * The folder reads the materials service lists, previews and reads long files with (materials-ui-contract §4, §6). The caller's
 * `workspace:read` and the folder's place in the project are checked by the action that calls them; here, as for the workspace read
 * action, only folders the port grants are read, non-human callers pass `resourcePath` to UPS (`C-03`), and a default output not made yet has no files.
 */
export function projectWorkspaceFiles(ports: ProjectCapabilityPorts): ProjectWorkspaceFiles | undefined {
  const { workspacesFor, workspaceFor, prepareDirectory } = ports;
  if (!workspacesFor && !workspaceFor) return undefined;
  const granted = async (projectId: string, workspaceId: string) => {
    const folders = workspacesFor ? await workspacesFor(projectId) : [await workspaceFor!(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
    const folder = folders.find(item => item.workspace_id === workspaceId);
    const made = !folder || !prepareDirectory || (await prepareDirectory(projectId, workspaceId, "read")).exists;
    return { folders, folder, made };
  };
  return {
    async read(projectId, query, caller) {
      const effectiveCaller: PermissionCaller = caller ?? { principal: { kind: "system" }, project_id: projectId };
      const { folders, folder, made } = await granted(projectId, query.workspace_id);
      if (folder && !made) {
        assertUnmadePathAllowed(folder, query.path, query.kind === "directory", effectiveCaller);
        return query.kind === "directory" && query.path.length === 0 ? { outcome: "directory", entries: [], truncated: false } : { outcome: "missing" };
      }
      return readWorkspaceFile(query, folders, { authorizePath: workspacePathAuthorizer(ports.checkWorkspacePath, projectId, folders, effectiveCaller) });
    },
    async window(projectId, query, from, caller) {
      const effectiveCaller: PermissionCaller = caller ?? { principal: { kind: "system" }, project_id: projectId };
      const { folders, folder, made } = await granted(projectId, query.workspace_id);
      if (folder && !made) {
        assertUnmadePathAllowed(folder, query.path, false, effectiveCaller);
        return { outcome: "missing" };
      }
      return readWorkspaceWindow(query, from, folders, { authorizePath: workspacePathAuthorizer(ports.checkWorkspacePath, projectId, folders, effectiveCaller) });
    },
  };
}

export function registerProjectCapabilities(
  host: LocalHost<MolisWorkProjectRuntime>,
  ports: ProjectCapabilityPorts = {},
  home?: string,
): readonly ActionProviderRegistration[] {
  const { workspaceFor } = ports;
  const current = async (projectId: string) => ports.workspacesFor ? await ports.workspacesFor(projectId) : [await workspaceFor!(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
  /** A default location that is not made yet reads as an empty folder; nothing here makes it. */
  const made = async (projectId: string, workspaceId: string) => !ports.prepareDirectory || (await ports.prepareDirectory(projectId, workspaceId, "read")).exists;
  const readFile = bindActionHandler(workspaceReadActions.file, async (query, caller): Promise<WorkspaceFileResult> => {
    // Only the trusted plugin provenance can read a whole file for preview.
    if (query.kind === "bytes" && !caller.host_plugin) throw new ActionError("actions.forbidden", "Full file preview requires a host plugin", { text_key: "workbench.project.error.preview-denied" });
    const projectId = caller.project_id!;
    const selected = await current(projectId);
    const folder = selected.find(item => item.workspace_id === query.workspace_id);
    if (folder && !await made(projectId, folder.workspace_id)) {
      assertUnmadePathAllowed(folder, query.path, query.kind === "directory", caller);
      return query.kind === "directory" && query.path.length === 0 ? { outcome: "directory", entries: [], truncated: false } : { outcome: "missing" };
    }
    caller.assert_authority_current?.();
    return readWorkspaceFile(query, selected, { authorizePath: workspacePathAuthorizer(ports.checkWorkspacePath, projectId, selected, caller) });
  });
  // The project's commands (Coding A2): one call for a folder of the current project, read with the same walk as the person's own.
  const readCommands = bindActionHandler(projectPromptCommandsCapability, async (query, caller) => {
    const projectId = caller.project_id!;
    const selected = await current(projectId);
    const folder = selected.find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
    if (!folder) throw new ActionError("actions.forbidden", "Workspace is outside the project or access was revoked", { text_key: "workbench.project.error.directory-revoked" });
    if (!await made(projectId, folder.workspace_id)) return { commands: [] };
    workspacePathAuthorizer(ports.checkWorkspacePath, projectId, selected, caller)(folder.canonical_path, folder.workspace_id);
    const commands = await projectPromptCommands(folder.canonical_path);
    caller.assert_authority_current?.();
    return { commands };
  });
  // The person's own commands (Coding A2): read from their home directory, whatever the project; only plain `.md` files.
  host.registerAction(personalPromptCommandsCapability, async () => ({ commands: await personalPromptCommands() }));
  // The Runtime pick does not depend on where the project's folders are kept: it is registered with the other current-project settings.
  host.registerAction(projectSettingsCapabilities.runtime, runtime => new ProjectRuntimeSettings(runtime.store.db).read(runtime.project_id));
  const files = projectWorkspaceFiles(ports);
  if (!files) return [];
  return [{ provider: { provider_id: HOST_PROVIDER_ID, title: "Molis Work", title_text: { owner: "workbench", key: "workbench.provider.host" }, kind: "system" },
    definitions: [...Object.values(workspaceReadActions), projectPromptCommandsCapability], handlers: [readFile, readCommands, ...workspaceLanguageHandlers(home, files)] }];
}
