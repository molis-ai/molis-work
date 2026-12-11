/**
 * The network forwarder's own thread (`network-forwarder.ts` starts it). It runs apart from the Host's main thread because that thread
 * blocks on a plugin's synchronous code for as long as `EXTENSION_HOST_SILENCE_MS`: in it, every plugin's traffic would stop meanwhile.
 *
 * The policy is `network-forwarder-core.ts`; this file gives it the system resolver and plain TCP connects, listens on numeric loopback
 * (S-01) and answers the Host's `issue` and `revoke`. Credentials never leave the thread except to the Host that asked for one.
 */
import { lookup, resolve4, resolve6 } from "node:dns/promises";
import { connect } from "node:net";
import { parentPort } from "node:worker_threads";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";
import { createNetworkForwarderCore, type ForwarderPorts } from "./network-forwarder-core.js";
import type { ForwarderReply, ForwarderRequest } from "./network-forwarder.js";

const noRecords = (error: NodeJS.ErrnoException): string[] => {
  if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
  throw error;
};

const systemPorts: ForwarderPorts = {
  lookup: async hostname => await lookup(hostname, { all: true, verbatim: true }),
  // The same question as `resolveSystemAddressRecords` (agent-host): only this name, of the DNS servers this machine is configured with.
  records: async hostname => {
    const [v4, v6] = await Promise.all([resolve4(hostname).catch(noRecords), resolve6(hostname).catch(noRecords)]);
    return [...v4, ...v6];
  },
  dial: (target, port) => connect({ host: target.address, family: target.family, port }),
};

const port = parentPort!;
const core = createNetworkForwarderCore(systemPorts);
const reply = (message: ForwarderReply) => port.postMessage(message);

core.server.on("error", error => reply({ t: "failed", error: error.message }));
core.server.listen(0, LOOPBACK_BIND_HOST, () => {
  const address = core.server.address();
  if (address && typeof address === "object") reply({ t: "listening", port: address.port });
});

port.on("message", (message: ForwarderRequest) => {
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
        port.close();
      });
      return;
  }
});
