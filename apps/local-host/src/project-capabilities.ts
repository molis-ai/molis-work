import { constants, existsSync } from "node:fs";
import { lstat, mkdtemp, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionProviderRegistration, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { isDirectHuman, type PermissionCaller, type PermissionDecision } from "@molis-ai/molis-work-contracts/platform/permissions";
import { projectSettingsCapabilities, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseFilePath, workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { personalPromptCommandsCapability, projectPromptCommandsCapability, PROMPT_COMMAND_LIMITS, PROMPT_COMMAND_LOCATIONS, type PromptCommandFile } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { signalProgram, startProgram } from "@molis-ai/molis-work-host-base";
import { readPromptCommand } from "@molis-ai/molis-work-plugin-sdk";
import { codeIntelligenceReadiness, connectLanguageServer, documentSymbols, installedLanguageServer, serverFor, type LanguageServerSpec } from "@molis-ai/molis-work-service-code-intelligence";
import { hostSearchPathNow, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { seatbeltProfile } from "./extension-host/launch.js";
import { codeIntelligenceConfig } from "./directory-picker.js";
import type { LocalHost } from "./local-host.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import { ProjectRuntimeSettings } from "@molis-ai/molis-work-module-projects";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { credentialPathForbidden, workspacePathForbidden } from "./workspace-path-permission.js";
import { readWorkspaceFile, readWorkspaceWindow, type WorkspaceWindowPosition, type WorkspaceWindowResult } from "./workspace-files.js";
import { readWorkspaceWords } from "./workspace-words.js";

/**
 * The `typescript` package installed inside or immediately beside a service's own package: under the name it has there, and
 * where it really is. A TypeScript service does its work in that package's `tsserver`, which npm puts beside the service and not inside it.
 * Lookup stays bounded to `<pkgRoot>/node_modules/typescript` and `<pkgParentNodeModules>/typescript` (no ancestor walk, no `NODE_PATH`).
 * A broken or mismatched target opens nothing.
 */
async function typescriptBeside(pkgRoot: string, pkgParentNodeModules: string): Promise<{ readonly link: string; readonly real: string } | undefined> {
  const link = [path.join(pkgRoot, "node_modules", "typescript"), path.join(pkgParentNodeModules, "typescript")]
    .find(directory => existsSync(path.join(directory, "package.json")));
  if (!link) return undefined;
  try {
    const real = await realpath(link);
    const parsed = JSON.parse(await readFile(path.join(real, "package.json"), "utf8")) as { name?: unknown } | null;
    return parsed?.name === "typescript" && real.endsWith("/node_modules/typescript") ? { link, real } : undefined;
  } catch {
    return undefined;
  }
}

/** R8 C-03/C-04/C-06: only installed program code and OS libraries are mounted; the one program that runs is the service's own, which may
 * start itself again inside the same confinement (a TypeScript service forks `tsserver`). It may write only in an empty folder of this one
 * start (that service makes one for its `tsserver` before it does anything), which goes when the service does.
 * The document crosses stdin after a workspace read. No workspace or Home is mounted. */
export async function confinedLanguageServer(
  command: string,
  spec: LanguageServerSpec,
  control: Pick<ActionExecutionContext, "signal" | "assert_authority_current">,
): Promise<ReturnType<typeof connectLanguageServer>> {
  let executable = await realpath(command);
  const args = [...(spec.args ?? [])];
  const files: string[] = [], packages: string[] = [];
  let typescript: Awaited<ReturnType<typeof typescriptBeside>>;
  // R8: the kernel shebang format. Run an installed Node entry point directly, without env or a shell.
  const file = await open(executable, "r");
  try {
    const prefix = Buffer.alloc(256); // Linux BINPRM_BUF_SIZE, only the interpreter line is needed.
    await file.read(prefix);
    if (/^#!(?:\/usr\/bin\/env\s+node|[^\n ]*\/node)\r?\n/u.test(prefix.toString())) {
      args.unshift(executable);
      executable = await realpath(process.execPath);
    }
  } finally { await file.close(); }
  // A Node server may be configured as "node /absolute/server.mjs ...".
  // Only its entry point receives read access. Other argv values grant no filesystem access.
  const entry = args[0];
  if (entry && path.isAbsolute(entry) && executable === await realpath(process.execPath) && (await stat(entry)).isFile()) {
    const code = await realpath(entry);
    files.push(code);
    // R8: npm's installed package layout, including scoped packages.
    const match = /^((.*\/node_modules)\/(?:@[^/]+\/[^/]+|[^@/][^/]*))\//u.exec(code);
    if (match) {
      const [, pkgRoot, pkgParentNodeModules] = match;
      packages.push(pkgRoot!);
      typescript = await typescriptBeside(pkgRoot!, pkgParentNodeModules!);
      if (typescript) packages.push(typescript.real);
    }
  }
  // On Linux a folder in memory at a path of the namespace's own, which hides nothing that is mounted in it.
  let launcher: string, launchArgs: string[], scratch: string | undefined, own = "/scratch";
  if (process.platform === "darwin") {
    own = scratch = await mkdtemp(path.join(await realpath(tmpdir()), "molis-language-server-"));
    launcher = "/usr/bin/sandbox-exec";
    launchArgs = ["-p", seatbeltProfile({ node: executable, roots: packages, libraries: files, startsItself: true, scratch }), executable, ...args];
  } else if (process.platform === "linux") {
    // R8 C-03/C-04/C-06: empty read-only mount namespace, private network and PID namespaces,
    // no capabilities, and Landlock lets nothing but the service's own program be executed.
    launcher = "/usr/bin/bwrap";
    const restrict = fileURLToPath(new URL("./language-server-sandbox", import.meta.url));
    const mounts = [...new Set([executable, restrict, ...files, ...packages,
      ...["/lib", "/lib64", "/usr/lib", "/etc/ld.so.cache", "/dev/urandom"].filter(p => existsSync(p))])];
    // --unshare-all only tries a user namespace; --disable-userns requires the outer one explicitly.
    launchArgs = ["--unshare-all", "--unshare-user", "--die-with-parent", "--new-session", "--disable-userns", "--cap-drop", "ALL",
      ...mounts.flatMap(source => ["--ro-bind", source, source]),
      // Node finds the package under the name it has beside the service, which pnpm makes a link.
      ...(typescript && !mounts.some(mounted => `${typescript.link}/`.startsWith(`${mounted}/`)) ? ["--ro-bind", typescript.real, typescript.link] : []), "--proc", "/proc", "--remount-ro", "/proc",
      "--tmpfs", own, "--remount-ro", "/", "--", restrict, executable, ...args];
  } else {
    throw new Error("Read-only language services are unavailable on this platform");
  }
  const { signal } = control, clear = () => scratch && rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => { /* The system clears its temporary folder. */ });
  try {
    signal?.throwIfAborted();
    control.assert_authority_current?.();
    // `tsserver` asks where the person's folder is and does not start without an answer: it is told this one, never theirs.
    const child = startProgram(launcher, launchArgs, { cwd: "/", env: { TMPDIR: own, HOME: own }, stdio: ["pipe", "pipe", "pipe"] });
    const stop = () => signalProgram(child, "SIGKILL");
    signal?.addEventListener("abort", stop, { once: true });
    child.once("close", () => { signal?.removeEventListener("abort", stop); void clear(); });
    return connectLanguageServer(child, 10_000);
  } catch (error) { await clear(); throw error; }
}

export function workspaceLanguageHandlers(home: string | undefined, files: ProjectWorkspaceFiles) {
  const config = () => codeIntelligenceConfig(home);
  const findProgram = (name: string) => resolveLocalExecutable(name, hostSearchPathNow());
  return [
    bindActionHandler(workspaceReadActions.readiness, async ({ workspace_id }, caller) => {
      const settings = config();
      if (settings?.problem) throw new Error("Language readiness unavailable");
      return codeIntelligenceReadiness({ servers: settings?.servers ?? [], findProgram,
        tools: settings && { root: settings.toolsRoot, registry: settings.registry },
        listFiles: async sub => {
          const result = await files.read(caller.project_id!, { workspace_id, path: sub ? [sub] : [], kind: "directory" }, caller);
          caller.assert_authority_current?.();
          if (sub && (result.outcome === "missing" || result.outcome === "unsupported")) return [];
          if (result.outcome !== "directory" || result.truncated) throw new Error("Language readiness unavailable");
          return result.entries.filter(entry => entry.kind === "file").map(entry => entry.name);
        },
      });
    }),
    bindActionHandler(workspaceReadActions.symbols, async ({ workspace_id, path: segments }, caller): Promise<WorkspaceSymbols> => {
      const file = await files.read(caller.project_id!, { workspace_id, path: segments, kind: "text" }, caller);
      if (file.outcome !== "text") return { outcome: "unreadable" };
      const settings = config();
      if (settings?.problem) return { outcome: "service-unavailable" };
      const document = path.join("/", ...segments);
      const found = serverFor(settings?.servers ?? [], document);
      if (!found || !settings) return { outcome: "no-service" };
      const installed = await installedLanguageServer(found.spec, findProgram, { root: settings.toolsRoot, registry: settings.registry });
      if (!installed) return { outcome: "no-service" };
      caller.assert_authority_current?.();
      try {
        const client = await confinedLanguageServer(installed.command, found.spec, caller);
        try {
          const symbols = await documentSymbols(client, found.spec, { path: document, text: file.text, languageId: found.languageId }, { signal: caller.signal });
          return { outcome: "symbols", fingerprint: file.fingerprint, symbols };
        } finally { await client.close(); }
      } catch {
        return { outcome: "service-unavailable" };
      } finally { assertCallerCurrent(caller); }
    }),
  ];
}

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
  /** The separate worktrees of a folder a round may work in now. */
  worktreesOf?: (projectId: string, folder: ProjectWorkspaceRef) => readonly { readonly worktree_id: string; readonly canonical_path: string }[];
  /** Host UPS check with resolved `resourcePath` (`C-03`, Decision 88 / Ruling 28 D5). */
  checkWorkspacePath?: WorkspacePathCheck;
}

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
        if (decision.verdict !== "allow") throw workspacePathForbidden(decision);
        return;
      }
    }
    if (isCredentialPath(resourcePath)) throw credentialPathForbidden();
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
  if (isCredentialPath(candidate)) throw credentialPathForbidden();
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
      const read = (one: WorkspaceFileQuery) => readWorkspaceFile(one, folders, { authorizePath: workspacePathAuthorizer(ports.checkWorkspacePath, projectId, folders, effectiveCaller) });
      return query.kind === "words" ? readWorkspaceWords(query, read) : read(query);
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
    const allowed = workspacePathAuthorizer(ports.checkWorkspacePath, projectId, selected, query.named_by === "model" ? { ...caller, principal: { kind: "assistant" } } : caller);
    if (query.worktree_id !== undefined) {
      if (!caller.host_plugin) throw new ActionError("actions.forbidden", "Reading a worktree requires a host plugin", { text_key: "workbench.project.error.preview-denied" });
      const tree = folder?.realpath_verified ? ports.worktreesOf?.(projectId, folder).find(item => item.worktree_id === query.worktree_id) : undefined;
      if (!folder || !tree) return { outcome: "denied" };
      // What the person allows or refuses is said of the folder: a file in its worktree is read only where that same file of the folder may be.
      const authorizePath = (resourcePath: string, workspaceId: string) => allowed(path.join(folder.canonical_path, path.relative(tree.canonical_path, resourcePath)), workspaceId);
      const read = (one: WorkspaceFileQuery) => readWorkspaceFile(one, [{ ...folder, canonical_path: tree.canonical_path }], { authorizePath });
      return query.kind === "words" ? readWorkspaceWords(query, read, caller.signal) : read(query);
    }
    const read = (one: WorkspaceFileQuery) => readWorkspaceFile(one, selected, { authorizePath: allowed });
    return query.kind === "words" ? readWorkspaceWords(query, read, caller.signal) : read(query);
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
  return [{
    provider: { provider_id: HOST_PROVIDER_ID, title: "Molis Work", title_text: { owner: "workbench", key: "workbench.provider.host" }, kind: "system" },
    definitions: [...Object.values(workspaceReadActions), projectPromptCommandsCapability],
    handlers: [readFile, readCommands, ...workspaceLanguageHandlers(home, files)],
  }];
}

/** Local prompt command readers (`S-prompt-commands`): plain `.md` files in `.molis/commands` and `.claude/commands`. */
export function personalPromptCommands(home = homedir()): Promise<PromptCommandFile[]> {
  return promptCommandsIn(home, null);
}

export async function projectPromptCommands(folder: string): Promise<PromptCommandFile[]> {
  return promptCommandsIn(folder, await realpath(folder));
}

async function promptCommandsIn(base: string, within: string | null): Promise<PromptCommandFile[]> {
  const found: PromptCommandFile[] = [];
  for (const location of PROMPT_COMMAND_LOCATIONS) {
    const root = path.join(base, location);
    if (!(await stat(root).catch(() => null))?.isDirectory()) continue;
    const real = await realpath(root).catch(() => null);
    if (!real || (within !== null && !real.startsWith(within + path.sep))) continue;
    const files: string[] = [];
    const walk = async (relative: string, depth: number) => {
      const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= PROMPT_COMMAND_LIMITS.files || entry.name.startsWith(".")) continue;
        const at = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory() && depth === 0) await walk(at, 1);
        else if (/\.md$/iu.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) files.push(at);
      }
    };
    await walk("", 0);
    for (const file of files) {
      const read = await readPromptCommandFile(path.join(root, file), path.join(real, file));
      const command = read === "link" ? readPromptCommand({ location, path: file, text: "", bytes: 0 }) : readPromptCommand({ location, path: file, ...read });
      if (!command) continue;
      found.push(read === "link" ? { name: command.name, location, path: file, unreadable: "link" } : command);
    }
  }
  return found;
}

async function readPromptCommandFile(absolute: string, expected: string): Promise<"link" | { text: string | null; bytes: number }> {
  if ((await lstat(absolute).catch(() => null))?.isSymbolicLink()) return "link";
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => error.code === "ELOOP" ? "link" as const : null);
  if (handle === "link") return "link";
  if (!handle) return { text: null, bytes: 0 };
  try {
    const info = await handle.stat();
    const there = await realpath(absolute).catch(() => null) === expected ? await stat(expected).catch(() => null) : null;
    if (!there || there.dev !== info.dev || there.ino !== info.ino) return "link";
    if (!info.isFile()) return { text: null, bytes: 0 };
    if (info.size > PROMPT_COMMAND_LIMITS.bytes) return { text: "", bytes: info.size };
    const bytes = await handle.readFile();
    try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes: bytes.byteLength }; } catch { return { text: null, bytes: bytes.byteLength }; }
  } finally { await handle.close(); }
}
