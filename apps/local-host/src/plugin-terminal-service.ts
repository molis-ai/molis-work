import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginOwnerFilesClient, PluginStartContext, PluginTerminalClient, PluginTerminalDirectory, PluginTerminalPanel } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import { homeListeners } from "@molis-ai/molis-work-host-base";
import { type StoredServiceAllowsOf, TERMINAL_RUN_PERMISSION, whileStoredServiceAllowed } from "./plugin-callers.js";
import { closeTerminal, folderInside, isTerminalCommand, isTerminalRuntime, isTerminalSessionId, openTerminal, projectTerminalFolder, terminalHost, type TerminalHold, type TerminalOwner,
  type TerminalProgram, withTerminalCatalog } from "./terminal-launch.js";

const INPUT_KEYS = new Set(["key", "title", "program", "subject", "directory"]);
const TEXT_LIMIT = 4096, ARGS_LIMIT = 32, SUBJECT_LIMIT = 200;
/** Each Home's running activations, by plugin: what ends a plugin's terminals in one project when it is taken out of that project (S-103). */
const activations = homeListeners<{ readonly pluginId: string; endIn(projectId: string): void }>("plugin-terminal-activations");

/**
 * A plugin taken out of a project ends the terminals it opened there; its terminals in other projects keep running. A project instance is
 * stopped with its partition anyway; a Home instance keeps running, so this is the only end its terminals in that project get. The records
 * stay, as a stop leaves them: put back, the same key starts the recorded program again.
 */
export function endPluginTerminalsInProject(home: string, pluginId: string, projectId: string): void {
  for (const activation of activations.of(home)) if (activation.pluginId === pluginId) activation.endIn(projectId);
}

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
  const leave = activations.add(home, activation);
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
      let claimed = false;
      /**
       * The terminal is held on the person's stored allow from here on (C-09): the allow is asked and the hold registered in one synchronous
       * step right before the spawn or the attach, so a revocation either refuses this open or ends the terminal, never neither. The hold is
       * let go when the process is gone (exited on its own, closed, killed) or the instance is disposed.
       */
      const hold: TerminalHold = {
        claim(panelId, host) {
          if (panels.has(panelId)) { check(); return; }
          const forgetAllow = whileStoredServiceAllowed(storedAllows, manifest.plugin_uuid, allowSpace, TERMINAL_RUN_PERMISSION, "exec", () => {
            forget(panelId);
            host.kill(panelId);
          });
          panels.set(panelId, { host, project_id: owner.project_id, forget: forgetAllow });
          claimed = true;
        },
        watch(panelId, host) {
          const entry = panels.get(panelId);
          if (!claimed || !entry) return;
          const stopWatching = host.whenGone(panelId, () => forget(panelId));
          // Already gone (the listener ran at once): nothing is left to hold.
          if (panels.get(panelId) === entry) panels.set(panelId, { host, project_id: owner.project_id, forget: () => { entry.forget(); stopWatching(); } });
        },
        abandon(panelId, attached) { if (claimed && !attached) forget(panelId); },
      };
      const { key, subject, title, program, directory } = request;
      return openTerminal({ home, owner, key, subject, title, program, check, hold,
        directory: () => terminalDirectory(home, directory, owner.project_id, ownerFiles, directory.root === "workspace"
          ? () => { check(); context.requireGrant(WORKSPACE_READ_PERMISSION); } : check) });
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
      check(); await scope.caller.beforeEffect(); check();
      forget(await closeTerminal(home, owner, input.key, check));
    },
  });
  return {
    client, live: () => [...panels].some(([id, { host }]) => host.alive(id)),
    dispose() {
      leave();
      for (const [id, { host }] of [...panels]) { forget(id); host.kill(id); }
    },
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

/** The folder a plugin names: the project's linked workspace, or its default working directory (from the catalog, read now), or the plugin's owner files. */
async function terminalDirectory(home: string, directory: PluginTerminalDirectory, projectId: string | null | undefined, ownerFiles: PluginOwnerFilesClient | undefined,
  check: () => void): Promise<string> {
  if (directory.root === "owner_files") {
    if (!ownerFiles) throw new ActionError("actions.forbidden", "Plugin did not declare owner files", { text_key: "common.error.forbidden" });
    return folderInside(ownerFiles.rootPath(), directory.path, check);
  }
  if (!projectId) throw new ActionError("actions.forbidden", "Terminal workspace requires a project", { text_key: "workbench.project.error.open-first" });
  return folderInside(await projectTerminalFolder(home, projectId, directory.workspace_id, check), directory.path, check);
}
