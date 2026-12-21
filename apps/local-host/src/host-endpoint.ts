import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { DEFAULT_HOST_PORT, LOOPBACK_BIND_HOST, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
import { hostLog, repeatingFailure } from "./host-log.js";

// ── Tracked ports owned by this Host process (S-44) ──────────────────────────────────────────────────────────────────

/**
 * The TCP ports this Host process answers on or owns, by count (two servers can share a number across their lifetimes, never at the
 * same moment, but a release must not drop another's entry). A plugin allowed to read pages on this machine (`materials:fetch_local`)
 * is refused these: the Host's own web entry and the debugging port of the browser the Host started are not "a page on this machine"
 * a plugin may fetch, whatever address the number is written with. Only listeners this process knows of are here; another Home's
 * Host and unrelated local programs are not (docs/system/SECURITY-INVARIANTS.md, local pages).
 */
const ownedPorts = new Map<number, number>();

/** Records `port` until the returned function is called (idempotent). */
export function trackHostPort(port: number): () => void {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return () => undefined;
  ownedPorts.set(port, (ownedPorts.get(port) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (ownedPorts.get(port) ?? 1) - 1;
    if (left > 0) ownedPorts.set(port, left); else ownedPorts.delete(port);
  };
}

/** Follows one server of this process: its port counts from the moment it listens until it closes. Call before `listen`; returns the server. */
export function trackHostListener<S extends Server>(server: S): S {
  let release: (() => void) | undefined;
  server.on("listening", () => {
    release?.();
    const address = server.address();
    release = address && typeof address === "object" ? trackHostPort(address.port) : undefined;
  });
  server.on("close", () => { release?.(); release = undefined; });
  return server;
}

/** Follows the DevTools port of a browser this Host started, from the `ws://127.0.0.1:<port>/…` it printed until the process exits. */
export function trackHostChildEndpoint(endpoint: string, child: ChildProcess): void {
  let port = 0;
  try { port = Number(new URL(endpoint).port); } catch { return; }
  const release = trackHostPort(port);
  if (child.exitCode !== null || child.signalCode !== null) release(); else child.once("exit", release);
}

/** Whether `port` is one this Host process serves or owns right now. */
export function isHostEndpointPort(port: number): boolean {
  return ownedPorts.has(port);
}

// ── Host presence & runtime sleep/crash gaps ─────────────────────────────────────────────────────────────────────────

/**
 * When Molis Work was not running here (specs/proactive-assistant/resident-runtime-design.md §3): the Host writes `run/presence.json`
 * while it runs, a heartbeat a minute and the time it stopped, and when it starts it reads the last one and writes down the stretch it
 * was not running — quit, crashed, or the computer asleep (two heartbeats far apart while it ran). Only times, never what ran.
 */

/** The Home's `run/` directory: what says about the running Host itself (this record, the address file). Reset by a snapshot. */
export const RUN_DIRECTORY = "run";
export const RUN_HOME_STORE = { path: RUN_DIRECTORY } as const;
const PRESENCE_FILE = "presence.json";
const PRESENCE_SCHEMA_VERSION = 1;
/** How often the Host says it is alive; a heartbeat that comes more than `SLEEP_AFTER_MS` after the last means the computer slept. */
export const PRESENCE_HEARTBEAT_MS = 60_000;
export const PRESENCE_SLEEP_AFTER_MS = 3 * 60_000;
const GAPS_KEPT = 20;

export type RuntimeGapCause = "quit" | "crash" | "sleep";
export interface RuntimeGap { readonly from: string; readonly to: string; readonly cause: RuntimeGapCause }
interface PresenceRecord { schema_version: number; started_at: string; last_alive_at: string; stopped_at: string | null; gaps: RuntimeGap[] }

const CAUSES: readonly string[] = ["quit", "crash", "sleep"] satisfies RuntimeGapCause[];
const instant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

/** The record as it was left, or null when there is none or it is not one this version wrote (it is then started afresh). */
function readPresenceRecord(file: string): PresenceRecord | null {
  let value: unknown;
  try { value = JSON.parse(readFileSync(file, "utf8")); } catch { return null; /* no record yet, or a torn one: the Host starts a new one */ }
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<Record<keyof PresenceRecord, unknown>>;
  if (record.schema_version !== PRESENCE_SCHEMA_VERSION || !instant(record.started_at) || !instant(record.last_alive_at)
    || !(record.stopped_at === null || instant(record.stopped_at)) || !Array.isArray(record.gaps)) return null;
  const gaps = record.gaps.filter((gap): gap is RuntimeGap => Boolean(gap) && instant(gap.from) && instant(gap.to) && CAUSES.includes(gap.cause));
  return { schema_version: PRESENCE_SCHEMA_VERSION, started_at: record.started_at, last_alive_at: record.last_alive_at, stopped_at: record.stopped_at, gaps };
}

export interface HostPresenceOptions {
  readonly homeDirectory: string;
  readonly now?: () => Date;
  /** Called once a heartbeat finds the computer slept, before the `onHostWake` listeners: owners look for what they missed right away. */
  readonly onWake?: () => void;
  readonly heartbeatMs?: number;
}

/** The presence of the Host this process runs (one Host per process), for the routes that show it. */
let runningPresence: HostPresence | null = null;
export function currentHostPresence(): HostPresence | null { return runningPresence; }

/** What looks at once when the computer wakes: each account space's periodic work registers here while it runs (`PeriodicTasks.wake`). */
const wakeListeners = new Set<() => void>();
export function onHostWake(listener: () => void): () => void { wakeListeners.add(listener); return () => { wakeListeners.delete(listener); }; }

export class HostPresence {
  readonly #file: string;
  readonly #now: () => Date;
  #record: PresenceRecord | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  readonly #unwritable = repeatingFailure("host", "presence_unwritable");

  constructor(private readonly options: HostPresenceOptions) {
    this.#file = join(options.homeDirectory, RUN_DIRECTORY, PRESENCE_FILE);
    this.#now = options.now ?? (() => new Date());
  }

  /** Read how the last run ended, write the stretch since as a gap, and start the heartbeat. */
  start(): void {
    const now = this.#now().toISOString(), last = readPresenceRecord(this.#file);
    const gaps = last?.gaps ?? [];
    if (last) gaps.push(last.stopped_at ? { from: last.stopped_at, to: now, cause: "quit" } : { from: last.last_alive_at, to: now, cause: "crash" });
    this.#record = { schema_version: PRESENCE_SCHEMA_VERSION, started_at: now, last_alive_at: now, stopped_at: null, gaps: gaps.slice(-GAPS_KEPT) };
    this.#write();
    runningPresence = this;
    if (!this.#timer) { this.#timer = setInterval(() => this.beat(), this.options.heartbeatMs ?? PRESENCE_HEARTBEAT_MS); this.#timer.unref?.(); }
  }

  /** One heartbeat. A long silence since the last one was the computer asleep: it is written down and the owners are woken. */
  beat(): void {
    const record = this.#record;
    if (!record) return;
    const now = this.#now(), last = Date.parse(record.last_alive_at);
    const slept = now.getTime() - last > PRESENCE_SLEEP_AFTER_MS;
    if (slept) record.gaps = [...record.gaps, { from: record.last_alive_at, to: now.toISOString(), cause: "sleep" as const }].slice(-GAPS_KEPT);
    record.last_alive_at = now.toISOString();
    this.#write();
    if (slept) { this.options.onWake?.(); for (const listener of [...wakeListeners]) listener(); }
  }

  /** A clean stop: the next start reads `quit`, not `crash`. */
  stop(): void {
    if (this.#timer) { clearInterval(this.#timer); this.#timer = null; }
    if (runningPresence === this) runningPresence = null;
    const record = this.#record;
    if (!record) return;
    const now = this.#now().toISOString();
    record.last_alive_at = now; record.stopped_at = now;
    this.#write();
    this.#record = null;
  }

  /** The latest stretches it was not running, newest first. */
  gaps(limit = 5): RuntimeGap[] {
    return [...(this.#record?.gaps ?? [])].reverse().slice(0, limit);
  }

  #write(): void {
    try {
      mkdirSync(join(this.options.homeDirectory, RUN_DIRECTORY), { recursive: true, mode: 0o700 });
      atomicWriteFileSync(this.#file, `${JSON.stringify(this.#record)}\n`, { mode: 0o600 });
      this.#unwritable.worked("presence");
    } catch (error) {
      // A heartbeat that cannot be written costs only the record of this stretch; the Host goes on running.
      this.#unwritable.failed("presence", error);
    }
  }
}

// ── Host endpoint address file & loopback port selection ─────────────────────────────────────────────────────────────

/**
 * Where this Home's Host listens (BL-108; specs/proactive-assistant/resident-runtime-design.md §6): `run/endpoint.json`, written once the
 * Host listens and removed when it stops. It only points the way — no token in it. Whoever reads it still proves who answers (the
 * control token a Host of another Home refuses, the desktop's `/health` challenge), and one whose process is gone is taken as none.
 */
const ENDPOINT_FILE = "endpoint.json";
const ENDPOINT_SCHEMA_VERSION = 1;

export const SPARE_HOST_PORT_MIN = 4174;
export const SPARE_HOST_PORT_MAX = 4199;
/** The ports the Host tries, as a person reads them in a message. */
export const HOST_PORT_SPAN = `${DEFAULT_HOST_PORT}–${SPARE_HOST_PORT_MAX}`;
export const HOST_CANDIDATE_PORTS: readonly number[] = Array.from(
  { length: SPARE_HOST_PORT_MAX - DEFAULT_HOST_PORT + 1 },
  (_, index) => DEFAULT_HOST_PORT + index,
);

function tcpPortListening(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    const done = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    const socket = createConnection({ host, port });
    socket.setTimeout(250);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(true));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      done(error.code !== "ECONNREFUSED" && error.code !== "EADDRNOTAVAIL" && error.code !== "ENETUNREACH");
    });
  });
}

/**
 * Probes whether a numeric loopback port is free for binding right now.
 * Runs a connect check first so wildcard listeners (`0.0.0.0:port` or `[::]:port`) on macOS are detected
 * even though `SO_REUSEADDR` would otherwise allow binding `127.0.0.1:port` on top of them.
 */
export async function isLoopbackPortAvailable(port: number, host = LOOPBACK_BIND_HOST): Promise<boolean> {
  if (await tcpPortListening(port, host)) return false;
  if (host === LOOPBACK_BIND_HOST && await tcpPortListening(port, "::1")) return false;
  return new Promise(resolve => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen({ host, port, exclusive: true }, () => {
      probe.close(() => resolve(true));
    });
  });
}

/** Unified port negotiation across LaunchAgent, CLI, and Desktop (102-2): prefer 4173, fall back to 4174–4199. */
export async function selectAvailableHostPort(
  ports: readonly number[] = HOST_CANDIDATE_PORTS,
  host = LOOPBACK_BIND_HOST,
): Promise<number | null> {
  for (const port of ports) {
    if (await isLoopbackPortAvailable(port, host)) return port;
  }
  return null;
}

export interface HostEndpoint { readonly schema_version: number; readonly port: number; readonly process_id: number; readonly started_at: string }

const endpointFile = (homeDirectory: string) => join(homeDirectory, RUN_DIRECTORY, ENDPOINT_FILE);

export function writeHostEndpoint(homeDirectory: string, port: number, now = new Date()): void {
  mkdirSync(join(homeDirectory, RUN_DIRECTORY), { recursive: true, mode: 0o700 });
  const endpoint: HostEndpoint = { schema_version: ENDPOINT_SCHEMA_VERSION, port, process_id: process.pid, started_at: now.toISOString() };
  atomicWriteFileSync(endpointFile(homeDirectory), `${JSON.stringify(endpoint)}\n`, { mode: 0o600 });
}

/** Removed only when it is this process's own: a Host that started after this one owns the file now. */
export function removeHostEndpoint(homeDirectory: string): void {
  if (readHostEndpoint(homeDirectory, () => true)?.process_id === process.pid) rmSync(endpointFile(homeDirectory), { force: true });
}

const alive = (processId: number): boolean => {
  try { process.kill(processId, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};

/** The address file as written, or null when there is none, it is not one this version wrote, or its process is no longer running. */
export function readHostEndpoint(homeDirectory: string, running: (processId: number) => boolean = alive): HostEndpoint | null {
  let value: unknown;
  try { value = JSON.parse(readFileSync(endpointFile(homeDirectory), "utf8")); } catch { return null; /* no Host has written one */ }
  if (!value || typeof value !== "object") return null;
  const endpoint = value as Partial<Record<keyof HostEndpoint, unknown>>;
  if (endpoint.schema_version !== ENDPOINT_SCHEMA_VERSION || !Number.isInteger(endpoint.port) || (endpoint.port as number) < 1 || (endpoint.port as number) > 65_535
    || !Number.isInteger(endpoint.process_id) || (endpoint.process_id as number) < 1 || typeof endpoint.started_at !== "string") return null;
  const found: HostEndpoint = { schema_version: ENDPOINT_SCHEMA_VERSION, port: endpoint.port as number, process_id: endpoint.process_id as number, started_at: endpoint.started_at };
  return running(found.process_id) ? found : null;
}

/** The default Host address for this Home: the address file's port, or 4173 when there is none. `MOLIS_WORK_WEB_URL` still comes first (the callers check it). */
export function homeHostUrl(homeDirectory: string | undefined): string {
  const endpoint = homeDirectory ? readHostEndpoint(homeDirectory) : null;
  return loopbackOrigin(endpoint?.port ?? DEFAULT_HOST_PORT);
}

/**
 * While the installation's server listens it says so in its Home (resident-runtime-design §3, §6): the address file for the desktop and the
 * commands, and the presence record of when it was not running. A clean close removes the one and writes `stopped_at` in the other.
 */
export function attachHostPresence(server: Server, homeDirectory: string): HostPresence {
  const presence = new HostPresence({ homeDirectory });
  server.once("listening", () => {
    presence.start();
    const address = server.address();
    if (address && typeof address === "object") {
      try { writeHostEndpoint(homeDirectory, address.port); } catch (error) { hostLog.warn("host", "endpoint_unwritable", error); }
    }
  });
  server.once("close", () => {
    presence.stop();
    try { removeHostEndpoint(homeDirectory); } catch (error) { hostLog.warn("host", "endpoint_unremovable", error); }
  });
  return presence;
}
