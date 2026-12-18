import type {
  ArtifactContentInput, ArtifactMetadata, ArtifactReference, ArtifactVersionRecord, ProcessItemRecord, ProcessItemResult,
} from "../modules/artifacts.js";

/** One version of one of the plugin's own process item lines by its number: what a plugin that numbers its own process items reads one back by. */
export interface ArtifactLineReference { artifact_id: string; version: number }

/**
 * What a Plugin records for one process item version; identity, owner and producer come from the Host. A 成果 is never written here: its owner
 * keeps it (`services.fixedVersions`) and the 成果库 indexes it (batch 111).
 */
export interface PluginProcessItemInput {
  artifact_id: string;
  version: number;
  artifact_type_id: string;
  schema_version: number;
  content: ArtifactContentInput;
  metadata?: ArtifactMetadata;
  supersedes_version?: number | null;
}

/** A process line has fixed versions without a pinned work object's source revision. */
export interface PluginProcessItemHead { version_uuid: string; version: number }

/** A consumable fixed version's summary, without content, owner or storage details. */
export interface PluginConsumableVersion extends ArtifactReference {
  artifact_id: string;
  version: number;
  kind: "artifact" | "process_item";
  artifact_type_id: string;
  schema_version: number;
  title: string | null;
  /** The plugin the platform recorded as producing this version, from the identity it ran under when it wrote it (never from the content). */
  producer_plugin_id: string;
}

/**
 * Narrows `listConsumable` (BL-375): several plugins may produce one process item type, and a consumer may take all of it or one
 * producer's. A filter only narrows what the declarations, grants and personal ownership already allow; it never widens it.
 */
export interface PluginConsumableFilter {
  artifact_type_id?: string;
  producer_plugin_id?: string;
}

/**
 * Host-bound reader of the 成果库 and process items: project, user and producer identity cannot be supplied by a Plugin. A plugin fixes its own
 * 成果 with `services.fixedVersions` (batch 111); this client only reads.
 */
export interface PluginArtifactClient {
  /** Read one fixed version by reference, whether it is a 成果 or a process item (only a 成果 has an `origin`). */
  read(reference: ArtifactReference): ArtifactVersionRecord | ProcessItemRecord | null;
  /**
   * The content of a version `read` answers, or of a 成果 this plugin produced in the project (archived, or of a type it does not consume),
   * wherever it is kept: JSON as its value, anything else as its bytes; null when there is no such version. A 成果's record holds no content
   * (its owner keeps it with `services.fixedVersions`, or the 成果库 keeps it itself), so a plugin that takes another's version as its input asks
   * here, and so does a plugin for its own version restored from a work-assets bundle. It is read as this plugin, for this one call, and stops
   * when the right to read is lost.
   */
  content(reference: ArtifactReference): Promise<unknown>;
  /** All consumable fixed versions, or those `filter` keeps: 成果 first, then process items, in each owner's listing order. */
  listConsumable(filter?: PluginConsumableFilter): PluginConsumableVersion[];
}

/**
 * Process items are the exchange data a Plugin hands to others (a file snapshot, a change set, a run's receipt). They
 * keep the same immutable versions as 成果 but live in the producing Plugin's own store and never appear in the 成果库;
 * a 成果 can trace back to them (specs/artifact-positioning A2). The type must be in `process_items.produces`.
 */
export interface PluginProcessItemClient {
  record(input: PluginProcessItemInput): ProcessItemResult;
  /** Latest own process version, including archived/unavailable versions, or null. Checks producer signature and personal owner. */
  head(artifactId: string): PluginProcessItemHead | null;
  /** Recover an own process version without consumes; producer upgrades with the same signature keep access. */
  readOwn(reference: ArtifactReference | ArtifactLineReference): ProcessItemRecord | null;
}
