import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { contentHtml, setContentHtml, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { stepsAddedOn, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { citationOptions, citedSources, givenOf } from "./report.js";
import { turnHtml, writtenHtml } from "../rich-text.js";
import { el } from "../dom.js";
import { enrichCode, linkedText } from "./results-index.js";
import { foldTurn } from "./run-folds.js";
import type { Page } from "./page.js";
import { showStep, listedOf } from "./board.js";
import { stateWord } from "../task-lines.js";
import { openingOf } from "./run-entries.js";
import { api, roundsAfter, sessionPath } from "./helpers.js";
import type { RunView, TurnView } from "./shapes.js";

/** Signature of a round's citation sources so mid-stream citation changes rebuild the incremental Markdown writer (CUI-11). */
const citesSignature = (turn: TurnView, run: RunView): string =>
  turn.kind === "assistant" ? citedSources(run).map(source => `${source.anchor}:${source.lines}:${source.name}`).join("\0") : "";

/** What a turn's text is drawn from, so a turn already drawn from the same text is left alone. An answer drawn before its round's
 * record arrived is drawn again with the addresses it cites (CUI-11), and a streaming reply is drawn whole once writing ends. */
function renderKeyOf(turn: TurnView, run: RunView, writing: boolean, cites: string): string {
  const titleReply = turn.kind === "user" && !turn.steer ? run.round?.title_draft_reply : undefined;
  const state = turn.kind === "assistant" ? (writing ? "w|" : "f|") : "";
  return state + (titleReply === undefined ? "" : "title-draft-reply|") + (cites && cites + "|") + turn.text;
}

/** How each reply being written is drawn, so each update parses only its open end; a finished reply is drawn whole and forgets it. */
const writers = new WeakMap<HTMLElement, { readonly cites: string; readonly write: (text: string) => string }>();

/** Puts a turn's words in its node: a writer split as its own card, otherwise sanitized Markdown (streamed while it is being written). */
function drawText(page: Page, node: HTMLElement, run: RunView, turn: TurnView, writing: boolean, cites: string) {
  const { growCode, writerDirectories } = page.refs;
  if (writerDirectories.renderTurn(node, run, turn)) return;
  // An answer's links to the lines its round addressed become markers (CUI-11); no other turn cites.
  const options = turn.kind === "assistant" ? citationOptions(page, run) : {};
  if (!writing) writers.delete(node);
  else if (writers.get(node)?.cites !== cites) writers.set(node, { cites, write: writtenHtml(options) });
  const html = turnHtml(turn, writers.get(node)?.write ?? (text => renderRichText(text, options)));
  if (html && window.molisStreamText) {
    window.molisStreamText(node, contentHtml(html, node.ownerDocument), { reveal: turn.kind === "assistant" && writing && !document.hidden, grow: (kept, next) => kept instanceof HTMLElement && next instanceof HTMLElement && growCode(kept, next) });
  } else {
    setContentHtml(node, html);
  }
  if (!html) linkedText(node, turn.text);
}

/**
 * The pictures a round was sent with, under the person's words (A3 「发出后在消息里」): each read back from the platform once and
 * shown as a thumbnail that opens larger in the board's dialog; one that cannot be read says so by its name.
 */
function roundPictures(page: Page, node: HTMLElement, run: RunView) {
  if (node.querySelector(":scope > .coding-turn__pictures")) return;
  const { readText, s } = page, row = el("ul", "", "coding-turn__pictures");
  const images = run.frozen.image_materials!;
  row.setAttribute("aria-label", readText("coding.images.sent", { n: images.length }));
  node.append(row);
  void api<{ images: { material_id: string; media_type: string; data: string }[] }>(page, sessionPath(s.current, run.ref.run_id) + "/images").catch(() => null).then(result => {
    if (!row.isConnected) return;
    for (const image of images) {
      const open = el("button", "", "coding-turn__picture");
      const found = result?.images.find(item => item.material_id === image.material_id);
      open.type = "button";
      open.title = image.title;
      open.setAttribute("aria-label", readText("coding.images.open", { name: image.title }));
      open.disabled = !found;
      row.appendChild(el("li")).append(open);
      if (!found) { open.textContent = readText("coding.images.unreadable", { name: image.title }); continue; }
      const src = "data:" + found.media_type + ";base64," + found.data, thumb = el("img");
      thumb.src = src; thumb.alt = "";
      open.append(thumb);
      open.onclick = () => window.molisPicture?.(open, { src, title: image.title, close: readText("coding.images.close") });
    }
  });
}

/** The row of them under the person's words. One that can be read back opens its preview where it stands, like a source of the answer. */
export function roundGiven(page: Page, block: HTMLElement, run: RunView): HTMLElement | null {
  const given = givenOf(run, roundsAfter(page, run)), known = block.querySelector<HTMLElement>(":scope > [data-coding-given]"), said = JSON.stringify(given.map(({ name, material_id, readable }) => [name, material_id, readable]));
  if (!given.length) { known?.remove(); return null; }
  if (known?.dataset.codingGiven === said) { sayUses(known, given); return known; }
  const row = known ?? el("ul", "", "coding-given");
  row.dataset.codingGiven = said;
  row.setAttribute("aria-label", uiText.text("coding.turn.given"));
  row.replaceChildren(...given.map(({ name, material_id, readable }) => {
    const item = el("li"), chip = el(readable ? "button" : "span", "", "coding-given__item");
    if (chip instanceof HTMLButtonElement) { chip.type = "button"; page.refs.citations.given(chip, run, material_id); }
    chip.title = name;
    chip.innerHTML = svgIcon("file");
    chip.append(el("span", name));
    item.append(chip);
    return item;
  }));
  sayUses(row, given);
  return row;
}

/** What became of each comes as the round ends, while the person may be reading one of them: it is said on the chip itself, which stays. */
function sayUses(row: HTMLElement, given: ReturnType<typeof givenOf>) {
  given.forEach(({ use, said }, at) => {
    const chip = row.children[at]!.firstElementChild as HTMLElement, known = chip.querySelector<HTMLElement>("[data-coding-use]");
    if (!said) { known?.remove(); return; }
    const words = known ?? chip.appendChild(el("small", "", "coding-given__use"));
    words.dataset.codingUse = use;
    if (words.textContent !== said) words.textContent = said;
  });
}

/** The node of one turn in a round's block: made once, drawn again only when its text changed. */
export function turnNode(page: Page, block: HTMLElement, turn: TurnView, run: RunView, all: readonly RunView[]): HTMLElement {
  const { host, s, turns } = page, { inputReceipts } = page.refs;
  let node = ([...block.children] as HTMLElement[]).find(child => child.dataset.turn === turn.turn_id);
  if (!node) {
    node = el("article", "", "coding-turn");
    node.dataset.turn = turn.turn_id;
    node.dataset.kind = turn.kind;
  }
  const writing = run === all.at(-1) && ["starting", "running"].includes(run.phase);
  const cites = citesSignature(turn, run);
  const renderKey = renderKeyOf(turn, run, writing, cites);
  if (s.renderedText.get(node) !== renderKey) {
    if (turn.kind === "user") {
      block.querySelector(`:scope > [data-coding-msg-more="${CSS.escape(turn.turn_id)}"]`)?.remove();
      delete node.dataset.folded; delete node.dataset.overflowFade; delete node.dataset.more;
    }
    drawText(page, node, run, turn, writing, cites);
    foldTurn(page, node, turn, run);
    s.renderedText.set(node, renderKey);
    enrichCode(page, node);
  }
  if (turn.kind === "user") {
    const live = !isTerminalOrReconcilingAgentPhase(run.phase);
    const fresh = live || Boolean(s.freshRuns?.has(run.ref.run_id)) || Boolean(turn.steer && s.freshSentText?.has(turn.text));
    if (fresh) node.dataset.fresh = "";
    if (!node.hasAttribute("data-fresh")) page.refs.historyFolds?.observe(node);
  }
  if (turn.kind === "assistant" && citedSources(run).length) page.refs.citations.markers(node, run);
  if (turn.kind === "user" && run.frozen.image_materials?.length && openingOf(run) === turn) roundPictures(page, node, run);
  const receipt = host.receipts.line(turns, turn, { run_id: run.ref.run_id, awaiting_input: run.awaiting_input,
    added: (readBy: string) => { const tasks = listedOf(page); return tasks && stepsAddedOn(run.ref.run_id, readBy, tasks).map(({ id, title, state }) => ({ id, title, state: stateWord(state) })); },
    openStep: (id: string) => showStep(page, id) }, inputReceipts.act(s.current, run.ref.run_id));
  if (receipt && receipt.parentNode !== node) node.append(receipt);
  return node;
}
