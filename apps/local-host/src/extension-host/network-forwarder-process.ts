/**
 * The network forwarder's own process (`network-forwarder.ts` starts it). It runs apart from the Host, not as a thread of it:
 *
 * - the Host's main thread blocks on a plugin's synchronous code for as long as `EXTENSION_HOST_SILENCE_MS`, and every plugin's traffic
 *   would stop meanwhile;
 * - what plugins make it hold — open connections, name lookups that never answer — would otherwise come out of the Host's own file
 *   descriptors and of the thread pool its file, crypto and zlib work shares. Here they come out of this process alone: a plugin can
 *   at worst stall the network of plugins, never the Host.
 *
 * The policy is `network-forwarder-core.ts`. This process gives it the system resolver and plain TCP connects, listens on numeric
 * loopback (S-01) and, on request, on a private Unix socket. It answers the Host's `issue` and `revoke` over IPC. Its environment
 * carries only the Host's allowlisted proxy and CA variables, and the credentials it issues go only to the Host that asked. When the Host goes away, so does it.
 */
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { connect, isIP, type AddressInfo } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { LOOPBACK_BIND_HOST, bareHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { resolveSystemAddressRecords, selectSystemProxy, SYSTEM_PROXY_ENV_NAMES } from "@molis-ai/molis-work-host-base/pinned-http";
import { trustExtraCertificates } from "@molis-ai/molis-work-service-runtime-host";
import {
  createNetworkForwarderCore,
  type ForwarderAddress, type ForwarderPorts, type ForwarderReply, type ForwarderRequest, type ForwarderStart,
} from "./network-forwarder.js";

// Test routes come only as this process's own argument, which only the Host that starts it sets (`startNetworkForwarder`). The test
// port rides on that one lookup's answer, so another name (or an address written as the target) with the same public address still
// takes the ordinary TCP connection.
const { testRoutes, socketRoot } = (process.argv[2] ? JSON.parse(process.argv[2]) : {}) as ForwarderStart;
const ports: ForwarderPorts = {
  lookup: async hostname => {
    if (testRoutes && Object.hasOwn(testRoutes, hostname)) return [{ address: "93.184.216.34", family: 4, testPort: testRoutes[hostname] }];
    return lookup(hostname, { all: true, verbatim: true });
  },
  // Only this name, asked of the DNS servers this machine is configured with (`ENOTFOUND` treated as empty so unknown names fail closed as 403).
  records: hostname => resolveSystemAddressRecords(hostname, { ignoreNotFound: true }),
  dial: (target: ForwarderAddress & { readonly testPort?: number }, port) => target.testPort === undefined
    ? connect({ host: target.address, family: target.family, port })
    : connect(target.testPort, LOOPBACK_BIND_HOST),
  proxy: (url, target: ForwarderAddress & { readonly testPort?: number }) =>
    target.testPort !== undefined ? { kind: "direct" } : selectSystemProxy(url, target.address),
  dialProxy: proxy => {
    const host = bareHostname(proxy.hostname);
    const port = proxy.port ? Number(proxy.port) : proxy.protocol === "https:" ? 443 : 80;
    return proxy.protocol === "https:"
      ? tlsConnect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: true })
      : connect({ host, port });
  },
};

const core = createNetworkForwarderCore(ports);
const reply = (message: ForwarderReply) => { process.send?.(message); };
let socketDirectory: string | undefined;

function removeSocketDirectory(): void {
  if (!socketDirectory) return;
  rmSync(socketDirectory, { recursive: true, force: true });
  socketDirectory = undefined;
}

async function listen(): Promise<void> {
  core.server.listen(0, LOOPBACK_BIND_HOST);
  await once(core.server, "listening");
  const { port } = core.server.address() as AddressInfo;
  if (!socketRoot) {
    reply({ t: "listening", port });
    return;
  }
  socketDirectory = mkdtempSync(join(socketRoot, "fwd-"));
  chmodSync(socketDirectory, 0o700);
  const socketPath = join(socketDirectory, "forwarder.sock");
  // A Unix socket's path has room for 107 bytes; a longer temporary directory fails here, closed, rather than at a worker's connect.
  if (Buffer.byteLength(socketPath) > 100) throw new Error("The forwarder's socket path is too long for a Unix socket");
  const socketListener = core.createListener();
  socketListener.listen(socketPath);
  await once(socketListener, "listening");
  chmodSync(socketPath, 0o600);
  reply({ t: "listening", port, socketPath });
}

process.on("message", (message: ForwarderRequest) => {
  switch (message.t) {
    case "issue":
      reply({ t: "issued", id: message.id, token: core.issue() });
      return;
    case "revoke":
      core.revoke(message.token);
      reply({ t: "revoked", id: message.id });
      return;
    case "env": {
      for (const name of SYSTEM_PROXY_ENV_NAMES) {
        const value = message.env[name];
        if (value) process.env[name] = value;
        else delete process.env[name];
      }
      const extraCa = message.env.NODE_EXTRA_CA_CERTS;
      void (extraCa ? trustExtraCertificates(extraCa) : Promise.resolve())
        .finally(() => reply({ t: "env_updated", id: message.id }));
      return;
    }
    case "close":
      void core.close().finally(() => {
        removeSocketDirectory();
        reply({ t: "closed", id: message.id });
        process.disconnect?.();
      });
      return;
  }
});
// The Host went away (or closed it): so does every connection it forwarded.
process.on("disconnect", () => process.exit(0));
process.on("exit", removeSocketDirectory);
if (socketRoot) {
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
}
void listen().catch(error => {
  removeSocketDirectory();
  reply({ t: "failed", error: error instanceof Error ? error.message : String(error) });
  process.disconnect?.();
});
