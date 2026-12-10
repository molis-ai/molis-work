/** Public F2 sync configuration boundary; implementation remains outside contracts. */
import type { PluginSyncIdentity } from "../platform/plugin-sync.js";

/** Persisted per-space selection. Host authenticates its editor separately. No device opt-in flag. */
export interface SpaceSyncPolicy {
  readonly spaceId: string;
  readonly revision: number;
  /** Effective selections include required dependencies. A collection is named by its owner and id only. */
  readonly selections: readonly SyncSelectionIdentity[];
}

/**
 * One selected collection: the sync namespace is exactly `[plugin_uuid, collection_id]`. Readers take these
 * fields and ignore any other field a newer writer added.
 */
export interface SyncSelectionIdentity extends PluginSyncIdentity {
  readonly collection_id: string;
  /**
   * Set only by the Host when it registers a platform collection, never from a plugin manifest: when one of this
   * collection's keys is permanently purged, the server also purges other collections' keys whose JSON-array key
   * starts with that key (a project and everything filed under it).
   */
  readonly cascade_children?: true;
}

/** A device preference is never part of the shared cloud policy. */
export interface SyncDevicePreference {
  /** Local to this device and authenticated space; null means no choice has been made. */
  readonly automatic: boolean | null;
}

/** Server-authoritative logical bytes, including retained structured versions. */
export interface SyncQuotaStatus {
  readonly limitBytes: number;
  readonly usedBytes: number;
}

/** Current device observation, limited to the explicitly selected collections. Not a cloud revision receipt. */
export interface SpaceSyncProgress {
  readonly selected: number;
  readonly pending: number;
  readonly conflicts: number;
  readonly waiting: number;
  readonly failures: number;
  readonly unavailable: number;
  /** All selected content settled at the last successful check, not a promise that remote writers are idle. */
  readonly complete: boolean;
}

/** Authenticated round hint. Revisions never acknowledge local mutations or advance download cursors. */
export interface SyncRoundSummary {
  readonly format: 1;
  readonly policy: SpaceSyncPolicy;
  readonly quota: SyncQuotaStatus;
  readonly heads: readonly { readonly namespace: string; readonly revision: number }[];
}

/**
 * The 3 + 2 sync scopes (batch 110-2). Per partition: its main library's platform tables (`project-sections` included), each plugin's own
 * library `<partition>/libraries/<uuid>.db`, and its files. At Home: the system Shelf's document and the system store. Every plugin goes
 * the same way; there is no built-in branch.
 */
export const PARTITION_SYNC_SCOPES = ["partition-platform", "partition-library", "partition-files"] as const;
export const HOME_SYNC_SCOPES = ["home-document", "home-store"] as const;
export type PartitionSyncScope = (typeof PARTITION_SYNC_SCOPES)[number];
export type HomeSyncScope = (typeof HOME_SYNC_SCOPES)[number];
export type SyncScope = PartitionSyncScope | HomeSyncScope;

/**
 * The partition enablement list (V4, S-sync-enablement-own-choice), synced as its own kind: which plugins are on in which partition.
 * Another device aligns to it and asks to install a package it lacks. Receiving business data never creates a partition or enables a
 * plugin; data for a partition or plugin not ready here waits.
 */
export const PARTITION_ENABLEMENT_SYNC_KIND = "partition-enablement";
export interface PartitionEnablementEntry {
  /** A project id or `"personal"`. */
  readonly partition_id: string;
  readonly plugin_uuid: string;
  readonly enabled: boolean;
  readonly changed_at: string;
}
