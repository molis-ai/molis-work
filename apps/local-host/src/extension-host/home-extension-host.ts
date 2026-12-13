/**
 * The Home's ExtensionHost pool: every ordinary plugin runs in the strictly confined default ExtensionHost (`none`); plugins whose
 * `local_access` (`local:files` / `local:network`) was explicitly granted by the person run in a separate tier ExtensionHost carrying
 * only the approved capability while still enforcing C-03/C-04 hard floors, so ordinary plugins are never widened.
 */
import { resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { catalogWorkspaceRoots } from "../catalog-workspace-roots.js";
import { ExtensionHost } from "./extension-host.js";
import { BUILTIN_PLUGINS_DIRECTORY, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch, type LocalAccessPolicy } from "./launch.js";
import { startNetworkForwarder, type NetworkForwarder } from "./network-forwarder.js";

interface HomeHosts {
  readonly tiers: Map<string, Promise<ExtensionHost>>;
  forwarder?: Promise<NetworkForwarder>;
}

const hosts = new Map<string, HomeHosts>();
const standaloneHosts = new Map<string, Promise<ExtensionHost>>();

function accessTierKey(localAccess?: LocalAccessPolicy): string {
  const files = localAccess?.files === true;
  const network = localAccess?.network === true;
  if (!files && !network) return "none";
  return `${files ? "files" : ""}${files && network ? "+" : ""}${network ? "network" : ""}`;
}

export function homeExtensionHost(homeDirectory: string, localAccess?: LocalAccessPolicy): Promise<ExtensionHost> {
  const home = resolve(homeDirectory);
  const tier = accessTierKey(localAccess);
  const pool: HomeHosts = hosts.get(home) ?? { tiers: new Map() };
  hosts.set(home, pool);
  const { tiers } = pool;
  const existing = tiers.get(tier);
  if (existing) return existing;
  const effective = tier === "none" ? undefined : { ...(localAccess?.files ? { files: true } : {}), ...(localAccess?.network ? { network: true } : {}) };
  const started = (async () => {
    const roots = extensionHostCodeRoots(home);
    const workspaceRoots = process.platform === "linux" && effective?.files ? catalogWorkspaceRoots(home)() : undefined;
    let forwarder: NetworkForwarder | undefined;
    if (effective?.network && (process.platform === "darwin" || process.platform === "linux")) {
      if (!pool.forwarder) {
        let startedForwarder: Promise<NetworkForwarder> | undefined;
        const invalidateForwarder = () => {
          if (hosts.get(home) !== pool || pool.forwarder !== startedForwarder) return;
          pool.forwarder = undefined;
          // Network-tier ExtensionHosts are pinned to the crashed forwarder's port/socket; evict and stop them so the next launch recovers automatically.
          for (const [tierKey, tierPromise] of [...pool.tiers.entries()]) {
            if (tierKey !== "network" && tierKey !== "files+network") continue;
            pool.tiers.delete(tierKey);
            void tierPromise.then(host => host.stop()).catch(() => undefined);
          }
          if (!pool.tiers.size && !pool.forwarder && hosts.get(home) === pool) hosts.delete(home);
        };
        startedForwarder = startNetworkForwarder({
          unixSocket: process.platform === "linux",
          onExit: invalidateForwarder,
        }).catch(() => {
          if (pool.forwarder === startedForwarder) pool.forwarder = undefined;
          throw new ActionError("extension_host.runtime_unavailable", "The Home's network forwarder could not start", { kind: "unavailable" });
        });
        pool.forwarder = startedForwarder;
      }
      forwarder = await pool.forwarder;
    }
    const launch = await extensionHostLaunch(roots, EXTENSION_HOST_DIRECTORY, {
      home, localAccess: effective, workspaceRoots, forwarderPort: forwarder?.port, forwarderSocket: forwarder?.socketPath,
    });
    return new ExtensionHost({ launch, forwarder });
  })();
  tiers.set(tier, started);
  // A launch that failed (e.g. unsupported platform) is tried again on the next use, not remembered.
  started.catch(() => {
    if (tiers.get(tier) === started) tiers.delete(tier);
    if (!tiers.size && !pool.forwarder && hosts.get(home) === pool) hosts.delete(home);
  });
  return started;
}

/**
 * A confined ExtensionHost for a Home-free standalone project (PG094-CLI-02/03): reads only the ExtensionHost and shipped
 * built-in bundles, with zero Home directories or installed package roots, and stops when its standalone project closes.
 */
export function standaloneExtensionHost(scopeKey: string): Promise<ExtensionHost> {
  const key = resolve(scopeKey);
  const existing = standaloneHosts.get(key);
  if (existing) return existing;
  const started = (async () => {
    const roots = [EXTENSION_HOST_DIRECTORY, BUILTIN_PLUGINS_DIRECTORY];
    return new ExtensionHost({ launch: await extensionHostLaunch(roots) });
  })();
  standaloneHosts.set(key, started);
  started.catch(() => { if (standaloneHosts.get(key) === started) standaloneHosts.delete(key); });
  return started;
}

/** Sweep only this Home's existing tiers, without starting a process for a dormant plugin. */
export async function sweepHomeExtensionHosts(homeDirectory: string, cutoff: number): Promise<void> {
  const pool = hosts.get(resolve(homeDirectory));
  if (pool) await Promise.all([...pool.tiers.values()].map(async host => (await host).sweepIdle(cutoff)));
}

/** End the Home's ExtensionHost processes (confined and any approved `local_access` tiers): all plugin workers end with them. */
export async function closeHomeExtensionHost(homeDirectory: string): Promise<void> {
  const home = resolve(homeDirectory), pool = hosts.get(home);
  if (!pool) return;
  const forwarderPromise = pool.forwarder;
  const tierPromises = [...pool.tiers.values()];
  pool.forwarder = undefined;
  pool.tiers.clear();
  hosts.delete(home);
  // A pending issue cannot start a worker after stop(). Keep the forwarder listening until every tier has exited.
  const forwarder = await forwarderPromise?.catch(() => undefined);
  forwarder?.stopIssuing();
  await Promise.allSettled(tierPromises.map(async started => {
    const host = await started.catch(() => undefined);
    await host?.stop();
  }));
  await forwarder?.close();
}

/** End a standalone Home-free project's ExtensionHost, when one was started. */
export async function closeStandaloneExtensionHost(scopeKey: string): Promise<void> {
  const key = resolve(scopeKey), started = standaloneHosts.get(key);
  if (!started) return;
  standaloneHosts.delete(key);
  const host = await started.catch(() => undefined);
  await host?.stop();
}
