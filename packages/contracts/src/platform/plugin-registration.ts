import type { PluginDefinition, PluginManifest } from "./plugin.js";
import type { UiPageContribution } from "./ui.js";

export type {HostSyncDocument,ReplicaDatabase,AggregateReplicaContext,AggregateCopyContext,SyncDocumentStorage} from './plugin-data-specs.js';

/**
 * Browser assets owned by one plugin package. The build packs its client and style with its Manifest.
 * The platform's own surfaces also use this shape to register their renderers in the shell.
 */
export interface PluginWorkbenchRegistration {
  /** Asset cascade/initialization order, independent of navigation order in the Manifest. */
  readonly order: number;
  readonly contributions: readonly UiPageContribution[];
  readonly stylesheet?: string;
  /** A bundled client.mjs default export. The asset is opened only for a browser request. */
  readonly clientFactory?: URL;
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

/**
 * Build input only. Each workspace plugin package exports its own registration or list from ./registration.
 * The packer builds each factory in isolation. The Host only sees the resulting package.
 */
export interface PluginRegistration {
  readonly manifest: PluginManifest;
  readonly create: () => PluginDefinition;
  readonly package_name: string;
  readonly factory_export: string;
}

/**
 * A surface of the platform's own that the shell frames like a plugin's page (47-1 C: the plugin studio; 44B: Shelf): its stage, page
 * requests, sheet and program, and the sync collections it owns. It is not a plugin and is in no plugin catalog: nothing installs, switches
 * off or adds it to a project. Shelf's code is mounted by the Host itself (`ShelfPart`, 113-4), never through this registration.
 */
export interface HostSurfaceRegistration {
  readonly manifest: PluginManifest;
  readonly workbench: PluginWorkbenchRegistration & { readonly platformClient?: string };
  /** Its page belongs to the person and not to a project: opened anywhere else, it opens in their own space. */
  readonly personal?: true;
  /** The platform's own owner bindings for the collections its Manifest's `sync` declares (Shelf's copies). */
  readonly syncDocuments?: Readonly<Record<string, import('./plugin-data-specs.js').HostSyncDocument>>;
}
