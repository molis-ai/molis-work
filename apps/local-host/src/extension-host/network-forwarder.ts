/**
 * The Host's handle on its network forwarder (batch 129-4, decision 94; policy in `network-forwarder-core.ts`). The forwarder runs in a
 * process of its own (`network-forwarder-process.ts` says why), listening on numeric loopback; the Host issues one credential per plugin worker granted `local:network` and takes it
 * back when the grant is revoked or the worker ends. `revoke` resolves once every connection under the credential has been ended, so the
 * Host can confirm a revocation only after the plugin has lost the network (C-09).
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";

export type ForwarderRequest =
  | { readonly t: "issue"; readonly id: number }
  | { readonly t: "revoke"; readonly id: number; readonly token: string }
  | { readonly t: "close"; readonly id: number };

export type ForwarderReply =
  | { readonly t: "listening"; readonly port: number }
  | { readonly t: "failed"; readonly error: string }
  | { readonly t: "issued"; readonly id: number; readonly token: string }
  | { readonly t: "revoked"; readonly id: number }
  | { readonly t: "closed"; readonly id: number };

export interface NetworkForwarder {
  /** The loopback TCP port the forwarder listens on. */
  readonly port: number;
  /** A new credential for one plugin worker. */
  issue(): Promise<string>;
  /** Takes a credential back; resolves once every connection opened under it has ended (at once when the forwarder is gone). */
  revoke(token: string): Promise<void>;
  /** Ends every connection and the forwarder's process. */
  close(): Promise<void>;
}

/**
 * The proxy address a worker is given: the credential travels as the password of the URL's userinfo, which HTTP clients send as
 * `Proxy-Authorization: Basic`. `port` is where the worker reaches the forwarder from inside its sandbox.
 */
export function forwarderProxyUrl(token: string, port: number): string {
  const url = new URL(loopbackOrigin(port));
  url.username = "plugin";
  url.password = token;
  return url.href.replace(/\/$/u, "");
}

const forwarderUnavailable = (reason: string) => Object.assign(new Error(`The network forwarder could not start: ${reason}`), { code: "FORWARDER_UNAVAILABLE" });

export async function startNetworkForwarder(): Promise<NetworkForwarder> {
  // The Host's own code, started bare: none of the Host's flags (a child process takes none) and no environment, so no secret.
  const entry = fileURLToPath(new URL("./network-forwarder-process.js", import.meta.url));
  const child = spawn(process.execPath, [entry], { stdio: ["ignore", "ignore", "inherit", "ipc"], serialization: "advanced", env: {} });
  const waiting = new Map<number, (reply: ForwarderReply) => void>();
  let nextId = 0;
  let ended: Error | undefined;

  const port = await new Promise<number>((resolve, reject) => {
    const early = (reply: ForwarderReply) => {
      if (reply.t === "listening") resolve(reply.port);
      else if (reply.t === "failed") reject(forwarderUnavailable(reply.error));
    };
    child.once("message", early);
    child.once("error", error => reject(forwarderUnavailable(error.message)));
    child.once("exit", code => reject(forwarderUnavailable(`its process ended with code ${code}`)));
  }).catch(error => {
    child.kill("SIGKILL");
    throw error;
  });

  const fail = (error: Error) => {
    ended ??= error;
    for (const answer of waiting.values()) answer({ t: "failed", error: error.message });
    waiting.clear();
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
  child.on("exit", () => fail(forwarderUnavailable("its process ended")));

  const ask = <T extends ForwarderReply["t"]>(request: ForwarderRequest, expected: T) => new Promise<Extract<ForwarderReply, { t: T }>>((resolve, reject) => {
    if (ended) { reject(ended); return; }
    waiting.set(request.id, reply => {
      if (reply.t === expected) resolve(reply as Extract<ForwarderReply, { t: T }>);
      else reject(ended ?? forwarderUnavailable("unexpected answer"));
    });
    child.send(request);
  });

  return {
    port,
    issue: async () => (await ask({ t: "issue", id: nextId++ }, "issued")).token,
    // A forwarder that is gone took every connection with it: nothing is left to revoke.
    revoke: async token => {
      if (ended) return;
      try { await ask({ t: "revoke", id: nextId++, token }, "revoked"); } catch (error) { if (!ended) throw error; }
    },
    close: async () => {
      if (ended) return;
      const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>(done => child.once("exit", () => done()));
      await ask({ t: "close", id: nextId++ }, "closed").catch(() => undefined);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    },
  };
}
