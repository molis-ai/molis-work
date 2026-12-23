import type { ActionSubject } from "./action-presentation.js";
import type { AssetRef, AssetUuid } from "./asset-ref.js";
import type { PartitionId } from "./partition-scope.js";
import type { PluginUuid } from "./plugin-identity.js";

/**
 * Push as publish + reference (batch 111-1, decision 72; specs/unified-partition-plugins/publish-and-reference.md §3). The owner plugin fixes
 * an object of the personal space as one version with its own UUID; a project only registers a reference to it and reads that version
 * through the platform.
 */

/** A reference as an object of its project: what a Goal, a discussion or the mainline relates to, whichever version it points at now. */
export const PUSH_REFERENCE_KIND = "push_reference";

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

/** `in_use`: the project's reference points at this version now; null when the project cannot be read here. */
export interface PushTargetView extends PushTarget { readonly in_use: boolean | null }

/** What publishing these objects would meet, as it is now. Asking fixes no version, turns nothing on and sends nothing. */
export interface PushPreview {
  /** The kinds the personal space can publish. */
  readonly kinds: readonly string[];
  readonly items: readonly PushPreviewItem[];
  readonly projects: readonly PushPreviewProject[];
}
export interface PushPreviewItem {
  readonly subject: ActionSubject;
  /** The newest version still published, and the projects it reached. */
  readonly newest: PushPublication | null;
  readonly newest_in: readonly PartitionId[];
  /** Whether the object says something else than `newest`; null when there is none, or its owner cannot say. */
  readonly changed: boolean | null;
}
export interface PushPreviewProject {
  readonly project_id: PartitionId;
  readonly title: string;
  /** The owner plugins that are off there and would be turned on with it. */
  readonly turns_on: readonly PluginUuid[];
  /** What the project has of each item, in the items' order; null when the project cannot be read now. */
  readonly references: readonly (PushReference | null)[] | null;
}

/** One object of the personal space that was published. `subject` is null once its version is no longer kept here; the title it had stays. */
export interface PushPublished {
  readonly subject: ActionSubject | null;
  readonly latest: PushPublication;
  /** The projects a version of it reached and is still published to; none once every version was withdrawn. */
  readonly projects: readonly PartitionId[];
  /** Something recorded for it has not been carried out on this device yet. */
  readonly unfinished: boolean;
}

/** Strip a private field, or replace a list of ActionSubjects with opaque lineages at this path (R8). */
export interface PushLocalRefDeclaration {
  readonly path: string;
  readonly on_push: "strip" | "remap";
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
