import { ProjectRuntimeSettings } from "./project-runtime-settings.js";
import { personalPromptCommandsCapability, projectPromptCommandsCapability } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { personalPromptCommands, projectPromptCommands } from "./prompt-commands.js";
import { ActionError, bindActionHandler, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { readWorkspaceFile, readWorkspaceWindow, type WorkspaceWindowPosition, type WorkspaceWindowResult } from "./workspace-files.js";
import { HOST_PROVIDER_ID, type LocalHost } from "./local-host.js";
import type { MolisWorkProjectRuntime } from "./project-host.js";

/** Whether a folder of the project is on disk yet, checked before it is read (§3 「碰磁盘之前」); a folder the person chose always is. */
export type PrepareProjectDirectory = (projectId: string, workspaceId: string, mode: "read" | "write") => { exists: boolean } | Promise<{ exists: boolean }>;

export interface ProjectCapabilityPorts {
  /** Resolves the workspace a project is bound to. See `MolisWorkLocalHostOptions`. */
  workspacesFor?: (projectId: string) => readonly ProjectWorkspaceRef[] | Promise<readonly ProjectWorkspaceRef[]>;
  workspaceFor?: (projectId: string) => ProjectWorkspaceRef | null | Promise<ProjectWorkspaceRef | null>;
  /** See `MolisWorkLocalHostOptions.prepareDirectory`. Absent, every folder a port answers is taken to be there. */
  prepareDirectory?: PrepareProjectDirectory;
}

/** Reads in the project's folders by the same folder authority the workspace read action uses: a whole file or directory, or one window of a long text file. */
export interface ProjectWorkspaceFiles {
  read(projectId: string, query: WorkspaceFileQuery): Promise<WorkspaceFileResult>;
  window(projectId: string, query: { workspace_id: string; path: readonly string[] }, from: WorkspaceWindowPosition | null): Promise<WorkspaceWindowResult>;
}

/**
 * The folder reads the materials service lists, previews and reads long files with (materials-ui-contract §4, §6). The caller's
 * `workspace:read` and the folder's place in the project are checked by the action that calls them; here, as for the workspace read
 * action, only folders the port grants are read, and a default output not made yet has no files.
 */
export function projectWorkspaceFiles(ports: ProjectCapabilityPorts): ProjectWorkspaceFiles | undefined {
  const { workspacesFor, workspaceFor, prepareDirectory } = ports;
  if (!workspacesFor && !workspaceFor) return undefined;
  const granted = async (projectId: string, workspaceId: string) => {
    const folders = workspacesFor ? await workspacesFor(projectId) : [await workspaceFor!(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
    const made = !folders.some(item => item.workspace_id === workspaceId) || !prepareDirectory || (await prepareDirectory(projectId, workspaceId, "read")).exists;
    return { folders, made };
  };
  return {
    async read(projectId, query) {
      const { folders, made } = await granted(projectId, query.workspace_id);
      if (!made) return query.kind === "directory" && query.path.length === 0 ? { outcome: "directory", entries: [], truncated: false } : { outcome: "missing" };
      return readWorkspaceFile(query, folders);
    },
    async window(projectId, query, from) {
      const { folders, made } = await granted(projectId, query.workspace_id);
      return made ? readWorkspaceWindow(query, from, folders) : { outcome: "missing" };
    },
  };
}

export function registerProjectCapabilities(
  host: LocalHost<MolisWorkProjectRuntime>,
  ports: ProjectCapabilityPorts = {},
): readonly ActionProviderRegistration[] {
  const { workspaceFor } = ports;
  const current = async (projectId: string) => ports.workspacesFor ? await ports.workspacesFor(projectId) : [await workspaceFor!(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
  /** A default output directory that is not made yet reads as an empty folder; nothing here makes it. */
  const made = async (projectId: string, workspaceId: string) => !ports.prepareDirectory || (await ports.prepareDirectory(projectId, workspaceId, "read")).exists;
  const readFile = bindActionHandler(workspaceReadActions.file, async (query: WorkspaceFileQuery, caller): Promise<WorkspaceFileResult> => {
    // Only the trusted plugin provenance can read a whole file for preview.
    if (query.kind === "bytes" && !caller.host_plugin) throw new ActionError("actions.forbidden", "整份文件只供宿主运行的插件预览，请读取目录或文本");
    const projectId = caller.project_id!;
    const selected = await current(projectId);
    const folder = selected.find(item => item.workspace_id === query.workspace_id);
    if (folder && !await made(projectId, folder.workspace_id)) {
      return query.kind === "directory" && query.path.length === 0 ? { outcome: "directory", entries: [], truncated: false } : { outcome: "missing" };
    }
    caller.assert_authority_current?.();
    return readWorkspaceFile(query, selected);
  });
  // The project's commands (Coding A2): one call for a folder of the current project, read with the same walk as the person's own.
  const readCommands = bindActionHandler(projectPromptCommandsCapability, async (query: { workspace_id: string }, caller) => {
    const folder = (await current(caller.project_id!)).find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
    if (!folder) throw new ActionError("actions.forbidden", "此工作区不属于当前项目或已取消授权");
    if (!await made(caller.project_id!, folder.workspace_id)) return { commands: [] };
    const commands = await projectPromptCommands(folder.canonical_path);
    caller.assert_authority_current?.();
    return { commands };
  });
  // The person's own commands (Coding A2): read from their home directory, whatever the project; only plain `.md` files.
  host.registerAction(personalPromptCommandsCapability, async () => ({ commands: await personalPromptCommands() }));
  // The Runtime pick does not depend on where the project's folders are kept: it is registered with the other current-project settings.
  host.registerAction(projectSettingsCapabilities.runtime, runtime => new ProjectRuntimeSettings(runtime.store.db).read(runtime.project_id));
  host.registerAction(projectSettingsCapabilities.selectRuntime, async (runtime, [runtimeId], invocation) => {
    await invocation.beforeEffect?.();
    invocation.assertAuthorityCurrent();
    return new ProjectRuntimeSettings(runtime.store.db).select(runtime.project_id, runtimeId);
  });
  if (!ports.workspacesFor && !workspaceFor) return [];
  return [{ provider: { provider_id: HOST_PROVIDER_ID, title: "Molis Work", title_text: { owner: "workbench", key: "workbench.provider.host" }, kind: "system" },
    definitions: [workspaceReadActions.file, projectPromptCommandsCapability], handlers: [readFile, readCommands] }];
}
