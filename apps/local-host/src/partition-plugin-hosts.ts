import { realpathSync } from "node:fs";
import type { PartitionPluginHost } from "./partition-plugin-host.js";

// Which Homes have a partition plugin host running now. A leaf: whoever only asks for the running host reads it here, and nothing here can
// start one (`partitionPluginHostFor` does).

const hosts = new Map<string, PartitionPluginHost>();

/**
 * A Home's hosts are keyed by its real path. Every lookup of a running host asks (each action's availability does), so a path's real path is
 * read once; one that cannot be read yet (the Home is not made) is asked again next time. This rests on a Home's folder not being pointed
 * elsewhere while its host runs: the app opens one Home for its life and never moves the link to it, and a closed host forgets its path, so
 * a Home opened again (a test's, a restore's) is resolved afresh.
 */
const realHomes = new Map<string, string>();
export function partitionHostHome(home: string): string {
  const known = realHomes.get(home);
  if (known !== undefined) return known;
  try {
    const real = realpathSync(home);
    realHomes.set(home, real);
    return real;
  } catch { return home; }
}

/** This Home's partition plugin host when one exists; never makes one. */
export function existingPartitionPluginHost(home: string | undefined): PartitionPluginHost | undefined {
  if (home === undefined) return undefined;
  const host = hosts.get(partitionHostHome(home));
  return host && !host.closed ? host : undefined;
}

/** The host `partitionPluginHostFor` just made, in place of a closed one. */
export function keepPartitionPluginHost(host: PartitionPluginHost): void { hosts.set(host.home, host); }

/** A closing host leaves, and the paths that led to its Home are forgotten. */
export function dropPartitionPluginHost(host: PartitionPluginHost): void {
  if (hosts.get(host.home) === host) hosts.delete(host.home);
  for (const [given, real] of realHomes) if (real === host.home) realHomes.delete(given);
}
