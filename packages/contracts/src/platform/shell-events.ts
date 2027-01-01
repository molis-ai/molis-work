import { actionSubjectKey, type ActionSubject } from "./action-presentation.js";
import type { InvalidateTarget, InvalidateTopic, PluginRefreshPolicy } from "./refresh.js";
import type { UiTransferHint } from "./ui-transfer.js";

/** Kept on this path for the shell and Host; the recognizer itself lives with the contribution points in `refresh.ts`. */
export { isInvalidateTopic } from "./refresh.js";

/**
 * Platform state a shell page shows: the Home's appearance, the sync status, connection authorizations (a login a page is
 * waiting for ended, connected or not), live Assistant work / subtask updates, discussion / cloud-IM updates, evaluation,
 * overview, and observation/usage settings updates. Of the sessions of other tools in a project: `sessions` is that anything a page
 * shows of them changed, `sessions-checked` that they were all looked at once more, whether or not anything did.
 */
export type PlatformShellTopic = "appearance" | "sync" | "connections" | "assistant" | "cloud-im" | "discussion" | "evaluation" | "overview" | "observation" | "sessions" | "sessions-checked";

/** Host-to-shell frames on the shared SSE stream. Only the shell sees partition and installation identities. */
export type ShellEventFrame =
  | {
      readonly seq: number;
      readonly kind: "invalidate";
      readonly partition_id: string | null;
      /** Late projection only. The requesting partition, including null for the Home itself. */
      readonly reader_partition_id?: string | null;
      readonly plugin_uuid: string;
      readonly topics: readonly InvalidateTopic[];
      readonly subjects?: readonly ActionSubject[];
      readonly revision?: string;
      /** This page performs its own read and is excluded from delivery. */
      readonly origin_page?: string;
    }
  /** A system provider finished a Recent read after the page budget. Delivered to its requesting session only. */
  | { readonly seq: number; readonly kind: "home_recent"; readonly recent_reader: string; readonly partition_id: string; readonly provider_id: string }
  | { readonly seq: number; readonly kind: "attention"; readonly partition_id: string | null }
  /** Update the directory in place when a plugin is enabled or disabled in this partition. */
  | { readonly seq: number; readonly kind: "directory"; readonly partition_id: string | null }
  /**
   * State the shell itself shows, owned by the platform rather than a plugin: the page rereads it with its own authority.
   * Home-wide without a partition; with one, a change of that project's alone (its discussion). Carries nothing else.
   */
  | { readonly seq: number; readonly kind: "platform"; readonly partition_id: string | null; readonly topic: PlatformShellTopic }
  /**
   * One plugin's output just reached another in this partition, for a page that shows them (spatial transfer, T-25). Plugin ids
   * only, never what moved; nothing is read again because of it, it is never replayed, and a page that misses it misses nothing.
   */
  | { readonly seq: number; readonly kind: "transfer_hint"; readonly partition_id: string; readonly hint: UiTransferHint }
  /**
   * Replay could not bridge a disconnect. Deliver { trigger: "invalidated" } without a target only to visible surfaces
   * with a registered onRefresh handler. Aggregates mark revisioned slices dirty and check them when next opened.
   */
  | { readonly seq: number; readonly kind: "reset" };

/** Merge notifications waiting for the same handler. An unspecified subject list covers every subject of its topics. */
export function mergeInvalidateTargets(first: InvalidateTarget, next: InvalidateTarget): InvalidateTarget {
  const topics = [...new Set<InvalidateTopic>([...(first.topics ?? ["self"]), ...(next.topics ?? ["self"])])];
  const subjects = first.subjects && next.subjects
    ? [...new Map([...first.subjects, ...next.subjects].map(subject => [actionSubjectKey(subject), subject])).values()]
    : undefined;
  return { topics, ...(subjects ? { subjects } : {}), ...(first.revision !== undefined && first.revision === next.revision ? { revision: first.revision } : {}) };
}

/** Trusted shell metadata returned with a page grant. The echo identifier cannot authorize a request. */
export interface PageRefreshScope {
  readonly origin_page: string;
  readonly activation: string;
  readonly partition_id: string | null;
  /** The specific manifest view rendered by this grant. A page without one still receives self. */
  readonly view?: { readonly view_id: string; readonly action?: { readonly capability_id: string }; readonly refresh?: PluginRefreshPolicy };
}
