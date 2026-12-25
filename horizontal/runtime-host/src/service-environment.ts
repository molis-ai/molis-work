import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import tls from "node:tls";
import { absoluteSearchPath } from "@molis-ai/molis-work-contracts/platform/local-process";
import { followSystemProxy, SYSTEM_PROXY_ENV_NAMES } from "@molis-ai/molis-work-host-base/pinned-http";
import { buildPtyEnvironment, HOST_SEARCH_PATH_ENV } from "./adapters/terminal-pty.js";
import { LOCAL_SEARCH_PATH_SYNTAX } from "./local-executable.js";
import { readLoginEnvironment } from "./login-environment.js";

/**
 * What of the person's own setup the local service goes by, whoever started it: the desktop opened from the Dock, an external AI tool, the
 * system at login or a terminal. Each hands over as little as it likes; the service completes itself, so that the same machine behaves the
 * same. The proxy and certificates of D-19, where a local model answers, and where the external AI tools keep their data. No key, and
 * nothing that makes a runtime load code (C-06): the rest of the login environment is not looked at.
 */
const PERSONS_SETTINGS = [...SYSTEM_PROXY_ENV_NAMES, "OLLAMA_HOST", "CODEX_HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_HOST", "USER", "LOGNAME", "SHELL"] as const;
const PROXY_NAMES = SYSTEM_PROXY_ENV_NAMES.filter(name => /_proxy$/iu.test(name));
/** What the system's own directories are: a starter that has no others says nothing about where the person keeps their programs. */
const SYSTEM_DIRECTORIES = new Set(["/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
/** How long the start waits. What a slower profile says is taken in when it comes. */
const START_WAIT_MS = 3_000, SYSTEM_WAIT_MS = 2_000;

/** How the machine is asked; a test answers for it. */
export interface MachineSetup {
  login(): Promise<Record<string, string> | null>;
  /** Text of `scutil --proxy`; empty where there is none. */
  systemProxy(): Promise<string>;
  /** A variable of the person's login session, which programs started outside it do not have. */
  session(name: string): Promise<string>;
}

const ask = (program: string, args: readonly string[]): Promise<string> => process.platform !== "darwin" ? Promise.resolve("")
  : new Promise(resolve => { execFile(program, args, { timeout: SYSTEM_WAIT_MS, maxBuffer: 256 * 1024 }, (error, stdout) => resolve(error ? "" : stdout)); });
const MACHINE: MachineSetup = {
  login: readLoginEnvironment, systemProxy: () => ask("/usr/sbin/scutil", ["--proxy"]), session: name => ask("/bin/launchctl", ["getenv", name]),
};

const present = (value: string | undefined): string | undefined => value?.trim() || undefined;

/** The proxies System Settings has turned on, as the variables the Host's HTTP clients read (`selectSystemProxy`). */
export function systemProxyEnvironment(scutil: string): Record<string, string> {
  const values = new Map<string, string>(), exceptions: string[] = [];
  let listing = false;
  for (const line of scutil.split("\n").map(row => row.trim())) {
    const [key, value] = [line.slice(0, line.indexOf(" : ")).trim(), line.slice(line.indexOf(" : ") + 3).trim()];
    if (listing) { if (line === "}") listing = false; else if (line.includes(" : ")) exceptions.push(value); }
    else if (line.startsWith("ExceptionsList : <array>")) listing = true;
    else if (line.includes(" : ")) values.set(key, value);
  }
  const proxy = (kind: string): string | undefined => {
    const host = values.get(`${kind}Proxy`), port = values.get(`${kind}Port`);
    return values.get(`${kind}Enable`) === "1" && host && /^[\w.\-:[\]]+$/u.test(host) && port && /^\d{1,5}$/u.test(port) && Number(port) < 65_536 ? `http://${host}:${port}` : undefined;
  };
  // A SOCKS proxy is not passed on: the Host's HTTP clients cannot use one and would refuse every fetch instead of connecting directly.
  const http = proxy("HTTP"), https = proxy("HTTPS");
  if (!http && !https) return {};
  // The system never sends loopback through its proxy; neither does the service.
  return { ...(http ? { HTTP_PROXY: http } : {}), ...(https ? { HTTPS_PROXY: https } : {}),
    NO_PROXY: ["localhost", "127.0.0.1", "::1", ...exceptions.filter(host => host && !/[,\s]/u.test(host))].join(",") };
}

/** Node reads `NODE_EXTRA_CA_CERTS` only as it starts. One that comes later is added to what this process trusts, as Node would have. */
async function trustExtraCertificates(file: string): Promise<void> {
  const text = await readFile(file, "utf8").catch(() => "");
  const extra = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu);
  if (extra) tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...extra]);
}

/**
 * Completes `env` from the machine. What the starter gave stands: only what is missing is filled in, from the login shell first and, for the
 * proxy, from System Settings when nobody names one. `PATH` holds the starter's own directories, then where the person's programs are, then
 * the system's, so every part of the service finds the same program. Does nothing for a trial kept from this machine's tools
 * (`MOLIS_WORK_LOCAL_TOOLS_PATH`). Completing this process also has its own `fetch` follow the proxy.
 */
export async function completeServiceEnvironment(env: NodeJS.ProcessEnv = process.env, machine: MachineSetup = MACHINE): Promise<void> {
  const follow = () => { if (env === process.env) followSystemProxy(env); };
  if (env[HOST_SEARCH_PATH_ENV] !== undefined) { follow(); return; }
  const started = Object.fromEntries([...PERSONS_SETTINGS, "PATH"].map(name => [name, present(env[name])]));
  const apply = async (login: Record<string, string>) => {
    for (const name of PERSONS_SETTINGS) {
      const value = started[name] ?? present(login[name]);
      if (value && !env[name]) env[name] = value;
    }
    const own = (started.PATH ?? "").split(path.delimiter).filter(directory => !SYSTEM_DIRECTORIES.has(directory));
    env.PATH = absoluteSearchPath([...new Set([...own, ...(buildPtyEnvironment({}, login).PATH ?? "").split(path.delimiter), ...(started.PATH ?? "").split(path.delimiter)])].join(path.delimiter), LOCAL_SEARCH_PATH_SYNTAX);
    if (!PROXY_NAMES.some(name => env[name])) Object.assign(env, systemProxyEnvironment(await machine.systemProxy()));
    if (!started.NODE_EXTRA_CA_CERTS && env.NODE_EXTRA_CA_CERTS) await trustExtraCertificates(env.NODE_EXTRA_CA_CERTS);
    follow();
  };
  const agent = env.SSH_AUTH_SOCK ? undefined : machine.session("SSH_AUTH_SOCK").then(socket => { if (present(socket) && !env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = socket.trim(); });
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const login = machine.login();
  const soon = await Promise.race([login, new Promise<undefined>(resolve => { waiting = setTimeout(() => resolve(undefined), START_WAIT_MS); })]);
  clearTimeout(waiting);
  if (soon === undefined) void login.then(late => late && apply(late));
  await Promise.all([apply(soon ?? {}), agent]);
}
