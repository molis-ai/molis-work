import { renderDiff, unifiedPatch, type DiffMode } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DIFF_LABELS } from "../labels.js";
import type { DiffSource, DiffView } from "../comparison.js";

const uiText = globalThis.t;

/** Where the content came from, in the words of its group. */
const HELD = { snapshots: "diff.sides.held-snapshots", "change-set": "diff.sides.held-change-set", "git-change-set": "diff.sides.held-git" } as const;

/** Nothing to compare yet: what is missing and the next step. With one file version of the two pinned, only the other is asked for. */
function waiting(view: DiffView, sources: readonly DiffSource[]): DiffView {
  const pinned = sources.find(source => source.group === "snapshots")?.pinned ?? [];
  return { ...view, message: uiText.text("diff.empty.title"), recovery: pinned.length === 1
    ? uiText.text(pinned[0] === "before" ? "diff.empty.need-after" : "diff.empty.need-before") : uiText.text("diff.empty.body") };
}

/** The producer's original facts remain unchanged when this page uses another language. */
export function drawComparison(view: DiffView, mode: DiffMode = "unified", sources: readonly DiffSource[] = []): string {
  const { display } = view;
  const said = view.phase === "waiting" && (view.group === null || view.group === "snapshots") ? waiting(view, sources) : { ...view,
    ...(display?.message ? { message: globalThis.say.text(display.message) } : {}),
    ...(display?.recovery ? { recovery: globalThis.say.text(display.recovery) } : {}),
    ...(display?.metadata ? { metadata_changes: display.metadata.map(ref => globalThis.say.text(ref)) } : {}),
  };
  return renderDiff({ labels: { ...DIFF_LABELS, pinned: HELD[view.group ?? "snapshots"] }, fold_context: 3, view: { ...said, mode },
    primitives: { escape: escapeHtml, text: uiText.text, icon: name => icon(name as Parameters<typeof icon>[0]) },
  });
}

/** The shown change as a patch to paste elsewhere; empty when the two sides are the same. */
export const patchOf = (view: DiffView): string => view.after ? unifiedPatch(view.rows, { path: view.after.path, created: view.created, removed: view.removed }) : "";
