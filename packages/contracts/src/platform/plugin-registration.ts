import type { PluginDefinition, PluginManifest } from "./plugin.js";
import type { UiContribution } from "./ui.js";

/**
 * What the workbench shell loads for one built-in plugin or platform surface: its contributions, its own frame stylesheet
 * (served solely to its opaque `srcdoc` frame, never injected into the outer workbench sheet), and its browser client factory.
 * Declarative UI metadata (`search_row`, `record_row`, `style_features`, `embedded_plugins`) lives on `PluginManifest.ui` so
 * built-in, Plugin Studio, and installed plugins share one equal contract (Decision 70, 113-B1).
 */
export interface PluginWorkbenchRegistration {
  /** Asset cascade/initialization order, independent of navigation order in the Manifest. */
  readonly order: number;
  readonly contributions: readonly UiContribution[];
  readonly stylesheet?: string;
  readonly clientFactory?: string;
  /** This factory handles each declared interactive surface in its own root/frame using Host mount metadata. */
  readonly clientMounts?: "surfaces";
}

/**
 * One plugin this build ships and its already exported implementations. This declaration grants no authority. 2026-10-18 改:
 * each plugin package writes its own and the catalog is generated from them (W5-02, PG-065 in
 * specs/archive/repository-anti-corruption/privileges.md).
 */
/** One decision outcome digest computed from the owning plugin's immutable rows. */
/** One observation coverage fact a plugin declares for the platform's coverage register, in its Manifest's `observation.coverage`. */
export interface PluginObservationCoverageDeclaration {
  readonly fact: string;
  readonly entries: readonly ("plugin" | "workbench" | "cli" | "mcp" | "agent" | "workflow" | "schedule" | "background" | "host" | "desktop")[];
  readonly state: "complete" | "not_connected" | "unavailable" | "not_applicable" | "by_rule";
  readonly reason?: string;
  /** Optional display/scope bucket when this plugin reports workflow/automation steps (`"flow"`). */
  readonly record_kind?: "flow" | "content";
}


export type {BuiltinSyncBinding,ReplicaDatabase,AggregateReplicaContext,AggregateCopyContext,SyncDocumentStorage,ProjectSyncServices,ProjectSyncUploadContext,ProjectSyncContentOwner} from './plugin-sync-registration.js';
/**
 * A surface of the platform's own that the shell frames like a plugin's page (47-1 C: the plugin studio; 44B: Shelf): its stage, page
 * requests, sheet and program, and the sync collections it owns. It is not a plugin and is in no plugin catalog: nothing installs, switches
 * off or adds it to a project. Shelf's code is mounted by the Host itself (`ShelfPart`, 113-4), never through this registration.
 */
export type HostSurfaceRegistration = Pick<PluginRegistration, "project_plugin_id" | "manifest" | "workbench" | "sync" | "project_runtime" | "observation">;

export interface PluginRegistration {
  readonly sync?: Readonly<Record<string, import('./plugin-sync-registration.js').BuiltinSyncBinding>>;
  /** Optional observation facts reported by this plugin, collected dynamically into the observation coverage plan. */
  readonly observation?: {
    readonly coverage?: readonly PluginObservationCoverageDeclaration[];
  };
  /** The plugin's key inside a project (`^[a-z0-9][a-z0-9-]*$`); the Manifest's `plugin_id` stays its identity. */
  readonly project_plugin_id: string;
  /** Position in the catalog, unique across the build; the derived lists keep this order. */
  readonly catalog_order: number;
  readonly manifest: PluginManifest;
  /**
   * Each partition's instance, which the Host starts from this declaration (PG-067). Trusted: the Host reads it from this registration
   * only, never from a Manifest or an installed package. The factory takes nothing from the Host: what an instance needs from it is a
   * platform service or an action its Manifest declares (BL-616).
   */
  readonly project_runtime?: {
    readonly create: () => PluginDefinition;
    readonly package_name: string;
    readonly factory_export: string;
  };
  readonly workbench: PluginWorkbenchRegistration;
}
