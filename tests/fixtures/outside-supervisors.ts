import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * A plugin runtime a test starts beside a Host rather than in the Host's supervisors. The Host's permission service counts a plugin enabled
 * (C-09) only when a supervisor, or a set the Host runs beside them (`runsPluginsBeside`, as the developer entry does), counts it (batch 113
 * P 0a); this registers the runtime's installed and running plugins there. A disabled, crashed, quarantined or uninstalled one does not count,
 * and every other rule of the service (deny, prompt, scope default, cross-space) applies as it does in production. A test of a bare
 * `LocalHost` has no such method and gives it the same chain with `hostPluginPermits` (`./plugin-permits.ts`).
 */
/** What a set run beside a partition's supervisors answers, as a supervisor does: which plugins it counts enabled, and what each holds. */
export interface BesideSet {
  enabledPluginIds(): readonly string[];
  manifest(pluginId: string): { readonly permissions: readonly { readonly permission: string; readonly reason: string }[] } | undefined;
  grantsOf(pluginId: string): readonly string[] | undefined;
}

export function runsOutsideSupervisors(host: { runsPluginsBeside?(partitionId: string, plugins: BesideSet): () => void },
  partitionId: string, runtime: { list(): readonly PluginInstanceRecord[] }): () => void {
  const enabled = () => {
    // A runtime whose test closed its install library has nothing enabled any more.
    try { return runtime.list().filter(record => record.state === "installed" || record.state === "running"); } catch { return []; }
  };
  const running = (pluginId: string) => enabled().find(record => record.plugin_id === pluginId && record.state === "running");
  // What it holds is its running installation's grants, which the runtime already capped at what its Manifest declares when it installed
  // them (`normalizeGrants`): the declared side is read back from those grants, so `heldPermissions` answers exactly them.
  return host.runsPluginsBeside?.(partitionId, {
    enabledPluginIds: () => enabled().map(record => record.plugin_id),
    manifest: pluginId => { const record = running(pluginId); return record && { permissions: record.grants.map(permission => ({ permission, reason: "" })) }; },
    grantsOf: pluginId => running(pluginId)?.grants,
  }) ?? (() => {});
}
