import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { absoluteSearchPath, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";

import { isExecutableFile, LOCAL_SEARCH_PATH_SYNTAX } from "../local-executable.js";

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

/** Whether a terminal's clean table drops `key`. */
function isTerminalExcludedKey(key: string): boolean {
  if (HOST_APPLICATION_KEYS.has(key) || key.startsWith("__CURSOR")) return true;
  const upper = key.toUpperCase();
  return [...HOST_APPLICATION_PREFIXES, ...RUNTIME_FAMILY_PREFIXES, ...PERSONS_DEVELOPMENT_PREFIXES].some((prefix) => upper.startsWith(prefix));
}

/** Whether `key` is one of the person's development variables a terminal carries from the login environment (spec line 51). */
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
    const key = chunk.slice(0, separator);
    env[key] = chunk.slice(separator + 1);
  }
  return env;
}

const FALLBACK_LOGIN_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh"] as const;

/** Resolves an absolute, executable login shell (`SHELL` first, then standard Unix shells) so Linux hosts without `/bin/zsh` work cleanly. */
export function resolveLoginShell(configured: string | undefined = process.env.SHELL, exists: (candidate: string) => boolean = isExecutableFile): string {
  const trimmed = configured?.trim();
  const candidates = [trimmed, ...FALLBACK_LOGIN_SHELLS];
  for (const candidate of candidates) {
    if (candidate && path.isAbsolute(candidate) && exists(candidate)) return candidate;
  }
  return "/bin/sh";
}

function loginProbeEnvironment(shell: string): NodeJS.ProcessEnv {
  const username = os.userInfo().username;
  const lang = process.env.LANG?.trim();
  return {
    HOME: os.homedir(),
    USER: username,
    LOGNAME: username,
    SHELL: shell,
    TERM: "dumb",
    PATH: UNIX_PATH,
    LANG: lang || "C.UTF-8",
  };
}

/**
 * Reads the person's login shell environment once, off the Host's thread: a success is kept for the process, a failure (no shell, a slow
 * profile, a non-zero exit) is not, so the next terminal tries again instead of living with an empty environment until restart.
 */
export function loadLoginShellEnvironment(): Promise<Record<string, string> | null> {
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

/** The login environment as far as it is known now; when it is not yet read, the read starts and this terminal gets the minimal one. */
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
  if (!resolved || !isInsideDirectory(home, resolved)) return undefined;
  return resolved;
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
  const directory = path.dirname(process.execPath);
  const name = path.basename(process.execPath).toLowerCase();
  if ((name !== "node" && name !== "node.exe") || !isExecutableFile(process.execPath)) return undefined;
  return directory;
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

function currentSshAuthSock(): string | undefined {
  const value = process.env.SSH_AUTH_SOCK?.trim();
  if (!value || value.includes("cursor-sandbox")) return undefined;
  return value;
}

function currentTmpdir(): string | undefined {
  const value = process.env.TMPDIR?.trim();
  if (!value || /cursor-sandbox/i.test(value)) return undefined;
  return value;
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
  env.PATH = mergePath(delimiter, isWindows, userToolchainPath(platform), ...loginPaths, isWindows ? undefined : UNIX_PATH);
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  const sshAuthSock = currentSshAuthSock();
  if (sshAuthSock) env.SSH_AUTH_SOCK = sshAuthSock;
  const tmpdir = currentTmpdir();
  if (tmpdir) env.TMPDIR = tmpdir;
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
