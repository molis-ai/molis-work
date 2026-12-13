/**
 * A whole-page save of a list of items (a form's questions, a deck's slides, a table's columns and rows) without the
 * version check that refused it (decision 70): the save lands on the latest record, and what the page had not seen is
 * merged in instead of overwritten. The store stamps every item with the version that added it and the one that last
 * changed it (`stampItems`); a save says which version the page read and which items the person changed since
 * (`read_version`, `edited`), and `mergeUnseenItems` keeps what was added or changed elsewhere after that read.
 *
 * These functions are pure: no store, no clock, no ids of their own unless `newId` is given.
 */

/** Local edits to an item's content do not change the order of the list. */
export function sameItemOrder(a: readonly { readonly id?: string }[], b: readonly { readonly id?: string }[]): boolean {
  return a.length === b.length && a.every((item, i) => item.id === b[i]!.id);
}

/**
 * A page already knows which items changed since its read. Omit an untouched list. For an edit, move or
 * deletion, send the new order but only the contents of edited items. Pair with read_version and edited.
 */
export function itemsForSave<T extends { readonly id?: string }>(
  before: readonly { readonly id: string }[], after: readonly T[], edited: ReadonlySet<string>,
) {
  if (sameItemOrder(before, after) && !after.some(item => item.id && edited.has(item.id))) return undefined;
  return after.map(item => !item.id || edited.has(item.id) ? item : { id: item.id });
}

/** What a store keeps on each item of a whole-page list. The stamps are the store's: a caller's values are replaced. */
export interface StampedItem {
  readonly id: string;
  /** The record version whose write first held this item. */
  readonly added_at_version?: number;
  /** The record version whose write last changed this item's content. */
  readonly changed_at_version?: number;
  /** On the copy a merge keeps when the person and another writer both changed one item: the id of the item it copies. */
  readonly copy_of?: string;
}

/**
 * What a merge does with an item both the person and another writer changed after the person's read: keep the person's
 * in place and the other as a copy right after it (`keep_both`), keep the person's (`mine`), or combine the two (a
 * function given the stored item and the person's, returning the one to keep, with the person's id).
 */
export type BothChanged<T> = "keep_both" | "mine" | ((theirs: T, mine: T) => T);

export interface ItemMergeInput<T extends StampedItem> {
  /** The items stored now, stamped. */
  readonly server: readonly T[];
  /** The items the save sends, in the order the person wants them. */
  readonly body: readonly T[];
  /** The record version the page read. Without it the save is taken as written (the body is the whole list). */
  readonly readVersion: number | undefined;
  /**
   * The ids of the items the person added or changed since the read. Without it, every sent item that differs from the
   * stored one counts as changed: an item both sides changed is then resolved by `bothChanged`, and nothing is lost.
   */
  readonly edited: ReadonlySet<string> | undefined;
  /** Whether two items hold the same content; stamps, `copy_of` and position are not content. */
  readonly same: (a: T, b: T) => boolean;
  readonly bothChanged: BothChanged<T>;
  /** A new item id, for the copy `keep_both` keeps. */
  readonly newId?: () => string;
}

export interface ItemMergeResult<T> {
  readonly items: T[];
  /** Stored items the merge kept over what the save sent: added or changed elsewhere after the read. */
  readonly kept: string[];
  /** The ids of the copies `keep_both` made. */
  readonly copied: string[];
}

/**
 * The list a whole-page save leaves, by the person's read:
 *
 * | stored item | in the save | result |
 * | --- | --- | --- |
 * | added after the read | no | kept, after the nearest earlier stored item that stays |
 * | added by the read | no | removed (the person removed it) |
 * | any | yes, not edited | the stored one (only the id needs to be sent) |
 * | changed after the read | yes, edited, same content | the person's |
 * | changed after the read | yes, edited, different | `bothChanged` |
 * | none (removed elsewhere) | yes, edited | the person's |
 * | none (removed elsewhere) | yes, not edited | removed |
 * | otherwise | yes | the person's |
 */
export function mergeUnseenItems<T extends StampedItem>(input: ItemMergeInput<T>): ItemMergeResult<T> {
  const { server, body, readVersion, same, bothChanged } = input;
  if (readVersion === undefined) return { items: [...body], kept: [], copied: [] };
  const stored = new Map(server.map(item => [item.id, item]));
  const edited = input.edited ?? new Set(body.filter(item => {
    const theirs = stored.get(item.id);
    return !theirs || !same(theirs, item);
  }).map(item => item.id));
  const after = (version: number | undefined) => (version ?? 0) > readVersion;
  const kept: string[] = [], copied: string[] = [];
  const placed: Array<{ id: string; items: T[] }> = [];
  for (const mine of body) {
    const theirs = stored.get(mine.id);
    if (!theirs) {
      if (edited.has(mine.id)) placed.push({ id: mine.id, items: [mine] });
      continue;
    }
    if (!edited.has(mine.id)) {
      if (after(theirs.changed_at_version)) kept.push(theirs.id);
      placed.push({ id: mine.id, items: [theirs] });
    } else if (!after(theirs.changed_at_version) || bothChanged === "mine" || same(theirs, mine)) placed.push({ id: mine.id, items: [mine] });
    else if (bothChanged === "keep_both") {
      if (!input.newId) throw new TypeError("mergeUnseenItems: keep_both needs newId");
      const copy = { ...theirs, id: input.newId(), copy_of: theirs.id };
      copied.push(copy.id);
      placed.push({ id: mine.id, items: [mine, copy] });
    } else placed.push({ id: mine.id, items: [bothChanged(theirs, mine)] });
  }
  // Added elsewhere since the read: each goes after the nearest stored item before it that stays, or first.
  const staying = new Set(placed.map(entry => entry.id));
  const sent = new Set(body.map(item => item.id));
  const following = new Map<string | null, T[]>();
  let anchor: string | null = null;
  for (const theirs of server) {
    if (staying.has(theirs.id)) {
      anchor = theirs.id;
      continue;
    }
    if (sent.has(theirs.id) || !after(theirs.added_at_version)) continue;
    const group = following.get(anchor);
    if (group) group.push(theirs);
    else following.set(anchor, [theirs]);
    kept.push(theirs.id);
  }
  const items = [...following.get(null) ?? [], ...placed.flatMap(entry => [...entry.items, ...following.get(entry.id) ?? []])];
  return { items, kept, copied };
}

/**
 * `next` as the store writes it at `version`: an item new to the record is stamped added and changed at `version`; one
 * whose content changed keeps when it was added and is stamped changed at `version`; one that did not change keeps both.
 * Every write of the list goes through this, whole replacements (an import, a rollback) included, so a page that read
 * before the write takes what the write put in.
 */
export function stampItems<T extends StampedItem>(previous: readonly T[], next: readonly T[], version: number, same: (a: T, b: T) => boolean): T[] {
  const before = new Map(previous.map(item => [item.id, item]));
  return next.map(item => {
    const prior = before.get(item.id);
    if (!prior) return { ...item, added_at_version: version, changed_at_version: version };
    return { ...item, added_at_version: prior.added_at_version ?? 0, changed_at_version: same(prior, item) ? prior.changed_at_version ?? 0 : version };
  });
}
