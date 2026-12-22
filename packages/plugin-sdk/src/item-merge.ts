import type { DiffLine, DiffOp } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts, joinLines, splitLines } from "./text-diff.js";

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

/**
 * Lines another writer put in that the person had not seen, kept right after the person's version: the line they
 * start on in the merged text (counted from 0), and what they are. Kept beside the text, never written into it.
 */
export interface OtherEditMark {
  readonly start: number;
  readonly text: string;
}

export interface LineMergeInput {
  /** The text the person read. Without it the lines both sides share stand in for it. */
  readonly base: string | undefined;
  /** The text the person saves. */
  readonly mine: string;
  /** The text stored now. */
  readonly theirs: string;
}

export interface LineMergeResult {
  readonly text: string;
  readonly marks: OtherEditMark[];
  /** A side was past the step budget, so its change was taken as the whole middle. */
  readonly coarse: boolean;
}

interface Hunk {
  readonly side: "mine" | "theirs";
  readonly start: number;
  end: number;
  readonly lines: DiffLine[];
}

export function mergeLines(input: LineMergeInput): LineMergeResult {
  if (input.mine === input.theirs) return { text: input.mine, marks: [], coarse: false };
  // A last line without an ending compares as if it had one, so a line one side adds after it is not taken as a change
  // to that line. The merged text ends the way the person's does.
  const ending = firstEnding(input.mine) ?? firstEnding(input.theirs) ?? (input.base === undefined ? undefined : firstEnding(input.base)) ?? "\n";
  const close = (text: string) => (text === "" || closed(text) ? text : text + ending);
  const mine = close(input.mine);
  const theirs = close(input.theirs);
  const shared = input.base === undefined ? sharedLines(theirs, mine) : { text: close(input.base), coarse: false };
  if (theirs === shared.text) return { text: input.mine, marks: [], coarse: shared.coarse };
  if (mine === shared.text) return { text: input.theirs, marks: [], coarse: shared.coarse };

  const base = splitLines(shared.text);
  const toMine = compareTexts(shared.text, mine);
  const toTheirs = compareTexts(shared.text, theirs);
  const hunks = [...hunksOf("mine", toMine.ops), ...hunksOf("theirs", toTheirs.ops)].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: DiffLine[] = [];
  const marked: Array<readonly [number, number]> = [];
  let position = 0;
  let index = 0;
  while (index < hunks.length) {
    const group = [hunks[index]!];
    const start = group[0]!.start;
    let end = group[0]!.end;
    index += 1;
    // Base ranges are half-open. Two inserts at the same point compete, adjacent lines are independent.
    while (index < hunks.length && (hunks[index]!.start < end || (start === end && hunks[index]!.end === end))) {
      group.push(hunks[index]!);
      end = Math.max(end, hunks[index]!.end);
      index += 1;
    }
    for (; position < start; position += 1) out.push(base[position]!);
    const ours = group.filter(hunk => hunk.side === "mine");
    const others = group.filter(hunk => hunk.side === "theirs");
    if (others.length === 0) out.push(...sideRange(base, ours, start, end));
    else if (ours.length === 0) out.push(...sideRange(base, others, start, end));
    else {
      const minePart = sideRange(base, ours, start, end);
      const theirsPart = sideRange(base, others, start, end);
      // Lines the two versions open or close with alike are written once; only what differs is kept twice.
      let head = 0;
      while (head < minePart.length && head < theirsPart.length && sameLine(minePart[head]!, theirsPart[head]!)) head += 1;
      let tail = 0;
      while (tail < minePart.length - head && tail < theirsPart.length - head && sameLine(minePart[minePart.length - 1 - tail]!, theirsPart[theirsPart.length - 1 - tail]!)) tail += 1;
      out.push(...minePart.slice(0, minePart.length - tail));
      const theirsRest = theirsPart.slice(head, theirsPart.length - tail);
      if (theirsRest.length > 0) {
        marked.push([out.length, out.length + theirsRest.length]);
        out.push(...theirsRest);
      }
      out.push(...minePart.slice(minePart.length - tail));
    }
    position = end;
  }
  for (; position < base.length; position += 1) out.push(base[position]!);

  const last = input.mine === "" ? input.theirs : input.mine;
  const lines = last !== "" && !closed(last) && out.length > 0 ? [...out.slice(0, -1), { text: out[out.length - 1]!.text, ending: "" }] : out;
  const marks = marked.map(([from, to]) => ({ start: from, text: joinLines(lines.slice(from, to)) }));
  return { text: joinLines(lines), marks, coarse: shared.coarse || toMine.coarse || toTheirs.coarse };
}

/**
 * A one-line field: the person's value stays in the field; `other` is the stored value when the other side changed it
 * too, differently, and is to be kept beside the field. Without the read value, any difference counts as both changed.
 */
export function mergeLine(input: LineMergeInput): { readonly text: string; readonly other: string | null } {
  const { base, mine, theirs } = input;
  if (mine === theirs) return { text: mine, other: null };
  if (base !== undefined && theirs === base) return { text: mine, other: null };
  if (base !== undefined && mine === base) return { text: theirs, other: null };
  return { text: mine, other: theirs };
}

/**
 * The marks that still hold in `text` after later edits: one whose lines are still where it says stays; one whose lines
 * moved (the person added or removed lines above) goes to the nearest place they now stand; one whose lines the person
 * changed or deleted is dropped, and one that lies inside another is said once, by the larger. Lines compare by their
 * text: an ending added once something follows does not count.
 */
export function liveMarks(text: string, marks: readonly OtherEditMark[]): OtherEditMark[] {
  const lines = splitLines(text).map(line => line.text);
  const live: OtherEditMark[] = [];
  for (const mark of marks) {
    const wanted = splitLines(mark.text).map(line => line.text);
    if (wanted.length === 0) continue;
    const holdsAt = (at: number) => at >= 0 && at + wanted.length <= lines.length && wanted.every((line, offset) => lines[at + offset] === line);
    let found = -1;
    for (let distance = 0; found < 0 && (mark.start - distance >= 0 || mark.start + distance < lines.length); distance += 1) {
      if (holdsAt(mark.start - distance)) found = mark.start - distance;
      else if (holdsAt(mark.start + distance)) found = mark.start + distance;
    }
    if (found >= 0) live.push(found === mark.start ? mark : { start: found, text: mark.text });
  }
  // A mark inside another (a later merge marked a run that holds an earlier one) is said once, by the larger.
  const size = (mark: OtherEditMark) => splitLines(mark.text).length;
  live.sort((a, b) => a.start - b.start || size(b) - size(a));
  return live.filter((mark, at) => !live.slice(0, at).some(outer => outer.start + size(outer) >= mark.start + size(mark)));
}

/** The lines both texts hold, in order: what stands in for the read text when the caller did not send it. */
function sharedLines(a: string, b: string): { text: string; coarse: boolean } {
  const diff = compareTexts(a, b);
  return { text: joinLines(diff.ops.filter(op => op.kind === "equal").map(op => op.line)), coarse: diff.coarse };
}

/** Each run of changes between unchanged lines, as the base range it replaces and the lines it puts there. */
function hunksOf(side: Hunk["side"], ops: readonly DiffOp[]): Hunk[] {
  const hunks: Hunk[] = [];
  let position = 0;
  let open: Hunk | null = null;
  for (const op of ops) {
    if (op.kind === "equal") {
      open = null;
      position += 1;
      continue;
    }
    if (!open) {
      open = { side, start: position, end: position, lines: [] };
      hunks.push(open);
    }
    if (op.kind === "delete") {
      open.end += 1;
      position += 1;
    } else open.lines.push(op.line);
  }
  return hunks;
}

/** The base lines from `start` to `end` with one side's changes in that range applied. */
function sideRange(base: readonly DiffLine[], hunks: readonly Hunk[], start: number, end: number): DiffLine[] {
  const lines: DiffLine[] = [];
  let position = start;
  for (const hunk of hunks) {
    for (; position < hunk.start; position += 1) lines.push(base[position]!);
    lines.push(...hunk.lines);
    position = hunk.end;
  }
  for (; position < end; position += 1) lines.push(base[position]!);
  return lines;
}

function sameLine(a: DiffLine, b: DiffLine): boolean {
  return a.text === b.text && a.ending === b.ending;
}

function closed(text: string): boolean {
  return text.endsWith("\n") || text.endsWith("\r");
}

function firstEnding(text: string): string | undefined {
  return splitLines(text).find(line => line.ending !== "")?.ending;
}
