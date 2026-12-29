import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { homeKey, onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { type BoundActionClient, type WorkExecutorState } from "@molis-ai/molis-work-contracts/platform/actions";
import { consentRevision } from "./entry-user-action.js";
import { onModelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { onPlatformChange } from "./platform-sync-catalog.js";
import { pluginManifestRevision } from "./partition-plugin-scope.js";

import { blockedRole, executorProviders, executorRefusal, WorkExecutor, type ExecutorProvider } from "@molis-ai/molis-work-service-assistant";

/** The Home and partition what an executor said is kept for, so that it need not be started to be asked again (BL-1034). */
export interface ExecutorOfferScope {
  readonly homeDirectory: string;
  readonly projectId: string;
}

interface ExecutorObservation {
  readonly plugin_id: string;
  readonly install_id: string | null;
  /** What it said; null when it could not be read. */
  readonly state: WorkExecutorState | null;
}

interface PartitionObservation {
  readonly pluginRevision: number;
  readonly consentRev: number;
  readonly providers: ReadonlyMap<string, ExecutorObservation>;
}

interface ObservedHome {
  readonly projects: Map<string, PartitionObservation>;
  readonly unsubscribe: () => void;
}

const MAX_OBSERVED_HOMES = 64;

const observedOffers = new Map<string, ObservedHome>();

let offerStateRevision = 0;

/** A scope without a Home has the empty key. */
const homeScopeKey = (homeDirectory: string): string => homeDirectory ? homeKey(homeDirectory) : "";

const installIdOf = (provider: ExecutorProvider): string | null => provider.roles.state.provider.plugin_install_id ?? null;

function dropObservedHome(home: string): void {
  const held = observedOffers.get(home);
  if (!held) return;
  observedOffers.delete(home);
  held.unsubscribe();
}

/**
 * Forget what executors said (`knownExecutors`) for a Home (or one project in it) whenever
 * state-affecting host settings change (model providers, workspace directories, permissions, consents,
 * or connections/sync) so previously failed executors recover without waiting for a plugin reload (BL-1034).
 */
export function invalidateExecutorOffers(homeDirectory?: string, projectId?: string): void {
  offerStateRevision += 1;
  if (homeDirectory === undefined) {
    for (const home of [...observedOffers.keys()]) dropObservedHome(home);
    return;
  }
  const home = homeScopeKey(homeDirectory);
  if (projectId === undefined) {
    dropObservedHome(home);
    return;
  }
  const held = observedOffers.get(home);
  if (!held) return;
  held.projects.delete(projectId);
  if (held.projects.size === 0) dropObservedHome(home);
}

onModelProvidersChanged(invalidateExecutorOffers);

onHeldHomeSqliteReleased(covers => {
  for (const home of [...observedOffers.keys()]) {
    if (!home || !covers(home)) continue;
    offerStateRevision += 1;
    dropObservedHome(home);
  }
});

function recordExecutorOffers(
  scope: ExecutorOfferScope,
  pluginRevision: number,
  consentRev: number,
  entries: ReadonlyArray<ExecutorObservation & { readonly provider_id: string }>,
): void {
  const home = homeScopeKey(scope.homeDirectory);
  let held = observedOffers.get(home);
  if (!held) {
    if (observedOffers.size >= MAX_OBSERVED_HOMES) {
      const oldest = observedOffers.keys().next().value;
      if (oldest !== undefined) dropObservedHome(oldest);
    }
    const unsubscribe = home
      ? onPlatformChange(home, topic => {
        if (topic === "connections" || topic === "sync") invalidateExecutorOffers(home);
      })
      : () => {};
    held = { projects: new Map(), unsubscribe };
    observedOffers.set(home, held);
  }
  const byProvider = new Map<string, ExecutorObservation>();
  for (const entry of entries) {
    byProvider.set(entry.provider_id, { plugin_id: entry.plugin_id, install_id: entry.install_id, state: entry.state });
  }
  held.projects.set(scope.projectId, { pluginRevision, consentRev, providers: byProvider });
}

function observedExecutorOffers(scope: ExecutorOfferScope): ReadonlyMap<string, ExecutorObservation> | undefined {
  const home = homeScopeKey(scope.homeDirectory);
  const held = observedOffers.get(home);
  if (!held) return undefined;
  const entry = held.projects.get(scope.projectId);
  if (!entry) return undefined;
  if (entry.pluginRevision !== pluginManifestRevision || entry.consentRev !== consentRevision()) {
    held.projects.delete(scope.projectId);
    if (held.projects.size === 0) dropObservedHome(home);
    return undefined;
  }
  return entry.providers;
}

/**
 * Each provider that carries work, with what its own `state` says now, or why it cannot be used: `blocked` before it was asked. What was
 * read is kept for reads that need not ask again (`knownExecutors`).
 */
async function readExecutors(actions: BoundActionClient, scope?: ExecutorOfferScope) {
  const pluginRevBefore = pluginManifestRevision;
  const consentRevBefore = consentRevision();
  const stateRevBefore = offerStateRevision;
  const rows = await Promise.all(executorProviders(await actions.discover()).map(async (provider): Promise<{ provider: ExecutorProvider; state?: WorkExecutorState; blocked?: true; problem?: unknown }> => {
    const blocked = blockedRole(provider);
    if (blocked) return { provider, blocked: true, problem: blocked.text_key ? refusalFromAvailability(blocked) : executorRefusal(blocked) };
    try { return { provider, state: await new WorkExecutor(actions, provider).state() }; } catch (problem) { return { provider, problem }; }
  }));
  if (scope && pluginManifestRevision === pluginRevBefore && consentRevision() === consentRevBefore && offerStateRevision === stateRevBefore) {
    // Only cache live `state()` outcomes; `blockedRole` is already evaluated live on every read that uses them.
    recordExecutorOffers(scope, pluginRevBefore, consentRevBefore, rows.filter(row => !row.blocked).map(({ provider, state }) => ({
      provider_id: provider.provider_id, plugin_id: provider.plugin_id, install_id: installIdOf(provider), state: state ?? null })));
  }
  return rows;
}

/** The state recorded for this very installation while nothing it says could have changed: null for one that could not be read, undefined for none. */
const recordedState = (observed: ReadonlyMap<string, ExecutorObservation> | undefined, provider: ExecutorProvider): WorkExecutorState | null | undefined => {
  const row = observed?.get(provider.provider_id);
  return row && row.plugin_id === provider.plugin_id && row.install_id === installIdOf(provider) ? row.state : undefined;
};

/** Every provider with its state: as recorded while nothing it says could have changed, and read anew when any is not. One that could not be read says nothing: it is asked again. `null`: it cannot be used now; with `why`, for what reason is asked anew. */
export async function knownExecutors(actions: BoundActionClient, scope: ExecutorOfferScope, why = false): Promise<Array<{ provider: ExecutorProvider; state?: WorkExecutorState | null; problem?: unknown }>> {
  const observed = observedExecutorOffers(scope), known = executorProviders(await actions.discover()).map(provider => ({ provider, state: blockedRole(provider) ? null : recordedState(observed, provider) ?? undefined }));
  return known.some(row => row.state === undefined || why && row.state === null) ? readExecutors(actions, scope) : known;
}
