import type { CodingChangeSet, CodingFileChange } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** How many lines turning `before` into `after` adds and removes. */
export function codingChangedLines(before: string | null, after: string): { added_lines: number; removed_lines: number } {
  const ops = compareTexts(before ?? "", after).ops;
  return { added_lines: ops.filter(op => op.kind === "insert").length, removed_lines: ops.filter(op => op.kind === "delete").length };
}

/** A change's post-write state on disk: null when the change removed the file, otherwise its resulting text. */
const afterState = (file: CodingFileChange): string | null => file.kind === "deleted" ? null : file.review.after_text;

/**
 * A file's net change across one round's writes: the first write's original against the last write's result.
 *
 * Offered only when it is exactly what happened on disk — every write approved and applied, each starting from
 * the previous result (a removal leaves no file, distinct from an empty file). Anything else (a rejected or
 * uncertain write, an edit in between, or a file created and then removed in the same round) keeps the separate
 * entries as the only view.
 */
export function codingNetChange(change: CodingChangeSet, path: string):
  | { available: true; indices: number[]; before_text: string | null; after_text: string }
  | { available: false; indices: number[]; reason: string } {
  const netReason = (key: string, fallback: string) => tryUiText(key) ?? fallback;
  const indices = change.files.flatMap((file, index) => file.path === path ? [index] : []);
  if (indices.length < 2) return { available: false, indices, reason: netReason("coding.change.net-single", "This file was only written once this turn") };
  const entries = indices.map(index => change.files[index]!);
  if (entries.some(({ review }) => review.decision !== "approved" || review.execution !== "applied"))
    return { available: false, indices, reason: netReason("coding.change.net-unsettled", "Some writes were not approved or have an uncertain outcome; inspect them one by one") };
  for (let at = 1; at < entries.length; at++) {
    if (entries[at]!.review.before_text !== afterState(entries[at - 1]!)) return { available: false, indices, reason: netReason("coding.change.net-changed-between", "The file changed between writes; inspect them one by one") };
  }
  const first = entries[0]!, last = entries.at(-1)!;
  if (first.review.before_text === null && afterState(last) === null) {
    return { available: false, indices, reason: netReason("coding.change.net-created-deleted", "This file was created and then deleted in the same turn; inspect each write") };
  }
  return { available: true, indices, before_text: first.review.before_text, after_text: last.review.after_text };
}
