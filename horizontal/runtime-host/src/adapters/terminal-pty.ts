import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { absoluteSearchPath, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import type {
  PtyHostHandlers,
  PtySpawnRequest,
  PtySpawnResult,
} from "@molis-ai/molis-work-contracts/services/runtime-host";

import { isExecutableFile, LOCAL_SEARCH_PATH_SYNTAX, resolveLocalExecutable } from "../local-executable.js";

export type { PtyHostHandlers, PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";

// ---- terminal & login shell environment -------------------------------------------------------------------------------------------

const UNIX_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * A terminal's clean table, which is not C-06's list: it keeps what the Host application itself was started from out of terminals, and a
 * caller's overlay goes through all of it.
 *
 * The Host application's own environment: the editor, CI runner or Electron shell it runs in, and macOS's launch marks.
 */
const HOST_APPLICATION_KEYS = new Set(["CI", "CONTINUOUS_INTEGRATION", "XPC_SERVICE_NAME", "__CFBundleIdentifier"]);
const HOST_APPLICATION_PREFIXES = ["VSCODE_", "CURSOR_", "ELECTRON_", "__NEXT"] as const;
/** The JavaScript runtime and package manager families the Host runs on (`NODE_PATH`, `NPM_CONFIG_REGISTRY`, `BUN_INSTALL`…). */
const RUNTIME_FAMILY_PREFIXES = ["NODE_", "NPM_", "BUN_", "DENO_", "VITE_", "COMPOSER_"] as const;
/**
 * The names C-06's spec line calls ordinary development variables that must stop being dropped (`specs/slimming-and-unified-permissions/spec.md`
 * line 51). They are the person's own: a terminal carries them from the person's login environment (`CLAUDECODE` included), and a caller
 * still cannot hand them in — `CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `PNPM_CONFIG_*` point the programs that read them at code they run.
 */
const PERSONS_DEVELOPMENT_PREFIXES = ["CLAUDE", "CODEX_", "PNPM_"] as const;
const PERSONS_DEVELOPMENT_NAMES = new Set(["NODE_EXTRA_CA_CERTS"]);

function isTerminalExcludedKey(key: string): boolean {
  if (HOST_APPLICATION_KEYS.has(key) || key.startsWith("__CURSOR")) return true;
  const upper = key.toUpperCase();
  return [...HOST_APPLICATION_PREFIXES, ...RUNTIME_FAMILY_PREFIXES, ...PERSONS_DEVELOPMENT_PREFIXES].some((prefix) => upper.startsWith(prefix));
}

function isPersonsDevelopmentKey(key: string): boolean {
  const upper = key.toUpperCase();
  return PERSONS_DEVELOPMENT_NAMES.has(upper) || PERSONS_DEVELOPMENT_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

let cachedLoginEnv: Record<string, string> | null = null;
let pendingLoginEnv: Promise<Record<string, string> | null> | null = null;

function parseNulEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const chunk of raw.split("\0")) {
    if (!chunk) continue;
    const separator = chunk.indexOf("=");
    if (separator <= 0) continue;
    env[chunk.slice(0, separator)] = chunk.slice(separator + 1);
  }
  return env;
}

const FALLBACK_LOGIN_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh"] as const;

/** Resolves an absolute, executable login shell (`SHELL` first, then standard Unix shells) so Linux hosts without `/bin/zsh` work cleanly. */
export function resolveLoginShell(configured: string | undefined = process.env.SHELL, exists: (candidate: string) => boolean = isExecutableFile): string {
  const trimmed = configured?.trim();
  for (const candidate of [trimmed, ...FALLBACK_LOGIN_SHELLS]) {
    if (candidate && path.isAbsolute(candidate) && exists(candidate)) return candidate;
  }
  return "/bin/sh";
}

function loginProbeEnvironment(shell: string): NodeJS.ProcessEnv {
  const username = os.userInfo().username;
  return {
    HOME: os.homedir(),
    USER: username,
    LOGNAME: username,
    SHELL: shell,
    TERM: "dumb",
    PATH: UNIX_PATH,
    LANG: process.env.LANG?.trim() || "C.UTF-8",
  };
}

/**
 * Reads the person's login shell environment once, off the Host's thread: a success is kept for the process, a failure (no shell, a slow
 * profile, a non-zero exit) is not, so the next terminal tries again instead of living with an empty environment until restart.
 */
function loadLoginShellEnvironment(): Promise<Record<string, string> | null> {
  if (cachedLoginEnv) return Promise.resolve(cachedLoginEnv);
  pendingLoginEnv ??= new Promise<Record<string, string> | null>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const shell = resolveLoginShell();
    const child = spawn(shell, ["-l", "-c", "env -0"], { env: loginProbeEnvironment(shell), stdio: ["ignore", "pipe", "ignore"], timeout: 8000 });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 && size > 0 && size <= 1024 * 1024 ? parseNulEnv(Buffer.concat(chunks).toString("utf8")) : null));
  }).then((env) => {
    pendingLoginEnv = null;
    if (env) cachedLoginEnv = env;
    return env;
  });
  return pendingLoginEnv;
}

function loginShellEnvironment(): Record<string, string> {
  if (!cachedLoginEnv) void loadLoginShellEnvironment();
  return cachedLoginEnv ?? {};
}

function isInsideDirectory(root: string, target: string): boolean {
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync.native(path.resolve(root));
    realTarget = fs.realpathSync.native(path.resolve(target));
  } catch {
    return false;
  }
  const relative = path.relative(realRoot, realTarget);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function nvmBinDirectory(): string | undefined {
  const home = os.homedir();
  const nvmDir = process.env.NVM_DIR?.trim() || path.join(home, ".nvm");
  const resolved = resolveNvmBinDirectory(nvmDir, process.env.NVM_BIN?.trim());
  return resolved && isInsideDirectory(home, resolved) ? resolved : undefined;
}

export function resolveNvmBinDirectory(nvmDir: string, nvmBin?: string): string | undefined {
  const root = path.resolve(nvmDir);
  const fromEnv = nvmBin?.trim();
  const candidates = [fromEnv ? path.resolve(fromEnv) : undefined, ...nvmAliasBinDirectories(root)];
  for (const directory of candidates) {
    if (directory && isExecutableFile(path.join(directory, "node"))) return directory;
  }
  return undefined;
}

function nvmAliasBinDirectories(nvmDir: string): string[] {
  let alias = "";
  try {
    alias = fs.readFileSync(path.join(nvmDir, "alias", "default"), "utf8").trim();
  } catch {
    return [];
  }
  const version = resolveNvmAliasValue(nvmDir, alias);
  if (!version) return [];
  const release = version.startsWith("v") ? version : `v${version}`;
  const versionsRoot = path.join(nvmDir, "versions", "node");
  const exact = path.join(versionsRoot, release, "bin");
  const matches: string[] = [];
  try {
    for (const name of fs.readdirSync(versionsRoot)) {
      if (nvmVersionNameMatches(name, release)) matches.push(name);
    }
  } catch {
    return [exact];
  }
  matches.sort(compareNodeVersionNames);
  return [exact, ...matches.map((name) => path.join(versionsRoot, name, "bin"))];
}

function nvmVersionNameMatches(name: string, release: string): boolean {
  if (name === release) return true;
  const wanted = parseNodeVersion(release);
  const got = parseNodeVersion(name);
  if (!wanted || !got) return false;
  if (wanted.minor == null) return got.major === wanted.major;
  if (wanted.patch == null) return got.major === wanted.major && got.minor === wanted.minor;
  return got.major === wanted.major && got.minor === wanted.minor && got.patch === wanted.patch;
}

function parseNodeVersion(value: string): { major: number; minor?: number; patch?: number } | undefined {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: match[2] == null ? undefined : Number(match[2]),
    patch: match[3] == null ? undefined : Number(match[3]),
  };
}

function resolveNvmAliasValue(nvmDir: string, raw: string): string {
  let current = raw.trim();
  const seen = new Set<string>();
  while (true) {
    if (!current || seen.has(current)) return "";
    seen.add(current);
    const aliasFile = path.join(nvmDir, "alias", ...current.split("/"));
    try {
      const next = fs.readFileSync(aliasFile, "utf8").trim();
      if (!next) return "";
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function compareNodeVersionNames(left: string, right: string): number {
  const a = left.replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = right.replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (b[index] ?? 0) - (a[index] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

function hostNodeBinDirectory(): string | undefined {
  const name = path.basename(process.execPath).toLowerCase();
  if ((name !== "node" && name !== "node.exe") || !isExecutableFile(process.execPath)) return undefined;
  return path.dirname(process.execPath);
}

function searchPathDelimiter(platform: NodeJS.Platform = process.platform): string {
  return platform === process.platform ? LOCAL_SEARCH_PATH_SYNTAX.delimiter : platform === "win32" ? ";" : ":";
}

function userToolchainPath(platform: NodeJS.Platform = process.platform): string {
  return mergePath(
    searchPathDelimiter(platform),
    platform === "win32",
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".grok", "bin"),
    nvmBinDirectory(),
    hostNodeBinDirectory(),
    ...(platform === "win32" ? [] : ["/opt/homebrew/bin", "/opt/homebrew/sbin"]),
    path.join(os.homedir(), ".cargo", "bin"),
  );
}

function mergePath(delimiter: string, caseInsensitive: boolean, ...parts: Array<string | undefined>): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const directory of part.split(delimiter)) {
      if (!directory) continue;
      const key = caseInsensitive ? directory.toLowerCase() : directory;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(directory);
    }
  }
  return merged.join(delimiter);
}

/**
 * The one search path the Home finds the local programs it starts on: a terminal's (the person's toolchains, login PATH, system), without
 * `.`, empty or relative entries (C-06). It waits for the login environment's read, so a program only the login `PATH` reaches
 * (`~/.bun/bin/claude`) is found right after a cold start too; a read that failed leaves the toolchain and system directories, and the next
 * lookup reads again. What the person types in a terminal is not looked up here: the terminal's own `PATH` is theirs, as they set it.
 */
export async function localSearchPath(): Promise<string> {
  await loadLoginShellEnvironment();
  return absoluteSearchPath(buildPtyEnvironment().PATH ?? "", LOCAL_SEARCH_PATH_SYNTAX);
}

/**
 * Pins the directories the Host searches for the programs it finds on the person's behalf (local tools, official CLIs, external
 * sessions), replacing its `PATH` and the Home's: for an isolated trial or a test that must not meet this machine's tools.
 */
export const HOST_SEARCH_PATH_ENV = "MOLIS_WORK_LOCAL_TOOLS_PATH";

/**
 * The search path for the clients the Host starts for a service or a tool (official CLIs, external sessions): the Host's own `PATH`
 * (`hostPath`) first, then {@link localSearchPath}, absolute entries only (C-06), unless {@link HOST_SEARCH_PATH_ENV} pins it. A desktop
 * Host opened from Finder has a short `PATH`; the Home's part still reaches a client installed with Homebrew or only on the login `PATH`.
 * It waits for the login environment's read, as {@link localSearchPath} does.
 */
export async function hostSearchPath(hostPath: string = process.env.PATH ?? ""): Promise<string> {
  if (process.env[HOST_SEARCH_PATH_ENV] === undefined) await loadLoginShellEnvironment();
  return hostSearchPathNow(hostPath);
}

/**
 * {@link hostSearchPath} without waiting, for a status read that cannot wait (a page listing what this machine has): before the login
 * environment is read it has the toolchain and system directories, and the read is started for the next call.
 */
export function hostSearchPathNow(hostPath: string = process.env.PATH ?? ""): string {
  const listed = process.env[HOST_SEARCH_PATH_ENV] ?? [hostPath, buildPtyEnvironment().PATH ?? ""].join(path.delimiter);
  return absoluteSearchPath(listed, LOCAL_SEARCH_PATH_SYNTAX);
}

/**
 * A terminal's environment: the person's login shell environment (`login`, read once by default) as it is, except the terminal's clean
 * table (the person's development variables of spec line 51 excepted) and Molis Work's own variables, and the caller's `overlay`, which
 * goes through the whole clean table and C-06's list (a plugin or the assistant cannot hand a terminal a variable that runs code at start).
 */
export function buildPtyEnvironment(
  overlay: Record<string, string> = {},
  login: Record<string, string> = loginShellEnvironment(),
  options?: { readonly platform?: NodeJS.Platform },
): Record<string, string> {
  const platform = options?.platform ?? process.platform;
  const isWindows = platform === "win32";
  const delimiter = searchPathDelimiter(platform);
  const syntax = platform === process.platform ? LOCAL_SEARCH_PATH_SYNTAX : { delimiter };
  const env: Record<string, string> = {};
  const loginPaths: string[] = [];
  for (const [key, value] of Object.entries(login)) {
    if (key.toUpperCase() === "PATH") {
      loginPaths.push(value);
      continue;
    }
    // A terminal's Molis Work variables come only from its caller's overlay: those the person's login shell configuration exports
    // (a `MOLIS_WORK_ENCRYPTION_KEY`, a secret backend, test switches) are not carried in (S-103).
    if (!key.startsWith("MOLIS_WORK_") && (isPersonsDevelopmentKey(key) || !isTerminalExcludedKey(key))) env[key] = value;
  }
  env.HOME ||= os.homedir();
  env.USER ||= os.userInfo().username;
  env.LOGNAME ||= env.USER;
  env.SHELL ||= resolveLoginShell();
  // Without a language a shell takes typed text for bytes, and drops or garbles every character that is not ASCII.
  env.LANG ||= process.env.LANG?.trim() || "C.UTF-8";
  env.PATH = mergePath(delimiter, isWindows, userToolchainPath(platform), ...loginPaths, isWindows ? undefined : UNIX_PATH);
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  const sshAuthSock = process.env.SSH_AUTH_SOCK?.trim();
  if (sshAuthSock && !sshAuthSock.includes("cursor-sandbox")) env.SSH_AUTH_SOCK = sshAuthSock;
  const tmpdir = process.env.TMPDIR?.trim();
  if (tmpdir && !/cursor-sandbox/i.test(tmpdir)) env.TMPDIR = tmpdir;
  delete env.TERM_PROGRAM;
  delete env.TERM_PROGRAM_VERSION;
  delete env.PWD;
  delete env.OLDPWD;
  for (const [key, value] of Object.entries(overlay)) {
    if (isStartupCodeVariable(key) || isTerminalExcludedKey(key)) continue;
    // A caller's search path keeps only absolute entries, as the login one is merged above (C-06).
    if (key.toUpperCase() === "PATH") env.PATH = absoluteSearchPath(value, syntax);
    else env[key] = value;
  }
  return env;
}

// ---- PTY host lifecycle -----------------------------------------------------------------------------------------------------------

// A rolling in-memory preview for reattaching clients. Never truncate the live terminal stream.
const REPLAY_LIMIT = 200_000;
const FORCE_KILL_GRACE_MS = 2_000;

// Keep the compile-time surface local so builds also work without the optional package.
export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
  resize(cols: number, rows: number): void;
  write(data: string): void;
  kill(signal?: string): void;
}

export interface NodePty {
  spawn(command: string, args: string[], options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: NodeJS.ProcessEnv;
  }): PtyProcess;
}

const require = createRequire(import.meta.url);
let cachedNodePty: NodePty | Error | undefined;

/**
 * The Home's one node-pty loader: every PTY it starts (work terminals, CLI logins) comes from here, so on macOS the package's
 * spawn-helper is made executable before the first spawn. Throws the same readable error each time when the native module is missing.
 */
export function loadNodePty(): NodePty {
  if (cachedNodePty instanceof Error) throw cachedNodePty;
  if (cachedNodePty) return cachedNodePty;
  try {
    const nodePty: NodePty = require("node-pty");
    ensureMacosSpawnHelperExecutable();
    cachedNodePty = nodePty;
    return nodePty;
  } catch (cause) {
    cachedNodePty = new ActionError(
      "actions.unavailable",
      "Failed to load node-pty",
      { text_key: "workbench.runtime-host.error.terminal-unavailable", cause },
    );
    throw cachedNodePty;
  }
}

export function isPtyNativeAvailable(): ActionAvailability {
  try {
    loadNodePty();
    return { available: true };
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    return { available: false, code: error.code, reason: error.message, text_key: error.text_key };
  }
}

function ensureMacosSpawnHelperExecutable(): void {
  if (process.platform !== "darwin") return;
  let ptyRoot: string;
  try {
    ptyRoot = path.dirname(require.resolve("node-pty/package.json"));
  } catch {
    return;
  }
  const helpers = [
    path.join(ptyRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    path.join(ptyRoot, "build", "Release", "spawn-helper"),
  ];
  for (const helper of helpers) {
    try {
      const stat = fs.statSync(helper);
      if (!stat.isFile()) continue;
      if ((stat.mode & 0o111) === 0) fs.chmodSync(helper, 0o755);
    } catch {
      // Prebuild vs source layouts differ; spawn will fail later if the helper is missing.
    }
  }
}

function signalPtyProcess(session: PtyProcess, force: boolean): void {
  const pid = session.pid;
  if (typeof pid === "number" && pid > 1 && process.platform !== "win32") {
    const targets: Array<[number, NodeJS.Signals]> = force
      ? [[-pid, "SIGKILL"], [pid, "SIGKILL"]]
      : [[-pid, "SIGHUP"], [-pid, "SIGTERM"]];
    for (const [target, signal] of targets) {
      try { process.kill(target, signal); } catch { /* Process group leader or process may already have exited. */ }
    }
  }
  try {
    session.kill(force ? "SIGKILL" : undefined);
  } catch {
    // Process may already have exited.
  }
}

/** Follows one running terminal on this Host: what it prints and the size it prints at. */
export interface PtyFollower { print(data: string): void; resize(cols: number, rows: number): void }

function clipReplay(value: string): string {
  const start = value.length - REPLAY_LIMIT;
  if (start <= 0) return value;
  const code = value.charCodeAt(start);
  return value.slice(code >= 0xdc00 && code <= 0xdfff ? start + 1 : start);
}

export class MolisWorkPtyHost {
  private readonly sessions = new Map<string, PtyProcess>();
  private readonly replay = new Map<string, string>();
  private readonly sizes = new Map<string, { cols: number; rows: number }>();
  private readonly followers = new Map<string, Set<PtyFollower>>();
  private readonly dying = new Map<PtyProcess, ReturnType<typeof setTimeout>>();
  private readonly goneWatchers = new Map<string, Set<() => void>>();

  /** The Host starts its terminals here, so the login shell environment is read now, in the background, before the first one opens. */
  constructor(private readonly handlers: PtyHostHandlers) {
    void loadLoginShellEnvironment();
  }

  alive(panelId: string): boolean {
    return this.sessions.has(panelId);
  }

  /**
   * Whether anything besides `shell`, the program it was started with, is on a running terminal: in front, stopped or in the background. After
   * `exec` another program stands in the shell's own place, so its name is looked at too. Not noticed: what the shell does all by itself (a loop
   * of builtins) and a script for the same shell started with `exec`. What cannot be read counts as running, so the person is asked.
   */
  async busy(panelId: string, shell: string): Promise<boolean> {
    const session = this.sessions.get(panelId);
    if (!session) return false;
    const read = async (...args: string[]) => (await promisify(execFile)("/bin/ps", args, { env: { LC_ALL: "C" }, timeout: 5_000 })).stdout.trim();
    try {
      const [, own, front, tty, name] = /^(\d+)\s+(-?\d+)\s+(\S+)\s+(.+)$/u.exec(await read("-o", "pgid=,tpgid=,tty=,comm=", "-p", String(session.pid))) ?? [];
      // Another process group in front counts by itself: some systems do not list another user's programs (`sudo`).
      return !tty || !name || own !== front || path.basename(name).replace(/^-/u, "") !== path.basename(shell) || await read("-o", "pid=", "-t", tty) !== String(session.pid);
    } catch { return true; }
  }

  /**
   * Follow a running terminal from here on, until its process is gone. `follower` is made for the terminal's size now, and first given the kept
   * end of what it printed before. `stop` ends it earlier. Null when no process runs.
   */
  follow<T extends PtyFollower>(panelId: string, make: (cols: number, rows: number) => T): { readonly follower: T; stop(): void } | null {
    const size = this.sizes.get(panelId);
    if (!size || !this.sessions.has(panelId)) return null;
    const follower = make(size.cols, size.rows), replay = this.replay.get(panelId), followers = this.followers.get(panelId) ?? new Set();
    if (replay) follower.print(replay);
    this.followers.set(panelId, followers.add(follower));
    return { follower, stop: () => { followers.delete(follower); } };
  }

  /**
   * `listener` is called once when this panel's running process is gone: it exited on its own or was killed. A panel with no running
   * process is gone already, so it is called at once. The returned function stops listening; calling it more than once is harmless.
   */
  whenGone(panelId: string, listener: () => void): () => void {
    if (!this.sessions.has(panelId)) {
      listener();
      return () => {};
    }
    const watchers = this.goneWatchers.get(panelId) ?? new Set<() => void>();
    watchers.add(listener);
    this.goneWatchers.set(panelId, watchers);
    return () => {
      watchers.delete(listener);
      if (watchers.size === 0 && this.goneWatchers.get(panelId) === watchers) this.goneWatchers.delete(panelId);
    };
  }

  private gone(panelId: string): void {
    const watchers = this.goneWatchers.get(panelId);
    if (!watchers) return;
    this.goneWatchers.delete(panelId);
    for (const listener of watchers) {
      try {
        listener();
      } catch {
        // One listener's failure does not keep the others from hearing it.
      }
    }
  }

  spawn(request: PtySpawnRequest): PtySpawnResult {
    const cols = Math.max(20, Math.floor(request.cols ?? 80));
    const rows = Math.max(8, Math.floor(request.rows ?? 24));
    const existing = this.sessions.get(request.panelId);
    if (existing) {
      existing.resize(cols, rows);
      this.sized(request.panelId, cols, rows);
      return { attached: true, started: false, replay: this.replay.get(request.panelId) ?? "" };
    }
    if (request.attachOnly) return { attached: false, started: false, replay: "" };
    const commandName = request.command?.trim();
    if (!commandName) throw new ActionError("actions.input_invalid", "Terminal launch command is missing", { text_key: "workbench.runtime-host.error.command-required" });
    const cwd = request.cwd?.trim() ?? "";
    if (!cwd) throw new ActionError("actions.unavailable", "Terminal requires a project working directory", { text_key: "workbench.runtime-host.error.directory-required" });
    const env = buildPtyEnvironment(request.env ?? {});
    env.PWD = cwd;
    delete env.OLDPWD;
    const command = resolveLocalExecutable(commandName, env.PATH);
    if (!command) throw new ActionError("actions.unavailable", "Terminal command not found", { text_key: "workbench.runtime-host.error.command-missing", text_args: { command: commandName } });
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new ActionError("actions.missing", "Terminal working directory does not exist", { text_key: "workbench.runtime-host.error.directory-missing", text_args: { folder: cwd } });
    }
    const proc = loadNodePty().spawn(command, request.args ?? [], {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env,
    });
    this.replay.set(request.panelId, "");
    this.sizes.set(request.panelId, { cols, rows });
    proc.onData((data) => {
      if (this.sessions.get(request.panelId) !== proc) return;
      this.replay.set(request.panelId, clipReplay((this.replay.get(request.panelId) ?? "") + data));
      for (const follower of this.followers.get(request.panelId) ?? []) follower.print(data);
      this.handlers.onData(request.panelId, data);
    });
    proc.onExit(({ exitCode, signal }) => {
      const pendingKill = this.dying.get(proc);
      if (pendingKill !== undefined) {
        clearTimeout(pendingKill);
        this.dying.delete(proc);
      }
      if (this.sessions.get(request.panelId) !== proc) return;
      this.sessions.delete(request.panelId);
      this.replay.delete(request.panelId);
      this.sizes.delete(request.panelId);
      this.followers.delete(request.panelId);
      this.gone(request.panelId);
      this.handlers.onExit(request.panelId, { exitCode: exitCode ?? -1, signal: signal ?? 0 });
    });
    this.sessions.set(request.panelId, proc);
    return { attached: false, started: true, replay: "" };
  }

  write(panelId: string, data: string): void {
    const session = this.sessions.get(panelId);
    if (!session) throw new ActionError("actions.missing", "Terminal process not found", { text_key: "workbench.runtime-host.error.terminal-gone" });
    session.write(data);
  }

  resize(panelId: string, cols: number, rows: number): void {
    const session = this.sessions.get(panelId);
    if (!session) return;
    const size = { cols: Math.max(20, Math.floor(cols)), rows: Math.max(8, Math.floor(rows)) };
    session.resize(size.cols, size.rows);
    this.sized(panelId, size.cols, size.rows);
  }

  private sized(panelId: string, cols: number, rows: number): void {
    this.sizes.set(panelId, { cols, rows });
    for (const follower of this.followers.get(panelId) ?? []) follower.resize(cols, rows);
  }

  kill(panelId: string): void {
    const session = this.sessions.get(panelId);
    this.sessions.delete(panelId);
    this.replay.delete(panelId);
    this.sizes.delete(panelId);
    this.followers.delete(panelId);
    if (!session) return;
    this.gone(panelId);
    signalPtyProcess(session, false);
    const existingTimer = this.dying.get(session);
    if (existingTimer !== undefined) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      if (!this.dying.has(session)) return;
      this.dying.delete(session);
      signalPtyProcess(session, true);
    }, FORCE_KILL_GRACE_MS);
    timer.unref?.();
    this.dying.set(session, timer);
  }

  killAll(): void {
    for (const [session, timer] of [...this.dying.entries()]) {
      clearTimeout(timer);
      this.dying.delete(session);
      signalPtyProcess(session, true);
    }
    for (const panelId of [...this.sessions.keys()]) this.kill(panelId);
  }
}
