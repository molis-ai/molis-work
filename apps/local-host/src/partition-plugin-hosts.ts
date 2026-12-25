import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginIntegrationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { PartitionPluginHost } from "./partition-plugin-host.js";
import { homeBinding, homeTablesKey, hostLog } from "@molis-ai/molis-work-host-base";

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

/** Keeps a plugin running in this partition until released, starting one that only sleeps. Null for one that is turned off there, taken out of it or gone, which is never started. */
export async function keepPluginUp(home: string, partitionId: string, pluginId: string): Promise<{ release(): void } | null> {
  if (existingPartitionPluginHost(home)?.isOn(pluginId, partitionId) === false) return null;
  return await outsidePluginAction(() => startPartitionPeer(home, partitionId, pluginId)) ?? { release() {} };
}

/**
 * Runs `work` with the plugins up that it goes through without calling them: the one a source, a web search, or the reader of a site or a document is
 * from. A plugin woken alone, and work that runs with the project closed, would find them asleep (S-partition-wake-scope). Only plugins enabled in this
 * partition start; an open one runs them already, or is starting them. They stay up a while after, so what is still checked of them when the answer is kept stands.
 */
export async function withDeclaringPlugins<T>(home: string | undefined, partitionId: string, declares: (integration: PluginIntegrationDeclaration) => boolean, work: () => Promise<T>): Promise<T> {
  const host = existingPartitionPluginHost(home);
  if (!host) return work();
  const held: ({ release(): void } | undefined)[] = [];
  try {
    // One that cannot be started is not there: what needs it says so.
    for (const owner of host.declaring(declares)) held.push(await outsidePluginAction(() => startPartitionPeer(home, partitionId, owner)).catch(() => undefined));
    return await work();
  } finally { for (const lease of held) lease?.release(); }
}

/** The host `partitionPluginHostFor` just made, in place of a closed one. */
export function keepPartitionPluginHost(host: PartitionPluginHost): void { hosts.bind(host.home, host); }

/** A closing host leaves. */
export function dropPartitionPluginHost(host: PartitionPluginHost): void { hosts.drop(host.home, host); }

/** The start of a plugin's continuation in this Home (`agentContinuationStarts`): nothing runs its plugins, nothing starts now. */
export function continuePluginRound(home: string, request: AgentContinuationStartRequest, agents: Pick<AgentHost, "dispatches">, pieces?: ActionCallContext["pieces_of_work"]): Promise<AgentContinuationStartAnswer> {
  return existingPartitionPluginHost(home)?.continueRound(request, agents, pieces) ?? Promise.resolve({ later: { code: "agent.continuation_owner_not_running" } });
}
