/**
 * The Host's handle on its network forwarder (batch 129-4, decision 94; policy in `network-forwarder-core.ts`). The forwarder runs in a
 * process of its own (`network-forwarder-process.ts` says why), listening on numeric loopback and on a Unix socket for Linux sandboxes.
 * The Host issues one credential per plugin worker granted `local:network` and takes it back when the grant is revoked or the worker ends.
 * `revoke` resolves once every connection
 * under the credential has been ended, so the Host can confirm a revocation only after the plugin has lost the network (C-09).
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { SYSTEM_PROXY_ENV_NAMES } from "../pinned-http.js";

export type ForwarderRequest =
  | { readonly t: "issue"; readonly id: number }
  | { readonly t: "revoke"; readonly id: number; readonly token: string }
  | { readonly t: "close"; readonly id: number };

export type ForwarderReply =
  | { readonly t: "listening"; readonly port: number; readonly socketPath?: string }
  | { readonly t: "failed"; readonly error: string }
  | { readonly t: "issued"; readonly id: number; readonly token: string }
  | { readonly t: "revoked"; readonly id: number }
  | { readonly t: "closed"; readonly id: number };

export interface NetworkForwarder {
  /** The loopback TCP port the forwarder listens on. */
  readonly port: number;
  /** The Unix socket, when the Host requested one. */
  readonly socketPath?: string;
  /** A new credential for one plugin worker. */
  issue(): Promise<string>;
  /** Refuse new and pending issues while the Home stops its workers; the port stays bound (Seatbelt names it) until `close`. */
  stopIssuing(): void;
  /** Takes a credential back; resolves once every connection opened under it has ended (at once when the forwarder is gone). */
  revoke(token: string): Promise<void>;
  /** Ends every connection and the forwarder's process. */
  close(): Promise<void>;
}

/** What the forwarder's process is started with (its one argument). */
export interface ForwarderStart {
  readonly testRoutes?: Readonly<Record<string, number>>;
  /** Where to make its socket's directory, when it listens on a Unix socket too. */
  readonly socketRoot?: string;
}

export interface NetworkForwarderOptions {
  /** A listening forwarder ended; its port and socket can no longer be used by the Home's network tiers. */
  readonly onExit?: () => void;
  /** Host-only option to listen on a Unix socket as well, for Linux sandboxes; it lives under `forwarderSocketRoot()`. */
  readonly unixSocket?: boolean;
  /**
   * Host-only test endpoints: a name answered with a fixed public address whose connections land on a loopback port. The Home pool
   * never passes it, and nothing a plugin reaches can: it is an argument of the forwarder's own process, set when the Host starts it.
   */
  readonly testRoutes?: Readonly<Record<string, number>>;
}

/**
 * The proxy address a worker is given: the credential travels as the password of the URL's userinfo, which HTTP clients send as
 * `Proxy-Authorization: Basic`. On Linux the ExtensionHost replaces `port` with its in-sandbox relay's port.
 */
export function forwarderProxyUrl(token: string, port: number): string {
  const url = new URL(loopbackOrigin(port));
  url.username = "plugin";
  url.password = token;
  return url.href.replace(/\/$/u, "");
}

/** How every Molis Work Host names its forwarder socket directory in the temporary directory: what a files tier hides there (`launch.ts`). */
export const FORWARDER_SOCKET_ROOT_PREFIX = "molis-fwd-";

let socketRoot: string | undefined;

/**
 * The one directory this Host process keeps its forwarders' Unix sockets under (Linux), private to the person (`0700`) and removed when
 * the Host exits. It is known before any sandbox starts, so every Linux tier granted `local:files` masks it whole, sockets made later
 * included: a plugin that may write the person's files can then neither remove nor replace a forwarder's socket. A network tier shows
 * only its own forwarder's directory again, read-only (`launch.ts`). It sits under the system temporary directory, not the Home: a
 * socket is neither a file nor a directory, and a Home snapshot refuses any such entry.
 */
export function forwarderSocketRoot(): string {
  if (socketRoot) return socketRoot;
  const created = mkdtempSync(join(tmpdir(), FORWARDER_SOCKET_ROOT_PREFIX));
  chmodSync(created, 0o700);
  process.once("exit", () => rmSync(created, { recursive: true, force: true }));
  return socketRoot = created;
}

const forwarderUnavailable = (reason: string) => Object.assign(new Error(`The network forwarder could not start: ${reason}`), { code: "FORWARDER_UNAVAILABLE" });

export async function startNetworkForwarder(options: NetworkForwarderOptions = {}): Promise<NetworkForwarder> {
  // The Host's own code, started bare: none of the Host's flags (a child process takes none) and no secrets — only the
  // machine's system proxy and custom CA variables so plugin traffic honours the user's proxy while enforcing C-04.
  const entry = fileURLToPath(new URL("./network-forwarder-process.js", import.meta.url));
  const { testRoutes, unixSocket } = options;
  const start: ForwarderStart = { ...(testRoutes ? { testRoutes } : {}), ...(unixSocket ? { socketRoot: forwarderSocketRoot() } : {}) };
  const args = Object.keys(start).length ? [entry, JSON.stringify(start)] : [entry];
  const env: Record<string, string> = {};
  for (const name of SYSTEM_PROXY_ENV_NAMES) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "inherit", "ipc"], serialization: "advanced", env });
  const waiting = new Map<number, (reply: ForwarderReply) => void>();
  let nextId = 0;
  let ended: Error | undefined;
  let accepting = true;
  let closing: Promise<void> | undefined;

  const { port, socketPath } = await new Promise<Extract<ForwarderReply, { t: "listening" }>>((resolve, reject) => {
    const early = (reply: ForwarderReply) => {
      if (reply.t === "listening") resolve(reply);
      else if (reply.t === "failed") reject(forwarderUnavailable(reply.error));
    };
    child.once("message", early);
    child.once("error", error => reject(forwarderUnavailable(error.message)));
    child.once("exit", code => reject(forwarderUnavailable(`its process ended with code ${code}`)));
  }).catch(error => {
    // A forwarder that could not listen is ended before the Home tries again.
    child.kill("SIGKILL");
    throw error;
  });

  const fail = (error: Error) => {
    if (ended) return;
    ended = error;
    for (const answer of waiting.values()) answer({ t: "failed", error: error.message });
    waiting.clear();
    options.onExit?.();
  };
  child.on("message", (reply: ForwarderReply) => {
    if (!("id" in reply)) {
      if (reply.t === "failed") fail(forwarderUnavailable(reply.error));
      return;
    }
    const answer = waiting.get(reply.id);
    waiting.delete(reply.id);
    answer?.(reply);
  });
  child.on("error", error => fail(forwarderUnavailable(error.message)));
  const exited = new Promise<void>(done => child.once("exit", () => {
    done();
    fail(forwarderUnavailable("its process ended"));
  }));

  const ask = <T extends ForwarderReply["t"]>(request: ForwarderRequest, expected: T) => new Promise<Extract<ForwarderReply, { t: T }>>((resolve, reject) => {
    if (ended) { reject(ended); return; }
    waiting.set(request.id, reply => {
      if (reply.t === expected) resolve(reply as Extract<ForwarderReply, { t: T }>);
      else reject(ended ?? forwarderUnavailable("unexpected answer"));
    });
    child.send(request);
  });

  // If IPC can no longer confirm revocation, only the child's exit confirms that every connection ended.
  const revoke = async (token: string): Promise<void> => {
    if (closing) return closing;
    if (ended) return exited;
    try { await ask({ t: "revoke", id: nextId++, token }, "revoked"); }
    catch (error) {
      if (!ended) throw error;
      return exited;
    }
  };

  return {
    port,
    ...(socketPath === undefined ? {} : { socketPath }),
    stopIssuing: () => { accepting = false; },
    issue: async () => {
      if (!accepting) throw forwarderUnavailable("its Home is closing");
      const { token } = await ask({ t: "issue", id: nextId++ }, "issued");
      if (accepting) return token;
      await revoke(token);
      throw forwarderUnavailable("its Home is closing");
    },
    revoke,
    close: () => closing ??= (async () => {
      accepting = false;
      // An IPC error ends requests before the child itself has necessarily exited.
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (!ended) await ask({ t: "close", id: nextId++ }, "closed").catch(() => undefined);
      if (child.exitCode === null && child.signalCode === null) child.kill(ended ? "SIGTERM" : "SIGKILL");
      await exited;
    })(),
  };
}
