import { ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginContribution,
  PluginDefinition,
  PluginDeployment,
  PluginInstanceRecord,
  PluginManifest,
  PluginRuntimeApi,
  PluginStartContext,
  PluginStartControl,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { currentPluginInstance, pluginActivationOpen } from "./action-scope.js";
import { buildEventContract, type PluginEventContract } from "./events.js";
import { defaultGrants } from "./install-rules.js";
import {
  isPluginRaised,
  platformDefinition,
  pluginManifestDigest,
  type PluginActiveInstance,
  type PluginContributionSource,
  type PluginHostLifecycle,
} from "./lifecycle.js";
import {
  resolvePluginActivation,
  type PluginCapabilityOffered,
  type PluginResolutionDiagnostic,
} from "./resolution.js";
import { definitionKey, safeErrorCode, safeVersionDetails, startRefusal } from "./runtime-rules.js";

/** What a start installs with when nothing installed the plugin yet: its entry's grants, else what an earlier installation held (`defaultGrants`). */
function startInstallInput(entry: PluginSupervisorEntry, runtime: PluginRuntimeApi) {
  return { definition: entry.definition, deployment: entry.deployment ?? "local" as const, grants: entry.grants ?? defaultGrants(entry.definition.manifest, runtime.list()) };
}

export interface PluginSupervisorEntry {
  /** Latest Host-provided definition; kept as the manual replacement candidate. */
  definition: PluginDefinition;
  deployment?: PluginDeployment;
  /** Defaults to every permission the Manifest declares (install means grant). An entry for an existing installation names what it holds, so its start replays it. */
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
export interface PluginUpgradeCandidate { plugin_id: string; install_id: string }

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
};

interface SupervisorState {
  readonly runtime: SupervisorRuntime;
  readonly offered: PluginCapabilityOffered | undefined;
  /** Candidate definitions remain available for manual upgrade. */
  readonly entries: Map<string, PluginSupervisorEntry>;
  /** Implementation selected for the currently installed Runtime record. */
  readonly activeEntries: Map<string, PluginSupervisorEntry>;
  /** What each installation was granted when it last started or changed content, so `grantsOf` answers from memory. */
  readonly grants: Map<string, readonly string[]>;
  /** Grants in effect while this supervisor starts the installation (dropped when start ends or on revoke, C-09). */
  readonly startingGrants: Map<string, readonly string[]>;
  readonly states: Map<string, StoredState>;
  readonly inFlight: Map<string, { readonly promise: Promise<PluginSupervisorState>; readonly releaseQuarantine: boolean }>;
  readonly contracts: Map<string, PluginEventContract>;
  readonly generations: Map<string, number>;
  readonly revoked: Set<string>;
  /** Identity of the instance `ensureStarted` last handed out. `revoke` drops it. */
  readonly tokens: Map<string, symbol>;
  /** Bumped on revoke so an in-flight start can see that it must not commit. */
  readonly epochs: Map<string, number>;
  readonly pending: Map<string, number>;
  /** Revoked by a close (`revoke(..., { preserve_enabled })`): what an operation under way rolls back stays enabled. */
  readonly closing: Set<string>;
  readonly gates: Map<string, Promise<void>>;
  readonly directoryChanged?: () => void;
  readonly activationListeners: Set<(pluginId: string) => void>;
  /** Per Plugin, who is told when its instance may have stopped being active (`PluginActiveInstance.watch`). */
  readonly changeListeners: Map<string, Set<() => void>>;
  generation: number;
}

const isEnabled = (s: SupervisorState, pluginId: string): boolean =>
  !s.revoked.has(pluginId) && s.activeEntries.has(pluginId) && s.states.get(pluginId)?.status !== "blocked";
const stopOptions = (s: SupervisorState, pluginId: string): { preserve_enabled?: boolean } =>
  s.closing.has(pluginId) ? { preserve_enabled: true } : {};

/** Tells the Plugin's watchers that its state changed; each asks its own instance whether it is still active. */
function notifyChanged(s: SupervisorState, pluginId: string): void {
  s.directoryChanged?.();
  for (const listener of [...s.changeListeners.get(pluginId) ?? []]) {
    try { listener(); } catch { /* Each watcher isolates its own failure. */ }
  }
}

function observeChanges(s: SupervisorState, pluginId: string, listener: () => void): () => void {
  let listeners = s.changeListeners.get(pluginId);
  if (!listeners) s.changeListeners.set(pluginId, listeners = new Set());
  listeners.add(listener);
  return () => {
    const current = s.changeListeners.get(pluginId);
    if (!current?.delete(listener) || current.size) return;
    s.changeListeners.delete(pluginId);
  };
}

function beginOp(s: SupervisorState, pluginId: string): void { s.pending.set(pluginId, (s.pending.get(pluginId) ?? 0) + 1); }

/** Adds an operation to the Plugin's gate (`enable`, `settle`) without counting it as a start in `state`. */
function trackOp(s: SupervisorState, pluginId: string, operation: Promise<unknown>): void {
  const previous = s.gates.get(pluginId) ?? Promise.resolve();
  const next = previous.then(() => operation.then(() => undefined, () => undefined));
  s.gates.set(pluginId, next);
  void next.then(() => { if (s.gates.get(pluginId) === next) s.gates.delete(pluginId); });
}

function finishOp(s: SupervisorState, pluginId: string, operation: Promise<unknown>): void {
  trackOp(s, pluginId, operation.finally(() => {
    const left = (s.pending.get(pluginId) ?? 1) - 1;
    if (left <= 0) s.pending.delete(pluginId); else s.pending.set(pluginId, left);
  }));
}

/** Runs one start of the plugin's installation with `grants` answered by `grantsOf` until it ends or is revoked. */
async function startingWith<T>(s: SupervisorState, pluginId: string, grants: readonly string[], work: () => Promise<T>): Promise<T> {
  const held = Object.freeze([...grants]);
  s.startingGrants.set(pluginId, held);
  try { return await work(); } finally { if (s.startingGrants.get(pluginId) === held) s.startingGrants.delete(pluginId); }
}

async function rollbackPlugin(s: SupervisorState, pluginId: string, installId: string): Promise<void> {
  try { if (s.runtime.get(installId).state === "running") await s.runtime.stop(installId, stopOptions(s, pluginId)); }
  catch { /* A failed stop revokes grants and records crashed. Either way it is not active. */ }
}

function setFailed(s: SupervisorState, pluginId: string, installId: string | null, failure: Failure, details?: Readonly<Record<string, number>>): PluginSupervisorState {
  const state: StoredState = { plugin_id: pluginId, status: "failed", install_id: installId, ...failure, ...(details ? { details } : {}) };
  s.states.set(pluginId, state);
  notifyChanged(s, pluginId);
  return readState(state);
}

function setRevokedState(s: SupervisorState, pluginId: string, installId?: string | null): PluginSupervisorState {
  const existing = s.states.get(pluginId);
  if (existing?.status === "blocked") return readState(existing);
  const resolvedId = installId === undefined ? existing?.install_id ?? null : installId;
  if (!s.revoked.has(pluginId)) return readState(existing ?? { plugin_id: pluginId, status: "failed", install_id: resolvedId, ...revoked });
  const state: StoredState = { plugin_id: pluginId, status: "failed", install_id: resolvedId, ...revoked };
  s.states.set(pluginId, state);
  s.tokens.delete(pluginId);
  notifyChanged(s, pluginId);
  return readState(state);
}

function setRunning(s: SupervisorState, pluginId: string, install: Pick<PluginInstanceRecord, "install_id" | "grants">, notify = true): PluginSupervisorState {
  const installId = install.install_id;
  if (s.revoked.has(pluginId)) return setRevokedState(s, pluginId, installId);
  s.grants.set(pluginId, Object.freeze([...install.grants]));
  const state: StoredState = { plugin_id: pluginId, status: "running", install_id: installId, code: null };
  s.states.set(pluginId, state);
  if (notify) s.directoryChanged?.();
  if (notify) for (const listener of [...s.activationListeners]) {
    try { listener(pluginId); } catch { /* Observers cannot undo an activation or block other observers. */ }
  }
  return readState(state);
}

/** A Plugin held back by a missing capability is looked at again each time it is asked to start: what it needs may be here by now. */
function stillBlocked(s: SupervisorState, pluginId: string): PluginSupervisorState | null {
  const state = s.states.get(pluginId);
  if (state?.status !== "blocked") return null;
  const manifests = [...s.activeEntries.values()].map(entry => entry.definition.manifest)
    .filter(manifest => manifest.plugin_uuid === pluginId || !s.revoked.has(manifest.plugin_uuid));
  if (resolvePluginActivation({ manifests, offered: s.offered }).blocked.includes(pluginId)) return readState(state);
  s.states.delete(pluginId);
  return null;
}

async function restartPlugin(s: SupervisorState, pluginId: string, releaseQuarantine = false): Promise<PluginSupervisorState> {
  const entry = s.activeEntries.get(pluginId);
  if (!entry) return setFailed(s, pluginId, null, unknownPlugin);
  const blocked = stillBlocked(s, pluginId);
  if (blocked) return blocked;
  const state = s.states.get(pluginId);
  if (s.revoked.has(pluginId)) return setRevokedState(s, pluginId);
  const epoch = s.epochs.get(pluginId) ?? 0, installId = state?.install_id ?? null;
  if (releaseQuarantine && installId === null) {
    return readState({ plugin_id: pluginId, install_id: null, status: "failed", code: "plugin.state_invalid", text_key: "workbench.plugin-runtime.error.not-quarantined" });
  }
  if (installId !== null) {
    const record = s.runtime.get(installId);
    try {
      if (releaseQuarantine && record.state !== "quarantined") {
        return readState({ plugin_id: pluginId, install_id: installId, code: "plugin.state_invalid", text_key: "workbench.plugin-runtime.error.not-quarantined", status: "failed" });
      }
      if (record.state === "running") await s.runtime.stop(installId);
      if (s.revoked.has(pluginId) || (s.epochs.get(pluginId) ?? 0) !== epoch) return setRevokedState(s, pluginId, installId);
      if (record.state === "crashed" || releaseQuarantine && record.state === "quarantined") {
        const receipt = await startingWith(s, pluginId, record.grants, () => s.runtime.recover(installId, { release_quarantine: releaseQuarantine }));
        if (s.revoked.has(pluginId) || (s.epochs.get(pluginId) ?? 0) !== epoch) {
          await rollbackPlugin(s, pluginId, receipt.install.install_id);
          return setRevokedState(s, pluginId, receipt.install.install_id);
        }
        return setRunning(s, pluginId, receipt.install);
      }
    } catch (error) {
      if (s.revoked.has(pluginId)) return setRevokedState(s, pluginId, installId);
      return setFailed(s, pluginId, installId, failureOf(error), safeVersionDetails(error));
    }
  }
  return activatePlugin(s, pluginId);
}

async function activatePlugin(s: SupervisorState, pluginId: string, start?: PluginStartControl, control?: PluginEnableControl): Promise<PluginSupervisorState> {
  const assertCurrent = control?.assertCurrent ?? start?.assertCurrent, enable = control?.installation;
  assertCurrent?.();
  if (!enable && s.revoked.has(pluginId)) return setRevokedState(s, pluginId);
  const entry = s.activeEntries.get(pluginId);
  if (!entry) return setFailed(s, pluginId, null, unknownPlugin);
  const epoch = s.epochs.get(pluginId) ?? 0, sameEpoch = () => (s.epochs.get(pluginId) ?? 0) === epoch;
  if (enable && (enable.plugin_id !== pluginId || entry.definition.package_digest !== enable.package_digest
    || entry.definition.manifest.plugin_uuid !== enable.plugin_id || pluginManifestDigest(entry.definition.manifest) !== enable.manifest_digest)) throw enableReplaced();
  let installId = enable?.install_id ?? s.states.get(pluginId)?.install_id ?? null, committed = false;
  const assertStarting = enable ? () => {
    assertCurrent?.();
    const now = s.runtime.get(enable.install_id);
    if (!sameEpoch() || now.state !== "disabled" || !sameRelease(now, enable)) throw enableReplaced();
  } : assertCurrent;
  try {
    if (installId === null) {
      if (entry.definition.execution === "sandbox" && entry.grants === undefined) {
        throw pluginErrors.consent_required("Sandbox installation requires explicit grants", { key: "workbench.plugin-runtime.error.confirm-permissions" });
      }
      assertCurrent?.();
      installId = s.runtime.install(startInstallInput(entry, s.runtime)).install.install_id;
      if (s.revoked.has(pluginId) || (s.epochs.get(pluginId) ?? 0) !== epoch) return setRevokedState(s, pluginId, installId);
    }
    const starting = installId;
    const receipt = await startingWith(s, pluginId, s.runtime.get(starting).grants,
      () => s.runtime.start(starting, { assertCurrent: assertStarting, beforeEffect: control?.beforeEffect, openingPartition: start?.openingPartition }));
    let refusal: { error: unknown } | undefined;
    if (enable) {
      try { await control?.beforeEffect(); assertCurrent?.(); } catch (error) { refusal = { error }; }
      const current = s.runtime.get(installId);
      if (!sameRelease(receipt.install, enable) || !sameRelease(current, enable) || current.state !== "running") throw enableReplaced();
    } else {
      try { assertCurrent?.(); } catch (error) { refusal = { error }; }
    }
    if (!sameEpoch() || !enable && s.revoked.has(pluginId)) {
      await rollbackPlugin(s, pluginId, receipt.install.install_id);
      return setRevokedState(s, pluginId, receipt.install.install_id);
    }
    // Runtime already committed this exact start. Keep it supervised for shutdown even if the caller can no longer adopt its result.
    if (enable) s.revoked.delete(pluginId);
    committed = true;
    const state = setRunning(s, pluginId, receipt.install, !refusal);
    if (refusal) throw refusal.error;
    return state;
  } catch (error) {
    if (committed || enable && error instanceof ActionError && error.code === "actions.provider_replaced") throw error;
    assertCurrent?.();
    if (enable && s.runtime.get(enable.install_id).state === "disabled") throw error;
    if (!sameEpoch() || !enable && s.revoked.has(pluginId)) return setRevokedState(s, pluginId, installId);
    return setFailed(s, pluginId, installId, failureOf(error), safeVersionDetails(error));
  }
}

async function startAllPlugins(s: SupervisorState, entries: readonly PluginSupervisorEntry[], revokeFn: (id: string) => void, readStates: () => PluginSupervisorState[], control?: PluginStartControl): Promise<PluginSupervisorReport> {
  control?.assertCurrent?.();
  const admitted: PluginSupervisorEntry[] = [];
  for (const given of entries) {
    const entry = { ...given, definition: platformDefinition(given.definition) }, pluginId = entry.definition.manifest.plugin_uuid;
    s.entries.set(pluginId, entry);
    if (entry.enabled === false) revokeFn(pluginId);
    s.activeEntries.set(pluginId, entry);
    try { s.contracts.set(pluginId, buildEventContract(entry.definition)); admitted.push(entry); }
    catch (error) {
      // A Plugin whose event declarations and validators disagree never runs and never matches a subscription; its siblings are unaffected.
      s.entries.delete(pluginId); s.activeEntries.delete(pluginId);
      setFailed(s, pluginId, s.runtime.list().find(record => record.plugin_id === pluginId && record.state !== "uninstalled")?.install_id ?? null, failureOf(error));
    }
  }
  const resolution = resolvePluginActivation({ manifests: admitted.map((entry) => entry.definition.manifest), offered: s.offered });
  for (const pluginId of resolution.blocked) {
    const diagnostic = resolution.diagnostics.find((item) => item.plugin_id === pluginId);
    s.states.set(pluginId, {
      plugin_id: pluginId, status: "blocked", install_id: null,
      code: diagnostic?.code ?? "plugin.dependency_unsatisfied",
      text_key: diagnostic?.text_key ?? "workbench.plugin-runtime.error.dependency-unavailable",
    });
    notifyChanged(s, pluginId);
  }
  // Each Plugin starts once the Plugins it requires have finished starting (running or failed); independent plugins start concurrently.
  const starts = new Map<string, Promise<PluginSupervisorState>>();
  for (const pluginId of resolution.order) {
    if (s.states.get(pluginId)?.status === "blocked") s.states.delete(pluginId);
    const dependencies = (resolution.dependencies[pluginId] ?? []).flatMap((dependency) => starts.get(dependency) ?? []);
    starts.set(pluginId, Promise.allSettled(dependencies).then(() => {
      beginOp(s, pluginId);
      const activation = activatePlugin(s, pluginId, control);
      finishOp(s, pluginId, activation);
      return activation;
    }));
  }
  const refused = (await Promise.allSettled(starts.values())).find((result) => result.status === "rejected");
  if (refused) throw refused.reason;
  const states = readStates();
  return {
    running: states.filter((state) => state.status === "running").map((state) => state.plugin_id),
    failed: states.filter((state) => state.status === "failed"),
    blocked: states.filter((state) => state.status === "blocked"),
    diagnostics: resolution.diagnostics,
  };
}

async function upgradePlugin(
  s: SupervisorState, pluginId: string, revokeFn: (id: string) => void, definition?: PluginDefinition,
  options?: Omit<Parameters<PluginRuntimeApi["upgrade"]>[0], "install_id" | "definition" | "deployment">,
): Promise<PluginSupervisorState> {
  const { grants, assertCurrent } = options ?? {};
  assertCurrent?.();
  const prior = s.entries.get(pluginId), entry = definition ? { ...prior, definition: platformDefinition(definition) } : prior;
  const refuse = (installId: string | null, failure: Failure): PluginSupervisorState =>
    prior ? setFailed(s, pluginId, installId, failure) : readState({ plugin_id: pluginId, status: "failed", install_id: installId, ...failure });
  if (!entry) return refuse(null, unknownPlugin);
  if (entry.definition.manifest.plugin_uuid !== pluginId) return refuse(null, { code: "plugin.definition_conflict", text_key: "common.error.invalid" });
  let candidateContract: PluginEventContract;
  try { candidateContract = buildEventContract(entry.definition); }
  catch (error) { return refuse(s.states.get(pluginId)?.install_id ?? null, failureOf(error)); }
  const current = s.runtime.list().find(record => record.plugin_id === pluginId && record.state !== "uninstalled");
  if (!current) return refuse(null, { code: "plugin.definition_missing", text_key: "workbench.plugin-runtime.error.not-installed" });
  const off = current.state === "disabled";
  if (!prior && !off) return refuse(null, unknownPlugin);
  if (s.revoked.has(pluginId) && !off) return readState({ plugin_id: pluginId, status: "failed", install_id: current.install_id, code: "plugin.revoked", text_key: "workbench.plugin-runtime.error.disabling" });
  const activeContract = s.contracts.get(pluginId);
  s.entries.set(pluginId, entry); s.contracts.set(pluginId, candidateContract);
  try {
    assertCurrent?.();
    const move = () => s.runtime.upgrade({ install_id: current.install_id, definition: entry.definition, deployment: entry.deployment ?? "local", ...(grants ? { grants } : {}), assertCurrent });
    const moved = (async () => {
      const nextGrants = grants ?? entry.definition.manifest.permissions.map(permission => permission.permission);
      const receipt = off ? await move() : await startingWith(s, pluginId, nextGrants, move);
      if (!off && s.revoked.has(pluginId)) await rollbackPlugin(s, pluginId, receipt.install.install_id);
      return receipt;
    })();
    trackOp(s, pluginId, moved);
    const receipt = await moved;
    assertCurrent?.();
    s.activeEntries.set(pluginId, { ...entry, grants: receipt.install.grants });
    if (off) { revokeFn(pluginId); return setRevokedState(s, pluginId, receipt.install.install_id); }
    return setRunning(s, pluginId, receipt.install);
  } catch (error) {
    const failure = failureOf(error), after = s.runtime.get(current.install_id);
    if (sameRelease(after, current)) { if (activeContract) s.contracts.set(pluginId, activeContract); else s.contracts.delete(pluginId); }
    else { s.activeEntries.set(pluginId, { ...entry, grants: after.grants }); s.grants.set(pluginId, Object.freeze([...after.grants])); }
    assertCurrent?.();
    if (off) { if (!prior) s.entries.delete(pluginId); return readState({ plugin_id: pluginId, status: "failed", install_id: current.install_id, ...failure }); }
    return setFailed(s, pluginId, current.install_id, failure);
  }
}

/**
 * Starts a set of Plugins with per-Plugin isolation. One Plugin's failure never stops its siblings, never aborts the run, and
 * never leaves the product without a reason to show. `revoke` drops enablement until `enable`.
 */
export class PluginSupervisor implements PluginHostLifecycle {
  readonly #s: SupervisorState;

  constructor(runtime: SupervisorRuntime, options: { changed?: () => void; offered?: PluginCapabilityOffered } = {}) {
    this.#s = {
      runtime, offered: options.offered, directoryChanged: options.changed,
      entries: new Map(), activeEntries: new Map(), grants: new Map(), startingGrants: new Map(),
      states: new Map(), inFlight: new Map(), contracts: new Map(), generations: new Map(),
      revoked: new Set(), tokens: new Map(), epochs: new Map(), pending: new Map(),
      closing: new Set(), gates: new Map(), activationListeners: new Set(), changeListeners: new Map(), generation: 0,
    };
  }

  start(entries: readonly PluginSupervisorEntry[], control?: PluginStartControl): Promise<PluginSupervisorReport> {
    return startAllPlugins(this.#s, entries, id => this.revoke(id), () => this.states(), control);
  }

  /** Restart one Plugin; concurrent calls share one attempt without swallowing an explicit `release_quarantine`. */
  async restart(pluginId: string, options: { release_quarantine?: boolean } = {}): Promise<PluginSupervisorState> {
    const s = this.#s, release = options.release_quarantine === true, pending = s.inFlight.get(pluginId);
    if (pending) {
      const state = await pending.promise;
      return !release || pending.releaseQuarantine ? state : this.restart(pluginId, options);
    }
    beginOp(s, pluginId);
    const attempt = restartPlugin(s, pluginId, release);
    finishOp(s, pluginId, attempt);
    const entry = { promise: attempt, releaseQuarantine: release };
    s.inFlight.set(pluginId, entry);
    try { return await attempt; } finally { if (s.inFlight.get(pluginId) === entry) s.inFlight.delete(pluginId); }
  }

  /** A deferred entrypoint failed after its declarations went live. Retire this activation before offering a retry. */
  async reportStartFailure(activation: PluginStartContext, error: unknown): Promise<void> {
    const s = this.#s, { plugin_id, install_id } = activation, state = s.states.get(plugin_id);
    if (state?.status !== "running" || state.install_id !== install_id || !pluginActivationOpen(activation)) return;
    await s.runtime.reportCrash(install_id, safeErrorCode(error));
    if (s.states.get(plugin_id) !== state) return;
    const refusal = startRefusal(error);
    setFailed(s, plugin_id, install_id, failureOf(refusal), safeVersionDetails(refusal));
  }

  state(pluginId: string): PluginSupervisorState | null {
    const s = this.#s, state = s.states.get(pluginId);
    if ((s.pending.get(pluginId) ?? 0) > 0 && !s.revoked.has(pluginId) && !this.contribution(pluginId)) {
      return { plugin_id: pluginId, status: "starting", install_id: state?.install_id ?? null, code: null, message: null };
    }
    return state ? readState(state) : null;
  }

  states(): PluginSupervisorState[] {
    return [...new Set([...this.#s.states.keys(), ...this.#s.pending.keys()])]
      .flatMap(pluginId => { const state = this.state(pluginId); return state ? [state] : []; })
      .sort((left, right) => compareCodeUnits(left.plugin_id, right.plugin_id));
  }

  contribution(pluginId: string): PluginContribution | null {
    const s = this.#s, state = s.states.get(pluginId);
    return isEnabled(s, pluginId) && state?.status === "running" && state.install_id !== null ? s.runtime.contribution(state.install_id) : null;
  }

  /** Notified after a Plugin becomes running, so a durable queue can resume for it. */
  observeActivation(listener: (pluginId: string) => void): () => void {
    this.#s.activationListeners.add(listener);
    return () => { this.#s.activationListeners.delete(listener); };
  }

  contract(pluginId: string): PluginEventContract | undefined { return this.#s.contracts.get(pluginId); }

  /** Enablement epoch, stable across restart; dropped by `revoke` until `enable` assigns a new one. */
  generation(pluginId: string): number | undefined {
    const s = this.#s;
    if (!isEnabled(s, pluginId)) return undefined;
    const current = s.generations.get(pluginId);
    if (current !== undefined) return current;
    s.generation += 1; s.generations.set(pluginId, s.generation);
    return s.generation;
  }

  /** Withdraw a Plugin's current enablement; queued work for the old epoch is dropped and `start` does not undo this. */
  revoke(pluginId: string, options: { preserve_enabled?: boolean } = {}): void {
    const s = this.#s;
    if (!s.entries.has(pluginId)) return;
    const busy = (s.pending.get(pluginId) ?? 0) > 0;
    s.revoked.add(pluginId);
    if (options.preserve_enabled) s.closing.add(pluginId); else s.closing.delete(pluginId);
    s.startingGrants.delete(pluginId); s.generations.delete(pluginId); s.generation += 1;
    s.tokens.delete(pluginId); s.epochs.set(pluginId, (s.epochs.get(pluginId) ?? 0) + 1);
    const existing = s.states.get(pluginId);
    if (existing && existing.status !== "blocked") {
      s.states.set(pluginId, { plugin_id: pluginId, install_id: existing.install_id, status: "failed", ...revoked, ...(existing.details && { details: existing.details }) });
    }
    notifyChanged(s, pluginId);
    const installId = existing?.install_id ?? null;
    if (busy || installId === null || existing?.status === "blocked") return;
    let runtimeState: string | null = null;
    try { runtimeState = s.runtime.get(installId).state; } catch { runtimeState = null; }
    if (runtimeState !== "running") return;
    beginOp(s, pluginId);
    finishOp(s, pluginId, s.runtime.stop(installId, stopOptions(s, pluginId)).then(() => undefined, () => undefined));
  }

  /** Waits until no start, restart, upgrade or stop of the Plugin is under way. */
  async settle(pluginId: string): Promise<void> {
    const s = this.#s;
    for (;;) {
      const gate = s.gates.get(pluginId), pending = s.inFlight.get(pluginId)?.promise;
      if (!gate && !pending) return;
      if (gate) await gate;
      if (pending) await pending.then(() => undefined, () => undefined);
      if (s.gates.get(pluginId) === gate && s.inFlight.get(pluginId)?.promise === pending) return;
    }
  }

  /** Enable a Plugin again after `revoke`; already-enabled Plugins keep their generation and blocked Plugins stay blocked. */
  async enable(pluginId: string, control?: PluginEnableControl): Promise<PluginSupervisorState> {
    const s = this.#s, epoch = s.epochs.get(pluginId);
    for (;;) {
      const gate = s.gates.get(pluginId);
      if (gate) await gate;
      if (control) await control.beforeEffect();
      if (s.gates.get(pluginId) === gate) break;
    }
    control?.assertCurrent();
    if (!s.entries.get(pluginId)) return setFailed(s, pluginId, null, unknownPlugin);
    const blocked = stillBlocked(s, pluginId);
    if (blocked) return blocked;
    if (control) {
      const current = s.runtime.get(control.installation.install_id);
      if (s.epochs.get(pluginId) !== epoch || !sameRelease(current, control.installation) || current.state !== "disabled") throw enableReplaced();
      if (!s.revoked.has(pluginId)) this.revoke(pluginId);
      beginOp(s, pluginId);
      const attempt = activatePlugin(s, pluginId, undefined, control);
      finishOp(s, pluginId, attempt);
      return await attempt;
    }
    if (s.epochs.get(pluginId) !== epoch) return setRevokedState(s, pluginId);
    s.revoked.delete(pluginId); s.closing.delete(pluginId);
    if (!s.generations.has(pluginId)) { s.generation += 1; s.generations.set(pluginId, s.generation); }
    const current = s.states.get(pluginId);
    return current?.status === "running" ? readState(current) : await this.restart(pluginId);
  }

  /** Every enabled Plugin, or with `only` just that one when it is enabled; read afresh each time. */
  enabledPluginIds(only?: string): readonly string[] {
    const s = this.#s;
    if (only !== undefined) return s.entries.has(only) && isEnabled(s, only) ? [only] : [];
    return [...s.entries.keys()].filter(pluginId => isEnabled(s, pluginId)).sort();
  }

  installation(pluginId: string) {
    const s = this.#s;
    if (!isEnabled(s, pluginId)) return undefined;
    const record = s.runtime.list().find(item => item.plugin_id === pluginId && item.state !== "uninstalled");
    return record ? { install_id: record.install_id, installation_generation: record.installation_generation, manifest_digest: record.manifest_digest,
      running: record.state === "running" && s.runtime.contribution(record.install_id) !== null,
      holds: (permission: string) => s.runtime.holds(record.install_id, permission) } : undefined;
  }

  manifest(pluginId: string): PluginManifest | undefined { return this.#s.activeEntries.get(pluginId)?.definition.manifest; }

  /** What the running installation (or one currently starting) of an enabled plugin was granted, read from memory. */
  grantsOf(pluginId: string): readonly string[] | undefined {
    const s = this.#s, starting = s.startingGrants.get(pluginId);
    if (starting) return starting;
    return isEnabled(s, pluginId) && s.states.get(pluginId)?.status === "running" ? s.grants.get(pluginId) : undefined;
  }

  upgradeCandidates(): PluginUpgradeCandidate[] {
    const records = this.#s.runtime.list(), candidates: PluginUpgradeCandidate[] = [];
    for (const [pluginId, entry] of this.#s.entries) {
      const current = records.find(record => record.plugin_id === pluginId && record.state !== "uninstalled");
      if (!current || definitionKey(current) === definitionKey(entry.definition)) continue;
      candidates.push({ plugin_id: pluginId, install_id: current.install_id });
    }
    return candidates.sort((left, right) => compareCodeUnits(left.plugin_id, right.plugin_id));
  }

  upgrade(pluginId: string, definition?: PluginDefinition, options?: Omit<Parameters<PluginRuntimeApi["upgrade"]>[0], "install_id" | "definition" | "deployment">): Promise<PluginSupervisorState> {
    return upgradePlugin(this.#s, pluginId, id => this.revoke(id), definition, options);
  }

  async ensureStarted(pluginId: string): Promise<PluginActiveInstance | undefined> {
    const s = this.#s;
    if (!isEnabled(s, pluginId)) return undefined;
    const epoch = s.epochs.get(pluginId) ?? 0;
    if (s.states.get(pluginId)?.status !== "running") await this.restart(pluginId);
    if (!isEnabled(s, pluginId) || (s.epochs.get(pluginId) ?? 0) !== epoch) return undefined;
    return this.activeInstance(pluginId);
  }

  activeInstance(pluginId: string): PluginActiveInstance | undefined {
    const s = this.#s;
    return currentPluginInstance({
      pluginId, enabled: () => isEnabled(s, pluginId), state: () => s.states.get(pluginId),
      tokens: s.tokens, contribution: (id, source) => s.runtime.contribution(id, source),
      changes: listener => observeChanges(s, pluginId, listener),
    });
  }
}
