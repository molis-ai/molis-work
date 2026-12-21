import { homeBinding, homeTablesKey } from "./home-tables.js";
import type { PartitionPluginHost } from "./partition-plugin-host.js";

// Which Homes have a partition plugin host running now. A leaf: whoever only asks for the running host reads it here, and nothing here can
// start one (`partitionPluginHostFor` does).

const hosts = homeBinding<PartitionPluginHost>("partition-plugin-host");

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

/** The host `partitionPluginHostFor` just made, in place of a closed one. */
export function keepPartitionPluginHost(host: PartitionPluginHost): void { hosts.bind(host.home, host); }

/** A closing host leaves. */
export function dropPartitionPluginHost(host: PartitionPluginHost): void { hosts.drop(host.home, host); }
