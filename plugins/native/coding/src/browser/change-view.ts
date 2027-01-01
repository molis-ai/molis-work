import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { CodingChangeSet, CodingFileChange } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { t, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  compareChange,
  compareCodingChangeSet,
  renderDiff,
  unifiedPatch,
  type DiffSide,
  type DiffViewLabels,
  type DiffViewPrimitives,
} from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { codingChangedLines, codingNetChange } from "../net-change.js";
import { CODING_PLUGIN_ID } from "../contract.js";

/** The reader shows a round's change set, the group Diff gives the same input (`data-group`). */
const GROUP = "change-set";

export interface ChangeData {
  readonly change: CodingChangeSet;
  readonly version?: number;
  readonly reference?: ArtifactReference | null;
  readonly output?: ArtifactReference | null;
  readonly saved_at?: string | number | null;
}

/** Which of Coding's keys (change-messages.ts) each label of the comparison is. The reader names the file above it, so no header. */
const LABELS: DiffViewLabels = {
  mismatch: "coding.change.reader.mismatch",
  partial: "coding.change.reader.partial",
  coarse: "coding.change.reader.coarse",
  created: "coding.change.reader.created",
  removed: "coding.change.reader.removed",
  identical: "coding.change.reader.identical",
  comment_before: "coding.change.reader.comment-before",
  comment_after: "coding.change.reader.comment-after",
  insert: "coding.change.reader.insert",
  delete: "coding.change.reader.delete",
  same: "coding.change.reader.same",
  reveal: "coding.change.reader.reveal",
};

const primitives = (): DiffViewPrimitives => ({ escape: escapeHtml, text: t.text, icon: name => icon(name as Parameters<typeof icon>[0]) });

/** The same rows drive the displayed comparison, line comments and the copied patch. */
export function drawChange(body: ChangeData, index: number, showNet: boolean, layout: string) {
  const { change } = body, chosen = change.files[index];
  const groups = [...new Set(change.files.map(file => file.path))].map(path => ({ path, ...codingNetChange(change, path) })).filter(group => group.indices.length > 1);
  const net = showNet && chosen ? groups.find(group => group.path === chosen.path) : undefined;
  const netFiles = net?.available ? (() => {
    const last = change.files[net.indices.at(-1)!]!;
    // The net kind comes from the two ends of the round: gone if the last change removed it, new if it was absent before, otherwise modified.
    const kind = last.kind === "deleted" ? "deleted" as const : net.before_text === null ? "added" as const : "modified" as const;
    return [{ ...last, kind, review: { ...last.review, before_text: net.before_text } }];
  })() : null;
  const view = compareCodingChangeSet(netFiles ? { ...change, files: netFiles } : change,
    { source_plugin_id: CODING_PLUGIN_ID, content_version: body.version ?? 1 }, netFiles ? 0 : index, {
      empty: t.text("coding.change.reader.no-text-review"),
      missing: t.text("coding.change.reader.no-such-change"),
      recovery: t.text("coding.change.reader.check-record"),
    });
  const net_groups = groups.map(group => ({ path: group.path, indices: group.indices, available: group.available,
    ...(group.available ? codingChangedLines(group.before_text, group.after_text) : { reason: group.reason }) }));
  const html = renderDiff({ view: { ...view, mode: layout === "split" ? "split" : "unified" }, line_feedback: true, fold_context: 3, sides: false,
    labels: LABELS, primitives: primitives() });
  const kind = (netFiles?.[0] ?? chosen)?.kind;
  const patch = chosen && view.phase === "ready" ? unifiedPatch(view.rows, { path: chosen.path, created: kind === "added", removed: kind === "deleted" }) : "";
  return { html, patch, net_groups, view_mode: netFiles ? "net" : "write" };
}

/** A child's results read as diffs against the main workspace, folded like the change reader, not as two full copies. */
export function drawIntegration(file: { path: readonly string[]; before_text?: string | null; after_text?: string | null }) {
  if (file.before_text === undefined || file.after_text === undefined) return;
  const side: DiffSide = { workspace_id: "integration", workspace_name: "integration", path: file.path.join("/"), source_plugin_id: CODING_PLUGIN_ID, content_version: 1 };
  const view = compareChange(GROUP, { before: side, after: { ...side } }, { before: file.before_text ?? "", after: file.after_text ?? "",
    created: file.before_text === null, removed: file.after_text === null });
  return renderDiff({ view, fold_context: 3, sides: false, labels: LABELS, primitives: primitives() });
}

/** What a round changed, file by file, each once: from what it was before the round to what the round left. Where that cannot be put together, write by write. */
export function roundChangesHtml(body: ChangeData): string {
  // Only what reached the disk: one that was refused or failed changed nothing, and one nobody saw end is said under the answer.
  const byPath = new Map<string, CodingFileChange[]>();
  for (const file of body.change.files) {
    if (file.review.execution !== "applied") continue;
    const writes = byPath.get(file.path);
    if (writes) writes.push(file);
    else byPath.set(file.path, [file]);
  }
  const draw = (files: CodingFileChange[]) => drawChange({ ...body, change: { ...body.change, files } }, files.length - 1, true, "unified");
  return [...byPath].map(([path, writes]) => {
    const net = draw(writes), last = writes.at(-1)!;
    const whole = writes.length === 1 || net.view_mode === "net";
    const lines = whole ? codingChangedLines(writes[0]!.review.before_text, last.kind === "deleted" ? "" : last.review.after_text) : undefined;
    const html = whole ? net.html : writes.slice(0, -1).map(file => draw([file]).html).join("") + net.html;
    return `<section class="coding-round-change"><h4 title="${escapeHtml(path)}"><code>${escapeHtml(path)}</code>${lines ? `<span class="mw-made__count">${lines.added_lines ? `<b data-added>+${lines.added_lines}</b>` : ""}${lines.removed_lines ? `<b data-removed>−${lines.removed_lines}</b>` : ""}</span>` : ""}</h4>${html}</section>`;
  }).join("");
}
