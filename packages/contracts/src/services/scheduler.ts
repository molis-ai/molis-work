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
   * Set as it is handed over, on an entry that waited for an object to change; `upto` is the last change it hands over, to the registration `watch`. `behind`: the pieces of work
   * the changes came from, whoever's they are, for the Host to go on with; none when one of the changes had no work behind it, for then it would
   * have been handed over without them too. The plugin is not told whose they are. `changes` and `missing` only for what the platform waits for.
   */
  readonly change?: PluginDueChange & { readonly of: string; /** The one object it waited for, by its id. */ readonly of_id?: string; readonly watch: number; readonly upto: number; readonly behind: readonly PieceOfWork[] } & Partial<DueSubscribedChange>;
}
/** `PluginDueWatch` with its times said. */
export interface DueWatch extends Required<Omit<PluginDueWatch, "under_way">>, Pick<PluginDueWatch, "under_way"> {
  /** Nobody reports it: somebody has to be asked about it (S-97), and since when what becomes of it counts is kept, also over a restart. */
  readonly asked?: true;
}
/** A time reached past the missed grace (`RUN_MISSED_GRACE_MS`): kept, never run. */
export interface DueExpiredRecord extends DueEntryRecord {
  readonly expired_at: string;
}

/**
 * One line of the change register (120-4, S-partition-wake-scope): which object of a project it was, what happened to it and where it stands now.
 * Never what is in it: whoever needs that reads the object with its own access.
 */
export interface ObjectChange {
  /** `plugin_uuid`: whose object it is, a plugin's UUID or a platform part's id. */
  readonly subject: { readonly plugin_uuid: string; readonly kind: string; readonly id: string };
  readonly what: "made" | "changed" | "gone";
  /** In its owner's word, where the owner said it as the object changed; left out, only its owner can tell. */
  readonly state?: string;
  /** As its owner said it; one that is no plain token (letters, digits and `_.:+/=-`, at most 200) is its digest, `sha256:…`, which equals no version read elsewhere. */
  readonly revision?: string;
  /** It had changed before that as well, since whoever is told this was last told of it. */
  readonly more?: true;
  readonly at: string;
}
/** A state is the owner's one word, so that nothing of an object's content is kept with its changes. */
export const OBJECT_STATE_WORD = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;

/**
 * What a part of the platform waits for: one object, all of one kind, or whatever changes in the project (`"project"`). Only the Host registers
 * one; a plugin waits for one object by name (`PluginDueWatch`).
 */
export interface DueSubscription extends Pick<DueWatch, "quiet_ms" | "most_ms"> {
  readonly to: "project" | { readonly plugin_uuid: string; readonly kind: string; readonly id?: string };
  /**
   * From where on. Left out, from now. `at`: a time, such as when the round began that waits. `revision`: the version of the one object that was
   * read. What changed since is handed over like any other change.
   */
  readonly since?: { readonly at: string } | { readonly revision: string };
  /** A piece of this owner's own work (`PieceOfWork.work`): what it did, or what was done for it, is not heard, so that nothing waits for itself. What that only set off (`led`) is. */
  readonly not_of?: string;
}
/**
 * What is handed over for a subscription: each object once, as it last changed, the one that changed first before the others. There may be more to
 * come: then it falls due again at once. `missing`: the register does not reach back to where the subscription begins, so what happened before the
 * first of these has to be looked up with the owners.
 */
export interface DueSubscribedChange { readonly changes: readonly ObjectChange[]; readonly missing?: true }
/** What the register has of a project from a time on, for a part of the platform that looks by itself and waits for nothing: each object once, and when the first and the last of those changes were. */
export interface ChangesSince { readonly changes: readonly ObjectChange[]; readonly first_at: string; readonly last_at: string }
