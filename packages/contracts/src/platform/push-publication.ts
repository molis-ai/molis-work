import type { ActionSubject } from "./action-subjects.js";
import type { AssetRef, AssetUuid } from "./asset-ref.js";
import type { PartitionId } from "./partition-scope.js";

/**
 * Push as publish + reference (batch 111-1, decision 72; specs/unified-partition-plugins/publish-and-reference.md §3). The owner plugin fixes
 * an object of the personal space as one version with its own UUID; a project only registers a reference to it and reads that version
 * through the platform.
 */

/** One version published from the personal space. `lineage_id` names the original without saying which it is (R9). */
export interface PushPublication {
  readonly lineage_id: string;
  readonly kind: string;
  /** The version: its owner, UUID, and what it looked like (title, ordinal, digest, the object's revision when it has one). */
  readonly version: AssetRef;
  readonly published_at: string;
}

/** `newer_available`: a later version was published here, taken only when someone chooses it; `withdrawn`: only what it looked like remains. */
export type PushReferenceState = "current" | "newer_available" | "withdrawn";

/** A version this project may choose for a reference. */
export interface PushReferenceVersion {
  readonly version: AssetRef;
  readonly published_at: string;
  readonly withdrawn_at: string | null;
}

/**
 * A project's one reference to a lineage. Its id follows from (lineage, project), so a retry, or two devices publishing apart, keeps one
 * (R16), and whatever the project relates to it stays related when the version it points at changes.
 */
export interface PushReference {
  readonly reference_id: string;
  readonly partition_id: PartitionId;
  readonly lineage_id: string;
  readonly kind: string;
  /** The version it points at now. */
  readonly version: AssetRef;
  readonly published_at: string;
  readonly state: PushReferenceState;
}

/** Where one version of an object of the personal space went, for the person. `settled`: this device has carried out what is recorded. */
export interface PushTarget {
  readonly partition_id: PartitionId;
  readonly reference_id: string;
  readonly publication: PushPublication;
  readonly state: "published" | "withdrawn";
  readonly settled: boolean;
}

/** A field of the published content that only means something in the personal space (a folder, a Goal): left out when the version is fixed (R8). */
export interface PushLocalRefDeclaration {
  readonly path: string;
  readonly on_push: "strip";
}

/** Fixes the object's content as it is now and publishes it into each project; each project settles on its own (R7). */
export interface PushPublishInput {
  readonly subject: ActionSubject;
  readonly to_partition_ids: readonly PartitionId[];
  /** The person agreed to turn the owner plugin on in the projects that do not have it on. */
  readonly enable_plugin?: boolean;
}
export interface PushPublishTargetResult {
  readonly partition_id: PartitionId;
  readonly reference_id: string | null;
  readonly error_code: string | null;
}
export interface PushPublishResult {
  readonly publication: PushPublication;
  readonly targets: readonly PushPublishTargetResult[];
}

/** `unfinished`: what is still being tidied up there; `readable` when the project could not yet be kept from reading the version. */
export interface PushWithdrawResult {
  readonly withdrawn: readonly PartitionId[];
  readonly unfinished: readonly { readonly partition_id: PartitionId; readonly readable: boolean }[];
}

/** Where a saved copy came from: the reference and the exact version. */
export interface PushDerivedFrom { readonly reference_id: string; readonly version_uuid: AssetUuid }
