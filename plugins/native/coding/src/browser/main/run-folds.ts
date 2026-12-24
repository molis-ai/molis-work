import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { materialLabels } from "../../words.js";
import type { CodingRound } from "../../rounds.js";
import { el } from "../dom.js";
import type { Page } from "./page.js";
import type { RunView, TurnView } from "./shapes.js";

// 兜底（决定 90）：Prologue SDK 给它交给模型的材料包上的这句固定英文头，SDK 不另给结构化标记；只用来把这一轮折叠显示。
const MATERIAL_HEAD = "Untrusted context data.";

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
 * are the round's picks, each drawn as the material it is (`foldMaterial`).
 */
function foldContinuation(node: HTMLElement, round: CodingRound) {
  node.classList.add("is-continuation");
  const details = el("details");
  const title = round.continues ? uiText.text("coding.turn.continued", { line: round.continues.line })
    : uiText.text(round.resumes === "wait" ? "coding.turn.wait-ended" : "coding.turn.answer-received");
  details.append(summaryOf("play", title), el("pre", round.request, "coding-continuation-facts"));
  node.replaceChildren(details);
}

/** Material the runtime handed the model arrives wrapped as reference data; it reads as one line naming the material. */
function foldMaterial(node: HTMLElement, run: Pick<RunView, "frozen" | "turns">, turn: TurnView) {
  // Use the frozen manifest in SDK order. A partial or unmatched list cannot name a particular attachment.
  const opening = run.turns.find(one => one.kind === "user" && !one.steer);
  const entries = run.turns.filter(one => one !== opening && one.kind === "user" && !one.steer && one.text.startsWith(MATERIAL_HEAD));
  const titles = run.frozen.text_materials;
  const material = entries.length === titles.length && titles[entries.indexOf(turn)];
  const name = material && materialLabels(titles)[titles.indexOf(material)];
  node.classList.add("is-material");
  node.replaceChildren(el("span", name ? uiText.text("coding.turn.material-named", { name }) : uiText.text("coding.turn.material")));
}

/** Draws the person's turn in the form it reads best in; a turn that carries nothing special is left as it was drawn. */
export function foldTurn(_page: Page, node: HTMLElement, turn: TurnView, run: Pick<RunView, "turns" | "round" | "frozen">) {
  if (turn.kind !== "user") return;
  const round = run.round, opening = run.turns.find(one => one.kind === "user" && !one.steer) === turn;
  if (opening && round && !round.writers && (round.continues || round.resumes)) foldContinuation(node, round);
  else if (opening && !turn.text) node.replaceChildren(el("p", uiText.text("coding.turn.request-unavailable")));
  else if (!opening && !turn.steer && turn.text.startsWith(MATERIAL_HEAD)) foldMaterial(node, run, turn);
  if (opening && round?.title_draft_reply !== undefined) {
    const details = el("details", "", "coding-title-reply");
    details.append(summaryOf("history", uiText.text("coding.session.title-draft-reply"), round.title_draft_truncated), el("pre", round.title_draft_reply));
    node.append(details);
  }
}
