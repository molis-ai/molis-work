import type { NodeHostOptions } from "@prologue/sdk/node";
import { resolveHostWithFakeIpFallback } from "@molis-ai/molis-work-host-base";
import { commandCaches } from "./prologue-write-checks.js";

/**
 * How this Host's commands reach the disk and the network, given to the Node Host once (65-0). Commands run in the system sandbox
 * without network unless a command asks for it (`grants.network`, reviewed like any command); one that does reaches only the common
 * development package sources (decision 98 ④), through the Host's CONNECT relay and the same address check as model calls, fake-IP
 * proxy addresses resolved by `resolveHostWithFakeIpFallback`. A command reads and runs the whole disk except protected files, and beyond its
 * workspace and temporary directory writes only the package managers' caches (decision 99 ⑧). `commandHosts` is read for every command and
 * every connection, so the person's network switch (`prologue-network.ts`) closes it at once.
 *
 * `commandLocalPorts` (115-2) says for each command whether it may open and reach this Mac's own ports, for development servers and the
 * tests that start one; the same switch closes them. A command could then call Molis Work's own local service, so `privatePaths` names
 * where the Homes keep their credentials: neither a command nor a file tool gets in there.
 */
export function commandBoundary(storageRoot: string, { commandHosts, commandLocalPorts, privatePaths = () => [], readOnlyPaths }:
  Pick<NonNullable<NodeHostOptions["network"]>, "commandHosts" | "commandLocalPorts"> & { readonly privatePaths?: () => readonly string[]; readonly readOnlyPaths?: () => readonly string[] }, env: NodeJS.ProcessEnv = process.env) {
  return {
    resolveHost: resolveHostWithFakeIpFallback,
    network: { env, commandHosts, commandLocalPorts },
    privatePaths,
    ...(readOnlyPaths ? { readOnlyPaths } : {}),
    ...commandCaches({ path: env.PATH, storageRoot }),
  };
}
