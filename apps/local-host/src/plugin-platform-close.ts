import type { PluginPlatform } from "./plugin-platform.js";

/** The parts of a platform that closing it touches. */
type ClosingPlatform = Pick<PluginPlatform, "runtime" | "supervisor">;

/**
 * Closes one plugin of a platform that is closing. Closing a project or the Host is not switching a plugin off: it is stopped with its record
 * kept enabled (`preserve_enabled`), and then revoked (the supervisor's own revoke would stop it as disabled). The Host does not start a
 * plugin whose record is disabled; a project restarts it all the same (BL-755, choice A), so there only the stored state differs.
 *
 * Only a record the Runtime itself reports as running is stopped. The Supervisor does not see everything the Runtime records: a plugin it counts as
 * running may have crashed there, or been stopped with `preserve_enabled` by someone else (now `installed`), and one it counts as failed may still
 * run there (an upgrade refused before the Runtime was asked, T-227b). The Runtime refuses a shutdown stop of one that is not running
 * (`state_invalid`), as it does of a quarantined one, so those are left as they are, and still revoked.
 *
 * Only this installation's record is read, so one that cannot be read does not keep another from being closed. A record that is gone is still
 * stopped: the instance it activated in this process is let go, and the stop reports the missing record (T-124). A record that cannot be read for
 * any other reason is not stopped. Either is one entry of `failures`, not the end of the loop; the caller throws them together once every plugin
 * has been closed.
 */
export async function closePlugin(platform: ClosingPlatform, pluginId: string, installId: string | null, failures: unknown[]): Promise<void> {
  const failed = failures.length;
  if (installId) await shutdownStop(platform, installId, failures);
  platform.supervisor.revoke(pluginId, { preserve_enabled: true });
  // A start, recovery or upgrade already under way (an input's first delivery can begin one) sees the revoke when it ends and stops
  // what it started, kept enabled as this close's own stop is; the close waits for that, so nothing it started outlives the platform.
  // One still live then, whose stop above did not already fail (a rollback could not stop it), is stopped here, and that failure is this close's.
  await platform.supervisor.settle(pluginId);
  if (installId && failures.length === failed && platform.runtime.contribution(installId) !== null) await shutdownStop(platform, installId, failures);
}

/**
 * The installation the Supervisor holds for the plugin, whatever it counts it as: the one its revoke would stop. A failed upgrade can leave it
 * counting the plugin as failed with the installation the Runtime still runs, and that one is stopped kept enabled too (T-227b); whether a
 * close stops it is still the Runtime's answer (shutdownStops).
 */
export function supervisedInstall(platform: ClosingPlatform, pluginId: string): string | null {
  return platform.supervisor.state(pluginId)?.install_id ?? null;
}

/** The shutdown stop of one installation, when shutdownStops says so. The read is inside the try: a record the Runtime cannot give is one failure of this close, not the end of the loop. */
async function shutdownStop(platform: ClosingPlatform, installId: string, failures: unknown[]): Promise<void> {
  try { if (shutdownStops(platform, installId)) await platform.runtime.stop(installId, { preserve_enabled: true }); } catch (error) { failures.push(error); }
}

/** Whether a close stops this installation: one that is running, holds a live instance in this process, or whose record is gone (the stop lets its instance go). */
function shutdownStops(platform: ClosingPlatform, installId: string): boolean {
  try { return platform.runtime.get(installId).state === "running" || platform.runtime.contribution(installId) !== null; } catch (error) {
    if ((error as { code?: unknown }).code === "plugin.definition_missing") return true;
    throw error;
  }
}
