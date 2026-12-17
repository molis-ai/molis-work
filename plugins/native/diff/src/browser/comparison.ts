import { renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DIFF_LABELS } from "../labels.js";
import type { DiffView } from "../comparison.js";

/** The producer's original facts remain unchanged when this page uses another language. */
export function drawComparison(view: DiffView): string {
  const { display } = view;
  return renderDiff({ labels: DIFF_LABELS,
    view: { ...view,
      ...(display?.message ? { message: globalThis.say.text(display.message) } : {}),
      ...(display?.recovery ? { recovery: globalThis.say.text(display.recovery) } : {}),
      ...(display?.metadata ? { metadata_changes: display.metadata.map(ref => globalThis.say.text(ref)) } : {}),
    },
    primitives: { escape: escapeHtml, text: globalThis.t.text, icon: name => icon(name as Parameters<typeof icon>[0]) },
  });
}
