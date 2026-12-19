import { contentHtml, setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { citationOptions, citedSources } from "./citations.js";
import { turnHtml, writtenHtml } from "../rich-text.js";
import { el } from "../dom.js";
import { enrichCode, linkedText } from "./code.js";
import { foldTurn } from "./run-folds.js";
import type { Page } from "./page.js";
import { api, sessionPath } from "./request.js";
import type { RunView, TurnView } from "./shapes.js";

/** What a turn's text is drawn from, so a turn already drawn from the same text is left alone. An answer drawn before its round's
 * record arrived is drawn again with the addresses it cites (CUI-11). */
function renderKeyOf(turn: TurnView, run: RunView): string {
  const titleReply = turn.kind === "user" && !turn.steer ? run.round?.title_draft_reply : undefined;
  const cites = turn.kind === "assistant" ? citedSources(run).map(source => source.anchor).join(" ") : "";
  return (titleReply === undefined ? "" : "title-draft-reply|") + (cites && cites + "|") + turn.text;
}

/** How each reply being written is drawn, so each update parses only its open end; a finished reply is drawn whole and forgets it. */
const writers = new WeakMap<HTMLElement, (text: string) => string>();

/** Puts a turn's words in its node: a writer split as its own card, otherwise sanitized Markdown (streamed while it is being written). */
function drawText(page: Page, node: HTMLElement, run: RunView, turn: TurnView, writing: boolean) {
  const { s } = page, { growCode, writerDirectories } = page.refs;
  if (writerDirectories.renderTurn(node, run, turn)) return;
  const opening = Boolean(run.round?.digest) && run.turns.find(item => item.kind === "user" && !item.steer) === turn;
  // An answer's links to the lines its round addressed become markers (CUI-11); no other turn cites.
  const options = turn.kind === "assistant" ? citationOptions(page, run) : {};
  if (!writing) writers.delete(node);
  else if (!writers.has(node)) writers.set(node, writtenHtml(options));
  const html = turnHtml(turn, opening, writers.get(node) ?? (text => renderRichText(text, options)));
  if (html && window.molisStreamText) {
    window.molisStreamText(node, contentHtml(html, node.ownerDocument), { reveal: s.renderedText.has(node) && turn.kind === "assistant" && writing && !document.hidden, grow: (kept, next) => kept instanceof HTMLElement && next instanceof HTMLElement && growCode(kept, next) });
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

/** The node of one turn in a round's block: made once, drawn again only when its text changed. */
export function turnNode(page: Page, block: HTMLElement, turn: TurnView, run: RunView, all: readonly RunView[]): HTMLElement {
  const { host, s, turns } = page, { inputReceipts } = page.refs;
  let node = ([...block.children] as HTMLElement[]).find(child => child.dataset.turn === turn.turn_id);
  if (!node) {
    node = el("article", "", "coding-turn");
    node.dataset.turn = turn.turn_id;
    node.dataset.kind = turn.kind;
  }
  const renderKey = renderKeyOf(turn, run);
  if (s.renderedText.get(node) !== renderKey) {
    drawText(page, node, run, turn, run === all.at(-1) && ["starting", "running"].includes(run.phase));
    foldTurn(page, node, turn, run);
    s.renderedText.set(node, renderKey);
    enrichCode(page, node);
  }
  if (turn.kind === "assistant" && citedSources(run).length) page.refs.citations.markers(node, run);
  if (turn.kind === "user" && run.frozen.image_materials?.length && run.turns.find(one => one.kind === "user") === turn) roundPictures(page, node, run);
  const receipt = host.receipts.line(turns, turn, { run_id: run.ref.run_id, awaiting_input: run.awaiting_input, step_board: run.step_board }, inputReceipts.act(s.current, run.ref.run_id));
  if (receipt && receipt.parentNode !== node) node.append(receipt);
  return node;
}
