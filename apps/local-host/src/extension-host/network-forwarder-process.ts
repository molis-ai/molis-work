/**
 * The network forwarder's own process (`network-forwarder.ts` starts it). It runs apart from the Host, not as a thread of it:
 *
 * - the Host's main thread blocks on a plugin's synchronous code for as long as `EXTENSION_HOST_SILENCE_MS`, and every plugin's traffic
 *   would stop meanwhile;
 * - what plugins make it hold — open connections, name lookups that never answer — would otherwise come out of the Host's own file
 *   descriptors and of the thread pool its file, crypto and zlib work shares. Here they come out of this process alone: a plugin can
 *   at worst stall the network of plugins, never the Host.
 *
 * The policy is `network-forwarder-core.ts`; this file gives it the system resolver and plain TCP connects, listens on numeric loopback
 * (S-01) and answers the Host's `issue` and `revoke` over the IPC channel. It holds no secret but the credentials it issues, which go
 * only to the Host that asked; its environment is empty. When the Host goes away, so does it.
 */
import { lookup, resolve4, resolve6 } from "node:dns/promises";
import { connect } from "node:net";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";
import { createNetworkForwarderCore, type ForwarderAddress, type ForwarderPorts } from "./network-forwarder-core.js";
import type { ForwarderReply, ForwarderRequest, NetworkForwarderOptions } from "./network-forwarder.js";

const noRecords = (error: NodeJS.ErrnoException): string[] => {
  if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
  throw error;
};

// Test routes come only as this process's own argument, which only the Host that starts it sets (`startNetworkForwarder`). The test
// port rides on that one lookup's answer, so another name (or an address written as the target) with the same public address still
// takes the ordinary TCP connection.
const { testRoutes } = (process.argv[2] ? JSON.parse(process.argv[2]) : {}) as NetworkForwarderOptions;
const ports: ForwarderPorts = {
  lookup: async hostname => {
    if (testRoutes && Object.hasOwn(testRoutes, hostname)) return [{ address: "93.184.216.34", family: 4, testPort: testRoutes[hostname] }];
    return lookup(hostname, { all: true, verbatim: true });
  },
  // The same question as `resolveSystemAddressRecords` (agent-host): only this name, of the DNS servers this machine is configured with.
  records: async hostname => {
    const [v4, v6] = await Promise.all([resolve4(hostname).catch(noRecords), resolve6(hostname).catch(noRecords)]);
    return [...v4, ...v6];
  },
  dial: (target: ForwarderAddress & { readonly testPort?: number }, port) => target.testPort === undefined
    ? connect({ host: target.address, family: target.family, port })
    : connect(target.testPort, LOOPBACK_BIND_HOST),
};

const core = createNetworkForwarderCore(ports);
const reply = (message: ForwarderReply) => { process.send?.(message); };

core.server.on("error", error => reply({ t: "failed", error: error.message }));
core.server.listen(0, LOOPBACK_BIND_HOST, () => {
  const address = core.server.address();
  if (address && typeof address === "object") reply({ t: "listening", port: address.port });
});

process.on("message", (message: ForwarderRequest) => {
  switch (message.t) {
    case "issue":
      reply({ t: "issued", id: message.id, token: core.issue() });
      return;
    case "revoke":
      core.revoke(message.token);
      reply({ t: "revoked", id: message.id });
      return;
    case "close":
      void core.close().finally(() => {
        reply({ t: "closed", id: message.id });
        process.disconnect?.();
      });
      return;
  }
});
// The Host went away (or closed it): so does every connection it forwarded.
process.on("disconnect", () => process.exit(0));
