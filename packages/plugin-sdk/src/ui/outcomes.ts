import { cx, escapeHtml, renderAttrs, type AttrValue } from "./html.js";
import { renderStateRing, type StateRingState } from "./state-ring.js";
import { t } from "./text.js";

/** How one thing that was asked for came out, as its receipt says. `unknown`: it was sent, and no receipt says what became of it. */
export type MwOutcome = "completed" | "failed" | "not-dispatched" | "unknown";

export interface MwOutcomeItem {
  readonly outcome: MwOutcome;
  readonly text: string;
  /** The text is data (a command, another program's own message), not words of a page. */
  readonly verbatim?: true;
}

export interface MwOutcomesOptions {
  /** Which round or operation it is about, where the place does not say so already. */
  readonly title?: string;
  /** Where it stopped, and what else ending it settles: a sentence each. */
  readonly notes?: readonly string[];
  readonly items: readonly MwOutcomeItem[];
  /** Why it cannot be ended yet, a sentence each. */
  readonly blockers?: readonly string[];
  /** What was read at the place it would have happened: trusted markup of whoever read it. */
  readonly found?: string;
  /** What the person may do now, as trusted markup: check again, or say how it stands. Doing it over is never among them. */
  readonly actions?: string;
  /** Under the actions, as trusted markup: a way that needs the person's words first. */
  readonly after?: string;
  readonly className?: string;
  readonly attrs?: Readonly<Record<string, AttrValue>>;
}

const RING = { completed: "done", failed: "failed", "not-dispatched": "stopped", unknown: "verify" } as const satisfies Record<MwOutcome, StateRingState>;
const WORD = { completed: "common.outcomes.completed", failed: "common.outcomes.failed", "not-dispatched": "common.outcomes.not-dispatched" } as const;

/**
 * What became of something that was cut off: the one part the Assistant, a plugin's page and an approval's card show it with. What is not
 * known comes first, with where to look unless that was read already (`found`); what the receipts do say is apart from it, each with how it came out.
 */
export function renderOutcomes(options: MwOutcomesOptions): string {
  const row = ({ outcome, text, verbatim }: MwOutcomeItem) => `<li data-outcome="${outcome}">${renderStateRing({ state: RING[outcome], size: 14 })}<span${verbatim ? ' translate="no"' : ""}>${escapeHtml(text)}</span>${outcome === "unknown" ? "" : `<small>${t(WORD[outcome])}</small>`}</li>`;
  const group = (known: boolean, items: readonly MwOutcomeItem[], note = "") => items.length ? `<div class="mw-outcomes__group" data-known="${known}"><strong>${t(known ? "common.outcomes.known" : "common.outcomes.unknown")}</strong>${note}<ul>${items.map(row).join("")}</ul></div>` : "";
  const lines = (list: readonly string[] | undefined) => (list ?? []).map(one => `<p>${escapeHtml(one)}</p>`).join("");
  return `<section class="${cx("mw-outcomes", options.className)}" data-slot="outcomes"${renderAttrs(options.attrs ?? {})}>`
    + (options.title ? `<h4>${escapeHtml(options.title)}</h4>` : "") + lines(options.notes)
    + group(false, options.items.filter(one => one.outcome === "unknown"), options.found ? "" : `<p>${t("common.outcomes.look-first")}</p>`)
    + group(true, options.items.filter(one => one.outcome !== "unknown"))
    + (options.items.length || options.found ? "" : `<p>${t("common.outcomes.none")}</p>`)
    + lines(options.blockers) + (options.found ?? "")
    + (options.actions ? `<div class="mw-outcomes__actions">${options.actions}</div>` : "") + (options.after ?? "") + `</section>`;
}
