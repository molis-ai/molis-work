import type { ActionSubject } from "./action-subjects.js";
import type { PartitionId } from "./partition-scope.js";

/**
 * Push as publish + reference (batch 111-1, decision 72). The owner plugin fixes an object of the personal space as one published version
 * with its own asset UUID, in its own library and one commit; a target project only registers a reference to it and reads that version
 * through the platform. These are the shapes 111-1 implements; `push.kinds` and the export/put push actions retire with 111-2.
 */
export interface PushPublication {
  readonly asset_uuid: string;
  /** The owner plugin. */
  readonly plugin_uuid: string;
  /** Opaque and derived from (personal space, plugin, original): a project never learns which original it came from (R9). */
  readonly lineage_id: string;
  readonly kind: string;
  readonly title: string;
  readonly revision: string;
  readonly published_at: string;
}

/** `newer_available`: the lineage has a later version, switched only when someone chooses it; `withdrawn`: only these facts remain. */
export type PushReferenceState = "current" | "newer_available" | "withdrawn";

/**
 * A project's one reference to a lineage. Its id follows from (lineage_id, partition), so registering again — a retry, or two devices
 * pushing offline — keeps a single reference (R16). Title, kind, revision and time are those of the version it points at.
 */
export interface PushReference {
  readonly reference_id: string;
  readonly partition_id: PartitionId;
  readonly plugin_uuid: string;
  readonly lineage_id: string;
  readonly asset_uuid: string;
  readonly kind: string;
  readonly title: string;
  readonly revision: string;
  readonly published_at: string;
  readonly state: PushReferenceState;
}

/** A local reference inside the pushed content: stripped, or pointed at what the target knows (R8). */
export interface PushLocalRefDeclaration {
  readonly path: string;
  readonly on_push: "strip" | "remap";
}
/** One kind a plugin can publish, in its Manifest. */
export interface PushPublishableKind {
  readonly kind: string;
  readonly local_refs?: readonly PushLocalRefDeclaration[];
}

export const PUSH_PUBLISH_INPUT_TYPE = "molis.push.publish.input.v1";
export const PUSH_PUBLISH_OUTPUT_TYPE = "molis.push.publish.output.v1";
export const PUSH_SAVE_COPY_INPUT_TYPE = "molis.push.save-copy.input.v1";
export const PUSH_SAVE_COPY_OUTPUT_TYPE = "molis.push.save-copy.output.v1";

/** Publish the object's current content once and reference it in each target; each target settles on its own (R7). */
export interface PushPublishInput {
  readonly subject: ActionSubject;
  readonly to_partition_ids: readonly PartitionId[];
  readonly request_id: string;
}
export interface PushPublishResult {
  readonly publication: PushPublication;
  readonly targets: readonly { readonly partition_id: PartitionId; readonly reference_id: string | null; readonly error_code: string | null }[];
}

/** Save a referenced version as the target plugin's own object here; the new object records `derived_from` the reference. */
export interface PushSaveCopyInput {
  readonly reference_id: string;
  readonly asset_uuid: string;
  readonly request_id: string;
}
export interface PushSaveCopyResult {
  readonly subject: ActionSubject;
  readonly derived_from: { readonly reference_id: string; readonly asset_uuid: string };
}
