import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { materialLabel } from "../../material-labels.js";
import type { CodingRound } from "../../rounds.js";
import { el } from "../dom.js";
import type { Page } from "./page.js";
import type { RunView, TurnView } from "./shapes.js";

// 兜底（决定 90）：Prologue SDK 给它交给模型的材料包上的这句固定英文头，SDK 不另给结构化标记；只用来把这一轮折叠显示。
const MATERIAL_HEAD = "Untrusted context data.";

/** The one-line summary of a folded turn: its mark and its words. */
function summaryOf(icon: string, label: string, truncated = false): HTMLElement {
  const summary = el("summary");
  summary.innerHTML = `<svg aria-hidden="true"><use href="#icon-${icon}"></use></svg>`;
  summary.append(document.createTextNode(label));
  if (truncated) summary.append(" ", uiText.text("coding.timeline.truncated"));
  return summary;
}

/**
 * The opening of a round Coding put together reads as the person's request; what Coding put around it (the digest of
 * earlier rounds, a continuation's facts, the files named with @) stays one click away. Which parts there are comes
 * from the round's record, never from finding the headings in the text (rounds.ts, decision 90).
 */
function foldOpening(node: HTMLElement, turn: TurnView, round: CodingRound) {
  const drawn = node.innerHTML;
  node.replaceChildren();
  if (round.digest) {
    node.classList.add("has-digest");
    const details = el("details", "", "coding-digest");
    details.append(summaryOf("history", uiText.text(round.digest.by === "model" ? "coding.digest.by-model" : "coding.digest.by-host", { count: round.digest.rounds }), round.digest.truncated), el("pre", round.digest.account));
    node.append(details);
  }
  if (round.continues) {
    node.classList.add("is-continuation");
    const details = el("details"), facts = el("div", "", "coding-continuation-facts");
    if (round.digest) facts.append(el("pre", turn.text));
    else facts.innerHTML = drawn;
    details.append(summaryOf("play", uiText.text("coding.turn.continued", { line: round.continues.line })), facts);
    node.append(details);
  } else node.append(el("div", round.request, "coding-turn-own"));
  if (round.mentions) {
    const { files, folders } = round.mentions, details = el("details", "", "coding-digest");
    const what = listArg([files ? uiText.text("coding.turn.attached-files", { count: files }) : "", folders ? uiText.text("coding.turn.attached-folders", { count: folders }) : ""].filter(Boolean));
    details.append(summaryOf("paperclip", uiText.text("coding.turn.attached", { what })), el("pre", turn.text));
    node.append(details);
  }
}

/** Material the runtime handed the model arrives wrapped as reference data; it reads as one line naming the material. */
function foldMaterial(_page: Page, node: HTMLElement, text: string) {
  let name = uiText.text("coding.turn.material");
  try {
    const outer = JSON.parse(text.slice(text.indexOf("{")));
    const header = JSON.parse(String(outer.text).split("\n")[0]);
    name = (typeof header.material_id === "string" ? materialLabel(header) : header.title) || name;
  } catch {
    // The wrapped text is not a titled material: the line keeps the plain name.
  }
  node.classList.add("is-material");
  node.replaceChildren();
  const details = el("details", "", "coding-digest");
  details.append(summaryOf("paperclip", uiText.text("coding.turn.material-named", { name })), el("pre", text));
  node.append(details);
}

/** Draws the person's turn in the form it reads best in; a turn that carries nothing special is left as it was drawn. */
export function foldTurn(page: Page, node: HTMLElement, turn: TurnView, run: Pick<RunView, "turns" | "round">) {
  if (turn.kind !== "user") return;
  const round = run.round, opening = run.turns.find(one => one.kind === "user" && !one.steer) === turn;
  if (opening && round && (round.digest || round.continues || round.mentions)) foldOpening(node, turn, round);
  else if (turn.text.startsWith(MATERIAL_HEAD)) foldMaterial(page, node, turn.text);
  if (opening && round?.title_draft_reply !== undefined) {
    const details = el("details", "", "coding-digest");
    details.append(summaryOf("history", uiText.text("coding.session.title-draft-reply"), round.title_draft_truncated), el("pre", round.title_draft_reply));
    node.append(details);
  }
}
