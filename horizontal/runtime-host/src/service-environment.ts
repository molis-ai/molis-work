import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import tls from "node:tls";
import { absoluteSearchPath } from "@molis-ai/molis-work-contracts/platform/local-process";
import { hostLog } from "@molis-ai/molis-work-host-base";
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
const PROXY_NAMES = SYSTEM_PROXY_ENV_NAMES.filter(name => /_proxy$/iu.test(name)), CERTIFICATE_NAMES = SYSTEM_PROXY_ENV_NAMES.filter(name => !/_proxy$/iu.test(name));
const PERSONS_SETTINGS = [...CERTIFICATE_NAMES, "OLLAMA_HOST", "CODEX_HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_HOST", "USER", "LOGNAME", "SHELL"] as const;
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
    if (values.get(`${kind}Enable`) !== "1") return undefined;
    const rawHost = values.get(`${kind}Proxy`), port = values.get(`${kind}Port`);
    if (!rawHost || !/^[\w.\-:[\]]+$/u.test(rawHost) || !port || !/^\d{1,5}$/u.test(port)) return undefined;
    const portNumber = Number(port);
    if (portNumber < 1 || portNumber > 65_535) return undefined;
    const unwrapped = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    if (rawHost.includes(":") && isIP(unwrapped) !== 6) return undefined;
    const host = isIP(unwrapped) === 6 ? `[${unwrapped}]` : rawHost;
    const candidate = `http://${host}:${portNumber}`;
    return URL.parse(candidate) ? candidate : undefined;
  };
  // A SOCKS proxy is not passed on: the Host's HTTP clients cannot use one and would refuse every fetch instead of connecting directly.
  const http = proxy("HTTP"), https = proxy("HTTPS");
  if (!http && !https) return {};
  // The system never sends loopback through its proxy; neither does the service.
  return { ...(http ? { HTTP_PROXY: http } : {}), ...(https ? { HTTPS_PROXY: https } : {}),
    NO_PROXY: ["localhost", "127.0.0.1", "::1", ...exceptions.filter(host => host && !/[,\s]/u.test(host))].join(",") };
}

const present = (value: string | undefined): string | undefined => value?.trim() || undefined;
type Settings = Readonly<Record<string, string | undefined>>;
const exemptsAll = (exempt: string | undefined): boolean => (exempt ?? "").split(/[\s,]+/u).includes("*");
/**
 * The one way out, taken whole from the first who names one: a proxy, or that there be none (`NO_PROXY=*`). The variables have several
 * spellings, and an order among themselves, so parts of two answers would make a third. Names to be reached directly that come alone stand
 * with whichever proxy it is.
 */
function wayOut(sources: readonly Settings[]): Record<string, string> {
  const given = sources.map(source => Object.fromEntries(PROXY_NAMES.flatMap(name => { const value = present(source[name]); return value ? [[name, value]] : []; })));
  const exempt = (source: Settings) => source.no_proxy ?? source.NO_PROXY;
  const at = given.findIndex(source => Object.keys(source).some(name => !/^no_proxy$/iu.test(name)) || exemptsAll(exempt(source)));
  const alone = given.slice(0, at < 0 ? given.length : at).map(exempt).find(value => value !== undefined), { NO_PROXY, no_proxy, ...proxies } = given[at] ?? {};
  const own = no_proxy ?? NO_PROXY, direct = exemptsAll(own) ? own : alone ?? own;
  // Both spellings: some programs the service starts read only the one.
  return { ...proxies, ...(direct ? { NO_PROXY: direct, no_proxy: direct } : {}) };
}

const environmentListeners = new Set<() => void>();
const trustedCertificateFiles = new Set<string>();

/** Subscribes to environment updates applied to `process.env` by `completeServiceEnvironment()` (including late login-shell arrivals). */
export function onServiceEnvironmentUpdated(listener: () => void): () => void {
  environmentListeners.add(listener);
  return () => { environmentListeners.delete(listener); };
}

/** Node reads `NODE_EXTRA_CA_CERTS` only as it starts. One that comes later is added to what this process trusts, as Node would have: one it cannot read is passed over. */
export async function trustExtraCertificates(file: string): Promise<void> {
  if (trustedCertificateFiles.has(file)) return;
  const text = await readFile(file, "utf8").catch(() => "");
  const extra = (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? []).filter(one => {
    try { new X509Certificate(one); return true; } catch (error) { hostLog.warn("web", "extra_certificate_unreadable", error); return false; }
  });
  if (extra.length) {
    trustedCertificateFiles.add(file);
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...extra]);
  }
}

/**
 * Completes `env` from the machine. What the starter gave stands: only what is missing is filled in, from the login shell first and, for the
 * proxy, from System Settings when nobody names one (`wayOut`). `PATH` holds the starter's own directories, then where the person's programs
 * are, then the system's, so every part of the service finds the same program. Nothing the person's setup has wrong keeps the service from
 * starting. Does nothing for a trial kept from this machine's tools (`MOLIS_WORK_LOCAL_TOOLS_PATH`). Completing this process also has its own
 * `fetch` follow the proxy.
 */
export async function completeServiceEnvironment(env: NodeJS.ProcessEnv = process.env, machine: MachineSetup = MACHINE): Promise<void> {
  const follow = () => { if (env === process.env) followSystemProxy(env); };
  if (env[HOST_SEARCH_PATH_ENV] !== undefined) { follow(); return; }
  const started = Object.fromEntries([...PERSONS_SETTINGS, ...PROXY_NAMES, "PATH"].map(name => [name, present(env[name])]));
  const apply = async (login: Record<string, string>) => {
    for (const name of PERSONS_SETTINGS) {
      const value = started[name] ?? present(login[name]);
      if (value && !env[name]) env[name] = value;
    }
    const own = (started.PATH ?? "").split(path.delimiter).filter(directory => !SYSTEM_DIRECTORIES.has(directory));
    env.PATH = absoluteSearchPath([...new Set([...own, ...(buildPtyEnvironment({}, login).PATH ?? "").split(path.delimiter), ...(started.PATH ?? "").split(path.delimiter)])].join(path.delimiter), LOCAL_SEARCH_PATH_SYNTAX);
    const shell = [started, login], system = Object.keys(wayOut(shell)).some(name => !/^no_proxy$/iu.test(name)) || shell.some(source => exemptsAll(source.no_proxy ?? source.NO_PROXY))
      ? {} : systemProxyEnvironment(await machine.systemProxy());
    const way = wayOut([...shell, system]);
    for (const name of PROXY_NAMES) delete env[name];
    Object.assign(env, way);
    if (!started.NODE_EXTRA_CA_CERTS && env.NODE_EXTRA_CA_CERTS) await trustExtraCertificates(env.NODE_EXTRA_CA_CERTS);
    follow();
    if (env === process.env) {
      for (const listener of [...environmentListeners]) {
        try { listener(); } catch (error) { hostLog.warn("web", "service_environment_listener_failed", error); }
      }
    }
  };
  const agent = env.SSH_AUTH_SOCK ? undefined : machine.session("SSH_AUTH_SOCK").then(socket => { if (present(socket) && !env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = socket.trim(); });
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const login = machine.login();
  const soon = await Promise.race([login, new Promise<undefined>(resolve => { waiting = setTimeout(() => resolve(undefined), START_WAIT_MS); })]);
  clearTimeout(waiting);
  const first = apply(soon ?? {});
  // After the first, whatever that still waits for: the later answer is the one that stays.
  if (soon === undefined) login.then(async late => { await first; if (late) await apply(late); }).catch((error: unknown) => hostLog.warn("web", "login_environment_not_taken", error));
  await Promise.all([first, agent]);
}
