import { externalTool, externalToolIdsWith } from "./external-tools.js";
import type { ProjectRecord } from "../modules/projects.js";
import type { RuntimeWorkContext, MolisWorkRuntimeContextResolution, BindRuntimeWorkContextInput, UnbindRuntimeWorkContextInput, MolisWorkRuntimeContextUnbindResult, RejectRuntimeContextSuggestionInput, MolisWorkRuntimeContextSuggestionRejectionResult, CreateAndBindRuntimeContextInput } from "../modules/private-work-context.js";
import type { ActionCallOrigin } from "./actions.js";

// ── installation-detection.ts ──

/** Read-only Local Host installation facts consumed by UI and entry adapters. */
export const SUPPORTED_RUNTIME_IDS = externalToolIdsWith("mcp_integration");

export type SupportedRuntimeId = (typeof SUPPORTED_RUNTIME_IDS)[number];

/** What each supported Runtime is called wherever a person reads its name, read from the register. */
export const RUNTIME_DISPLAY_NAMES = Object.fromEntries(SUPPORTED_RUNTIME_IDS.map(id => [id, externalTool(id).display_name])) as Readonly<Record<SupportedRuntimeId, string>>;

export type RuntimeConnectionState =
  | "not_detected"
  | "molis_work_unavailable"
  | "not_connected"
  | "needs_repair"
  | "connected"
  | "conflict";

export interface RuntimeIntegrationDetection {
  runtime_id: SupportedRuntimeId;
  display_name: string;
  executable_path: string | null;
  config_path: string;
  connection_state: RuntimeConnectionState;
  message: string;
}

export type MolisWorkWebServiceState =
  | "unsupported"
  | "unavailable"
  | "absent"
  | "stopped"
  | "running"
  | "unhealthy"
  | "needs_repair"
  | "conflict";

export interface MolisWorkWebServiceDetection {
  provider: "macos-launchagent" | "unsupported";
  state: MolisWorkWebServiceState;
  supported: boolean;
  owned: boolean;
  running: boolean;
  label: string;
  plist_path: string;
  command: string[];
  stdout_log: string;
  stderr_log: string;
  message: string;
}

// ── runtime-project-host.ts ──

/** Host-only identity and configuration; never decoded from model tool arguments. */
export interface MolisWorkRuntimeContextHost {
  homeDirectory?: string;
  runtimeContext: RuntimeWorkContext;
  webBaseUrl?: string;
  molisWorkSessionId?: string | null;
  nativeRuntimeSessionId?: string | null;
  /** The work entry the host declared (`MOLIS_WORK_WORK_CONTEXT_ID`: a desktop panel, an integration check); the Session is routed by it. */
  hostWorkContextId?: string | null;
  /** Desktop TUI panel that launched this MCP process, if any. */
  panelId?: string | null;
}

export interface MolisWorkRuntimeConnection {
  projectId: string;
  databasePath: string;
  webBaseUrl: string;
}

/** Existing project/context operations exposed for a bounded catalog lifetime. */
export interface RuntimeProjectApplicationApi {
  resolveRuntimeContext(context: RuntimeWorkContext): MolisWorkRuntimeContextResolution;
  listProjects(): ProjectRecord[];
  /** Every live partition, the personal space included. */
  listPartitions(): ProjectRecord[];
  bindRuntimeContext(input: BindRuntimeWorkContextInput, authorizeProject?: (projectId: string) => void): MolisWorkRuntimeContextResolution;
  unbindRuntimeContext(input: UnbindRuntimeWorkContextInput): MolisWorkRuntimeContextUnbindResult;
  rejectRuntimeContextSuggestion(input: RejectRuntimeContextSuggestionInput): MolisWorkRuntimeContextSuggestionRejectionResult;
  createProjectAndBindRuntimeContext(input: CreateAndBindRuntimeContextInput): Promise<MolisWorkRuntimeContextResolution>;
}

export interface RuntimeProjectCatalogProvider {
  withCatalog<T>(homeDirectory: string | undefined, operation: (catalog: RuntimeProjectApplicationApi) => T | Promise<T>): Promise<T>;
}

/** The session a runtime reported in a terminal the platform started (S-103): the terminal resumes it when it starts again. */
export interface RuntimeTerminalSessionAlias {
  panel_id: string;
  runtime_id: string;
  host_session_id: string;
}

export interface RuntimePanelCatalogApi {
  aliasTerminalSession(input: RuntimeTerminalSessionAlias): Promise<void>;
}

export interface RuntimePanelCatalogProvider {
  withCatalog<T>(homeDirectory: string | undefined, operation: (catalog: RuntimePanelCatalogApi) => T | Promise<T>): Promise<T>;
  isMissingPanel(error: unknown): boolean;
}

/** In-process connection cache only; this is not a persisted project binding. */
export interface RuntimeProjectConnectionState {
  connection: MolisWorkRuntimeConnection | null;
  readonly explicit: boolean;
  observe(context: RuntimeWorkContext): "current" | "refresh_required";
  /** Forgets the connection of this context's session; one held for another session stays. */
  clear(context: RuntimeWorkContext, clearRefresh?: boolean): void;
  accept(connection: MolisWorkRuntimeConnection | null, context: RuntimeWorkContext): void;
}

// ── app-host.ts ──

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
  readonly declaration: Pick<import("./plugin.js").PluginDefinition, "manifest" | "prompt_bodies" | "agent_skills">;
  /** Installation lifetime, also usable by the original Agent after this call ends. */
  readonly assertActive: () => void;
  /** Aborted synchronously when this plugin activation stops or is disabled (`C-09`). */
  readonly signal?: AbortSignal;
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
