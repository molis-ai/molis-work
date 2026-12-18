import type {
  ArtifactContentInput, ArtifactMetadata, ArtifactOrigin, ArtifactReference, ArtifactVersionRecord, ArtifactVersionResult,
  ProcessItemRecord, ProcessItemResult,
} from "../modules/artifacts.js";
import type { ArtifactLineHead } from "./artifact-pins.js";

/**
 * One version of one of the plugin's own lines by its number: what a plugin that still numbers its own pins (`head`, `readOwn`) reads its
 * earlier pin back by. Goes with them when every owner keeps its versions itself (batch 111).
 */
export interface ArtifactLineReference { artifact_id: string; version: number }

/** What a Plugin writes for one version, in either store; identity, owner and producer come from the Host. */
export interface PluginProcessItemInput {
  artifact_id: string;
  version: number;
  artifact_type_id: string;
  schema_version: number;
  content: ArtifactContentInput;
  metadata?: ArtifactMetadata;
  supersedes_version?: number | null;
}

/** A 成果 also says where it came from, what it is called and what its content is (specs/artifact-positioning A1). */
export interface PluginArtifactPublishInput extends PluginProcessItemInput {
  origin: ArtifactOrigin;
  title: string;
  media_type: string;
  /** Process items this version was made from. */
  trace?: ArtifactReference[];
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

/** Host-bound author surface: project, user and producer identity cannot be supplied by a Plugin. */
export interface PluginArtifactClient {
  /** Pin a version into the 成果库; the type must be in `artifacts.produces`. */
  publish(input: PluginArtifactPublishInput): ArtifactVersionResult;
  /** Read one fixed version by reference, whether it is a 成果 or a process item (only a 成果 has an `origin`). */
  read(reference: ArtifactReference): ArtifactVersionRecord | ProcessItemRecord | null;
  /**
   * The content of a version `read` answers, or of a 成果 this plugin produced in the project (what `readOwn` answers), wherever it is kept:
   * JSON as its value, anything else as its bytes; null when there is no such version. The record of a version its owner keeps itself
   * (`services.fixedVersions`) holds no content, so a plugin that takes another's version as its input asks here, and so does a plugin for its
   * own version restored from a work-assets bundle, which the 成果库 keeps. It is read as this plugin, for this one call, and stops when the
   * right to read is lost.
   */
  content(reference: ArtifactReference): Promise<unknown>;
  /**
   * The newest version of one of this Plugin's own lines of 成果 in the project, and the revision of the object it pinned
   * (null when the project holds none), so the next pin asks for a version the 成果库 does not have yet. A line another
   * producer started is refused.
   */
  head(artifactId: string): ArtifactLineHead | null;
  /**
   * One version this Plugin pinned itself, whatever it consumes and archived or not (null when the project does not hold it),
   * so it can recover or check its own pin; `read` answers only what the Plugin consumes and can still use. A version
   * another producer pinned is refused.
   */
  readOwn(reference: ArtifactReference | ArtifactLineReference): ArtifactVersionRecord | null;
  /** All consumable fixed versions, or those `filter` keeps: 成果 first, then process items, in each owner's listing order. */
  listConsumable(filter?: PluginConsumableFilter): PluginConsumableVersion[];
}

/** The 成果库 inside one plugin transaction (`PluginArtifactClient.join`); every call asks the grants and the original caller again. */
export interface PluginArtifactWriter {
  /**
   * The newest version of one of this Plugin's own lines, including the transaction's pins and the original string revision
   * of a pinned origin. Imported origins have a null origin_revision. A line another producer started is refused.
   */
  head(artifactId: string): (ArtifactLineHead & { origin_revision: string | null }) | null;
  /** Pin a version in the transaction; the type must be in `artifacts.produces`, and the producer and author are the platform's. */
  publish(input: PluginArtifactPublishInput): ArtifactVersionResult;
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
