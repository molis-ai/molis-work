import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readPluginReleaseManifest, readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";

// What the Home's shared data (a plugin's default rules) asks before it goes: does another installation of the plugin still depend on it?
// Read-only and synchronous (cleanup runs inside the install boundary), over the Home's install records as they are on disk.

/** An installation still has a claim on what its plugin declared while it is installed, or uninstalled with its data kept for a reinstall. */
const holdsInstall = (record: PluginInstanceRecord): boolean => record.state !== "uninstalled" || record.retain_private_data;

/** Where an installation lives: the Home's own plugin store, or one project's library. */
export type InstallScope = { readonly kind: "home" } | { readonly kind: "project"; readonly project_id: string };

/** The installation that is asking: its scope and its `install_id`, so it alone is left out of what others hold. */
export interface InstallRef { readonly scope: InstallScope; readonly install_id: string }

/** An installation that still holds its plugin's names, with the Manifest it was started with (null: no release row kept it) and where it lives. */
export interface HeldInstall { readonly record: PluginInstanceRecord; readonly manifest: PluginManifest | null; readonly scope: InstallScope }

type RuntimeDatabase = Parameters<typeof readPluginRuntimeRecords>[0];
type IncludeInstall = (record: PluginInstanceRecord, scope: InstallScope) => boolean;
interface InstallScopeSelection {
  readonly home: boolean;
  readonly projects: "all" | ReadonlySet<string>;
}

const heldIn = (db: RuntimeDatabase, scope: InstallScope, include: IncludeInstall): HeldInstall[] =>
  readPluginRuntimeRecords(db).filter(record => holdsInstall(record) && include(record, scope))
    .map(record => ({ record, manifest: readPluginReleaseManifest(db, record), scope }));

/**
 * Whether the plugin is installed anywhere but as `self` (an installation, or null: the Home's own activation, whose scope is the Home's
 * and has no installation of its own to leave out) with a claim on its declared rules. The last installation to go is the one whose
 * cleanup takes the rules. Only the exact installation `self` names is left out: another installation in the same project or in the
 * Home, whatever its signature, still holds. An installation that cannot be read counts as holding: a rule kept is harmless, and
 * one deleted under another installation is not.
 */
export function pluginHeldElsewhere(home: string, pluginId: string, self: InstallRef | null): boolean {
  try {
    return heldInstalls(home).some(held => held.record.plugin_id === pluginId && !(self !== null && held.record.install_id === self.install_id && sameInstallScope(held.scope, self.scope)));
  } catch (error) {
    hostLog.warn("functions", "plugin_holders_unreadable", error, { plugin_id: pluginId, install_id: self?.install_id ?? null });
    return true;
  }
}

/**
 * The identities (`install_id`) installed anywhere in the Home right now: an installation whose state is not `uninstalled`, in the Home's
 * plugin store or any project's, leaving out `without` (the exact installation asking, whose own record may not be settled yet). A record
 * kept only for its private data does not count: what the person authorized goes with the uninstall, and a reinstall asks again (S-57
 * extension §5.1). `null` when the Home cannot be read all the way through (logged): the caller then keeps what it would have deleted.
 */
export function installedIdentities(home: string, without?: InstallRef): Set<string> | null {
  const holders = readHolders(home, without?.install_id ?? null);
  return holders && installedIn(holders, without);
}

/**
 * One read of what every installation in the Home holds, for a step that decides several things on it (an uninstall, a reinstall's clean-up):
 * every decision gets the same answer, so one that kept something because the Home could not be read is not taken back by a later read in the
 * same step (B27-UN-02). null: the Home could not be read all the way through, logged once (`installation_holders_unreadable`); every
 * decision on it keeps.
 */
export type InstallHolders = readonly HeldInstall[] | null;

export function readHolders(home: string, installId: string | null): InstallHolders {
  try {
    return heldInstalls(home);
  } catch (error) {
    hostLog.warn("connections", "installation_holders_unreadable", error, { install_id: installId });
    return null;
  }
}

/** The identities installed (state not `uninstalled`) in what was read, but for `without`. */
export function installedIn(holders: readonly HeldInstall[], without?: InstallRef): Set<string> {
  return new Set(holders.filter(held => held.record.state !== "uninstalled"
    && !(without !== undefined && held.record.install_id === without.install_id && sameInstallScope(held.scope, without.scope))).map(held => held.record.install_id));
}

export const sameInstallScope = (a: InstallScope, b: InstallScope): boolean => a.kind === b.kind && (a.kind === "home" || (b.kind === "project" && a.project_id === b.project_id));

/**
 * Every installation that holds a claim anywhere in the Home, with the scope it lives in: the Home's one install table (every partition's
 * installations, batch 109-3), or the standalone table of a homeless library a caller passes as `current`, read as they are on disk. This is where a plugin's names are kept one owner for
 * (S-82) and where the last holder of a plugin's rules is told, so what cannot be read is not guessed at: it throws, and the caller
 * refuses (or counts the plugin as held). `current` is the database of the installation scope asking, read as it is open.
 * The selection limits which libraries are opened. The optional filter runs before any release Manifest is read.
 */
export function heldInstalls(home: string | null, current?: { readonly db: RuntimeDatabase; readonly scope: InstallScope },
  selection: InstallScopeSelection = { home: true, projects: "all" }, include: IncludeInstall = () => true): HeldInstall[] {
  const { projects } = selection;
  const wantsProject = (id: string) => projects === "all" || projects.has(id);
  const readsCurrent = current && (current.scope.kind === "home" ? selection.home : wantsProject(current.scope.project_id));
  const found = readsCurrent ? heldIn(current.db, current.scope, include) : [];
  if (home === null) return found;
  if (selection.home && current?.scope.kind !== "home") {
    const store = openReadOnlyHomePluginStore(home);
    if (store) try { found.push(...heldIn(store, { kind: "home" }, include)); } finally { store.close(); }
  }
  // A partition's library holds no installation since batch 109-3 (every one is in the Home's one install table above), so none is opened:
  // a partition library that cannot be read must not stop every install that declares a setting, artifact or rule across the Home.
  return found;
}
