import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { NotificationChannelDeclaration } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { PluginDueReminder } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { listCatalogPartitions, partitionRoot, ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LocalSqliteStorage, pluginLibraryFile, readSqliteStore, realPathThroughExisting, resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { homeListeners } from "@molis-ai/molis-work-host-base";
import type { PluginPlatform } from "./plugin-platform.js";
import { pluginsHeldBack } from "./plugin-install-records.js";
import { BUILTIN_PLUGIN_REGISTRY } from "./plugin-registry.js";

export interface PartitionReach {
  readonly reachable: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
  readonly recycled: boolean;
  readonly name: string;
}

/** One read-only look at the catalog, without creating `catalog.db` or waking any plugin: `undefined` when there is none. One that cannot be read throws. */
function withCatalogReach<T>(home: string, read: (projects: ProjectsModule, reachOf: (partitionId: string) => PartitionReach) => T): T | undefined {
  const catalogPath = path.join(home, "projects", "catalog.db");
  if (!existsSync(catalogPath)) return undefined;
  const storage = new LocalSqliteStorage(catalogPath, { readonly: true });
  try {
    const projects = new ProjectsModule({
      db: storage.db,
      projects_directory: path.join(home, "projects"),
      outputs_directory: path.join(home, "outputs"),
      plugins: { ...BUILTIN_PLUGIN_REGISTRY, heldBack: partitionId => pluginsHeldBack(home, partitionId) },
    });
    return read(projects, partitionId => ({
      reachable: new Set(projects.query.projectPluginMembership(partitionId).plugins),
      disabled: new Set(projects.query.disabledPartitionPlugins(partitionId)),
      recycled: projects.recycle.isRecycled(partitionId),
      name: projects.query.getProject(partitionId).display_name,
    }));
  } finally {
    storage.close();
  }
}

/** `partitionId`'s enabled plugin keys: `undefined` when no catalog exists, `null` when the catalog says the partition is not there. */
export function readPartitionReachSync(home: string, partitionId: string): PartitionReach | null | undefined {
  return withCatalogReach(home, (_projects, reachOf) => {
    try { return reachOf(partitionId); }
    catch (error) {
      if (errorCode(error) === "catalog.project_not_found") return null;
      throw error;
    }
  });
}

/** Every partition the catalog lists by its id, those in the recycle bin among them, which no reach is read of; undefined when no catalog exists. */
export function readPartitionsListed(home: string): ReadonlyMap<string, { readonly name: string; readonly recycled: boolean }> | undefined {
  const catalog = path.join(home, "projects", "catalog.db");
  return existsSync(catalog) ? new Map(readSqliteStore(catalog, listCatalogPartitions).map(({ project_id, display_name, recycled }) => [project_id, { name: display_name, recycled }])) : undefined;
}

/** The same of every live partition, the personal space among them; none when no catalog exists. */
export function readPartitionReachesSync(home: string): PartitionReach[] {
  return withCatalogReach(home, (projects, reachOf) => projects.query.listPartitions().map(({ project_id }) => reachOf(project_id))) ?? [];
}

// Where one partition's files are, and the check that a path stays there (S-partition-isolation). A leaf: the assembly, the platform's
// records and the Attention reader all ask it, and it asks none of them.

/** What a per-partition instance may reach: its own partition's root and the paths under it, nothing above or beside it. */
export interface PartitionPluginScope {
  readonly partition_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  /** The partition's root, resolved (`partitionRoot`). */
  readonly root: string;
  /** `<partition root>/libraries/<plugin_uuid>.db` (U2): named by the plugin's UUID alone, so no two plugins share one. */
  libraryPath(): string;
  /** Refuses a path that is not under this partition's root once links are resolved: another partition's library or files among them. */
  assertOwnPath(candidate: string): string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** The scope of one (plugin, partition) instance: every path is derived from `partitionRoot` and the plugin's UUID, never named by the plugin. */
export function partitionPluginScope(home: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  return scopedPartitionRoot(partitionRoot(realpathSync(home), partitionId), partitionId, pluginId, installId);
}

/** The scope of one (plugin, partition) instance in a Home-free standalone project directory (PG094-CLI-02/03). */
export function standalonePartitionPluginScope(rootDirectory: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  return scopedPartitionRoot(realpathSync(rootDirectory), partitionId, pluginId, installId);
}

function scopedPartitionRoot(root: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  if (!SEGMENT.test(installId)) throw new ActionError("actions.plugin_unavailable", "Invalid installation directory name", { text_key: "common.error.unavailable" });
  const inside = (candidate: string): string => {
    const resolved = realPathThroughExisting(candidate);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
    }
    return resolved;
  };
  return Object.freeze({
    partition_id: partitionId, plugin_id: pluginId, install_id: installId, root,
    libraryPath: () => pluginLibraryFile(root, pluginId),
    assertOwnPath: inside,
  });
}

/** Verifies `candidate` stays strictly inside `partitionId`'s root under `home`, rejecting any symlink segment or outside realpath (S-partition-isolation). */
export function assertOwnPartitionFile(home: string, partitionId: string, candidate: string): string {
  const rawHome = path.resolve(home);
  const realHome = realpathSync(rawHome);
  const root = partitionRoot(realHome, partitionId);
  let normalized = path.resolve(candidate);
  if (normalized.startsWith(rawHome + path.sep)) {
    normalized = path.join(realHome, path.relative(rawHome, normalized));
  }
  if (normalized !== root && !normalized.startsWith(root + path.sep)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  const relative = path.relative(realHome, normalized);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  let current = realHome;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
    } catch (error) {
      if (error instanceof ActionError) throw error;
      if (errorCode(error) === "ENOENT") break;
      throw error;
    }
  }
  const resolved = realPathThroughExisting(normalized);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  return resolved;
}

/**
 * A reminder a per-partition plugin's due entry raised (batch 108): its overview table's reminder time, or an entry it registered, fell due,
 * the platform woke only that plugin in that partition, and this is what the person is told, once
 * (`notifications/person-notices.ts`).
 */
export interface PartitionReminder extends Pick<PluginDueReminder, "interrupted"> {
  readonly partition_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  readonly entry_key: string;
  readonly due_at: string;
  /** Reached well after its time: the Host was off or asleep. */
  readonly late: boolean;
  /** Whether the time is a row's of its overview table or an entry it registered itself. */
  readonly source: "overview" | "plugin";
  /** The declared kind it is told under; without it, the platform's reminder kind. */
  readonly channel?: Pick<NotificationChannelDeclaration, "channel_id" | "recommended">;
  readonly title: string;
  readonly body?: OwnedTextRef;
  readonly open: { readonly surface: string; readonly id: string } | null;
}

/** A reminder told later than this after its time is said to be missed. */
export const REMINDER_LATE_MS = 10 * 60 * 1000;

type Listener = (reminder: PartitionReminder) => void | Promise<void>;
const listeners = homeListeners<Listener>("partition-reminders");

/** Whoever tells the person takes this Home's reminders from now on; answers how to stop. */
export const onPartitionReminder = (home: string, listener: Listener): (() => void) => listeners.add(home, listener);

/**
 * Hands a reminder to whoever takes them here. Refused while nobody does (the Host is still starting): the due entry stays and is
 * tried again, so a reminder that fell due while the Host was starting is not lost.
 */
export async function tellPartitionReminder(home: string, reminder: PartitionReminder): Promise<void> {
  const set = listeners.of(home);
  if (!set.length) throw new ActionError("actions.plugin_unavailable", "No reminder receiver available", { text_key: "workbench.partition.error.no-receiver" });
  await Promise.all(Array.from(set, listener => listener(reminder)));
}

const changes = new EventEmitter();
// R8, P1 protocol: installation and activation share one invalidation event.
const PLUGIN_CHANGED = "plugin.changed";

const rounds = new AsyncLocalStorage<{ home: string; changed: boolean; open: boolean }>();
// Readers can run between starts, before the round sends its one notification.
export let pluginManifestRevision = 0;

/** Only changes made by this round are grouped. Other starts, even in the same Home, stay immediate. */
export async function inPluginChangeRound<T>(home: string, run: () => Promise<T>): Promise<T> {
  const round = { home: resolveHomeDirectory(home), changed: false, open: true };
  try { return await rounds.run(round, run); }
  finally {
    // A callback started by a plugin can outlive the round whose async context it inherited.
    round.open = false;
    if (round.changed) changes.emit(PLUGIN_CHANGED, round.home);
  }
}

/** An invalidation only. Readers re-read the committed declarations for their own scope. */
export function pluginChanged(home?: string): void {
  pluginManifestRevision++;
  const key = home && resolveHomeDirectory(home), round = rounds.getStore();
  if (round?.open && round.home === key) round.changed = true;
  else changes.emit(PLUGIN_CHANGED, key);
}

export function onPluginChanged(listener: (home?: string) => void): () => void {
  changes.on(PLUGIN_CHANGED, listener);
  return () => { changes.off(PLUGIN_CHANGED, listener); };
}

/**
 * Why a plugin of a project is not running, in the platform's own words for the current language: never the message its start threw, which
 * may be the plugin's own words or the Runtime's in one language. A quarantined installation and a failed start each say what brings it back
 * (the page's restart controls); a plugin held back by what it needs says so. Anything else is said by the caller's own words.
 */
export function pluginStopReason(platform: PluginPlatform, pluginId: string): string | null {
  const state = platform.supervisor.state(pluginId);
  if (!state) return null;
  if (state.status === "blocked") return uiText.text("workbench.project-plugin-stages.blocked");
  if (state.status !== "failed" || state.code === "plugin.revoked") return null;
  let quarantined = false;
  try { quarantined = state.install_id !== null && platform.installRecords.get(state.install_id)?.state === "quarantined"; } catch { /* no record: a failed start */ }
  return uiText.text(quarantined ? "workbench.project-plugin-stages.quarantined" : "workbench.project-plugin-stages.start-failed");
}
