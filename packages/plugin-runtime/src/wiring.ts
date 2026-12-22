import type {
  ArtifactReference,
  ArtifactVersionRecord,
  FixedVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import {
  pluginWiringErrors,
  portTypeKey,
  requiredPorts,
  type PluginInputGroupSelectionRecord,
  type PluginInputStatus,
  type PluginManifest,
  type PluginPortArtifactBindingInput,
  type PluginPortArtifactBindingRecord,
  type PluginPortBindingInput,
  type PluginPortBindingRecord,
  type PluginUpstreamReadyInputs,
  type PluginUpstreamUnavailableCode,
  type PluginUpstreamUnavailableReason,
  type PluginWiringApi,
  type PluginWiringRepository,
  type PluginWiringView,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginPortDeclaration, SystemOutputSource } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { advanceReadCheckGeneration, outsidePluginAction } from "./action-scope.js";
import type { PluginHostLifecycle } from "./lifecycle.js";
import { acceptsLibraryVersion, buildWiringView, resolvePortInput, usableVersion } from "./wiring-repository.js";

/** Reads a published Artifact version. The graph never owns Artifact storage. */
export interface PluginArtifactReaderPort {
  read(reference: ArtifactReference): FixedVersionRecord | null;
  /** The 成果库 only, never process items: the versions someone can bind to an input port. */
  library?(reference: ArtifactReference): ArtifactVersionRecord | null;
}

/**
 * The plugins of the same partition that run in its other instances (a plugin with a library in each partition runs as its own). Their output
 * ports are sources here as this graph's own plugins' are: the partition's one library keeps every output row and binding, so a binding reads a
 * peer's output as it reads its own. Given by the Host when the instance joins its partition (`joinPeers`); a graph alone has none.
 */
export interface PluginWiringPeers {
  manifest(pluginId: string): PluginManifest | undefined;
  enabledPluginIds(): readonly string[];
}

export interface PluginInputFailure {
  project_id: string;
  plugin_id: string;
  code: PluginUpstreamUnavailableCode | "consumer_failed";
  text_key: string;
  message: string;
}

/** A consumer took a complete input set. `sources`: the plugins whose outputs it reads now, and when each gave its value (a fixed version a person chose has none). */
export interface PluginInputDelivery {
  plugin_id: string;
  sources: readonly { readonly plugin_id: string; readonly published_at: string }[];
}

interface GraphState {
  readonly projectId: string;
  readonly lifecycle: PluginHostLifecycle;
  readonly repository: PluginWiringRepository;
  readonly artifacts: PluginArtifactReaderPort;
  readonly now: () => Date;
  readonly canReadCommitted: () => boolean;
  readonly failureListeners: Set<(failure: PluginInputFailure) => void>;
  readonly dispatched: Map<string, string>;
  readonly controllers: Map<string, AbortController>;
  readonly tails: Map<string, Promise<void>>;
  readonly retained: Set<string>;
  readonly shutdown: AbortController;
  readonly systemSources: readonly SystemOutputSource[];
  peers: PluginWiringPeers | undefined;
  readonly outputListeners: Set<() => void>;
  readonly deliveryListeners: Set<(delivery: PluginInputDelivery) => void>;
}

function bindingId(pluginId: string, port: string): string {
  return `${pluginId}:${port}`;
}

/**
 * A source's output ports: the platform's from its one registration (`systemSources`, passed as `PluginInputGraph`'s `systemSources`:
 * sources a binding may read from, never targets, never installed), a running plugin's from its Manifest.
 */
function outputsOf(systemSources: readonly SystemOutputSource[], pluginId: string, manifest: () => PluginManifest): readonly PluginPortDeclaration[] {
  return systemSources.find(source => source.plugin_id === pluginId)?.outputs ?? manifest().ports?.outputs ?? [];
}

function requireManifest(s: GraphState, pluginId: string): PluginManifest {
  const manifest = s.lifecycle.manifest(pluginId);
  if (!manifest) throw pluginWiringErrors.port_binding_invalid(`Plugin ${pluginId} is not registered`, { key: "common.error.invalid" });
  return manifest;
}

function requireSource(s: GraphState, pluginId: string): PluginManifest {
  const manifest = s.lifecycle.manifest(pluginId) ?? s.peers?.manifest(pluginId);
  if (!manifest) throw pluginWiringErrors.port_binding_invalid(`Plugin ${pluginId} is not registered`, { key: "common.error.invalid" });
  return manifest;
}

function notifyOutputsChanged(s: GraphState): void {
  for (const listener of [...s.outputListeners]) {
    try { listener(); } catch { /* a peer that cannot read again now reads at its next evaluation */ }
  }
}

function notifyDelivered(s: GraphState, pluginId: string, ports: readonly string[]): void {
  if (!s.deliveryListeners.size) return;
  // The consumer is done: whatever goes wrong in telling of it is not the consumer's failure.
  try {
    const sources = new Map<string, string>();
    for (const port of ports) {
      if (s.repository.getArtifactBinding(s.projectId, pluginId, port)) continue;
      const binding = s.repository.getBinding(s.projectId, pluginId, port);
      const output = binding && s.repository.getOutput(s.projectId, binding.source_plugin_id, binding.source_port);
      if (!output || binding.source_plugin_id === pluginId) continue;
      const known = sources.get(output.plugin_id);
      if (known === undefined || known < output.updated_at) sources.set(output.plugin_id, output.updated_at);
    }
    const delivery = { plugin_id: pluginId, sources: [...sources].map(([plugin_id, published_at]) => ({ plugin_id, published_at })) };
    for (const listener of s.deliveryListeners) listener(delivery);
  } catch { /* Only a picture is lost. */ }
}

function emitGraphFailure(s: GraphState, pluginId: string, code: PluginInputFailure["code"], message: string): void {
  const failure: PluginInputFailure = { project_id: s.projectId, plugin_id: pluginId, code, message, text_key: "common.error.internal" };
  for (const listener of s.failureListeners) listener({ ...failure });
}

function revokeController(s: GraphState, pluginId: string): void {
  const controller = s.controllers.get(pluginId);
  if (controller && !controller.signal.aborted) controller.abort();
  s.controllers.delete(pluginId);
}

function resolveInputs(s: GraphState, pluginId: string): {
  applicable: boolean;
  status: PluginInputStatus & { text_key?: string };
  inputs: PluginUpstreamReadyInputs;
  signature: string;
  reason?: PluginUpstreamUnavailableReason & { text_key?: string };
} {
  const manifest = s.lifecycle.manifest(pluginId);
  const inputs = manifest?.ports?.inputs ?? [];
  if (!manifest || inputs.length === 0) return { applicable: false, status: { status: "ready", ports: [] }, inputs: {}, signature: "" };
  const selected = s.repository.getInputGroup(s.projectId, pluginId)?.group_id;
  const required = requiredPorts(manifest.ports, selected);
  const grouped = Boolean(manifest.ports?.input_groups?.length);
  if (grouped && required.length === 0) {
    return {
      applicable: true, status: { status: "missing", missing: [] }, inputs: {}, signature: "",
      reason: { binding_id: bindingId(pluginId, "*"), code: "binding_removed", message: "No input group selected", text_key: "workbench.plugin-runtime.error.input-group" },
    };
  }
  const missing: string[] = [];
  const resolved = new Map<string, { scope: string | null; record: FixedVersionRecord }>();
  let unavailable: PluginUpstreamUnavailableReason | undefined;
  const checked = grouped ? required : inputs.map(input => input.port);
  for (const port of checked) {
    const entry = resolvePortInput({ projectId: s.projectId, manifest, port, repository: s.repository, artifacts: s.artifacts, systemSources: s.systemSources });
    if (!entry.record) {
      if (!required.includes(port)) continue;
      missing.push(port);
      unavailable ??= entry.reason;
      continue;
    }
    resolved.set(port, { scope: entry.scope, record: entry.record });
  }
  if (missing.length > 0) {
    return {
      applicable: true, status: { status: "missing", missing, ...(unavailable ? { reason: unavailable } : {}) }, inputs: {}, signature: "",
      reason: unavailable ?? { binding_id: bindingId(pluginId, missing[0]!), code: "source_unavailable", message: `No source for inputs ${missing.join(", ")}`, text_key: "workbench.plugin-runtime.error.input-unavailable" },
    };
  }
  // The Host only compares opaque scope keys; it never reads business fields out of them. A null key places no constraint.
  const scopes = new Set([...resolved.values()].map((entry) => entry.scope).filter((scope): scope is string => scope !== null));
  if (scopes.size > 1) {
    return {
      applicable: true,
      status: { status: "inconsistent", ports: [...resolved.keys()], message: "Input sources have inconsistent scopes", text_key: "workbench.plugin-runtime.error.input-scope" },
      inputs: {}, signature: "",
      reason: { binding_id: bindingId(pluginId, required[0]!), code: "input_inconsistent", message: "Input sources have inconsistent scopes", text_key: "workbench.plugin-runtime.error.input-scope" },
    };
  }
  const delivered: Record<string, FixedVersionRecord> = {};
  const signatureParts: string[] = [];
  for (const port of [...resolved.keys()].sort()) {
    const entry = resolved.get(port)!;
    delivered[port] = entry.record;
    signatureParts.push(`${port}=${entry.record.version_uuid}`);
  }
  return { applicable: true, status: { status: "ready", ports: [...resolved.keys()] }, inputs: delivered, signature: signatureParts.join("|") };
}

function enqueueInputWork(
  s: GraphState,
  pluginId: string,
  run: (consumer: NonNullable<Awaited<ReturnType<PluginHostLifecycle["ensureStarted"]>>>) => Promise<void>,
  inputSignal?: AbortSignal,
): void {
  const generation = s.lifecycle.generation(pluginId);
  const signal = inputSignal ? AbortSignal.any([inputSignal, s.shutdown.signal]) : s.shutdown.signal;
  const previous = s.tails.get(pluginId) ?? Promise.resolve();
  const next = outsidePluginAction(() => previous.then(async () => {
    if (signal.aborted || s.lifecycle.generation(pluginId) !== generation) return;
    let abort = () => {};
    const stopped = new Promise<void>(resolve => { abort = resolve; signal.addEventListener("abort", abort, { once: true }); });
    try {
      await Promise.race([stopped, (async () => {
        const consumer = await s.lifecycle.ensureStarted(pluginId);
        if (signal.aborted || s.lifecycle.generation(pluginId) !== generation) return;
        if (!consumer || !consumer.active()) {
          s.dispatched.delete(pluginId);
          emitGraphFailure(s, pluginId, "consumer_failed", "Input consumer not ready for delivery");
          return;
        }
        await run(consumer);
      })()]);
    } finally { signal.removeEventListener("abort", abort); }
  })).catch(() => {
    if (!signal.aborted && s.lifecycle.generation(pluginId) === generation) {
      emitGraphFailure(s, pluginId, "consumer_failed", "Input consumer failed to process a change");
    }
  });
  s.tails.set(pluginId, next);
  void next.then(() => { if (s.tails.get(pluginId) === next) s.tails.delete(pluginId); });
}

function bindPort(s: GraphState, input: PluginPortBindingInput): PluginPortBindingRecord {
  const target = requireManifest(s, input.target_plugin_id);
  const sourceOutputs = outputsOf(s.systemSources, input.source_plugin_id, () => requireSource(s, input.source_plugin_id));
  const inputPort = (target.ports?.inputs ?? []).find((port) => port.port === input.target_port);
  if (!inputPort) throw pluginWiringErrors.port_unknown(`Unknown input ${input.target_port} on ${input.target_plugin_id}`, { key: "common.error.invalid" });
  const outputPort = sourceOutputs.find((port) => port.port === input.source_port);
  if (!outputPort) throw pluginWiringErrors.port_unknown(`Unknown output ${input.source_port} on ${input.source_plugin_id}`, { key: "common.error.invalid" });
  const wanted = portTypeKey(inputPort.artifact_type_id, inputPort.schema_version);
  const offered = portTypeKey(outputPort.artifact_type_id, outputPort.schema_version);
  if (wanted !== offered) throw pluginWiringErrors.port_type_mismatch(`Input expects ${wanted}, output provides ${offered}`, { key: "workbench.plugin-runtime.error.input-type" });
  const at = s.now().toISOString();
  const existing = s.repository.getBinding(s.projectId, input.target_plugin_id, input.target_port);
  const record: PluginPortBindingRecord = {
    project_id: s.projectId, target_plugin_id: input.target_plugin_id, target_port: input.target_port,
    source_plugin_id: input.source_plugin_id, source_port: input.source_port, origin: input.origin,
    created_at: existing?.created_at ?? at, updated_at: at,
  };
  s.repository.saveBinding(record);
  return { ...record };
}

function bindFixedArtifact(s: GraphState, input: PluginPortArtifactBindingInput): PluginPortArtifactBindingRecord {
  const manifest = requireManifest(s, input.target_plugin_id);
  const port = (manifest.ports?.inputs ?? []).find((candidate) => candidate.port === input.target_port);
  if (!port) throw pluginWiringErrors.port_unknown(`Unknown input ${input.target_port} on ${input.target_plugin_id}`, { key: "common.error.invalid" });
  if (!isUuid(input.version_uuid)) throw pluginWiringErrors.port_artifact_invalid("Invalid artifact version UUID", { key: "common.error.invalid" });
  const version = s.artifacts.library?.({ version_uuid: input.version_uuid }) ?? null;
  if (!version || version.version_uuid !== input.version_uuid) throw pluginWiringErrors.port_artifact_invalid("Artifact version not found in library", { key: "workbench.plugin-runtime.error.version-missing" });
  const wanted = portTypeKey(port.artifact_type_id, port.schema_version), offered = portTypeKey(version.artifact_type_id, version.schema_version);
  if (wanted !== offered) throw pluginWiringErrors.port_type_mismatch(`Input expects ${wanted}, artifact provides ${offered}`, { key: "workbench.plugin-runtime.error.input-type" });
  if (!acceptsLibraryVersion(manifest, version)) throw pluginWiringErrors.port_artifact_invalid("Plugin does not consume this artifact type", { key: "workbench.plugin-runtime.error.input-type" });
  if (!usableVersion(version)) throw pluginWiringErrors.port_artifact_invalid("Artifact version unavailable or archived", { key: "workbench.plugin-runtime.error.version-unavailable" });
  const record: PluginPortArtifactBindingRecord = {
    project_id: s.projectId, target_plugin_id: input.target_plugin_id, target_port: input.target_port,
    version_uuid: version.version_uuid, actor_id: input.actor_id, created_at: s.now().toISOString(),
  };
  s.repository.saveArtifactBinding(record);
  return { ...record };
}

function evaluateConsumer(s: GraphState, pluginId: string): void {
  if (s.shutdown.signal.aborted || !s.canReadCommitted()) return;
  const generation = s.lifecycle.generation(pluginId);
  if (generation === undefined) { revokeController(s, pluginId); s.dispatched.delete(pluginId); advanceReadCheckGeneration(); return; }
  const resolved = resolveInputs(s, pluginId);
  if (!resolved.applicable) return;
  if (resolved.status.status !== "ready") {
    revokeController(s, pluginId);
    const previous = s.dispatched.get(pluginId);
    s.dispatched.delete(pluginId);
    if (previous === undefined) return;
    enqueueInputWork(s, pluginId, async (consumer) => { await consumer.contribution.onUpstreamUnavailable?.(resolved.reason!); });
    return;
  }
  const signature = resolved.signature;
  if (s.dispatched.get(pluginId) === signature) return;
  revokeController(s, pluginId);
  s.dispatched.set(pluginId, signature);
  const controller = new AbortController();
  s.controllers.set(pluginId, controller);
  enqueueInputWork(s, pluginId, async (consumer) => {
    if (controller.signal.aborted) return;
    let entered = false;
    const beforeEffect = () => {
      const reject = () => {
        controller.abort();
        if (!entered && s.controllers.get(pluginId) === controller) s.dispatched.delete(pluginId);
        throw pluginWiringErrors.port_binding_invalid("Input or plugin execution identity expired", { key: "common.error.invalid" });
      };
      if (controller.signal.aborted || s.shutdown.signal.aborted || !s.canReadCommitted() || !consumer.active() || s.lifecycle.generation(pluginId) !== generation) reject();
      try {
        const current = resolveInputs(s, pluginId);
        if (current.status.status !== "ready" || current.signature !== signature) reject();
      } catch (error) {
        controller.abort();
        if (!entered && s.controllers.get(pluginId) === controller) s.dispatched.delete(pluginId);
        throw error;
      }
    };
    beforeEffect();
    entered = true;
    await consumer.contribution.onUpstreamReady?.(structuredClone(resolved.inputs), { signal: controller.signal, beforeEffect });
    beforeEffect();
    notifyDelivered(s, pluginId, Object.keys(resolved.inputs));
  }, controller.signal);
}

/**
 * Workspace wiring and delivery.
 *
 * A consumer receives a complete, fixed set of Artifact versions or nothing:
 * it never sees a half-applied change and never discovers sources itself.
 * Changing or losing an input revokes the old context before the consumer is
 * told, so a slow read cannot land after its authority is gone.
 */
export class PluginInputGraph implements PluginWiringApi {
  readonly #s: GraphState;

  constructor(input: {
    projectId: string;
    lifecycle: PluginHostLifecycle;
    repository: PluginWiringRepository;
    artifacts: PluginArtifactReaderPort;
    now?: () => Date;
    canReadCommitted?(): boolean;
    systemSources?: readonly SystemOutputSource[];
  }) {
    this.#s = {
      projectId: input.projectId, lifecycle: input.lifecycle, repository: input.repository, artifacts: input.artifacts,
      now: input.now ?? (() => new Date()), canReadCommitted: input.canReadCommitted ?? (() => true),
      failureListeners: new Set(), dispatched: new Map(), controllers: new Map(), tails: new Map(),
      retained: new Set(), shutdown: new AbortController(), systemSources: input.systemSources ?? [],
      peers: undefined, outputListeners: new Set(), deliveryListeners: new Set(),
    };
  }

  /** The partition's other instances, whose plugins' outputs are sources here, until the returned function leaves them. */
  joinPeers(peers: PluginWiringPeers): () => void {
    this.#s.peers = peers;
    return () => { if (this.#s.peers === peers) this.#s.peers = undefined; };
  }

  /** Told after one of this graph's plugins publishes or withdraws an output value, for the partition's other instances to read again. */
  observeOutputs(listener: () => void): () => void {
    this.#s.outputListeners.add(listener);
    return () => { this.#s.outputListeners.delete(listener); };
  }

  /** Told after a consumer took new inputs without failing: what to show, never what to do (the consumer already did its work). */
  observeDeliveries(listener: (delivery: PluginInputDelivery) => void): () => void {
    this.#s.deliveryListeners.add(listener);
    return () => { this.#s.deliveryListeners.delete(listener); };
  }

  /** A source's Manifest: one of this graph's plugins, else a plugin enabled in another instance of the same partition. */
  sourceManifest(pluginId: string): PluginManifest | undefined {
    return this.#s.lifecycle.manifest(pluginId) ?? this.#s.peers?.manifest(pluginId);
  }

  observeFailures(listener: (failure: PluginInputFailure) => void): () => void {
    this.#s.failureListeners.add(listener);
    return () => { this.#s.failureListeners.delete(listener); };
  }

  /** Validate a binding against both Manifests before it is ever persisted. */
  bind(input: PluginPortBindingInput): PluginPortBindingRecord { return bindPort(this.#s, input); }

  /** Give an input port one fixed 成果 version instead of another plugin's output (artifact-positioning, 2026-10-04). */
  bindArtifact(input: PluginPortArtifactBindingInput): PluginPortArtifactBindingRecord { return bindFixedArtifact(this.#s, input); }

  unbind(targetPluginId: string, targetPort: string): void {
    this.#s.repository.deleteBinding(this.#s.projectId, targetPluginId, targetPort);
  }

  selectInputGroup(pluginId: string, groupId: string): PluginInputGroupSelectionRecord {
    const manifest = requireManifest(this.#s, pluginId);
    if (!(manifest.ports?.input_groups ?? []).some((group) => group.group_id === groupId)) {
      throw pluginWiringErrors.input_group_unknown(`Unknown input group ${groupId} on ${pluginId}`, { key: "common.error.invalid" });
    }
    const record: PluginInputGroupSelectionRecord = { project_id: this.#s.projectId, plugin_id: pluginId, group_id: groupId, updated_at: this.#s.now().toISOString() };
    this.#s.repository.saveInputGroup(record);
    return { ...record };
  }

  selectedGroup(pluginId: string): string | undefined { return this.#s.repository.getInputGroup(this.#s.projectId, pluginId)?.group_id; }

  /** Record a producer's new value for one output port. */
  publish(input: { plugin_id: string; port: string; reference: ArtifactReference; scope_key?: string | null }): void {
    if (!outputsOf(this.#s.systemSources, input.plugin_id, () => requireManifest(this.#s, input.plugin_id)).some((port) => port.port === input.port)) {
      throw pluginWiringErrors.port_unknown(`Unknown output ${input.port} on ${input.plugin_id}`, { key: "common.error.invalid" });
    }
    if (!isUuid(input.reference.version_uuid)) throw pluginWiringErrors.port_artifact_invalid("Output lacks a valid version UUID", { key: "common.error.invalid" });
    this.#s.repository.saveOutput({
      project_id: this.#s.projectId, plugin_id: input.plugin_id, port: input.port,
      version_uuid: input.reference.version_uuid, invalidated_reason: null,
      scope_key: input.scope_key ?? null, updated_at: this.#s.now().toISOString(),
    });
    notifyOutputsChanged(this.#s);
  }

  /** Withdraw an output port's current value with a user-safe reason. */
  invalidate(pluginId: string, port: string, safeReason: string): void {
    const existing = this.#s.repository.getOutput(this.#s.projectId, pluginId, port);
    this.#s.repository.saveOutput({
      project_id: this.#s.projectId, plugin_id: pluginId, port,
      version_uuid: existing?.version_uuid ?? null, invalidated_reason: safeReason,
      scope_key: existing?.scope_key ?? null, updated_at: this.#s.now().toISOString(),
    });
    notifyOutputsChanged(this.#s);
  }

  /** The fixed reference currently bound to one input port, or null. */
  reference(pluginId: string, port: string): ArtifactReference | null {
    const manifest = this.#s.lifecycle.manifest(pluginId);
    if (!manifest) return null;
    const { record } = resolvePortInput({ projectId: this.#s.projectId, manifest, port, repository: this.#s.repository, artifacts: this.#s.artifacts, systemSources: this.#s.systemSources });
    return record ? { version_uuid: record.version_uuid } : null;
  }

  /** The current output's display number, or 0 when the port has no readable version. */
  currentVersion(pluginId: string, port: string): number {
    const output = this.#s.repository.getOutput(this.#s.projectId, pluginId, port);
    return output?.version_uuid ? this.#s.artifacts.read({ version_uuid: output.version_uuid })?.version ?? 0 : 0;
  }

  outputReference(pluginId: string, port: string): ArtifactReference | null {
    const value = this.#s.repository.getOutput(this.#s.projectId, pluginId, port);
    return value && value.invalidated_reason === null && value.version_uuid !== null ? { version_uuid: value.version_uuid } : null;
  }

  /** Keep a published reference readable after the producing session ends. */
  retain(pluginId: string, reference: ArtifactReference): void {
    if (!isUuid(reference.version_uuid)) throw pluginWiringErrors.port_artifact_invalid("Invalid fixed version UUID", { key: "common.error.invalid" });
    this.#s.retained.add(`${pluginId}\u0000${reference.version_uuid}`);
  }

  /** References this Plugin asked the Host to keep. */
  retained(pluginId: string): ArtifactReference[] {
    const prefix = `${pluginId}\u0000`;
    return [...this.#s.retained].filter((key) => key.startsWith(prefix)).map((key) => ({ version_uuid: key.slice(prefix.length) }));
  }

  status(pluginId: string): PluginInputStatus { return resolveInputs(this.#s, pluginId).status; }

  view(): PluginWiringView {
    return buildWiringView({
      projectId: this.#s.projectId, lifecycle: this.#s.lifecycle, repository: this.#s.repository, artifacts: this.#s.artifacts,
      selectedGroup: (pluginId) => this.selectedGroup(pluginId), systemSources: this.#s.systemSources, ...this.#s.peers ? { peers: this.#s.peers } : {},
    });
  }

  /** Re-evaluate one consumer and deliver or revoke as the current wiring says. */
  evaluate(pluginId: string): void { evaluateConsumer(this.#s, pluginId); }

  /** Activation/revocation invalidates the previous instance's input context. */
  revoke(pluginId: string): void { revokeController(this.#s, pluginId); this.#s.dispatched.delete(pluginId); advanceReadCheckGeneration(); }

  /** A failed journal read revokes previous inputs. The caller's display text is not a diagnostic. */
  suspend(_message: string): void {
    for (const pluginId of [...this.#s.dispatched.keys()]) {
      this.revoke(pluginId);
      emitGraphFailure(this.#s, pluginId, "consumer_failed", "Artifact changes could not be read, previous input processing stopped");
    }
  }

  async close(): Promise<void> {
    this.#s.shutdown.abort();
    for (const pluginId of [...this.#s.controllers.keys()]) this.revoke(pluginId);
    await this.drain();
  }

  /** Re-evaluate every enabled consumer. Used after wiring changes and at start. */
  evaluateAll(): void { for (const pluginId of this.#s.lifecycle.enabledPluginIds()) this.evaluate(pluginId); }

  async drain(): Promise<void> {
    for (let guard = 0; this.#s.tails.size > 0 && guard < 1000; guard += 1) {
      await Promise.all([...this.#s.tails.values()]);
    }
  }
}
