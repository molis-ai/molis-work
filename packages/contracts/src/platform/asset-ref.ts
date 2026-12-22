/**
 * Every asset (an object, a pinned version, a file) has one UUID, and its facts live only in its owner's library; anywhere else keeps a
 * reference: the owner, the asset's UUID and what it looked like then (user ruling 2026-11-29, contract-identity-design §2.6A and §11).
 * Nothing writes back into the owner's rows or commits across libraries. When people share a project, the publisher uploads the real
 * bytes by UUID and the others download them by UUID; the project library keeps the reference only.
 */
import type { PluginUuid } from "./plugin-identity.js";
import { isUuid } from "./uuid.js";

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
  /** Of a pinned version: which shape of its type the content is in, what media type, and how many bytes. */
  readonly schema_version?: number;
  /** Related objects in snapshot order. A subject with no publisher has no lineage. */
  readonly related_lineages?: readonly (string | null)[];
  readonly media_type?: string;
  readonly size?: number;
}

/** The one shape kept anywhere other than the owner: owner, asset UUID and the snapshot. */
export interface AssetRef {
  readonly owner: AssetOwner;
  readonly asset_uuid: AssetUuid;
  readonly snapshot: AssetSnapshot;
}

/** Whether a value is spelled as an asset UUID: the platform's one UUID spelling (`isUuid`), as `mintAssetUuid()` writes it. */
export function isAssetUuid(value: unknown): value is AssetUuid {
  return isUuid(value);
}

/** The kept bytes of one asset: its identity, what they are, and whether this machine has them (`local: false`: known, not fetched yet). */
export interface AssetBlobInfo {
  readonly asset_uuid: AssetUuid;
  readonly sha256: string;
  readonly size: number;
  readonly media_type: string;
  readonly local: boolean;
}

/**
 * Bytes read on demand: how many there are, and the bytes in order each time they are asked for. What reads one takes any of them alike:
 * an asset's `BlobHandle`, a plugin's own file (`services.ownerFiles.open`), or bytes already in memory (the SDK's `blobFromBytes`).
 */
export interface BlobSource {
  readonly info: { readonly size: number };
  stream(): AsyncIterable<Uint8Array>;
}

/**
 * An asset's bytes as the platform hands them out after checking who reads: for one call, and never the file's path. `stream` gives them in
 * order and fails at the end when they are not the bytes that were kept (`sha256`); `bytes` is the same read gathered, for content that is
 * small by nature. Either stops when the call is cancelled or the right to read is taken back (C-09).
 */
export interface BlobHandle extends BlobSource {
  readonly info: AssetBlobInfo;
  bytes(): Promise<Uint8Array>;
}
