import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginRaised } from "./plugin-refusal-door.js";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { currentPluginInstance } from "./supervisor-instance.js";
import type {
  PluginContribution,
  PluginDefinition,
  PluginStartControl,
  PluginStartContext,
  PluginDeployment,
  PluginManifest,
  PluginInstanceRecord,
  PluginRuntimeApi,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { platformDefinition } from "./platform-definitions.js";
import { buildEventContract, type PluginEventContract } from "./event-contract.js";
import { pluginManifestDigest } from "./identity.js";
import { defaultGrants } from "./install-rules.js";
import { ownerBuildConsents } from "./consent-rules.js";
import { pluginActivationOpen } from "./action-scope.js";
import { definitionKey, safeErrorCode, safeVersionDetails, startRefusal } from "./runtime-rules.js";
import type { PluginActiveInstance, PluginContributionSource, PluginHostLifecycle } from "./lifecycle.js";
import {
  resolvePluginActivation,
  type PluginCapabilityProvider,
  type PluginResolutionDiagnostic,
} from "./resolution.js";

function startInstallInput(
  entry: PluginSupervisorEntry,
  runtime: PluginRuntimeApi,
  sources: (pluginId: string) => { readonly definition: PluginDefinition } | undefined,
  owns: (definition: PluginDefinition) => boolean,
) {
  const manifest = entry.definition.manifest;
  const input = { definition: entry.definition, deployment: entry.deployment ?? "local" as const };
  if (!owns(entry.definition)) return { ...input, grants: entry.grants ?? defaultGrants(manifest, runtime.list()) };
  const ownedSource = (pluginId: string): boolean => {
    if (systemOutputSource(pluginId)) return true;
    const source = sources(pluginId);
    return !!source && owns(source.definition);
  };
  return { ...input, consents: ownerBuildConsents(manifest, ownedSource) };
}

/**
 * Starts a set of Plugins with per-Plugin isolation.
 *
 * One Plugin's failure never stops its siblings, never aborts the run, and
 * never leaves the product without a reason to show. Restart is explicit and
 * idempotent under concurrency: two callers racing produce one new instance.
 * `revoke` drops enablement until `enable`. A start already in flight cannot
 * publish that Plugin as a running instance afterwards.
 */

export interface PluginSupervisorEntry {
  /** Latest Host-provided definition; kept as the manual replacement candidate. */
  definition: PluginDefinition;
  deployment?: PluginDeployment;
  /** Defaults to every permission the Manifest declares (install means grant). Code the Host's build owns does not use it: it holds every declared permission (`hostBuildGrants`). */
  grants?: string[];
  /** Host-persisted initial enablement. False registers the entry without activating it. */
  enabled?: boolean;
}

/** A person's activation of a particular installation, already selected by its Host. */
interface PluginEnableControl {
  installation: PluginInstanceRecord;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}

const enableReplaced = () => new ActionError("actions.provider_replaced", "Plugin installation or enablement changed", { text_key: "workbench.plugin-runtime.error.installation-changed" });
const sameRelease = (record: PluginInstanceRecord, original: PluginInstanceRecord) =>
  record.install_id === original.install_id && record.installation_generation === original.installation_generation
    && record.plugin_id === original.plugin_id
    && record.package_digest === original.package_digest && record.manifest_digest === original.manifest_digest;

/** An installation whose registered content differs from what it runs (decision 70: same UUID, other content; no version order). */
export interface PluginUpgradeCandidate {
  plugin_id: string;
  install_id: string;
}

export type PluginSupervisorStatus = "starting" | "running" | "failed" | "blocked";

export interface PluginSupervisorState {
  plugin_id: string;
  status: PluginSupervisorStatus;
  install_id: string | null;
  /** Stable code for a failed or blocked Plugin. Null while it is healthy. */
  code: string | null;
  text_key?: string;
  text_args?: TextArgs;
  /** Resolved at read time when a UI language is active. Never retained by the supervisor. */
  message: string | null;
  /** Safe numeric store-version mismatch fields (`found`, `expected`, `recorded_version`, `declared_version`), never paths or raw error strings. */
  details?: Readonly<Record<string, number>>;
}

export interface PluginSupervisorReport {
  running: string[];
  failed: PluginSupervisorState[];
  blocked: PluginSupervisorState[];
  diagnostics: PluginResolutionDiagnostic[];
}

function safeCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-z][a-z0-9_.]{1,63}$/u.test(code)) return code;
  }
  return "plugin.start_failed";
}

type StoredState = Omit<PluginSupervisorState, "message">;
type Failure = { code: string; text_key: string; text_args?: PluginSupervisorState["text_args"] };

/** A plugin's own start or load failure (`isPluginRaised`) keeps only a shared key: its other words have no reader once it stopped. */
function failureOf(error: unknown): Failure {
  const code = safeCode(error);
  return error instanceof ActionError && error.text_key && (!isPluginRaised(error) || isSharedRefusalTextKey(error.text_key))
    ? { code, text_key: error.text_key, ...(error.text_args && { text_args: { ...error.text_args } }) }
    : { code, text_key: "workbench.project-plugin-stages.start-failed" };
}

function readState(state: StoredState): PluginSupervisorState {
  return { ...state, ...(state.text_args && { text_args: { ...state.text_args } }),
    message: state.text_key ? tryUiText(state.text_key, state.text_args) ?? null : null };
}

const unknownPlugin = { code: "plugin_unknown", text_key: "workbench.plugin-runtime.error.not-installed" };
const revoked = { code: "plugin.revoked", text_key: "workbench.home-plugin-page.plugin-disabled" };

type SupervisorRuntime = PluginRuntimeApi & {
  contribution(installId: string, source?: (source: PluginContributionSource) => void): PluginContribution | null;
  /**
   * Whether the Host's build owns a definition (`PluginOwners.owns`). Owned code's install record is moved onto this build on start
   * whatever it holds, no stored release is restored for it and the Host agrees to its consents; every other entry needs the person's
   * confirmation of other content (decision 70: no version numbers).
   */
  owns(definition: PluginDefinition): boolean;
};

export class PluginSupervisor implements PluginHostLifecycle {
  readonly #runtime: SupervisorRuntime;
  readonly #owns = (definition: PluginDefinition): boolean => this.#runtime.owns(definition);
  readonly #hostCapabilities: readonly PluginCapabilityProvider[];
  /** Candidate definitions remain available for manual upgrade. */
  readonly #entries = new Map<string, PluginSupervisorEntry>();
  /** Implementation selected for the currently installed Runtime record. */
  readonly #activeEntries = new Map<string, PluginSupervisorEntry>();
  /** What each installation was granted when it last started or changed content, so `grantsOf` answers from memory. */
  readonly #grants = new Map<string, readonly string[]>();
  /**
   * What the installation this supervisor is starting now was granted (batch 113 P3): a plugin asks for platform services in its own start,
   * before it runs, and the Host's permission service answers it from here. Dropped when the start ends and on revoke (C-09).
   */
  readonly #startingGrants = new Map<string, readonly string[]>();
  readonly #states = new Map<string, StoredState>();
  readonly #inFlight = new Map<string, { readonly promise: Promise<PluginSupervisorState>; readonly releaseQuarantine: boolean }>();
  readonly #contracts = new Map<string, PluginEventContract>();
  readonly #generations = new Map<string, number>();
  readonly #revoked = new Set<string>();
  /** Identity of the instance `ensureStarted` last handed out. `revoke` drops it. */
  readonly #tokens = new Map<string, symbol>();
  /** Bumped on revoke so an in-flight start can see that it must not commit. */
  readonly #epochs = new Map<string, number>();
  readonly #pending = new Map<string, number>();
  /** Revoked by a close (`revoke(..., { preserve_enabled })`): what an operation under way rolls back stays enabled, as the close's own stop does. */
  readonly #closing = new Set<string>();
  readonly #gates = new Map<string, Promise<void>>();
  readonly #directoryChanged?: () => void;
  readonly #activationListeners = new Set<(pluginId: string) => void>();
  /** Per Plugin, who is told when its instance may have stopped being active (`PluginActiveInstance.watch`). */
  readonly #changeListeners = new Map<string, Set<() => void>>();
  readonly #peerSources?: (pluginId: string) => { readonly definition: PluginDefinition } | undefined;
  #generation = 0;

  constructor(
    runtime: SupervisorRuntime,
    options: {
      changed?: () => void;
      hostCapabilities?: readonly PluginCapabilityProvider[];
      /**
       * The definitions the partition's other instances may run (a plugin with a library in each partition runs as its own): a default
       * wiring's source among them is named, for the Host's consent on its build's behalf, as one of this start list's would be.
       */
      peerSources?: (pluginId: string) => { readonly definition: PluginDefinition } | undefined;
    } = {},
  ) {
    this.#directoryChanged = options.changed;
    this.#runtime = runtime;
    this.#peerSources = options.peerSources;
    this.#hostCapabilities = options.hostCapabilities ?? [];
  }

  async start(entries: readonly PluginSupervisorEntry[], control?: PluginStartControl): Promise<PluginSupervisorReport> {
    control?.assertCurrent?.();
    const admitted: PluginSupervisorEntry[] = [];
    for (const given of entries) {
      const entry = { ...given, definition: platformDefinition(given.definition) }, pluginId = entry.definition.manifest.plugin_uuid;
      this.#entries.set(pluginId, entry);
      if (entry.enabled === false) this.revoke(pluginId);
      const active = entry;
      this.#activeEntries.set(pluginId, active);
      try {
        this.#contracts.set(pluginId, buildEventContract(active.definition));
        admitted.push(active);
      } catch (error) {
        // A Plugin whose event declarations and validators disagree never runs and
        // never matches a subscription; its siblings are unaffected.
        this.#entries.delete(pluginId);
        this.#activeEntries.delete(pluginId);
        this.#fail(pluginId, this.#runtime.list().find(record => record.plugin_id === pluginId
          && record.state !== "uninstalled")?.install_id ?? null, failureOf(error));
      }
    }
    const resolution = resolvePluginActivation({
      manifests: admitted.map((entry) => entry.definition.manifest),
      hostCapabilities: this.#hostCapabilities,
    });

    for (const pluginId of resolution.blocked) {
      const diagnostic = resolution.diagnostics.find((item) => item.plugin_id === pluginId);
      this.#states.set(pluginId, {
        plugin_id: pluginId,
        status: "blocked",
        install_id: null,
        code: diagnostic?.code ?? "plugin.dependency_unsatisfied",
        text_key: diagnostic?.text_key ?? "workbench.plugin-runtime.error.dependency-unavailable",
      });
      this.#changed(pluginId);
    }

    // Each Plugin starts once the Plugins it requires have finished starting (running or failed); Plugins that do not wait on each other
    // start concurrently. `order` lists providers first, so every dependency's start is already scheduled when its dependent is reached.
    const starts = new Map<string, Promise<PluginSupervisorState>>();
    for (const pluginId of resolution.order) {
      const dependencies = (resolution.dependencies[pluginId] ?? []).flatMap((dependency) => starts.get(dependency) ?? []);
      starts.set(pluginId, Promise.allSettled(dependencies).then(() => {
        this.#begin(pluginId);
        const activation = this.#activate(pluginId, control);
        this.#finish(pluginId, activation);
        return activation;
      }));
    }
    // A stale caller (`assertCurrent`) refuses every start that has not committed; the start reports it once all have settled.
    const refused = (await Promise.allSettled(starts.values())).find((result) => result.status === "rejected");
    if (refused) throw refused.reason;

    return this.#report(resolution.diagnostics);
  }

  /**
   * Restart exactly one Plugin. Siblings keep running and keep their state.
   * Concurrent calls for the same Plugin share one attempt; an explicit `release_quarantine: true`
   * never gets silently swallowed by an in-flight ordinary restart.
   */
  async restart(pluginId: string, options: { release_quarantine?: boolean } = {}): Promise<PluginSupervisorState> {
    const release = options.release_quarantine === true;
    const pending = this.#inFlight.get(pluginId);
    if (pending) {
      const state = await pending.promise;
      if (!release || pending.releaseQuarantine) return state;
      return this.restart(pluginId, options);
    }
    this.#begin(pluginId);
    const attempt = this.#restart(pluginId, release);
    this.#finish(pluginId, attempt);
    const entry = { promise: attempt, releaseQuarantine: release };
    this.#inFlight.set(pluginId, entry);
    try {
      return await attempt;
    } finally {
      if (this.#inFlight.get(pluginId) === entry) this.#inFlight.delete(pluginId);
    }
  }

  /** A deferred entrypoint failed after its declarations went live. Retire this activation before offering a retry. */
  async reportStartFailure(activation: PluginStartContext, error: unknown): Promise<void> {
    const { plugin_id, install_id } = activation;
    const state = this.#states.get(plugin_id);
    if (state?.status !== "running" || state.install_id !== install_id || !pluginActivationOpen(activation)) return;
    await this.#runtime.reportCrash(install_id, safeErrorCode(error));
    if (this.#states.get(plugin_id) !== state) return;
    const refusal = startRefusal(error);
    this.#fail(plugin_id, install_id, failureOf(refusal), safeVersionDetails(refusal));
  }

  state(pluginId: string): PluginSupervisorState | null {
    const state = this.#states.get(pluginId);
    if ((this.#pending.get(pluginId) ?? 0) > 0 && !this.#revoked.has(pluginId) && !this.contribution(pluginId)) return { plugin_id: pluginId, status: "starting", install_id: state?.install_id ?? null, code: null, message: null };
    return state ? readState(state) : null;
  }

  states(): PluginSupervisorState[] {
    return [...new Set([...this.#states.keys(), ...this.#pending.keys()])]
      .flatMap(pluginId => { const state = this.state(pluginId); return state ? [state] : []; })
      .sort((left, right) => left.plugin_id.localeCompare(right.plugin_id));
  }

  contribution(pluginId: string): PluginContribution | null {
    if (!this.#isEnabled(pluginId)) return null;
    const state = this.#states.get(pluginId);
    if (!state || state.status !== "running" || state.install_id === null) return null;
    return this.#runtime.contribution(state.install_id);
  }

  /** Notified after a Plugin becomes running, so a durable queue can resume for it. */
  observeActivation(listener: (pluginId: string) => void): () => void {
    this.#activationListeners.add(listener);
    return () => {
      this.#activationListeners.delete(listener);
    };
  }

  contract(pluginId: string): PluginEventContract | undefined {
    return this.#contracts.get(pluginId);
  }

  /**
   * The Plugin's enablement epoch, not its start count. It stays stable across a
   * restart so work already queued for an enabled Plugin survives one. `revoke`
   * drops it, and later reads stay `undefined` until `enable` assigns a new one.
   * Defined for any enabled Plugin, running or not, because delivery activates it lazily.
   */
  generation(pluginId: string): number | undefined {
    if (!this.#isEnabled(pluginId)) return undefined;
    const current = this.#generations.get(pluginId);
    if (current !== undefined) return current;
    this.#generation += 1;
    this.#generations.set(pluginId, this.#generation);
    return this.#generation;
  }

  /**
   * Withdraw a Plugin's current enablement. Queued work for the old epoch is
   * dropped. Repeated reads do not enable it again, and the instance that was
   * already handed out is no longer active. `start` does not undo this.
   */
  revoke(pluginId: string, options: { preserve_enabled?: boolean } = {}): void {
    if (!this.#entries.has(pluginId)) return;
    const busy = (this.#pending.get(pluginId) ?? 0) > 0;
    this.#revoked.add(pluginId);
    if (options.preserve_enabled) this.#closing.add(pluginId);
    else this.#closing.delete(pluginId);
    this.#startingGrants.delete(pluginId);
    this.#generations.delete(pluginId);
    this.#generation += 1;
    this.#tokens.delete(pluginId);
    this.#epochs.set(pluginId, (this.#epochs.get(pluginId) ?? 0) + 1);
    const existing = this.#states.get(pluginId);
    if (existing && existing.status !== "blocked") {
      this.#states.set(pluginId, {
        plugin_id: pluginId, install_id: existing.install_id, status: "failed", ...revoked,
        ...(existing.details && { details: existing.details }),
      });
    }
    this.#changed(pluginId);
    const installId = existing?.install_id ?? null;
    if (busy || installId === null || existing?.status === "blocked") return;
    let runtimeState: string | null = null;
    try {
      runtimeState = this.#runtime.get(installId).state;
    } catch {
      runtimeState = null;
    }
    if (runtimeState !== "running") return;
    this.#begin(pluginId);
    const stopping = this.#runtime.stop(installId, this.#stopOptions(pluginId)).then(() => undefined, () => undefined);
    this.#finish(pluginId, stopping);
  }

  /**
   * Waits until no start, restart, upgrade or stop of the Plugin (and any rollback it triggers) is under way. A revoke does not wait
   * for one already running: that one rolls itself back when it sees the revoke, and a close waits here for it to have done so.
   */
  async settle(pluginId: string): Promise<void> {
    for (;;) {
      const gate = this.#gates.get(pluginId);
      const pending = this.#inFlight.get(pluginId)?.promise;
      if (!gate && !pending) return;
      if (gate) await gate;
      if (pending) await pending.then(() => undefined, () => undefined);
      if (this.#gates.get(pluginId) === gate && this.#inFlight.get(pluginId)?.promise === pending) return;
    }
  }

  /**
   * Enable a Plugin again after `revoke`. Already-enabled Plugins keep their
   * generation and are not restarted. Blocked Plugins stay blocked.
   */
  async enable(pluginId: string, control?: PluginEnableControl): Promise<PluginSupervisorState> {
    const epoch = this.#epochs.get(pluginId);
    for (;;) {
      const gate = this.#gates.get(pluginId);
      if (gate) await gate;
      if (control) await control.beforeEffect();
      if (this.#gates.get(pluginId) === gate) break;
    }
    control?.assertCurrent();
    const entry = this.#entries.get(pluginId);
    if (!entry) {
      return this.#fail(pluginId, null, unknownPlugin);
    }
    const state = this.#states.get(pluginId);
    if (state?.status === "blocked") return readState(state);
    if (control) {
      const current = this.#runtime.get(control.installation.install_id);
      if (this.#epochs.get(pluginId) !== epoch || !sameRelease(current, control.installation) || current.state !== "disabled") throw enableReplaced();
      if (!this.#revoked.has(pluginId)) this.revoke(pluginId);
      this.#begin(pluginId);
      const attempt = this.#activate(pluginId, undefined, control);
      this.#finish(pluginId, attempt);
      return await attempt;
    }
    // Revoked while this enable waited for the gate: that revoke came later and stands.
    if (this.#epochs.get(pluginId) !== epoch) return this.#revokedState(pluginId);
    this.#revoked.delete(pluginId);
    this.#closing.delete(pluginId);
    if (!this.#generations.has(pluginId)) {
      this.#generation += 1;
      this.#generations.set(pluginId, this.#generation);
    }
    const current = this.#states.get(pluginId);
    if (current?.status === "running") return readState(current);
    return await this.restart(pluginId);
  }

  enabledPluginIds(): readonly string[] {
    return [...this.#entries.keys()]
      .filter((pluginId) => this.#isEnabled(pluginId))
      .sort();
  }

  installation(pluginId: string) {
    if (!this.#isEnabled(pluginId)) return undefined;
    const record = this.#runtime.list().find(item => item.plugin_id === pluginId && item.state !== "uninstalled");
    return record ? { install_id: record.install_id, installation_generation: record.installation_generation, manifest_digest: record.manifest_digest,
      running: record.state === "running" && this.#runtime.contribution(record.install_id) !== null,
      holds: (permission: string) => this.#runtime.holds(record.install_id, permission) } : undefined;
  }

  manifest(pluginId: string): PluginManifest | undefined {
    return this.#activeEntries.get(pluginId)?.definition.manifest;
  }

  /**
   * What the running installation of an enabled plugin was granted, read from memory and never from the store (the permission service's
   * answers are synchronous and touch no disk). Nothing for a plugin switched off, uninstalled, blocked or not running. Every way an
   * installation's grants change passes here: a start or restart, an upgrade or rollback (the version the person confirmed), and a
   * reinstall, which is a new start; switching off and uninstalling revoke first. While this supervisor starts the installation (switching
   * it on included), what it is being started with: the plugin's own start asks for its services before it runs.
   */
  grantsOf(pluginId: string): readonly string[] | undefined {
    const starting = this.#startingGrants.get(pluginId);
    if (starting) return starting;
    return this.#isEnabled(pluginId) && this.#states.get(pluginId)?.status === "running" ? this.#grants.get(pluginId) : undefined;
  }

  /** Runs one start of the plugin's installation with `grants` answered by `grantsOf` until it ends or is revoked. */
  async #startingWith<T>(pluginId: string, grants: readonly string[], work: () => Promise<T>): Promise<T> {
    const held = Object.freeze([...grants]);
    this.#startingGrants.set(pluginId, held);
    try { return await work(); } finally { if (this.#startingGrants.get(pluginId) === held) this.#startingGrants.delete(pluginId); }
  }

  upgradeCandidates(): PluginUpgradeCandidate[] {
    const records = this.#runtime.list();
    const candidates: PluginUpgradeCandidate[] = [];
    for (const [pluginId, entry] of this.#entries) {
      if (this.#runtime.owns(entry.definition)) continue; // it follows the Host's build at start: the market has nothing to confirm for it
      const current = records.find(record => record.plugin_id === pluginId
        && record.state !== "uninstalled");
      // Decision 70: other content is a replacement to confirm, in either direction.
      if (!current || definitionKey(current) === definitionKey(entry.definition)) continue;
      candidates.push({ plugin_id: pluginId, install_id: current.install_id });
    }
    return candidates.sort((left, right) => left.plugin_id.localeCompare(right.plugin_id));
  }

  async upgrade(pluginId: string, definition?: PluginDefinition, options?: Omit<Parameters<PluginRuntimeApi["upgrade"]>[0], "install_id" | "definition" | "deployment">): Promise<PluginSupervisorState> {
    const { grants, assertCurrent } = options ?? {};
    assertCurrent?.();
    const prior = this.#entries.get(pluginId), entry = definition ? { ...prior, definition: platformDefinition(definition) } : prior;
    const refuse = (installId: string | null, failure: Failure): PluginSupervisorState => prior
      ? this.#fail(pluginId, installId, failure) : readState({ plugin_id: pluginId, status: "failed", install_id: installId, ...failure });
    if (!entry) return refuse(null, unknownPlugin);
    if (entry.definition.manifest.plugin_uuid !== pluginId) {
      return refuse(null, { code: "plugin.definition_conflict", text_key: "common.error.invalid" });
    }
    let candidateContract: PluginEventContract;
    try {
      candidateContract = buildEventContract(entry.definition);
    } catch (error) {
      return refuse(this.#states.get(pluginId)?.install_id ?? null, failureOf(error));
    }
    const current = this.#runtime.list().find(record => record.plugin_id === pluginId
      && record.state !== "uninstalled");
    if (!current) return refuse(null, { code: "plugin.definition_missing", text_key: "workbench.plugin-runtime.error.not-installed" });
    const off = current.state === "disabled";
    if (!prior && !off) return refuse(null, unknownPlugin);
    if (this.#revoked.has(pluginId) && !off) return readState({ plugin_id: pluginId, status: "failed", install_id: current.install_id, code: "plugin.revoked", text_key: "workbench.plugin-runtime.error.disabling" });
    const activeContract = this.#contracts.get(pluginId);
    this.#entries.set(pluginId, entry);
    this.#contracts.set(pluginId, candidateContract);
    try {
      assertCurrent?.();
      const move = () => this.#runtime.upgrade({
        install_id: current.install_id,
        definition: entry.definition,
        deployment: entry.deployment ?? "local",
        ...(grants ? { grants } : {}), assertCurrent,
      });
      const moved = (async () => {
        const receipt = off ? await move() : await this.#startingWith(pluginId, grants ?? current.grants, move);
        // Revoked while it moved (a close that found no running record): the release it started runs for nobody, so it stops as a restart's does.
        if (!off && this.#revoked.has(pluginId)) await this.#rollback(pluginId, receipt.install.install_id);
        return receipt;
      })();
      this.#track(pluginId, moved);
      const receipt = await moved;
      assertCurrent?.();
      this.#activeEntries.set(pluginId, { ...entry, grants: receipt.install.grants });
      if (off) { this.revoke(pluginId); return this.#revokedState(pluginId, receipt.install.install_id); }
      return this.#running(pluginId, receipt.install);
    } catch (error) {
      const failure = failureOf(error);
      const after = this.#runtime.get(current.install_id);
      if (sameRelease(after, current)) {
        if (activeContract) this.#contracts.set(pluginId, activeContract); else this.#contracts.delete(pluginId);
      } else {
        this.#activeEntries.set(pluginId, { ...entry, grants: after.grants });
        this.#grants.set(pluginId, Object.freeze([...after.grants]));
      }
      assertCurrent?.();
      if (off) {
        if (!prior) this.#entries.delete(pluginId);
        return readState({ plugin_id: pluginId, status: "failed", install_id: current.install_id, ...failure });
      }
      return this.#fail(pluginId, current.install_id, failure);
    }
  }

  async ensureStarted(pluginId: string): Promise<PluginActiveInstance | undefined> {
    if (!this.#isEnabled(pluginId)) return undefined;
    const epoch = this.#epochs.get(pluginId) ?? 0;
    const current = this.#states.get(pluginId);
    if (current?.status !== "running") await this.restart(pluginId);
    if (!this.#isEnabled(pluginId) || (this.#epochs.get(pluginId) ?? 0) !== epoch) return undefined;
    return this.activeInstance(pluginId);
  }

  activeInstance(pluginId: string): PluginActiveInstance | undefined {
    return currentPluginInstance({pluginId, enabled:()=>this.#isEnabled(pluginId), state:()=>this.#states.get(pluginId),
      tokens:this.#tokens, contribution:(id, source)=>this.#runtime.contribution(id, source), changes:listener=>this.#observeChanges(pluginId, listener)});
  }

  async #restart(pluginId: string, releaseQuarantine = false): Promise<PluginSupervisorState> {
    const entry = this.#activeEntries.get(pluginId);
    if (!entry) {
      return this.#fail(pluginId, null, unknownPlugin);
    }
    const state = this.#states.get(pluginId);
    if (state?.status === "blocked") return readState(state);
    if (this.#revoked.has(pluginId)) return this.#revokedState(pluginId);

    const epoch = this.#epochs.get(pluginId) ?? 0;
    const installId = state?.install_id ?? null;
    if (releaseQuarantine && installId === null) {
      return readState({ plugin_id: pluginId, install_id: null, status: "failed", code: "plugin.state_invalid", text_key: "workbench.plugin-runtime.error.not-quarantined" });
    }
    if (installId !== null) {
      const record = this.#runtime.get(installId);
      try {
        if (releaseQuarantine && record.state !== "quarantined") {
          return readState({ plugin_id: pluginId, install_id: installId, code: "plugin.state_invalid", text_key: "workbench.plugin-runtime.error.not-quarantined", status: "failed" });
        }
        if (record.state === "running") await this.#runtime.stop(installId);
        if (this.#revoked.has(pluginId) || (this.#epochs.get(pluginId) ?? 0) !== epoch) {
          return this.#revokedState(pluginId, installId);
        }
        if (record.state === "crashed" || releaseQuarantine && record.state === "quarantined") {
          const receipt = await this.#startingWith(pluginId, record.grants, () => this.#runtime.recover(installId, { release_quarantine: releaseQuarantine }));
          if (this.#revoked.has(pluginId) || (this.#epochs.get(pluginId) ?? 0) !== epoch) {
            await this.#rollback(pluginId, receipt.install.install_id);
            return this.#revokedState(pluginId, receipt.install.install_id);
          }
          return this.#running(pluginId, receipt.install);
        }
      } catch (error) {
        if (this.#revoked.has(pluginId)) return this.#revokedState(pluginId, installId);
        return this.#fail(pluginId, installId, failureOf(error), safeVersionDetails(error));
      }
    }
    return await this.#activate(pluginId);
  }

  async #activate(pluginId: string, start?: PluginStartControl, control?: PluginEnableControl): Promise<PluginSupervisorState> {
    const assertCurrent = control?.assertCurrent ?? start?.assertCurrent;
    const enable = control?.installation;
    assertCurrent?.();
    if (!enable && this.#revoked.has(pluginId)) return this.#revokedState(pluginId);
    const entry = this.#activeEntries.get(pluginId);
    if (!entry) {
      return this.#fail(pluginId, null, unknownPlugin);
    }
    const epoch = this.#epochs.get(pluginId) ?? 0, sameEpoch = () => (this.#epochs.get(pluginId) ?? 0) === epoch;
    if (enable && (enable.plugin_id !== pluginId || entry.definition.package_digest !== enable.package_digest
      || entry.definition.manifest.plugin_uuid !== enable.plugin_id
      || pluginManifestDigest(entry.definition.manifest) !== enable.manifest_digest)) throw enableReplaced();
    let installId = enable?.install_id ?? this.#states.get(pluginId)?.install_id ?? null, committed = false;
    const assertStarting = enable ? () => {
      assertCurrent?.();
      const now = this.#runtime.get(enable.install_id);
      if (!sameEpoch() || now.state !== "disabled" || !sameRelease(now, enable)) throw enableReplaced();
    } : assertCurrent;
    try {
      if (installId === null) {
        if (entry.definition.execution === "sandbox" && !this.#owns(entry.definition) && entry.grants === undefined) throw pluginErrors.consent_required("Sandbox installation requires explicit grants", { key: "workbench.plugin-runtime.error.confirm-permissions" });
        assertCurrent?.();
        const installed = this.#runtime.install(startInstallInput(entry, this.#runtime, pluginId => this.#entries.get(pluginId) ?? this.#peerSources?.(pluginId), this.#owns));
        installId = installed.install.install_id;
        if (this.#revoked.has(pluginId) || (this.#epochs.get(pluginId) ?? 0) !== epoch) {
          return this.#revokedState(pluginId, installId);
        }
      }
      const starting = installId;
      const receipt = await this.#startingWith(pluginId, this.#runtime.get(starting).grants,
        () => this.#runtime.start(starting, { assertCurrent: assertStarting, beforeEffect: control?.beforeEffect, openingPartition: start?.openingPartition }));
      let refusal: { error: unknown } | undefined;
      if (enable) {
        try { await control?.beforeEffect(); assertCurrent?.(); } catch (error) { refusal = { error }; }
        const current = this.#runtime.get(installId);
        if (!sameRelease(receipt.install, enable) || !sameRelease(current, enable) || current.state !== "running") throw enableReplaced();
      } else {
        try { assertCurrent?.(); } catch (error) { refusal = { error }; }
      }
      if (!sameEpoch() || !enable && this.#revoked.has(pluginId)) {
        await this.#rollback(pluginId, receipt.install.install_id);
        return this.#revokedState(pluginId, receipt.install.install_id);
      }
      // Runtime already committed this exact start. Keep it supervised for shutdown even if the caller can no longer adopt its result.
      if (enable) this.#revoked.delete(pluginId);
      committed = true;
      const state = this.#running(pluginId, receipt.install, !refusal);
      if (refusal) throw refusal.error;
      return state;
    } catch (error) {
      if (committed || enable && error instanceof ActionError && error.code === "actions.provider_replaced") throw error;
      assertCurrent?.();
      if (enable && this.#runtime.get(enable.install_id).state === "disabled") throw error;
      if (!sameEpoch() || !enable && this.#revoked.has(pluginId)) return this.#revokedState(pluginId, installId);
      return this.#fail(pluginId, installId, failureOf(error), safeVersionDetails(error));
    }
  }

  #isEnabled(pluginId: string): boolean {
    if (this.#revoked.has(pluginId) || !this.#activeEntries.has(pluginId)) return false;
    return this.#states.get(pluginId)?.status !== "blocked";
  }

  #begin(pluginId: string): void {
    this.#pending.set(pluginId, (this.#pending.get(pluginId) ?? 0) + 1);
  }

  #finish(pluginId: string, operation: Promise<unknown>): void {
    this.#track(pluginId, operation.finally(() => {
      const left = (this.#pending.get(pluginId) ?? 1) - 1;
      if (left <= 0) this.#pending.delete(pluginId);
      else this.#pending.set(pluginId, left);
    }));
  }

  /** Adds an operation to the Plugin's gate (`enable`, `settle`) without counting it as a start in `state`. */
  #track(pluginId: string, operation: Promise<unknown>): void {
    const previous = this.#gates.get(pluginId) ?? Promise.resolve();
    this.#gates.set(pluginId, previous.then(() => operation.then(() => undefined, () => undefined)));
  }

  async #rollback(pluginId: string, installId: string): Promise<void> {
    try {
      if (this.#runtime.get(installId).state === "running") await this.#runtime.stop(installId, this.#stopOptions(pluginId));
    } catch {
      // A failed stop revokes grants and records crashed. Either way it is not active.
    }
  }

  #stopOptions(pluginId: string): { preserve_enabled?: boolean } {
    return this.#closing.has(pluginId) ? { preserve_enabled: true } : {};
  }

  #revokedState(pluginId: string, installId?: string | null): PluginSupervisorState {
    const existing = this.#states.get(pluginId);
    if (existing?.status === "blocked") return readState(existing);
    const resolvedId = installId === undefined ? existing?.install_id ?? null : installId;
    if (!this.#revoked.has(pluginId)) {
      if (existing) return readState(existing);
      return readState({ plugin_id: pluginId, status: "failed", install_id: resolvedId, ...revoked });
    }
    const state: StoredState = {
      plugin_id: pluginId,
      status: "failed",
      install_id: resolvedId,
      ...revoked,
    };
    this.#states.set(pluginId, state);
    this.#tokens.delete(pluginId);
    this.#changed(pluginId);
    return readState(state);
  }

  #running(pluginId: string, install: Pick<PluginInstanceRecord, "install_id" | "grants">, notify = true): PluginSupervisorState {
    const installId = install.install_id;
    if (this.#revoked.has(pluginId)) return this.#revokedState(pluginId, installId);
    this.#grants.set(pluginId, Object.freeze([...install.grants]));
    const state: StoredState = {
      plugin_id: pluginId,
      status: "running",
      install_id: installId,
      code: null,
    };
    this.#states.set(pluginId, state);
    if (notify) this.#directoryChanged?.();
    if (notify) for (const listener of [...this.#activationListeners]) {
      try { listener(pluginId); } catch { /* Observers cannot undo an activation or block other observers. */ }
    }
    return readState(state);
  }

  #fail(
    pluginId: string,
    installId: string | null,
    failure: Failure,
    details?: Readonly<Record<string, number>>,
  ): PluginSupervisorState {
    const state: StoredState = {
      plugin_id: pluginId,
      status: "failed",
      install_id: installId,
      ...failure,
      ...(details ? { details } : {}),
    };
    this.#states.set(pluginId, state);
    this.#changed(pluginId);
    return readState(state);
  }

  /** Tells the Plugin's watchers that its state changed; each asks its own instance whether it is still active. */
  #changed(pluginId: string): void {
    this.#directoryChanged?.();
    for (const listener of [...this.#changeListeners.get(pluginId) ?? []]) {
      try { listener(); } catch { /* Each watcher isolates its own failure. */ }
    }
  }

  #observeChanges(pluginId: string, listener: () => void): () => void {
    let listeners = this.#changeListeners.get(pluginId);
    if (!listeners) this.#changeListeners.set(pluginId, listeners = new Set());
    listeners.add(listener);
    return () => {
      const current = this.#changeListeners.get(pluginId);
      if (!current?.delete(listener) || current.size) return;
      this.#changeListeners.delete(pluginId);
    };
  }

  #report(diagnostics: PluginResolutionDiagnostic[]): PluginSupervisorReport {
    const states = this.states();
    return {
      running: states.filter((state) => state.status === "running").map((state) => state.plugin_id),
      failed: states.filter((state) => state.status === "failed"),
      blocked: states.filter((state) => state.status === "blocked"),
      diagnostics,
    };
  }
}
