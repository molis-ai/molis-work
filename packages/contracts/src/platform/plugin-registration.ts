import type { PluginDefinition, PluginManifest } from "./plugin.js";
import type { UiContribution } from "./ui.js";

/**
 * What the workbench shell loads for one built-in plugin (its package's own workbench entry) or platform surface: its contributions, its own frame stylesheet
 * (served solely to its opaque `srcdoc` frame, never injected into the outer workbench sheet), and its browser client factory.
 * Declarative UI metadata (`search_row`, `record_row`, `style_features`) lives on `PluginManifest.ui` so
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
 * One plugin this build ships: its Manifest and the factory each partition's instance is started from (PG-067). This declaration grants
 * no authority. Trusted: the Host reads the factory from this registration only, never from a Manifest or an installed package. The
 * factory takes nothing from the Host: what an instance needs from it is a platform service or an action its Manifest declares (BL-616).
 * Each plugin package writes its own as `registration` in `src/registration.ts`, and `node scripts/generate-plugin-registry.mjs` lists
 * them (W5-02, PG-065). Everything else a former registration carried has its row in the hook-destination table
 * (specs/slimming-and-unified-permissions/spec.md, 登记钩子去向表).
 */
export interface PluginRegistration {
  readonly manifest: PluginManifest;
  readonly create: () => PluginDefinition;
  readonly package_name: string;
  readonly factory_export: string;
}

/**
 * A built-in plugin package's own workbench entry: the `workbench` export beside `registration` in its `src/registration.ts`, the
 * built-in counterpart of an installed package's `client.mjs`. It carries the plugin's key inside a project, which is also the surface
 * its pages and records open on.
 */
export interface BuiltinPluginWorkbench extends PluginWorkbenchRegistration {
  /** The plugin's key inside a project (`^[a-z0-9][a-z0-9-]*$`); the Manifest's `plugin_uuid` stays its identity. */
  readonly project_plugin_id: string;
}

/**
 * One entry of the generated built-in catalog (`BUILTIN_PLUGIN_CATALOG`, `PLATFORM_PLUGIN_REGISTRATIONS`): a plugin's registration with
 * its own workbench entry, put together by `node scripts/generate-plugin-registry.mjs` and never written by hand.
 */
export interface BuiltinPluginEntry extends PluginRegistration {
  readonly project_plugin_id: string;
  readonly workbench: PluginWorkbenchRegistration;
}

/**
 * A surface of the platform's own that the shell frames like a plugin's page (47-1 C: the plugin studio; 44B: Shelf): its stage, page
 * requests, sheet and program, and the sync collections it owns. It is not a plugin and is in no plugin catalog: nothing installs, switches
 * off or adds it to a project. Shelf's code is mounted by the Host itself (`ShelfPart`, 113-4), never through this registration.
 */
export interface HostSurfaceRegistration {
  readonly project_plugin_id: string;
  readonly manifest: PluginManifest;
  readonly workbench: PluginWorkbenchRegistration;
  /** The platform's own owner bindings for the collections its Manifest's `sync` declares (Shelf's copies). */
  readonly sync?: Readonly<Record<string, import('./plugin-sync-registration.js').BuiltinSyncBinding>>;
}
