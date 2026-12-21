/**
 * The Home's ExtensionHost pool: every ordinary plugin runs in the strictly confined default ExtensionHost (`none`); plugins whose
 * `local_access` (`local:files` / `local:network`) was explicitly granted by the person run in a separate tier ExtensionHost carrying
 * only the approved capability while still enforcing C-03/C-04 hard floors, so ordinary plugins are never widened.
 */
import { resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { catalogWorkspaceRoots } from "../catalog-workspace-roots.js";
import { ExtensionHost } from "./extension-host.js";
import { PREINSTALLED_PLUGINS_DIRECTORY, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch, type LocalAccessPolicy } from "./launch.js";
import { startNetworkForwarder, type NetworkForwarder } from "./network-forwarder.js";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "../home-tables.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

interface HomeHosts {
  readonly tiers: Map<string, Promise<ExtensionHost>>;
  forwarder?: Promise<NetworkForwarder>;
  retiring?: Promise<void>;
  closing?: Promise<void>;
}

// Its Host ends them first (`closeHomeExtensionHost`); a pool still there when the Home is let go is ended here, never left running.
const hosts = homeSlot<HomeHosts>("extension-hosts", () => ({ tiers: new Map() }), {
  release: pool => { void stopPool(pool).catch(error => hostLog.warn("extension_host", "close_failed", error)); },
});
const standaloneHosts = new Map<string, { started: Promise<ExtensionHost>; closing?: Promise<void> }>();
const networkTiers = ["network", "files+network"];
const stopped = () => new ActionError("extension_host.runtime_unavailable", "The ExtensionHost stopped", { text_key: "common.error.unavailable", kind: "unavailable" });

function accessTierKey(localAccess?: LocalAccessPolicy): string {
  const files = localAccess?.files === true;
  const network = localAccess?.network === true;
  if (!files && !network) return "none";
  return `${files ? "files" : ""}${files && network ? "+" : ""}${network ? "network" : ""}`;
}

// Both network tiers are pinned to this listener. Keep their exits visible to a concurrent Home close.
async function retireNetwork(home: string, pool: HomeHosts): Promise<void> {
  const forwarder = pool.forwarder;
  pool.forwarder = undefined;
  const stopping = [pool.retiring];
  for (const key of networkTiers) {
    const tier = pool.tiers.get(key);
    if (!tier) continue;
    pool.tiers.delete(key);
    stopping.push(tier.then(host => host.stop()));
  }
  const retiring = Promise.allSettled(stopping).then(async () => (await forwarder)?.close());
  pool.retiring = retiring;
  try { await retiring; }
  finally {
    if (pool.retiring === retiring) pool.retiring = undefined;
    if (!pool.closing && !pool.retiring && !pool.tiers.size) dropHomeTable(home, hosts, pool);
  }
}

export function homeExtensionHost(homeDirectory: string, localAccess?: LocalAccessPolicy): Promise<ExtensionHost> {
  // One Home, one pool, however its path is spelled: a link to it (macOS `/var` → `/private/var`) must not start a second set of processes.
  const home = resolveHomeDirectory(homeDirectory);
  const tier = accessTierKey(localAccess);
  const pool = homeTable(home, hosts);
  if (pool.closing) return Promise.reject(stopped());
  const { tiers } = pool;
  const existing = tiers.get(tier);
  if (existing) return existing;
  const effective = tier === "none" ? undefined : { ...(localAccess?.files ? { files: true } : {}), ...(localAccess?.network ? { network: true } : {}) };
  const started: Promise<ExtensionHost> = (async () => {
    const roots = extensionHostCodeRoots(home);
    const workspaceRoots = process.platform === "linux" && effective?.files ? catalogWorkspaceRoots(home)() : undefined;
    let listener: Promise<NetworkForwarder> | undefined;
    if (effective?.network && (process.platform === "darwin" || process.platform === "linux")) {
      listener = pool.forwarder ??= startNetworkForwarder({
        unixSocket: process.platform === "linux",
        onExit: () => {
          if (!pool.closing && pool.forwarder === listener) void retireNetwork(home, pool);
        },
      }).catch(() => {
        if (pool.forwarder === listener) pool.forwarder = undefined;
        throw new ActionError("extension_host.runtime_unavailable", "The Home's network forwarder could not start", { text_key: "common.error.unavailable", kind: "unavailable" });
      });
    }
    const forwarder = listener && await listener;
    const launch = await extensionHostLaunch(roots, EXTENSION_HOST_DIRECTORY, {
      home, localAccess: effective, workspaceRoots, forwarderPort: forwarder?.port, forwarderSocket: forwarder?.socketPath,
    });
    if (listener && pool.forwarder !== listener) throw stopped();
    return new ExtensionHost({ launch, forwarder });
  })().catch(async error => {
    if (tiers.get(tier) === started) {
      tiers.delete(tier);
      if (!pool.closing && effective?.network && pool.forwarder && !networkTiers.some(key => tiers.has(key))) {
        await retireNetwork(home, pool);
      } else if (!pool.closing && !pool.retiring && !tiers.size) dropHomeTable(home, hosts, pool);
    }
    throw error;
  });
  tiers.set(tier, started);
  return started;
}

/**
 * A confined ExtensionHost for a Home-free standalone project (PG094-CLI-02/03): reads only the ExtensionHost and shipped
 * preinstalled packages, with zero Home directories or installed package roots, and stops when its standalone project closes.
 */
export function standaloneExtensionHost(scopeKey: string): Promise<ExtensionHost> {
  const key = resolve(scopeKey);
  const existing = standaloneHosts.get(key);
  if (existing?.closing) return Promise.reject(stopped());
  if (existing) return existing.started;
  const started = (async () => {
    const roots = [EXTENSION_HOST_DIRECTORY, PREINSTALLED_PLUGINS_DIRECTORY];
    return new ExtensionHost({ launch: await extensionHostLaunch(roots) });
  })();
  standaloneHosts.set(key, { started });
  started.catch(() => { if (!standaloneHosts.get(key)?.closing) standaloneHosts.delete(key); });
  return started;
}

/** Sweep only this Home's existing tiers, without starting a process for a dormant plugin. */
export async function sweepHomeExtensionHosts(homeDirectory: string, cutoff: number): Promise<void> {
  const pool = existingHomeTable(homeDirectory, hosts);
  if (pool && !pool.closing) await Promise.all([...pool.tiers.values()].map(async host => (await host).sweepIdle(cutoff)));
}

/** End the Home's ExtensionHost processes (confined and any approved `local_access` tiers): all plugin workers end with them. */
export async function closeHomeExtensionHost(homeDirectory: string): Promise<void> {
  const pool = existingHomeTable(homeDirectory, hosts);
  if (!pool) return;
  return stopPool(pool).finally(() => { dropHomeTable(homeDirectory, hosts, pool); });
}

function stopPool(pool: HomeHosts): Promise<void> {
  return pool.closing ??= (async () => {
    // A pending issue cannot start a worker after stop(). Keep the forwarder listening until every tier has exited.
    const forwarder = await pool.forwarder?.catch(() => undefined);
    forwarder?.stopIssuing();
    await Promise.allSettled([pool.retiring, ...Array.from(pool.tiers.values(), started => started.then(host => host.stop()))]);
    await forwarder?.close();
  })();
}

/** End a standalone Home-free project's ExtensionHost, when one was started. */
export async function closeStandaloneExtensionHost(scopeKey: string): Promise<void> {
  const key = resolve(scopeKey), entry = standaloneHosts.get(key);
  if (!entry) return;
  return entry.closing ??= entry.started.then(host => host.stop(), () => undefined).finally(() => { standaloneHosts.delete(key); });
}
