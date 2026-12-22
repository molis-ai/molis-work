import { homeBinding, homeTablesKey } from "./home-tables.js";
import type { PartitionPluginHost } from "./partition-plugin-host.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

// Which Homes have a partition plugin host running now. A leaf: whoever only asks for the running host reads it here, and nothing here can
// start one (`partitionPluginHostFor` does).

// Its Host closes it first; one still running when the Home is let go is closed here, not left running.
const hosts = homeBinding<PartitionPluginHost>("partition-plugin-host", {
  release: host => { void host.close().catch(error => hostLog.warn("plugins", "partition_host_close_failed", error)); },
});

/**
 * The Home's real path, as the container names it: a running host's own paths are built from it, so every spelling of the Home (a link
 * above it, another letter case on a disk that does not tell them apart) reaches the same host and the same files.
 */
export const partitionHostHome = (home: string): string => homeTablesKey(home);

/** This Home's partition plugin host when one exists; never makes one. */
export function existingPartitionPluginHost(home: string | undefined): PartitionPluginHost | undefined {
  if (home === undefined) return undefined;
  const host = hosts.get(home);
  return host && !host.closed ? host : undefined;
}

/**
 * Keeps another plugin of this partition running while one of its actions is called, starting it when it is asleep; the assembly refuses one
 * that is not enabled there. None when there is nothing to keep or start.
 */
export async function startPartitionPeer(home: string | undefined, partitionId: string, pluginId: string): Promise<{ release(): void } | undefined> {
  const host = existingPartitionPluginHost(home), held = await host?.assembly.hold(pluginId, partitionId);
  // An open partition already runs what it enables. Reading its membership here would wait for the very action that makes this call.
  if (!host || held || host.isPartitionOpen(partitionId) || !host.plugins().includes(pluginId)) return held;
  return host.assembly.acquire(pluginId, partitionId, "call");
}

/** The host `partitionPluginHostFor` just made, in place of a closed one. */
export function keepPartitionPluginHost(host: PartitionPluginHost): void { hosts.bind(host.home, host); }

/** A closing host leaves. */
export function dropPartitionPluginHost(host: PartitionPluginHost): void { hosts.drop(host.home, host); }
