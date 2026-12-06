import type { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";

/**
 * Test-only: one installation's grants with a permission added or taken away, the installation stopped and started again around the
 * change when it was running. Since install means grant (user decision 2026-11-28) no person-facing door changes one permission; tests that
 * check what a call does when its installation does not hold a permission (or stops holding it mid-call) reach the Runtime's own `grant()`.
 * The stop withdraws the live activation's authority first, as a disable does.
 *
 * It goes around the installation's `PluginSupervisor`: the supervisor's `grantsOf` (what the Host's permission service reads for an
 * enabled plugin, `holdsPermission`) keeps the grants it cached when it last started the plugin. A test that checks what the permission
 * service answers after this change must restart the plugin through its supervisor (`supervisor.restart(pluginId)`), or it is green
 * against the old grants.
 */
export async function setInstallGrant(runtime: Pick<PluginRuntime, "get" | "stop" | "grant" | "start">, installId: string, permission: string, granted: boolean): Promise<void> {
  const current = runtime.get(installId), running = current.state === "running";
  const next = granted ? [...new Set([...current.grants, permission])] : current.grants.filter(held => held !== permission);
  if (next.length === current.grants.length) return;
  if (running) await runtime.stop(installId, { preserve_enabled: true });
  runtime.grant(installId, next);
  if (running) await runtime.start(installId);
}

/** Test-only: the Host's `servicePermits` answered from the installation's own grants, for a Home plugin host a test opens without the Host's permission service. */
export const installationGrantsAnswer = (record: { readonly grants: readonly string[] }, permission: string): boolean => record.grants.includes(permission);
