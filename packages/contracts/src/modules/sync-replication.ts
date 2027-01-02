/** Public F2 sync configuration boundary; implementation remains outside contracts. */
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { PluginSyncIdentity } from "../platform/plugin-sync.js";

/** Existing sync read/write protocol. Count UTF-8 bytes of the encoded [plugin_uuid, collection_id] namespace.
 * PUT /v1/policy has the same request-body budget as other sync control calls and no collection count limit. */
export const SYNC_NAMESPACE_BYTES = 2500;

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
  readonly heads: readonly { readonly namespace: string; readonly revision: number; readonly purgedCount?: number }[];
}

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

/** Platform read-only synchronization status and diagnostics actions (`system.sync`). */
export const SYNC_PROVIDER_ID = "system.sync";
export const SYNC_READ_PERMISSION = "sync:read";
export const SYNC_PERMISSIONS = [SYNC_READ_PERMISSION] as const;

export interface SyncStatusReadInput {
  /** `"indicator"` returns the compact indicator summary; `"settings"` (default) returns the full status view. */
  readonly view?: "settings" | "indicator";
}

export interface SyncConflictsReadInput {
  readonly namespace: string;
  /** When provided, inspects one conflict entry instead of listing a page. */
  readonly key?: string;
  readonly partition?: string;
  readonly after?: string;
  readonly waiting?: boolean;
  readonly snapshot?: string;
}

/** Milliseconds on the service clock. Only superseded, unpinned drafts expire. */
export interface SyncHistoryRetention {
  pinned: boolean;
  retainedUntil: number | null;
}

/** A text-only projection by the owner of the already decoded record. */
export interface SyncHistoryProjection {
  historyPreview?(key: string, value: unknown): import("../platform/plugin-sync.js").SavedWorkProduct | null;
}

export interface SyncHistoryReadInput {
  readonly namespace: string;
  /** Omit to list retained history keys; provide to list versions for that key. */
  readonly key?: string;
  /** Provide together with `key` to inspect one retained revision. */
  readonly revision?: number;
  readonly after?: string;
  readonly before?: number;
}

const syncReadBase = {
  kind: "query" as const,
  effect: "read" as const,
  scope: "home" as const,
  scheduling: "concurrent" as const,
  plugin: false as const,
  permissions: [SYNC_READ_PERMISSION],
  subject_kinds: [] as string[],
  output_schema: { type: "object" },
};

const syncSummaryAudiences = ["user", "agent", "mcp"] as ("user" | "agent" | "mcp")[];
const syncContentAudiences = ["user"] as ("user")[];

/**
 * Read-only synchronization queries registered under `system.sync`.
 * - `sync.status.read` and `sync.quota.read` return space-level summaries/quotas only (`audiences: ["user", "agent", "mcp"]`)
 *   with non-empty `permissions` (`sync:read`) so external MCP clients cannot bypass explicit grant checks via `openByDefault`.
 * - `sync.conflicts.read` and `sync.history.read` inspect arbitrary namespace records (raw conflict/history values) and stay
 *   strictly `audiences: ["user"]` so cross-space business content cannot leak to MCP clients or project agents (`C-11`, `S-mcp-personal-binding`).
 */
export const syncReadActions = {
  status: {
    capability_id: "sync.status.read",
    operation: "query",
    action: {
      ...syncReadBase,
      audiences: syncSummaryAudiences,
      title: "Read sync status",
      description: "Read the current space's cloud synchronization status, progress, problems, and collection summary.",
      input_schema: inputSchemaFor<SyncStatusReadInput>()({
        type: "object",
        properties: {
          view: { enum: ["settings", "indicator"] },
        },
      }),
    },
  } as ActionDefinition<SyncStatusReadInput, Record<string, unknown>>,
  conflicts: {
    capability_id: "sync.conflicts.read",
    operation: "query",
    action: {
      ...syncReadBase,
      audiences: syncContentAudiences,
      title: "Read sync conflicts",
      description: "List synchronization conflicts for a namespace or inspect a single conflicted key.",
      input_schema: inputSchemaFor<SyncConflictsReadInput>()({
        type: "object",
        properties: {
          namespace: { type: "string", minLength: 1, maxLength: 3000 },
          key: { type: "string", minLength: 1, maxLength: 500 },
          partition: { type: "string", minLength: 1, maxLength: 200 },
          after: { type: "string", maxLength: 500 },
          waiting: { type: "boolean" },
          snapshot: { type: "string", maxLength: 500 },
        },
        required: ["namespace"],
      }),
    },
  } as ActionDefinition<SyncConflictsReadInput, Record<string, unknown>>,
  quota: {
    capability_id: "sync.quota.read",
    operation: "query",
    action: {
      ...syncReadBase,
      audiences: syncSummaryAudiences,
      title: "Read sync storage quota",
      description: "Read the current cloud space's synchronization storage quota and per-collection usage breakdown.",
      input_schema: inputSchemaFor<Record<string, never>>()({
        type: "object",
        properties: {},
      }),
    },
  } as ActionDefinition<Record<string, never>, Record<string, unknown>>,
  history: {
    capability_id: "sync.history.read",
    operation: "query",
    action: {
      ...syncReadBase,
      audiences: syncContentAudiences,
      title: "Read sync version history",
      description: "List retained version history keys, list versions of a key, or inspect one retained revision in a namespace.",
      input_schema: inputSchemaFor<SyncHistoryReadInput>()({
        type: "object",
        properties: {
          namespace: { type: "string", minLength: 1, maxLength: 3000 },
          key: { type: "string", minLength: 1, maxLength: 500 },
          revision: { type: "integer", minimum: 1 },
          after: { type: "string", minLength: 1, maxLength: 500 },
          before: { type: "integer", minimum: 1 },
        },
        required: ["namespace"],
      }),
    },
  } as ActionDefinition<SyncHistoryReadInput, Record<string, unknown>>,
} as const;
