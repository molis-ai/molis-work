import type { ContractDescriptor } from "./package.js";
import type { ActionCallOrigin } from "./actions.js";
export * from "./runtime-project-host.js";

/** Async boundary for an existing, finite method API; does not add or dispatch operation names. */
export type AsyncApplicationMethods<Application> = {
  [Method in keyof Application]: Application[Method] extends (...args: infer Args) => infer Result
    ? (...args: Args) => Promise<Awaited<Result>> : never;
};

export const platformAppHostContract = {
  contractId: "io.molis.work.platform.app-host.v1",
  kind: "platform",
  schemaVersion: 1,
  maturity: "partial",
  ssot: "docs/system/ARCHITECTURE.md",
} as const satisfies ContractDescriptor;

/** A read that may hold until something changes (following a live round) is a query declared `scheduling: "concurrent"`. */
export type HostCapabilityOperation = "query" | "command";

export interface HostCapabilityDescriptor {
  capability_id: string;
  operation: HostCapabilityOperation;
  /** Transport-neutral metadata for discoverable system actions. */
  readonly action?: import("./actions.js").ActionMetadata;
  /** Injected by the registration owner, not supplied by tool callers. */
  readonly action_provider?: import("./actions.js").ActionProvider;
  /**
   * Host-only: the class this system action's own `action.call` record carries (today only a trial). It is copied from the handler
   * binding of a `system` provider; another provider's value is ignored, so a plugin cannot hide its calls from reports (OCL-17).
   */
  readonly observation_source?: "trial";
}

/** Opaque local storage locator. It is never a Project business identity. */
export interface LocalHostProjectReference {
  project_id: string;
  storage_key: string;
}

export interface LocalHostProjectState extends LocalHostProjectReference {
  state: "opening" | "ready" | "closing";
}

/** A registered scene: its id, version and the provider that registered it (several plugins may register one id, user decision 94). */
export interface HostSceneDescriptor {
  scene_id: string;
  version: number;
  readonly provider: import("./actions.js").ActionProvider;
}

export interface LocalHostStatus {
  instance_id: string;
  state: "running" | "closing" | "closed";
  projects: LocalHostProjectState[];
  capabilities: HostCapabilityDescriptor[];
  /** Every registered scene, not filtered by any caller's permissions, as `capabilities` lists every registered action. */
  scenes: HostSceneDescriptor[];
}

/** Bound by the Home or project Plugin Host executor; never parsed from a request body. */
export interface HostPluginCaller {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly actor_id: string;
  readonly project_id: string | null;
  readonly declaration: Pick<import("./plugin.js").PluginDefinition, "manifest" | "agent_prompts" | "agent_skills">;
  /** Installation lifetime, also usable by the original Agent after this call ends. */
  readonly assertActive: () => void;
  /** Aborted synchronously when this plugin activation stops or is disabled (`C-09`). */
  readonly signal?: AbortSignal;
}

/** In-process authority callbacks are separate from serializable business inputs. */
export interface HostCapabilityCallOptions {
  /** Host-enforced narrowing inherited from a read-only callback; Plugin invocation options cannot remove it. */
  query_only?: true;
  /** Cancellation narrows this invocation; it never grants caller authority. */
  signal?: AbortSignal;
  before_effect?: () => void | Promise<void>;
  /** A stricter original-call fence, invoked synchronously without borrowing the target's authority. */
  assert_authority_current?: () => void;
}
export interface HostCapabilityInvocation extends ActionCallOrigin {
  readonly signal?: AbortSignal;
  readonly plugin?: HostPluginCaller;
  readonly consumer?: "plugin";
  /**
   * The session the authenticated Host bound the caller to (`ActionCallContext.runtime_session_id`): an agent round's own session,
   * also when another plugin's running action hands the call on for it. Absent for every other caller. Never business input.
   */
  readonly runtime_session_id?: string;
  /** Recheck original authority and live project policy immediately before a side effect. */
  beforeEffect(): Promise<void>;
  /** Final synchronous fence after the last await and immediately before the owner's effect. */
  assertAuthorityCurrent(): void;
}

export interface LocalHostProjectClient {
  readonly host_instance_id: string;
  readonly project: LocalHostProjectReference;
  /** Synchronous registry/readiness facts only; never opens a runtime or grants invocation. */
  /** `consumer: "plugin"`: asked for a plugin, so an action offered to plugins is checked as the plugin audience. Not caller authority. */
  availability(capability: import("./actions.js").ActionReference, options?: { readonly consumer?: "plugin" }): import("./actions.js").ActionAvailability;
  /** Open before adapting the request and retain resources through response composition; exposes no Runtime. */
  withScope<Result>(operation: (client: LocalHostProjectClient) => Result | Promise<Result>): Promise<Result>;
}

export { SUPPORTED_RUNTIME_IDS, RUNTIME_DISPLAY_NAMES, type SupportedRuntimeId, type RuntimeConnectionState, type RuntimeIntegrationDetection, type MolisWorkWebServiceState, type MolisWorkWebServiceDetection } from "./installation-detection.js";
