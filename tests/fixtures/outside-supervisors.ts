import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * A plugin runtime a test starts beside a Host rather than in the Host's supervisors. The Host's permission service counts a plugin enabled
 * (C-09) only when a supervisor, or a set the Host runs beside them (`runsPluginsBeside`, as the developer entry does), counts it (batch 113
 * P 0a); this registers the runtime's installed and running plugins there. A disabled, crashed, quarantined or uninstalled one does not count,
 * and every other rule of the service (deny, prompt, scope default, cross-space) applies as it does in production. A test of a bare
 * `LocalHost` has no such method and gives it the same chain with `hostPluginPermits` (`./plugin-permits.ts`).
 */
export function runsOutsideSupervisors(host: { runsPluginsBeside?(partitionId: string, plugins: { enabledPluginIds(): readonly string[] }): () => void },
  partitionId: string, runtime: { list(): readonly PluginInstanceRecord[] }): () => void {
  return host.runsPluginsBeside?.(partitionId, { enabledPluginIds: () => {
    // A runtime whose test closed its install library has nothing enabled any more.
    try { return runtime.list().filter(record => record.state === "installed" || record.state === "running").map(record => record.plugin_id); } catch { return []; }
  } }) ?? (() => {});
}
