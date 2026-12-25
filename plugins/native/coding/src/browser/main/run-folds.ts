import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { CodingRound } from "../../rounds.js";
import { el } from "../dom.js";
import type { Page } from "./page.js";
import { openingOf } from "./run-entries.js";
import type { RunView, TurnView } from "./shapes.js";

/** The one-line summary of a folded turn: its mark and its words. */
function summaryOf(icon: string, label: string, truncated = false): HTMLElement {
  const summary = el("summary");
  summary.innerHTML = svgIcon(icon);
  summary.append(document.createTextNode(label));
  if (truncated) summary.append(" ", uiText.text("coding.timeline.truncated"));
  return summary;
}

/**
 * A round that goes on from a stop or an answer: what Coding told the model stays one click away. That it is one comes from the
 * round's record, never from finding headings in the text (rounds.ts, decision 90). The files, folders and definitions named with @
 * are the round's picks, listed under the words with what else came with them (`roundGiven`).
 */
function foldContinuation(node: HTMLElement, round: CodingRound) {
  node.classList.add("is-continuation");
  const details = el("details");
  const title = round.continues ? uiText.text("coding.turn.continued", { line: round.continues.line })
    : uiText.text(round.resumes === "wait" ? "coding.turn.wait-ended" : "coding.turn.answer-received");
  details.append(summaryOf("play", title), el("pre", round.request, "coding-continuation-facts"));
  node.replaceChildren(details);
}

/** Draws the person's turn in the form it reads best in; a turn that carries nothing special is left as it was drawn. */
export function foldTurn(_page: Page, node: HTMLElement, turn: TurnView, run: Pick<RunView, "turns" | "round">) {
  if (turn.kind !== "user") return;
  const round = run.round, opening = openingOf(run) === turn;
  if (opening && round && !round.writers && (round.continues || round.resumes)) foldContinuation(node, round);
  else if (opening && !turn.text) node.replaceChildren(el("p", uiText.text("coding.turn.request-unavailable")));
  if (opening && round?.title_draft_reply !== undefined) {
    const details = el("details", "", "coding-title-reply");
    details.append(summaryOf("history", uiText.text("coding.session.title-draft-reply"), round.title_draft_truncated), el("pre", round.title_draft_reply));
    node.append(details);
  }
}
