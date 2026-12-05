import type { ActionSubject } from "./action-subject.js";
import type { InvalidateTopic } from "./refresh.js";

/** Host-to-shell frames on the shared SSE stream. Only the shell sees partition and installation identities. */
export type ShellEventFrame =
  | {
      readonly seq: number;
      readonly kind: "invalidate";
      readonly partition_id: string | null;
      readonly plugin_uuid: string;
      readonly topics: readonly InvalidateTopic[];
      readonly subjects?: readonly ActionSubject[];
      readonly revision?: string;
      /** This page performs its own read and is excluded from delivery. */
      readonly origin_page?: string;
    }
  | { readonly seq: number; readonly kind: "attention"; readonly partition_id: string | null }
  /** Update the directory in place when a plugin is enabled or disabled in this partition. */
  | { readonly seq: number; readonly kind: "directory"; readonly partition_id: string | null }
  /**
   * Replay could not bridge a disconnect. Deliver { trigger: "invalidated" } without a target only to visible surfaces
   * with a registered onRefresh handler. Aggregates mark revisioned slices dirty and check them when next opened.
   */
  | { readonly seq: number; readonly kind: "reset" };
