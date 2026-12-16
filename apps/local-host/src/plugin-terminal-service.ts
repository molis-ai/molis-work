import { assertPassiveProjectAvailable } from './passive-sync-execution.js';
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginManifest, PluginOwnerFilesClient, PluginStartContext, PluginTerminalClient, PluginTerminalDirectory, PluginTerminalPanel,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import { pluginCatalogFor } from "./home-side.js";
import { TERMINAL_RUN_PERMISSION } from "./plugin-service-permissions.js";
import type { PluginTerminalPanelRecord, TerminalOwner } from "./plugin-terminal-panels.js";
import { hostLog } from "./host-log.js";
import { whileStoredServiceAllowed, type StoredServiceAllowsOf } from "./plugin-service-allow.js";
import { isTerminalCommand, isTerminalRuntime, isTerminalSessionId, terminalCommandPath, terminalRuntimeRecipe, terminalSearchPath, type TerminalRuntime } from "./plugin-terminal-runtimes.js";

interface TerminalHostBinding { readonly host: MolisWorkPtyHost; readonly webUrl: () => string }
const hosts = new Map<string, TerminalHostBinding>();
const WORKSPACE_READ_PERMISSION = "workspace:read";
const INPUT_KEYS = new Set(["key", "title", "program", "subject", "directory"]);
const TEXT_LIMIT = 4096, ARGS_LIMIT = 32, SUBJECT_LIMIT = 200;
/** The runtime id a terminal running a program the plugin chose is recorded and bound under. */
const COMMAND_RUNTIME = "command";

/** Each Home's running activations, by plugin: what ends a plugin's terminals in one project when it is taken out of that project (S-103). */
const activations = new Map<string, Set<{ readonly pluginId: string; endIn(projectId: string): void }>>();

/**
 * A plugin taken out of a project ends the terminals it opened there; its terminals in other projects keep running. A project instance is
 * stopped with its partition anyway; a Home instance keeps running, so this is the only end its terminals in that project get. The records
 * stay, as a stop leaves them: put back, the same key starts the recorded program again.
 */
export function endPluginTerminalsInProject(home: string, pluginId: string, projectId: string): void {
  for (const activation of activations.get(resolve(home)) ?? []) if (activation.pluginId === pluginId) activation.endIn(projectId);
}

/** The same PTY host that serves page attachments; a second process is never created here. `webUrl` is the server's own origin. */
export function bindPluginTerminalHost(home: string, host: MolisWorkPtyHost, options: { webUrl: () => string }): () => void {
  const key = resolve(home);
  if (hosts.has(key)) throw new ActionError("actions.unavailable", "A terminal host is already bound to this Home", { text_key: "common.error.unavailable" });
  const binding = { host, webUrl: options.webUrl };
  hosts.set(key, binding);
  return () => { if (hosts.get(key) === binding) hosts.delete(key); };
}

type TerminalProgram = { readonly runtime: TerminalRuntime; readonly session?: string } | { readonly command: string; readonly args: readonly string[] };
interface TerminalRequest {
  readonly key: string; readonly title: string | undefined; readonly program: TerminalProgram; readonly subject: string | null;
  readonly directory: PluginTerminalDirectory;
}

/**
 * `services.terminal` (S-103) for a plugin the Host runs itself, a platform part's Home instance or a plugin's instance in a partition, when its
 * Manifest declares terminal:run. The backend chooses the program (a platform runtime recipe, or a command); the running action is the only
 * authority: the installation, project and person are the call's, and the folder is inside the project's linked workspace or the plugin's
 * owner files (a partition instance's own). Each terminal is recorded in the catalog under those four and its key, so the same key reopens
 * it (attached while it runs, started again with the same program when it does not) and nobody else lists or closes it.
 */
export function pluginTerminalFor(options: { home: string | undefined; storedAllows: StoredServiceAllowsOf;
  /**
   * The space this instance's Runtime asks the permission service in (`servicePermission`): its partition, or null for a Home instance. A
   * running terminal is held on the allow there, so turning that allow off ends it (C-09).
   */
  allowSpace: string | null; manifest: PluginManifest; context: PluginStartContext;
  ownerFiles: PluginOwnerFilesClient | undefined; assertActive: () => void }) {
  const { home, storedAllows, allowSpace, manifest, context, ownerFiles, assertActive } = options;
  if (!manifest.permissions.some(item => item.permission === TERMINAL_RUN_PERMISSION)) return undefined;
  if (home === undefined) return undefined;
  /** Each terminal this instance opened or attached: its host, its project, and how to stop hearing its stored allow end. */
  const panels = new Map<string, { readonly host: MolisWorkPtyHost; readonly project_id: string | null; readonly forget: () => void }>();
  const forget = (panelId: string) => { const entry = panels.get(panelId); panels.delete(panelId); entry?.forget(); };
  const activation = { pluginId: manifest.plugin_uuid, endIn(projectId: string) {
    for (const [id, panel] of [...panels]) if (panel.project_id === projectId) { forget(id); panel.host.kill(id); }
  } };
  const homeKey = resolve(home);
  const live = activations.get(homeKey) ?? new Set();
  activations.set(homeKey, live.add(activation));
  /** The running call, if it may use terminals: this instance's own user action that declares terminal:run; a change only from a command. */
  const invocation = (change: boolean) => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, context) || !("definition" in scope) || scope.caller.audience !== "user"
      || !scope.definition.action.permissions.includes(TERMINAL_RUN_PERMISSION)
      || (change && (scope.definition.operation !== "command" || pluginInvocationReadOnly(scope))))
      throw new ActionError("actions.forbidden", "Terminal access requires an authorized user action", { text_key: "workbench.plugin-terminal.error.page-only" });
    // `terminal:run` is asked of the Host's one permission service at every check (`requireGrant`, batch 113 P3): it passes only on the person's
    // stored allow, so turned off on the plugin's settings the next check refuses (C-09); never agreed to, no space lets it through (C-11).
    const check = () => {
      assertActive(); context.requireGrant(TERMINAL_RUN_PERMISSION);
      assertCapturedPluginActionCurrent(scope, context);
    };
    const owner: TerminalOwner = { install_id: context.install_id, project_id: scope.caller.project_id ?? null, actor_id: scope.caller.actor_id };
    return { scope, check, owner };
  };
  const client = Object.freeze<PluginTerminalClient>({
    async open(input) {
      const { scope, check, owner } = invocation(true);
      const request = terminalRequest(input);
      check(); await scope.caller.beforeEffect(); check();
      const cwd = await terminalDirectory(home, request.directory, owner.project_id, ownerFiles, request.directory.root === "workspace"
        ? () => { check(); context.requireGrant(WORKSPACE_READ_PERMISSION); } : check);
      const { host, webUrl } = terminalHost(home);
      const panelId = terminalPanelId(owner, request.key);
      const searchPath = await terminalSearchPath();
      check();
      /**
       * The terminal is held on the person's stored allow from here on (C-09): the allow is asked and the hold registered in one synchronous
       * step right before the spawn or the attach, so a revocation either refuses this open or ends the terminal, never neither. The hold is
       * let go when the process is gone (exited on its own, closed, killed) or the instance is disposed.
       */
      let claimed = false, attached = false, spawned = false;
      const hold = () => {
        if (panels.has(panelId)) { check(); return; }
        const forgetAllow = whileStoredServiceAllowed(storedAllows, manifest.plugin_uuid, allowSpace, TERMINAL_RUN_PERMISSION, "exec", () => {
          forget(panelId);
          host.kill(panelId);
        });
        panels.set(panelId, { host, project_id: owner.project_id, forget: forgetAllow });
        claimed = true;
      };
      const watchGone = () => {
        const entry = panels.get(panelId);
        if (!claimed || !entry) return;
        const stopWatching = host.whenGone(panelId, () => forget(panelId));
        // Already gone (the listener ran at once): nothing is left to hold.
        if (panels.get(panelId) === entry) panels.set(panelId, { host, project_id: owner.project_id, forget: () => { entry.forget(); stopWatching(); } });
      };
      let started: boolean;
      try {
        started = await withTerminalCatalog(home, check, projects => projects.commit(() => {
          // Everything below is one transaction: a call stopped here (revoked, cancelled, stopped) leaves no record and starts nothing.
          check();
          if (owner.project_id) { projects.getProject(owner.project_id); assertPassiveProjectAvailable(home, owner.project_id); }
          const existing = projects.terminalPanels.get(panelId);
          // A key stays with what it was opened for, running or not: another subject neither starts nor attaches it.
          if (existing && existing.subject !== request.subject) throw new ActionError("actions.conflict", "Terminal key belongs to a different subject", { text_key: "workbench.plugin-terminal.error.other-subject" });
          // A running terminal is attached as it is; one started again keeps the program it was recorded with.
          if (existing && host.alive(panelId)) { hold(); attached = true; watchGone(); return false; }
          if (existing && !sameProgram(existing, request.program)) throw new ActionError("actions.conflict", "Terminal key is bound to a different program", { text_key: "workbench.plugin-terminal.error.other-program" });
          const launch = terminalLaunch(request.program, existing, searchPath);
          const record = existing ?? projects.terminalPanels.insert({
            ...owner, panel_id: panelId, key: request.key, subject: request.subject, runtime: launch.runtime, launch_command: launch.stored,
            launch_args: [...launch.storedArgs], title: request.title ?? launch.title, host_session_id: launch.session,
          }, cwd);
          check();
          if (owner.project_id) { projects.getProject(owner.project_id); assertPassiveProjectAvailable(home, owner.project_id); }
          const env = terminalEnvironment({ home, record, webUrl: webUrl() });
          hold();
          host.spawn({ panelId, command: launch.path, args: [...launch.args], cwd, env });
          spawned = true;
          // A revocation heard while the program was starting ended a hold with nothing yet to kill: asked again, it refuses this open.
          check();
          watchGone();
          return true;
        }));
      } catch (error) {
        // The open did not land: what this call held is let go, and what it started stops, so no terminal runs without its record (C-09).
        // A terminal that was already running and only attached keeps its hold: it still runs on that allow.
        if (claimed && !attached) forget(panelId);
        if (spawned) host.kill(panelId);
        throw error;
      }
      return { panelId, started };
    },
    async list(input) {
      const { check, owner } = invocation(false);
      const subject = terminalListSubject(input);
      check();
      const { host } = terminalHost(home);
      const rows = await withTerminalCatalog(home, check, projects => projects.terminalPanels.list(owner, subject));
      check();
      return Object.freeze(rows.map(row => Object.freeze<PluginTerminalPanel>({
        key: row.key, panelId: row.panel_id, title: row.title, runtime: row.runtime, subject: row.subject, running: host.alive(row.panel_id),
        program: Object.freeze(row.runtime === "command" ? { command: row.launch_command, args: Object.freeze([...row.launch_args]) } : { runtime: row.runtime }),
        created_at: row.created_at,
      })));
    },
    async close(input) {
      const { scope, check, owner } = invocation(true);
      if (!plain(input) || Object.keys(input).some(name => name !== "key") || !terminalKey(input.key)) throw invalid();
      const panelId = terminalPanelId(owner, input.key);
      check(); await scope.caller.beforeEffect(); check();
      const { host } = terminalHost(home);
      await withTerminalCatalog(home, check, projects => projects.commit(() => {
        check();
        const record = projects.terminalPanels.get(panelId);
        if (!record) throw new ActionError("actions.missing", "Terminal record not found", { text_key: "workbench.plugin-terminal.error.not-found" });
        host.kill(panelId);
        projects.terminalPanels.remove(record);
      }));
      forget(panelId);
    },
  });
  return {
    client, live: () => [...panels].some(([id, { host }]) => host.alive(id)),
    dispose() {
      live.delete(activation);
      if (!live.size && activations.get(homeKey) === live) activations.delete(homeKey);
      for (const [id, { host }] of [...panels]) { forget(id); host.kill(id); }
    },
  };
}

/** The panel id: derived from whose terminal it is and its key, so one plugin's key never names another's terminal. */
function terminalPanelId(owner: TerminalOwner, key: string): string {
  const identity = [owner.install_id, owner.project_id, owner.actor_id, key];
  return "plugin-" + createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32);
}

function terminalHost(home: string): TerminalHostBinding {
  const binding = hosts.get(resolve(home));
  if (!binding) throw new ActionError("actions.unavailable", "Terminal host is not bound", { text_key: "common.error.unavailable" });
  return binding;
}

function catalogFor(home: string) {
  const catalog = pluginCatalogFor(home);
  if (!catalog) throw new ActionError("actions.unavailable", "Project catalog is unavailable", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
  return catalog;
}

/** One projection for catalog failures from open, list, close and their directory reads. Revocation always wins. */
async function withTerminalCatalog<T>(home: string, check: () => void,
  read: (catalog: Parameters<Parameters<ReturnType<typeof catalogFor>>[1]>[0]) => T | Promise<T>): Promise<T> {
  try { return await catalogFor(home)({ homeDirectory: home }, read); }
  catch (error) {
    check();
    if (error instanceof ActionError) throw error;
    hostLog.warn("terminal", "catalog_unreadable", error);
    throw new ActionError("actions.unavailable", "Project catalog read failed", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
  }
}

/**
 * The program recorded for a terminal is the one it keeps: a different one under the same key is a conflict, not a replacement. A runtime
 * named without a session resumes the recorded one; naming a session must name that one.
 */
function sameProgram(record: PluginTerminalPanelRecord, program: TerminalProgram): boolean {
  if ("runtime" in program) return record.runtime === program.runtime && (program.session === undefined || program.session === record.host_session_id);
  return record.runtime === COMMAND_RUNTIME && record.launch_command === program.command
    && record.launch_args.length === program.args.length && record.launch_args.every((arg, index) => arg === program.args[index]);
}

/**
 * What starts: a recipe's command on the platform's PATH (with the recipe's resume arguments for the session the runtime reported, or the
 * one the first start named), or the plugin's command and arguments. What is recorded is the program as named, resolved again on every start.
 */
function terminalLaunch(program: TerminalProgram, existing: PluginTerminalPanelRecord | null, searchPath: string) {
  if ("runtime" in program) {
    const recipe = terminalRuntimeRecipe(program.runtime);
    const recorded = existing ? existing.host_session_id : program.session ?? null;
    // Checked again on the way out: a recorded session that is not one (it never should be) starts a new session, with a line that says so.
    const session = recorded !== null && isTerminalSessionId(recorded) ? recorded : null;
    if (recorded !== null && session === null) hostLog.warn("terminal", "session_not_resumed", invalid());
    return { runtime: program.runtime as string, stored: recipe.command, storedArgs: [] as readonly string[], title: recipe.title, session,
      path: terminalCommandPath(recipe.command, searchPath), args: session ? recipe.resumeArgs(session) : [] };
  }
  return { runtime: COMMAND_RUNTIME, stored: program.command, storedArgs: program.args, title: basename(program.command), session: null,
    path: terminalCommandPath(program.command, searchPath), args: program.args };
}

/** The platform's variables for a terminal: the runtime in it reaches this Home's MCP as this terminal's work context. */
function terminalEnvironment(input: { home: string; record: PluginTerminalPanelRecord; webUrl: string }): Record<string, string> {
  const { record } = input;
  return {
    MOLIS_WORK_HOME: resolve(input.home),
    MOLIS_WORK_MCP_AUDIENCE: "runtime",
    MOLIS_WORK_RUNTIME_ID: record.runtime,
    MOLIS_WORK_WORK_CONTEXT_ID: record.panel_id,
    MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    MOLIS_WORK_PANEL_ID: record.panel_id,
    MOLIS_WORK_WEB_URL: input.webUrl,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
  };
}

const invalid = () => new ActionError("actions.input_invalid", "Invalid plugin terminal request", { text_key: "common.error.invalid" });
const text = (value: unknown, limit = TEXT_LIMIT): value is string => typeof value === "string" && value.length <= limit && !value.includes("\0");
const terminalKey = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(value);
const subjectText = (value: unknown): value is string => text(value, SUBJECT_LIMIT) && value.length > 0;

function terminalListSubject(input: unknown): string | undefined {
  if (input === undefined) return undefined;
  if (!plain(input) || Object.keys(input).some(name => name !== "subject")) throw invalid();
  if (input.subject !== undefined && !subjectText(input.subject)) throw invalid();
  return input.subject as string | undefined;
}

/** The input is these five keys and nothing else, bounded; what follows reads only this copy. */
function terminalRequest(input: unknown): TerminalRequest {
  if (!plain(input) || Object.keys(input).some(key => !INPUT_KEYS.has(key))) throw invalid();
  const { key, title, program, subject, directory } = input as Record<string, unknown>;
  if (!terminalKey(key) || (title !== undefined && (!text(title, 120) || !title.trim()))
    || (subject !== undefined && !subjectText(subject))) throw invalid();
  return Object.freeze({ key, title: title as string | undefined, program: terminalProgram(program), subject: subject === undefined ? null : subject as string,
    directory: terminalFolder(directory) });
}

/** A recipe id (with the runtime session to resume, as one argument), or a command with bounded arguments. */
function terminalProgram(program: unknown): TerminalProgram {
  if (!plain(program)) throw invalid();
  const keys = Object.keys(program);
  if ("runtime" in program) {
    if (keys.some(name => name !== "runtime" && name !== "session") || typeof program.runtime !== "string" || !isTerminalRuntime(program.runtime)) throw invalid();
    const { session } = program;
    if (session === undefined) return Object.freeze({ runtime: program.runtime });
    if (!isTerminalSessionId(session)) throw invalid();
    return Object.freeze({ runtime: program.runtime, session });
  }
  const { command, args = [] } = program;
  // The terminal host trims the program it is given, so one that changes when trimmed is not the program checked here.
  if (keys.some(name => name !== "command" && name !== "args") || !text(command) || command !== command.trim() || !isTerminalCommand(command)) throw invalid();
  // Read once, by index, into a plain array: that copy is what is checked and what starts (a hole, an iterator or a getter changes nothing).
  // `length` is read once too and must be a small integer: a Proxy passes Array.isArray and could answer differently on each read.
  if (!Array.isArray(args)) throw invalid();
  const length: unknown = args.length;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > ARGS_LIMIT) throw invalid();
  const list: unknown[] = [];
  for (let index = 0; index < length; index++) list.push(args[index]);
  if (!list.every(arg => text(arg))) throw invalid();
  return Object.freeze({ command, args: Object.freeze(list as string[]) });
}

/** The folder: the plugin's owner files, or a linked workspace of the call's project (its output directory when none is named). */
function terminalFolder(directory: unknown): PluginTerminalDirectory {
  if (!plain(directory)) throw invalid();
  const { root, workspace_id, path } = directory;
  const keys = root === "workspace" ? ["root", "workspace_id", "path"] : root === "owner_files" ? ["root", "path"] : [];
  if (!keys.length || Object.keys(directory).some(name => !keys.includes(name))) throw invalid();
  if (workspace_id !== undefined && (typeof workspace_id !== "string" || !workspace_id || workspace_id.length > 200)) throw invalid();
  if (path !== undefined && (!text(path) || !path || path.startsWith("/") || path.includes("\\")
    || path.split("/").some(segment => segment === "" || segment === "." || segment === ".."))) throw invalid();
  const tail = path === undefined ? {} : { path };
  if (root === "owner_files") return Object.freeze({ root, ...tail });
  return Object.freeze({ root: "workspace" as const, ...(workspace_id === undefined ? {} : { workspace_id: workspace_id as string }), ...tail });
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/**
 * The folder, resolved: its root is the project's linked workspace named by the call, or its default working directory (from the catalog, read now), or the plugin's owner
 * files; the real path must stay inside the root's real path and be a directory. Authority is checked again after every wait. A link
 * swapped into the path between this check and the spawn is not caught (S-103 does not cover it); the spawn uses the resolved `target`.
 */
async function terminalDirectory(home: string, directory: PluginTerminalDirectory, projectId: string | null | undefined, ownerFiles: PluginOwnerFilesClient | undefined,
  check: () => void): Promise<string> {
  let rootPath: string;
  if (directory.root === "owner_files") {
    if (!ownerFiles) throw new ActionError("actions.forbidden", "Plugin did not declare owner files", { text_key: "common.error.forbidden" });
    rootPath = ownerFiles.rootPath();
  } else {
    if (!projectId) throw new ActionError("actions.forbidden", "Terminal workspace requires a project", { text_key: "workbench.project.error.open-first" });
    check();
    const named = directory.workspace_id;
    // No folder named is the default directory (SSC-17); a folder the person set read-only is read, never run in (S-directory-read-only).
    // A default location not made yet is made here, after its checks, before the terminal opens in it (SSC-24).
    const linked = await withTerminalCatalog(home, check, projects => {
      const directories = projects.projectDirectories(projectId).directories;
      const folder = named === undefined ? directories.find(item => item.default) : directories.find(item => item.workspace_id === named);
      return folder ? projects.prepareWorkspaceDirectory(projectId, folder.workspace_id, "write").path : undefined;
    });
    check();
    if (!linked) throw named === undefined ? new ActionError("actions.unavailable", "Project has no default workspace", { text_key: "workbench.plugin-reviews.error.no-default" })
      : new ActionError("actions.forbidden", "Workspace is not linked to this project", { text_key: "workbench.knowledge.error.directory-detached" });
    rootPath = linked;
  }
  const missing = (error: unknown) => {
    if (error instanceof ActionError) throw error;
    throw new ActionError("actions.input_invalid", "Terminal working directory not found", { text_key: "workbench.projects.error.directory-not-found" });
  };
  const root = await realpath(rootPath).catch(missing); check();
  const target = await realpath(join(root, directory.path ?? ".")).catch(missing); check();
  const inside = relative(root, target);
  if (inside === ".." || inside.startsWith("../") || isAbsolute(inside)) throw new ActionError("actions.forbidden", "Terminal working directory escapes its root", { text_key: "workbench.plugin-terminal.error.outside-folder" });
  // The terminal host trims the folder it is given: `<root>/sub ` would run in `<root>/sub`, which may be a link out of the root.
  if (target !== target.trim()) throw new ActionError("actions.input_invalid", "Terminal working directory has leading or trailing whitespace", { text_key: "workbench.plugin-terminal.error.folder-name" });
  const folder = await stat(target).catch(missing); check();
  if (!folder.isDirectory()) throw new ActionError("actions.input_invalid", "Terminal working path is not a directory", { text_key: "workbench.plugin-terminal.error.not-a-folder" });
  return target;
}
