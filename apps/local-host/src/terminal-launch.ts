import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_NATIVE_ID_PATTERN, externalTool, externalToolIdsWith } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { localSearchPath, type MolisWorkPtyHost, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { pluginCatalogFor } from "./home-side.js";

/**
 * The one way this Home starts a terminal (117-10): a plugin's (`services.terminal`), the person's own in an Assistant conversation, and
 * an imported Character handed to its external tool. Each caller proves its own authority; what starts, where, with which variables and
 * under which record is decided here once.
 */

/** The coding runtimes a terminal can run by name (S-103 ⑤): the register's rows with a `terminal`, also read by onboarding and the Desktop launch. */
export const TERMINAL_RUNTIMES = externalToolIdsWith("terminal");
export type TerminalRuntime = (typeof TERMINAL_RUNTIMES)[number];

interface TerminalRuntimeRecipe {
  /** The command name, looked up on the platform's PATH. */
  command: string;
  /** The arguments that resume the runtime's own session. */
  resumeArgs: (sessionId: string) => string[];
}

/** A runtime session a terminal resumes: it becomes one argument of a recipe's resume arguments, so it passes the register's one rule for a native id. */
export function isTerminalSessionId(value: unknown): value is string {
  return typeof value === "string" && EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(value);
}

export function isTerminalRuntime(value: string): value is TerminalRuntime {
  return (TERMINAL_RUNTIMES as readonly string[]).includes(value);
}

/** The recipe of a runtime: its command name, its display name, and how it resumes a session. */
export function terminalRuntimeRecipe(runtime: TerminalRuntime): TerminalRuntimeRecipe & { title: string } {
  const tool = externalTool(runtime), argv: readonly string[] = tool.sessions.resume.argv;
  return { command: tool.terminal.command, resumeArgs: sessionId => argv.map(part => part === "{session_id}" ? sessionId : part), title: tool.display_name };
}

/** A bare command name the platform may look up on its PATH: no separator, no shell syntax. */
const COMMAND_NAME = /^[A-Za-z0-9._+-]{1,128}$/u;

/** How a terminal's program is written: an absolute path, or a bare name the platform looks up on its PATH. */
export function isTerminalCommand(command: string): boolean {
  return command.startsWith("/") || (COMMAND_NAME.test(command) && command !== "." && command !== "..");
}

/** The PATH terminals start with (the login shell's, read once per process): read before a catalog transaction, never inside one. */
export function terminalSearchPath(): Promise<string> {
  return localSearchPath();
}

/**
 * The absolute program for a command: an absolute path as given, or a bare name found on the platform's PATH. Anything else (a relative
 * path, a name with shell syntax) is refused; a name that is not on the PATH is unavailable.
 */
export function terminalCommandPath(command: string, searchPath: string): string {
  if (!isTerminalCommand(command)) throw new ActionError("actions.input_invalid", "Invalid terminal command", { text_key: "common.error.invalid" });
  if (command.startsWith("/")) return command;
  const found = resolveLocalExecutable(command, searchPath);
  if (!found) throw new ActionError("actions.unavailable", "Terminal command not found on PATH", { text_key: "workbench.runtime-host.error.command-missing", text_args: { command } });
  return found;
}

/**
 * The records of the terminals this Home starts, in the project catalog: one row per owner (a plugin's installation, or the platform part
 * that opened it), project (none for a Home call), person and key, under the panel id derived from those four. The folder is not kept (it is
 * resolved again on every start) and neither is whether the process runs (asked of the terminal host when listed). Aliases are the
 * runtime work contexts a terminal answers to, so the runtime's own session can be resumed in it.
 */
export function createTerminalPanelTables(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS terminal_panels (
      panel_id TEXT PRIMARY KEY,
      install_id TEXT NOT NULL,
      project_id TEXT REFERENCES projects(project_id),
      actor_id TEXT NOT NULL,
      key TEXT NOT NULL,
      subject TEXT,
      runtime TEXT NOT NULL,
      launch_command TEXT NOT NULL,
      launch_args TEXT NOT NULL,
      title TEXT NOT NULL,
      host_session_id TEXT,
      tab_index INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS terminal_panels_owner_idx
      ON terminal_panels(install_id, project_id, actor_id, subject, tab_index);
    CREATE TABLE IF NOT EXISTS terminal_panel_aliases (
      panel_id TEXT NOT NULL REFERENCES terminal_panels(panel_id) ON DELETE CASCADE,
      runtime_id TEXT NOT NULL,
      stable_work_context_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (runtime_id, stable_work_context_id)
    );
  `);
}

/** Whose terminal: the call's installation, project and person (never from input). */
export interface TerminalOwner { install_id: string; project_id: string | null; actor_id: string }

export interface TerminalPanelRecord extends TerminalOwner {
  panel_id: string;
  key: string;
  subject: string | null;
  /** A recipe id, or `command` for a program the plugin chose. */
  runtime: string;
  /** The command as the plugin named it (an absolute path or a bare name), resolved again on every start; a recipe's command name. */
  launch_command: string;
  launch_args: string[];
  title: string;
  host_session_id: string | null;
  tab_index: number;
  created_at: string;
  updated_at: string;
}

export interface TerminalPanelPorts {
  /** Binds the runtime work context to the project, so the runtime's calls from this terminal resolve to it. */
  bind(input: { runtime_id: string; stable_work_context_id: string; project_id: string; actor_id: string; cwd?: string }): void;
  appendProjectEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): void;
  now?: () => string;
}

/** The catalog's terminal records; every write runs inside the catalog's commit. */
export class TerminalPanels {
  private readonly now: () => string;

  constructor(private readonly db: SqliteDatabase, private readonly ports: TerminalPanelPorts) {
    this.now = ports.now ?? (() => new Date().toISOString());
  }

  get(panelId: string): TerminalPanelRecord | null {
    const row = this.db.prepare("SELECT * FROM terminal_panels WHERE panel_id = ?").get(panelId) as Record<string, unknown> | undefined;
    return row ? record(row) : null;
  }

  /** The owner's terminals, of one subject when given, in the order they were opened. */
  list(owner: TerminalOwner, subject?: string): TerminalPanelRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM terminal_panels
      WHERE install_id = ? AND project_id IS ? AND actor_id = ? AND (? IS NULL OR subject = ?)
      ORDER BY subject, tab_index, created_at, panel_id
    `).all(owner.install_id, owner.project_id, owner.actor_id, subject ?? null, subject ?? null) as Array<Record<string, unknown>>;
    return rows.map(record);
  }

  /** Every terminal of a project, whoever opened it: project deletion asks whether one still runs. */
  listIds(projectId: string): string[] {
    return (this.db.prepare("SELECT panel_id FROM terminal_panels WHERE project_id = ? ORDER BY panel_id").all(projectId) as Array<{ panel_id: string }>)
      .map(row => row.panel_id);
  }

  /**
   * Records a new terminal, with its own work context as an alias; in a project, binds that context and journals the opening. A runtime
   * session it starts by resuming is kept as its session; it answers to it once the runtime reports it.
   */
  insert(input: Omit<TerminalPanelRecord, "tab_index" | "created_at" | "updated_at" | "host_session_id"> & { host_session_id?: string | null }, cwd: string): TerminalPanelRecord {
    if (input.host_session_id != null && !isTerminalSessionId(input.host_session_id)) throw new ActionError("actions.input_invalid", "Invalid terminal session ID", { text_key: "common.error.invalid" });
    const now = this.now();
    const { tab_index } = this.db.prepare(`
      SELECT COALESCE(MAX(tab_index), -1) + 1 AS tab_index FROM terminal_panels
      WHERE install_id = ? AND project_id IS ? AND actor_id = ? AND subject IS ?
    `).get(input.install_id, input.project_id, input.actor_id, input.subject) as { tab_index: number };
    const row: TerminalPanelRecord = { ...input, host_session_id: input.host_session_id ?? null, tab_index: Number(tab_index), created_at: now, updated_at: now };
    this.db.prepare(`
      INSERT INTO terminal_panels (panel_id, install_id, project_id, actor_id, key, subject, runtime, launch_command, launch_args, title,
        host_session_id, tab_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.panel_id, row.install_id, row.project_id, row.actor_id, row.key, row.subject, row.runtime, row.launch_command,
      JSON.stringify(row.launch_args), row.title, row.host_session_id, row.tab_index, now, now);
    this.addAlias(row.panel_id, row.runtime, row.panel_id, now);
    if (row.project_id) {
      this.ports.bind({ runtime_id: row.runtime, stable_work_context_id: row.panel_id, project_id: row.project_id, actor_id: row.actor_id, cwd });
      this.ports.appendProjectEvent(row.project_id, "project.terminal_opened", row.actor_id,
        { panel_id: row.panel_id, install_id: row.install_id, subject: row.subject, runtime: row.runtime });
    }
    return row;
  }

  /** Forgets a terminal and its aliases; in a project, journals the closing. */
  remove(panel: TerminalPanelRecord): void {
    this.db.prepare("DELETE FROM terminal_panel_aliases WHERE panel_id = ?").run(panel.panel_id);
    this.db.prepare("DELETE FROM terminal_panels WHERE panel_id = ?").run(panel.panel_id);
    if (panel.project_id) this.ports.appendProjectEvent(panel.project_id, "project.terminal_closed", panel.actor_id,
      { panel_id: panel.panel_id, install_id: panel.install_id, subject: panel.subject, runtime: panel.runtime });
  }

  /**
   * The runtime reported its own session for a terminal: keep it, so the terminal resumes it when it starts again, and answer to it as a
   * work context of the same project.
   */
  aliasSession(input: { panel_id: string; runtime_id: string; host_session_id: string }): TerminalPanelRecord {
    const current = this.get(input.panel_id.trim());
    if (!current) throw new ActionError("actions.missing", "Terminal panel not found", { text_key: "workbench.plugin-terminal.error.not-found" });
    const session = input.host_session_id.trim(), runtime = input.runtime_id.trim();
    if (!session || !runtime) throw new ActionError("actions.input_invalid", "Terminal alias requires runtime and session IDs", { text_key: "common.error.invalid" });
    if (!isTerminalSessionId(session)) return current;
    const now = this.now();
    this.addAlias(current.panel_id, runtime, session, now);
    // The session is the person's who opened the terminal, as its own work context is.
    if (current.project_id) this.ports.bind({ runtime_id: runtime, stable_work_context_id: session, project_id: current.project_id, actor_id: current.actor_id });
    // Even an unchanged valid session must restore its alias and project binding.
    if (current.host_session_id === session) return current;
    this.db.prepare("UPDATE terminal_panels SET host_session_id = ?, updated_at = ? WHERE panel_id = ?").run(session, now, current.panel_id);
    return { ...current, host_session_id: session, updated_at: now };
  }

  deleteForProject(projectId: string): void {
    this.db.prepare("DELETE FROM terminal_panel_aliases WHERE panel_id IN (SELECT panel_id FROM terminal_panels WHERE project_id = ?)").run(projectId);
    this.db.prepare("DELETE FROM terminal_panels WHERE project_id = ?").run(projectId);
  }

  private addAlias(panelId: string, runtimeId: string, workContextId: string, createdAt: string): void {
    this.db.prepare(`
      INSERT INTO terminal_panel_aliases (panel_id, runtime_id, stable_work_context_id, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(runtime_id, stable_work_context_id) DO UPDATE SET panel_id = excluded.panel_id
    `).run(panelId, runtimeId, workContextId, createdAt);
  }
}

function record(row: Record<string, unknown>): TerminalPanelRecord {
  const storedArgs = String(row.launch_args);
  let args: unknown;
  try {
    args = JSON.parse(storedArgs);
  } catch {
    args = null;
  }
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) throw new ActionError("actions.execution_failed", "Invalid stored terminal launch arguments", { text_key: "common.error.internal" });
  return {
    panel_id: String(row.panel_id), install_id: String(row.install_id), project_id: row.project_id == null ? null : String(row.project_id),
    actor_id: String(row.actor_id), key: String(row.key), subject: row.subject == null ? null : String(row.subject), runtime: String(row.runtime),
    launch_command: String(row.launch_command), launch_args: args, title: String(row.title),
    host_session_id: row.host_session_id == null ? null : String(row.host_session_id), tab_index: Number(row.tab_index),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
  };
}

export interface TerminalHostBinding { readonly host: MolisWorkPtyHost; readonly webUrl: () => string }
const hosts = homeBinding<TerminalHostBinding>("terminal-host");
/** The runtime id a terminal running a program the plugin chose is recorded and bound under. */
const COMMAND_RUNTIME = "command";

/** The same PTY host that serves page attachments; a second process is never created here. `webUrl` is the server's own origin. */
export function bindTerminalHost(home: string, host: MolisWorkPtyHost, options: { webUrl: () => string }): () => void {
  if (hosts.get(home)) throw new ActionError("actions.unavailable", "A terminal host is already bound to this Home", { text_key: "common.error.unavailable" });
  return hosts.bind(home, { host, webUrl: options.webUrl });
}

/** What a terminal runs: a platform recipe (resuming the runtime's own session when named), a tool already found on this machine, or a command. */
export type TerminalProgram =
  | { readonly runtime: TerminalRuntime; readonly session?: string }
  | { readonly tool: string; readonly executable: string; readonly args: readonly string[] }
  | { readonly command: string; readonly args: readonly string[] };

/** The panel id: derived from whose terminal it is and its key, so one plugin's key never names another's terminal. */
export function terminalPanelId(owner: TerminalOwner, key: string): string {
  const identity = [owner.install_id, owner.project_id, owner.actor_id, key];
  return "plugin-" + createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32);
}

export function terminalHost(home: string): TerminalHostBinding {
  const binding = hosts.get(home);
  if (!binding) throw new ActionError("actions.unavailable", "Terminal host is not bound", { text_key: "common.error.unavailable" });
  return binding;
}

function catalogFor(home: string) {
  const catalog = pluginCatalogFor(home);
  if (!catalog) throw new ActionError("actions.unavailable", "Project catalog is unavailable", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
  return catalog;
}

/** One projection for catalog failures from open, list, close and their directory reads. Revocation always wins. */
export async function withTerminalCatalog<T>(home: string, check: () => void,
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
function sameProgram(record: TerminalPanelRecord, program: TerminalProgram): boolean {
  if ("runtime" in program) return record.runtime === program.runtime && (program.session === undefined || program.session === record.host_session_id);
  const [runtime, command] = "tool" in program ? [program.tool, program.executable] : [COMMAND_RUNTIME, program.command];
  return record.runtime === runtime && record.launch_command === command
    && record.launch_args.length === program.args.length && record.launch_args.every((arg, index) => arg === program.args[index]);
}

/**
 * What starts: a recipe's command on the platform's PATH (with the recipe's resume arguments for the session the runtime reported, or the
 * one the first start named), or the plugin's command and arguments. What is recorded is the program as named, resolved again on every start.
 */
function terminalLaunch(program: TerminalProgram, existing: TerminalPanelRecord | null, searchPath: string) {
  if ("runtime" in program) {
    const recipe = terminalRuntimeRecipe(program.runtime);
    const recorded = existing ? existing.host_session_id : program.session ?? null;
    // Checked again on the way out: a recorded session that is not one (it never should be) starts a new session, with a line that says so.
    const session = recorded !== null && isTerminalSessionId(recorded) ? recorded : null;
    if (recorded !== null && session === null) hostLog.warn("terminal", "session_not_resumed", new ActionError("actions.input_invalid", "Invalid recorded terminal session", { text_key: "common.error.invalid" }));
    return { runtime: program.runtime as string, stored: recipe.command, storedArgs: [] as readonly string[], title: recipe.title, session,
      path: terminalCommandPath(recipe.command, searchPath), args: session ? recipe.resumeArgs(session) : [] };
  }
  if ("tool" in program) return { runtime: program.tool, stored: program.executable, storedArgs: program.args, title: basename(program.executable), session: null,
    path: terminalCommandPath(program.executable, searchPath), args: program.args };
  return { runtime: COMMAND_RUNTIME, stored: program.command, storedArgs: program.args, title: basename(program.command), session: null,
    path: terminalCommandPath(program.command, searchPath), args: program.args };
}

/** The platform's variables for a terminal: the runtime in it reaches this Home's MCP as this terminal's work context. */
function terminalEnvironment(input: { home: string; record: TerminalPanelRecord; webUrl: string }): Record<string, string> {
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


/** Keeps a running terminal tied to the authority it was opened on; a caller whose authority cannot be taken back has none. */
export interface TerminalHold {
  /** Asked in the same synchronous step as the start or the attach, right before it. */
  claim(panelId: string, host: MolisWorkPtyHost): void;
  /** The process is running: let go when it is gone. */
  watch(panelId: string, host: MolisWorkPtyHost): void;
  /** The open did not land. `attached`: it only joined a terminal that was already running, which keeps its hold. */
  abandon(panelId: string, attached: boolean): void;
}

export interface TerminalOpen {
  readonly home: string;
  readonly owner: TerminalOwner;
  readonly key: string;
  readonly subject: string | null;
  readonly title: string | undefined;
  readonly program: TerminalProgram;
  /** The folder, resolved under the caller's own rules (`projectTerminalFolder`, `folderInside`). */
  directory(): Promise<string>;
  /** The caller's authority, asked after every wait: it throws once it is gone. */
  check(): void;
  readonly hold?: TerminalHold;
}

/** Opens the terminal of `owner` and `key`: attached while it runs, started (again, with the program it was recorded with) when it does not. */
export async function openTerminal(open: TerminalOpen): Promise<{ panelId: string; started: boolean }> {
  const { home, owner, check, hold, program, subject } = open;
  const cwd = await open.directory();
  const { host, webUrl } = terminalHost(home), panelId = terminalPanelId(owner, open.key);
  const searchPath = await terminalSearchPath();
  check();
  let attached = false, spawned = false;
  try {
    const started = await withTerminalCatalog(home, check, projects => projects.commit(() => {
      // Everything below is one transaction: a call stopped here (revoked, cancelled, stopped) leaves no record and starts nothing.
      const projectOpen = () => { if (owner.project_id) { projects.getProject(owner.project_id); assertPassiveProjectAvailable(home, owner.project_id); } };
      check();
      projectOpen();
      const existing = projects.terminalPanels.get(panelId);
      // A key stays with what it was opened for, running or not: another subject neither starts nor attaches it.
      if (existing && existing.subject !== subject) throw new ActionError("actions.conflict", "Terminal key belongs to a different subject", { text_key: "workbench.plugin-terminal.error.other-subject" });
      // A running terminal is attached as it is; one started again keeps the program it was recorded with.
      if (existing && host.alive(panelId)) { hold?.claim(panelId, host); attached = true; hold?.watch(panelId, host); return false; }
      if (existing && !sameProgram(existing, program)) throw new ActionError("actions.conflict", "Terminal key is bound to a different program", { text_key: "workbench.plugin-terminal.error.other-program" });
      const launch = terminalLaunch(program, existing, searchPath);
      const record = existing ?? projects.terminalPanels.insert({
        ...owner, panel_id: panelId, key: open.key, subject, runtime: launch.runtime, launch_command: launch.stored,
        launch_args: [...launch.storedArgs], title: open.title ?? launch.title, host_session_id: launch.session,
      }, cwd);
      check();
      projectOpen();
      const env = terminalEnvironment({ home, record, webUrl: webUrl() });
      hold?.claim(panelId, host);
      host.spawn({ panelId, command: launch.path, args: [...launch.args], cwd, env });
      spawned = true;
      // Authority taken back while the program was starting had nothing yet to end: asked again, it refuses this open.
      check();
      hold?.watch(panelId, host);
      return true;
    }));
    return { panelId, started };
  } catch (error) {
    // The open did not land: what this call held is let go, and what it started stops, so no terminal runs without its record (C-09).
    hold?.abandon(panelId, attached);
    if (spawned) host.kill(panelId);
    throw error;
  }
}

/** Ends a terminal and forgets its record; one never recorded is missing. */
export async function closeTerminal(home: string, owner: TerminalOwner, key: string, check: () => void): Promise<string> {
  const panelId = terminalPanelId(owner, key), { host } = terminalHost(home);
  await withTerminalCatalog(home, check, projects => projects.commit(() => {
    check();
    const record = projects.terminalPanels.get(panelId);
    if (!record) throw new ActionError("actions.missing", "Terminal record not found", { text_key: "workbench.plugin-terminal.error.not-found" });
    host.kill(panelId);
    projects.terminalPanels.remove(record);
  }));
  return panelId;
}

/**
 * The project's folder a terminal opens in: the linked workspace named, or the default directory when none is (SSC-17). One the person set
 * read-only is read, never run in (S-directory-read-only); a default location not made yet is made here, after its checks (SSC-24).
 */
export async function projectTerminalFolder(home: string, projectId: string, workspaceId: string | undefined, check: () => void): Promise<string> {
  check();
  const linked = await withTerminalCatalog(home, check, projects => {
    const directories = projects.projectDirectories(projectId).directories;
    const folder = workspaceId === undefined ? directories.find(item => item.default) : directories.find(item => item.workspace_id === workspaceId);
    return folder ? projects.prepareWorkspaceDirectory(projectId, folder.workspace_id, "write").path : undefined;
  });
  check();
  if (linked) return linked;
  throw workspaceId === undefined ? new ActionError("actions.unavailable", "Project has no default workspace", { text_key: "workbench.plugin-reviews.error.no-default" })
    : new ActionError("actions.forbidden", "Workspace is not linked to this project", { text_key: "workbench.knowledge.error.directory-detached" });
}

/**
 * `path` inside `rootPath`, resolved: its real path must stay inside the root's real path and be a directory. Authority is checked again
 * after every wait. A link swapped into the path between this check and the spawn is not caught (S-103 does not cover it); the spawn uses
 * the resolved folder.
 */
export async function folderInside(rootPath: string, path: string | undefined, check: () => void): Promise<string> {
  const missing = (error: unknown) => {
    if (error instanceof ActionError) throw error;
    throw new ActionError("actions.input_invalid", "Terminal working directory not found", { text_key: "workbench.projects.error.directory-not-found" });
  };
  const root = await realpath(rootPath).catch(missing); check();
  const target = await realpath(join(root, path ?? ".")).catch(missing); check();
  const inside = relative(root, target);
  if (inside === ".." || inside.startsWith("../") || isAbsolute(inside)) throw new ActionError("actions.forbidden", "Terminal working directory escapes its root", { text_key: "workbench.plugin-terminal.error.outside-folder" });
  // The terminal host trims the folder it is given: `<root>/sub ` would run in `<root>/sub`, which may be a link out of the root.
  if (target !== target.trim()) throw new ActionError("actions.input_invalid", "Terminal working directory has leading or trailing whitespace", { text_key: "workbench.plugin-terminal.error.folder-name" });
  const folder = await stat(target).catch(missing); check();
  if (!folder.isDirectory()) throw new ActionError("actions.input_invalid", "Terminal working path is not a directory", { text_key: "workbench.plugin-terminal.error.not-a-folder" });
  return target;
}
