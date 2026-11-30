/**
 * Every asset (an object, a pinned version, a file) has one UUID, and its facts live only in its owner's library; anywhere else keeps a
 * reference: the owner, the asset's UUID and what it looked like then (user ruling 2026-11-29, contract-identity-design §2.6A and §11).
 * Nothing writes back into the owner's rows or commits across libraries. When people share a project, the publisher uploads the real
 * bytes by UUID and the others download them by UUID; the project library keeps the reference only.
 */
import { PLUGIN_UUID_PATTERN, type PluginUuid } from "./plugin-identity.js";

/** The asset's identity: minted by its owner when created, unique in the Home, unchanged by a move, never reused after deletion. */
export type AssetUuid = string;

/** The asset's owner: a plugin by its UUID, or a platform module (imported files, shelf entries) as `system.<module>`. */
export type AssetOwner = PluginUuid | `system.${string}`;

/** What a reference records about the asset at the time: for display only, never a fact; the current state is read from the owner. */
export interface AssetSnapshot {
  readonly title: string;
  readonly type: string;
  readonly at: string;
  readonly revision?: string;
  /** A pinned version's number, for display; identity is the UUID alone. */
  readonly ordinal?: number;
  /** The digest of a pinned version's bytes: where an exact version matters (a person's decision, acceptance evidence) it is compared against this. */
  readonly sha256?: string;
}

/** An asset's bytes, stored and fetched by its UUID; the digest checks and deduplicates. `local: false` means not yet fetched to this machine. */
export interface AssetBlobInfo {
  readonly asset_uuid: AssetUuid;
  readonly sha256: string;
  readonly size: number;
  readonly media_type: string;
  readonly local: boolean;
}

/** The one shape kept anywhere other than the owner: owner, asset UUID and the snapshot. */
export interface AssetRef {
  readonly owner: AssetOwner;
  readonly asset_uuid: AssetUuid;
  readonly snapshot: AssetSnapshot;
}

/** Resolving a reference with its owner. When it is not found, the caller still shows the snapshot and says the original is gone. */
export type AssetResolution =
  | { readonly found: true; readonly partition_id: string; readonly current: AssetSnapshot }
  | { readonly found: false; readonly reason: "deleted" | "owner_unavailable" | "not_local" };

/** Asset UUIDs are spelled like plugin UUIDs. */
const ASSET_UUID = new RegExp(PLUGIN_UUID_PATTERN, "u");

/** Whether a value is spelled as an asset UUID: lowercase, as `mintAssetUuid()` writes it. */
export function isAssetUuid(value: unknown): value is AssetUuid {
  return typeof value === "string" && ASSET_UUID.test(value);
}
