import type { PieceOfWork } from "../platform/actions.js";
import type { PluginDueChange, PluginDueWatch } from "../platform/plugin-capability-specs.js";
import type { DueRepeat } from "../platform/recurrence.js";

/**
 * The due registry (`horizontal/scheduler`, specs/unified-partition-plugins §4.1, batch 106): whose entry it is, as the Host stamps it from
 * the trusted context. The plugin names only its entry's key and time.
 */
export interface DueEntryOwner {
  readonly install_id: string;
  readonly plugin_id: string;
  readonly partition_id: string;
}
/** `plugin`: the plugin registered it; `overview`: the overview index read it from the plugin's overview table (a reminder time). */
export type DueEntrySource = "plugin" | "overview";
export interface DueEntryRecord extends DueEntryOwner {
  readonly entry_key: string;
  /** For a repeating entry, its next time. */
  readonly due_at: string;
  readonly source: DueEntrySource;
  /** Set on a single time that carries out work rather than reminds the person: a hold keeps it back. */
  readonly work?: true;
  /** The person held back what the partition does by itself: it is handed over then, still under its own time. */
  readonly held_until?: string;
  /** The rule or interval of an entry that repeats. */
  readonly repeat?: DueRepeat;
  /**
   * Set as it is handed over, on an entry that waited for an object to change; `upto` is the last change it hands over. `behind`: the pieces of work
   * the changes came from, whoever's they are, for the Host to go on with; none when one of the changes had no work behind it, for then it would
   * have been handed over without them too. The plugin is not told whose they are.
   */
  readonly change?: PluginDueChange & { readonly of: string; readonly upto: number; readonly behind: readonly PieceOfWork[] };
}
/** `PluginDueWatch` with its times said. */
export interface DueWatch extends Required<Omit<PluginDueWatch, "under_way">>, Pick<PluginDueWatch, "under_way"> {}
/** A time reached past the missed grace (`RUN_MISSED_GRACE_MS`): kept, never run. */
export interface DueExpiredRecord extends DueEntryRecord {
  readonly expired_at: string;
}
