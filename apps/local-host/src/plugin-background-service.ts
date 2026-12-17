import { ActionError, type ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginInstanceRecord, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { createPluginBackgroundClient, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { onHomePermissionRevoked } from "./permission-host.js";
import { runBackgroundWorkIn } from "./ui-locale-memory.js";
import { outlivesCall } from "./extension-host/handle-lifetimes.js";

/**
 * Definitions that declare a background command or an activation's jobs; only they get `services.background`, whether the plugin is the Host's
 * own build or an installed code package in the ExtensionHost (S-67, PG-017 P3, PG-038).
 */
export function hasPluginBackground(definition: PluginDefinition): boolean {
  return !!definition.manifest.actions?.some(action => action.action.background_job) || !!definition.manifest.background?.jobs.length;
}

/** What the executor says about the activation its jobs run in (PG-038): who it acts as, its project, how to read its record again. */
interface PluginJobGate {
  readonly actor_id: string;
  readonly home?: string;
  /** The Runtime's original context, if the executor decorated it with a Host grant check. */
  readonly activation?: PluginInstance;
  /** A project instance's project; none for a Home instance. */
  readonly project_id?: string;
  /** Reads the installation's record from the Runtime's repository; absent when the Host cannot, and then no job runs. */
  readonly record?: () => PluginInstanceRecord | null;
}

export function pluginBackgroundFor(definition: PluginDefinition, context: PluginStartContext, assertActive: () => void, jobs: PluginJobGate) {
  if (!hasPluginBackground(definition)) return undefined;
  const declarations = definition.manifest.background?.jobs ?? [];
  const home = jobs.home;
  const withLocale = home ? <T>(run: (locale: ActionLocale) => T) => runBackgroundWorkIn(home, run) : undefined;
  const subscribeGrantChanges = home ? (check: () => void) => onHomePermissionRevoked(home, check) : undefined;
  const background = createPluginBackgroundClient({ install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission),
    installationPermissions: definition.manifest.permissions.map(row => row.permission), withLocale, subscribeGrantChanges,
    ...(declarations.length ? { jobs: { declarations, activation: jobs.activation ?? context, actor_id: jobs.actor_id, plugin_uuid: definition.manifest.plugin_uuid, ...(jobs.project_id ? { project_id: jobs.project_id } : {}),
      assertInstallationCurrent: installationCheck(jobs.record),
      subscribe: subscribeGrantChanges,
      // Each job is an operation of its own: the call records name it, never the call that kept it.
      operation: run => withCallId(newCallId(), () => withLocale ? withLocale(run) : run()) } } : {}) });
  // A run and a kept job are the activation's, not the call's that made them: a plugin in the ExtensionHost cancels them from a later call.
  const { start, keep } = background.client;
  return { ...background, client: Object.freeze({
    async start<T>(...args: Parameters<typeof start<T>>) { const run = await start<T>(...args); return outlivesCall(run, run.result); },
    keep(...args: Parameters<typeof keep>) { const kept = keep(...args); return outlivesCall(kept, kept.done); },
  }) };
}

/**
 * The states that say the installation itself is gone. Not `disabled` or `installed`: the Runtime starts from those and saves the
 * record running only once `start()` returned, so a job kept there would be refused; whether the activation was stopped since is
 * the live activation's answer (`assertActive`).
 */
const GONE: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["uninstalled", "quarantined"]);

/**
 * A job's check of the installation's record, read again each time: the same installation and generation as when the activation
 * opened (read while it starts), not uninstalled or quarantined; its permissions are `requireGrant`'s. Without a reader nothing is trusted
 * and every check refuses.
 */
function installationCheck(read: (() => PluginInstanceRecord | null) | undefined) {
  const generation = read?.()?.installation_generation;
  return () => {
    const current = read?.();
    if (!current || generation === undefined || current.installation_generation !== generation || GONE.has(current.state)) {
      throw new ActionError("actions.forbidden", "Background job installation changed or was removed", { text_key: "workbench.plugins.error.installation-changed" });
    }
  };
}
