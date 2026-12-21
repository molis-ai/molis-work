import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPlatform } from "./plugin-platform.js";
import { pluginStopReason } from "./plugin-stop-words.js";
import type { LocalProjectDatabase } from "./project-database.js";
import type { ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";

// What runs of a project's plugins now, for whoever only reads it. A leaf: `project-plugins.ts` starts, refreshes and releases them and keeps
// these tables; pages, words and the permission service ask here and can start nothing.

export interface ProjectPluginState {
  /**
   * The plugin ids this project's Runtime is meant to run, known before it starts: a plugin listed here and not running is
   * unavailable, not absent, even when the whole partition failed to open.
   */
  plugins?: readonly string[];
  /** Why opening the partition's plugins failed. Whether one plugin runs is that plugin's own state (`projectPluginProblem`). */
  failure?: Pick<ActionError, "code" | "kind" | "text_args" | "details" | "recovery"> & { text_key: string };
  /** Opening diagnostic for the installer. Pages resolve the failure in the reader's language. */
  readonly error?: string;
  updateObservers?(): void;
  stopObservers?(): void;
  refreshEnablement?(reason?: "open" | "refresh"): Promise<ProjectPluginRefreshResult | null>;
  /** The `consentRevision` this project last reconciled its default wirings at. */
  reconciledAt?: number;
  /** This partition's view of the per-partition assembly: every project plugin runs as its own (plugin, partition) instance. */
  partitions?: ProjectPartitionPlugins;
}

/** The plugins of a project that run as their own (plugin, partition) instance, as one project reads them. */
export interface ProjectPartitionPlugins {
  /** Whether this plugin runs per partition (whether or not it runs here now). */
  runs(pluginId: string): boolean;
  platform(pluginId: string): PluginPlatform | undefined;
  platforms(): PluginPlatform[];
  failure(pluginId: string): { reason: string; code: string | null; text_key?: string; text_args?: ActionError["text_args"]; details?: Readonly<Record<string, number>> } | undefined;
}

/**
 * Why one plugin of the project is not running, or null when it runs: the project refused its database, or the supervisor's own
 * state says why. Every plugin is read the same way; `reason` is null when nothing says why (the project does not run it at all).
 */
export function projectPluginProblem(state: ProjectPluginState, _store: LocalProjectDatabase, pluginId: string): { readonly reason: string | null } | null {
  const platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  if (active?.status === "running") return null;
  // The platform's words for why it stopped (`pluginStopReason`), never the message its start threw.
  return { reason: (platform ? pluginStopReason(platform, pluginId) : null)
    ?? state.partitions?.failure(pluginId)?.reason ?? resolveActionErrorText(state.failure) };
}

/**
 * The platform a plugin of this project runs on: its own (plugin, partition) instance in the per-partition assembly.
 * None when it is not running now.
 */
export function projectPluginPlatform(state: Pick<ProjectPluginState, "partitions">, pluginId: string): PluginPlatform | null {
  return state.partitions?.platform(pluginId) ?? null;
}

/** A synchronous view of the state of a finished startup. */
export const currentProjectPluginState = (store: LocalProjectDatabase, projectId: string): ProjectPluginState | null =>
  started.get(store)?.get(projectId)?.current ?? null;

/** The state of the project's plugins when they are running; never starts them. */
export async function runningProjectPluginState(store: LocalProjectDatabase, projectId: string): Promise<ProjectPluginState | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? opening.ready : null;
}

/** Every (plugin, partition) instance running in this project now. */
export function projectPluginPlatforms(state: Pick<ProjectPluginState, "partitions">): PluginPlatform[] {
  return state.partitions?.platforms() ?? [];
}

/** One project whose plugins were asked to start: the ports they run on, and the state they settle in. */
export type StartedProject = { ports: ProjectPluginPorts; ready: Promise<ProjectPluginState>; current?: ProjectPluginState };
/** Written only by `project-plugins.ts`, which starts and releases them. */
export const started = new WeakMap<LocalProjectDatabase, Map<string, StartedProject>>();

/** Every (plugin, partition) instance running in this project now; never starts one. */
export async function runningProjectPluginPlatforms(store: LocalProjectDatabase, projectId: string): Promise<PluginPlatform[]> {
  const opening = started.get(store)?.get(projectId);
  return opening ? projectPluginPlatforms(await opening.ready) : [];
}

/** The platform this plugin of the project runs on now, when the project's plugins are running; never starts one. */
export async function runningPluginPlatform(store: LocalProjectDatabase, projectId: string, pluginId: string): Promise<PluginPlatform | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? projectPluginPlatform(await opening.ready, pluginId) : null;
}

/**
 * Every platform running plugins for a partition now, from its creation until its stop, its plugins' starts included (batch 113 P3): the one
 * list of a partition's platforms, read by the Host's permission service as the partition's enabled set, so a plugin's start is served like
 * its later calls. A platform joins it when it is created (`platformRuns`) and leaves when it stops.
 */
const live = new WeakMap<LocalProjectDatabase, Map<string, Set<PluginPlatform>>>();
const liveIn = new WeakMap<PluginPlatform, Set<PluginPlatform>>();
export function platformRuns(ports: Pick<ProjectPluginPorts, "store" | "projectId">, platform: PluginPlatform): PluginPlatform {
  const partitions = live.get(ports.store) ?? new Map<string, Set<PluginPlatform>>();
  live.set(ports.store, partitions);
  const set = partitions.get(ports.projectId) ?? new Set<PluginPlatform>();
  partitions.set(ports.projectId, set);
  set.add(platform); liveIn.set(platform, set);
  return platform;
}
export function platformStopped(platform: PluginPlatform): void { liveIn.get(platform)?.delete(platform); }
export const currentProjectPluginPlatforms = (store: LocalProjectDatabase, projectId: string): PluginPlatform[] => [...live.get(store)?.get(projectId) ?? []];

/** The action handle the project's platform registers its plugins' actions with: whoever runs plugins on it registers through the same one. */
export const projectPlatformActions = (store: LocalProjectDatabase, projectId: string) => started.get(store)?.get(projectId)?.ports.actions;

/** Whether the project's plugins are still starting, or one of them has work running that closing the project would end. */
export function projectPluginsHaveWork(store: LocalProjectDatabase, projectId: string): boolean {
  const opening = started.get(store)?.get(projectId);
  return !!opening && (!opening.current || projectPluginPlatforms(opening.current).some(platform => platform.hasProjectWork(projectId)));
}

/** Synchronous count of active background executions and command-kept jobs in this project's built-in plugins. */
export function projectPluginsActiveWorkCount(store: LocalProjectDatabase, projectId: string): number {
  const current = started.get(store)?.get(projectId)?.current;
  return current ? projectPluginPlatforms(current).reduce((sum, platform) => sum + platform.activeWorkCount(), 0) : 0;
}
