import type {
  ArtifactReference,
  FixedVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import {
  pluginWiringErrors,
  type PluginArtifactClient,
  type PluginDefinition,
  type PluginExecutor,
  type PluginInputsClient,
  type PluginInputStatus,
  type PluginManifest,
  type PluginOutputPublishInput,
  type PluginOutputsClient,
  type PluginProcessItemClient,
  type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertPluginActionCurrent, insideOpenPluginCall, type PluginInstance } from "./action-scope.js";
import { platformRefusal, pluginRefusalDoor } from "./lifecycle.js";
import { usableVersion } from "./wiring-repository.js";
import type { PluginInputGraph } from "./wiring.js";

/**
 * Builds the v2 author-facing services a Plugin receives at activation.
 *
 * Each one is present only when the Manifest declared it, so an author cannot
 * reach a surface they never asked for, and the Host can see from the Manifest
 * alone what a Plugin is able to touch.
 */

/** Generated publications use one identity; selected fixed references keep theirs. */
export function portArtifactId(pluginId: string, port: string): string {
  return `${pluginId}:${port}`;
}

export interface PluginWiringServicesInput {
  manifest: PluginManifest;
  /** The instance these clients write for; inside an action the action's original caller is asked before each write. */
  install_id: string;
  installation_generation: string;
  graph: PluginInputGraph;
  artifacts: PluginArtifactClient;
  /** Where port publications go: process items, kept out of the 成果库 (specs/artifact-positioning A2). */
  processItems: PluginProcessItemClient;
  /** Host reads the canonical publication history of a port's process item, independently of selected references. */
  latestVersion(artifactId: string): number;
  requireGrant(permission: string): void;
  /**
   * Opaque scope key attached to everything this Plugin publishes, so the Host
   * can tell two inputs belong together without reading business fields.
   */
  scopeKey?: string | null;
}

export function createPluginInputsClient(input: PluginWiringServicesInput): PluginInputsClient {
  const { manifest, graph } = input;
  const pluginId = manifest.plugin_uuid;
  const declared = (manifest.ports?.inputs ?? []).map((port) => port.port);
  return {
    status(): PluginInputStatus {
      input.requireGrant("artifact:read");
      return graph.status(pluginId);
    },
    read(port: string): FixedVersionRecord | null {
      if (!declared.includes(port)) {
        throw pluginWiringErrors.port_unknown(`Unknown input ${port} on ${pluginId}`, { key: "common.error.invalid" });
      }
      input.requireGrant("artifact:read");
      const status = graph.status(pluginId);
      if (status.status !== "ready") return null;
      const reference = graph.reference(pluginId, port);
      return reference === null ? null : input.artifacts.read(reference);
    },
    reference(port: string): ArtifactReference | null {
      if (!declared.includes(port)) {
        throw pluginWiringErrors.port_unknown(`Unknown input ${port} on ${pluginId}`, { key: "common.error.invalid" });
      }
      input.requireGrant("artifact:read");
      return graph.reference(pluginId, port);
    },
    selectedGroup(): string | undefined {
      return graph.selectedGroup(pluginId);
    },
  };
}

export function createPluginOutputsClient(input: PluginWiringServicesInput, assertActive: () => void): PluginOutputsClient {
  const { manifest, graph, artifacts } = input;
  const pluginId = manifest.plugin_uuid;
  const outputs = manifest.ports?.outputs ?? [];
  return {
    publish(request: PluginOutputPublishInput) {
      const declared = outputs.find((port) => port.port === request.port);
      if (!declared) {
        throw pluginWiringErrors.port_unknown(`Unknown output ${request.port} on ${pluginId}`, { key: "common.error.invalid" });
      }
      if (!(manifest.process_items?.produces ?? []).some(type => type.artifact_type_id === declared.artifact_type_id
        && type.schema_version === declared.schema_version)) {
        // A 成果 reaches a port only after it is pinned: select it instead of copying content into the port.
        throw platformRefusal(pluginWiringErrors.port_binding_invalid(`Output ${request.port} requires a fixed version`, { key: "workbench.plugin-runtime.error.fix-version" }));
      }
      const artifactId = portArtifactId(pluginId, request.port);
      const previous = input.latestVersion(artifactId);
      const version = previous + 1;
      const result = input.processItems.record({
        artifact_id: artifactId,
        version,
        artifact_type_id: declared.artifact_type_id,
        schema_version: declared.schema_version,
        content: request.content,
        ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
        supersedes_version: request.supersedes_version ?? (previous === 0 ? null : previous),
      });
      graph.publish({
        plugin_id: pluginId,
        port: request.port,
        reference: { version_uuid: result.artifact.version_uuid },
        scope_key: input.scopeKey ?? null,
      });
      graph.evaluateAll();
      return result;
    },
    reference(port: string) {
      if (!outputs.some(item => item.port === port)) throw pluginWiringErrors.port_unknown(`Unknown output ${port} on ${pluginId}`, { key: "common.error.invalid" });
      return graph.outputReference(pluginId, port);
    },
    select(request) {
      const declared = outputs.find(item => item.port === request.port);
      if (!declared) throw pluginWiringErrors.port_unknown(`Unknown output ${request.port} on ${pluginId}`, { key: "common.error.invalid" });
      input.requireGrant("artifact:write");
      const artifact = artifacts.read(request.reference);
      if (!artifact || artifact.version_uuid !== request.reference.version_uuid || !usableVersion(artifact)
        || artifact.producer_plugin_id !== pluginId || artifact.producer_binding_signature !== manifest.plugin_uuid) {
        throw platformRefusal(pluginWiringErrors.port_binding_invalid("Output requires an available version owned by this plugin", { key: "workbench.plugin-runtime.error.own-version" }));
      }
      if (artifact.artifact_type_id !== declared.artifact_type_id || artifact.schema_version !== declared.schema_version) {
        throw platformRefusal(pluginWiringErrors.port_type_mismatch("Fixed version does not match the output type", { key: "common.error.output-type-mismatch" }));
      }
      const current = graph.outputReference(pluginId, request.port);
      const reference = { version_uuid: artifact.version_uuid };
      if (current?.version_uuid === reference.version_uuid) return reference;
      assertPluginActionCurrent(input);
      graph.publish({ plugin_id: pluginId, port: request.port, reference, scope_key: input.scopeKey ?? null });
      graph.evaluateAll();
      return reference;
    },
    invalidate(port: string, safeReason: string) {
      if (!outputs.some((declared) => declared.port === port)) {
        throw pluginWiringErrors.port_unknown(`Unknown output ${port} on ${pluginId}`, { key: "common.error.invalid" });
      }
      assertPluginActionCurrent(input);
      assertActive();
      graph.invalidate(pluginId, port, safeReason);
      graph.evaluateAll();
    },
    retain(reference: ArtifactReference) {
      assertPluginActionCurrent(input);
      assertActive();
      graph.retain(pluginId, reference);
    },
    read(reference: ArtifactReference) {
      return artifacts.read(reference);
    },
  };
}

// ── Inert services after activation stop (formerly stopped-services.ts) ────

/**
 * BL-411: what one activation's services do for code the plugin left running after the activation stopped. A timer or a
 * listener the plugin did not clear in `stop` runs outside any call; the services refuse it, as they refuse every call of a
 * stopped activation, and nothing caught that refusal: it reached the top of the Home's process and ended it.
 *
 * Once `stopped()` says the activation is over (its `stop` hook returned, or it never started), a call made from then on outside
 * every call still under way goes to the service as before and is refused as before, but the refusal throws nothing: a
 * synchronous method returns `undefined`, an asynchronous one a promise that never settles, and `noted` hears of the call. A call
 * that succeeds (a read no gate refuses) returns what it returns. While the activation runs, and while its `stop` hook runs, every
 * error reaches the plugin as it did. So does every error of a call made inside an action, scene or job whose handler still runs,
 * or inside a route still open (BL-403; `insideOpenPluginCall`), whichever instance's it is: that call's caller hears it, and a call
 * left waiting or a write that did nothing reported as done would mislead it. A call made before the activation stopped keeps its own outcome even when it settles
 * after. Returned handles and the arguments a service hands a callback (a transaction, a writer, a job's control) are not
 * wrapped: what they refuse goes back into the service's own promise.
 */
export function inertAfterStop<T extends object>(services: T, stopped: () => boolean, noted: (call: StoppedServiceCall) => void): T {
  const made: object = inertMembers(services, "", { stopped, noted }, new WeakMap());
  return made as T;
}

/** One call a stopped activation's code made: the service and its method, never the arguments. */
export interface StoppedServiceCall {
  readonly service: string;
  readonly method: string;
}

/**
 * How often each activation's code called a service after it stopped (BL-411), per installation and generation. In memory
 * only: never in a library and never the installation's `last_error_code`, which keeps the error that matters.
 */
export class StoppedServiceCalls {
  readonly #calls = new Map<string, Map<string, number>>();

  /** Counts one call; true for the first call of this method by this instance, when the caller writes its one log line. */
  note(instance: PluginInstance, call: StoppedServiceCall): boolean {
    const key = instanceKey(instance), method = `${call.service}.${call.method}`;
    const methods = this.#calls.get(key) ?? new Map<string, number>();
    this.#calls.set(key, methods);
    const before = methods.get(method) ?? 0;
    methods.set(method, before + 1);
    return before === 0;
  }

  /** Every call counted for this installation and generation. */
  count(instance: PluginInstance): number {
    return [...this.#calls.get(instanceKey(instance))?.values() ?? []].reduce((total, calls) => total + calls, 0);
  }
}

interface Guard {
  stopped(): boolean;
  noted(call: StoppedServiceCall): void;
}

const instanceKey = (instance: PluginInstance) => `${instance.install_id}\u0000${instance.installation_generation}`;

/** A copy of `target` whose methods turn a late refusal into nothing; nested clients (`actions.directory`) are copied the same way. */
function inertMembers(target: object, path: string, guard: Guard, copies: WeakMap<object, object>): object {
  const copied = copies.get(target);
  if (copied) return copied;
  const made: Record<string, unknown> = {};
  copies.set(target, made);
  for (const [name, descriptor] of members(target)) {
    if (descriptor.get) { Object.defineProperty(made, name, { enumerable: true, get: () => Reflect.get(target, name) }); continue; }
    const value: unknown = descriptor.value, service = path === "" ? name : path;
    made[name] = typeof value === "function" ? inertMethod(value, target, { service, method: name }, guard)
      : isClient(value) ? inertMembers(value, path === "" ? name : `${path}.${name}`, guard, copies) : value;
  }
  return Object.freeze(made);
}

function inertMethod(method: Function, owner: object, call: StoppedServiceCall, guard: Guard) {
  return (...args: unknown[]): unknown => {
    if (!guard.stopped() || insideOpenPluginCall()) return Reflect.apply(method, owner, args);
    let result: unknown;
    try { result = Reflect.apply(method, owner, args); }
    catch { guard.noted(call); return undefined; }
    if (!isThenable(result)) return result;
    return Promise.resolve(result).catch(() => { guard.noted(call); return new Promise<never>(() => undefined); });
  };
}

/** Own and inherited members, the nearest first (a class's methods sit on its prototype), without `constructor`. */
function members(target: object): Map<string, PropertyDescriptor> {
  const found = new Map<string, PropertyDescriptor>();
  for (let level: object | null = target; level && level !== Object.prototype; level = Object.getPrototypeOf(level)) {
    for (const name of Object.getOwnPropertyNames(level)) {
      const descriptor = Object.getOwnPropertyDescriptor(level, name);
      if (name !== "constructor" && descriptor && !found.has(name)) found.set(name, descriptor);
    }
  }
  return found;
}

const isClient = (value: unknown): value is object =>
  isRecord(value) && !ArrayBuffer.isView(value) && !isThenable(value);

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === "object" || typeof value === "function") && value !== null && typeof Reflect.get(value, "then") === "function";

// ── In-process executor (formerly native-executor.ts) ──────────────────────

export class NativePluginExecutor implements PluginExecutor {
  async start(definition: PluginDefinition, context: PluginStartContext) {
    const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, context);
    return { contribution: await refusals.guard(() => definition.start(context)) };
  }

  async stop(definition: PluginDefinition, context: PluginStartContext): Promise<void> {
    const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, context);
    await refusals.guard(() => definition.stop?.(context));
  }
}
