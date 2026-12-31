import type { MemoryBoard, MemoryCandidate, MemoryChange, MemoryPair } from "@molis-ai/molis-work-contracts/services/memory";
import { say, store } from "./store.js";
import { act, cardsById, correctionWords, e, isOver, shortDay } from "./words.js";

const more = (left: number) => left ? `<span class="memory-ask__more">${e(say("workbench.memory-page.ask-more", { count: left }))}</span>` : "";

/** One question at a time: what waits for the person here, in the words of what would happen. */
export function askHtml(board: MemoryBoard, waiting: readonly MemoryCandidate[] | null): string {
  if (waiting === null) return `<p class="memory-hint" role="alert">${e(say("workbench.memory-page.asks-unread"))} ${store.failure ? "" : act(say("workbench.memory-page.read-again"), "reload", "", { disabled: store.reading })}</p>`;
  const [one] = waiting;
  if (!one) return "";
  const old = one.supersedes ? board.rows.find(row => row.memory_id === one.supersedes) : undefined;
  const review = old && correctionWords(say, one, old);
  const attrs = { "data-memory-version": String(one.version) };
  const keep = one.supersedes && !old ? act(say("workbench.memory-page.read-again"), "reload", "", { disabled: store.reading })
    : review && !review.canUpdate ? act(say("workbench.memory-page.did-look"), "open", one.supersedes!)
    : act(say(old ? "workbench.memory-page.ask-yes-replace" : "workbench.memory-page.ask-yes"), "keep", one.candidate_id,
      { variant: "primary", attrs: { ...attrs, ...(old ? { "data-memory-target-version": String(old.version) } : {}) } });
  const title = review?.title ?? (one.supersedes ? one.text : say("workbench.memory-page.ask-keep", { text: one.text }));
  const why = one.hold_reason ?? one.why, into = one.new_card ? say("workbench.memory-page.ask-new-card", { card: one.new_card.name, keeps: one.new_card.keeps }) : "";
  return `<section class="memory-ask" aria-label="${e(say("workbench.memory-page.asks"))}"><p class="memory-ask__q" translate="no">${e(title)}</p>
    ${[one.supersedes && !old ? say("workbench.memory.error.not-found") : review?.note, why, into].filter(Boolean).map(words => `<p class="memory-ask__why">${e(words)}</p>`).join("")}
    <div class="memory-actions">${keep}${act(say("workbench.memory-page.ask-no"), "decline", one.candidate_id, { attrs })}${more(waiting.length - 1)}</div></section>`;
}

/** Two that say the same, or that cannot both hold: which one stays is the person's to say. */
export function pairHtml(pairs: readonly MemoryPair[]): string {
  const [one] = pairs;
  if (!one) return "";
  return `<section class="memory-ask" aria-label="${e(say("workbench.memory-page.asks"))}"><p class="memory-ask__q">${e(say(one.kind === "conflict" ? "workbench.memory-page.pair-conflict" : "workbench.memory-page.pair-same", { a: one.a.text, b: one.b.text }))}</p>
    ${one.why ? `<p class="memory-ask__why">${e(one.why)}</p>` : ""}<div class="memory-actions">${act(say("workbench.memory-page.pair-first"), "pair", `${one.pair_id} a`)}${act(say("workbench.memory-page.pair-second"), "pair", `${one.pair_id} b`)}${act(say("workbench.memory-page.pair-both"), "pair", `${one.pair_id} both`)}${more(pairs.length - 1)}</div></section>`;
}

const DID: Partial<Record<MemoryChange["kind"], string>> = { kept: "workbench.memory-page.did-kept", auto_kept: "workbench.memory-page.did-kept", replaced: "workbench.memory-page.did-reworded", auto_replaced: "workbench.memory-page.did-reworded",
  edited: "workbench.memory-page.did-reworded", merged: "workbench.memory-page.did-merged", disabled: "workbench.memory-page.did-put-away", auto_disabled: "workbench.memory-page.did-put-away",
  enabled: "workbench.memory-page.did-put-back", resumed: "workbench.memory-page.did-put-back", spaces: "workbench.memory-page.did-moved" };
/** One thing done without the person, in a sentence, with its way back. */
export function didHtml(change: MemoryChange): string {
  const row = change.memory_id ? store.row(change.memory_id) : undefined;
  // One past its day does not come back by reversing: its page says how long it is kept.
  const back = row && isOver(row) ? act(say("workbench.memory-page.did-look"), "open", row.memory_id) : change.undoable ? act(say("workbench.memory-page.did-undo"), "undo-did", change.change_id) : "";
  const other = change.overturned_by ? store.row(change.overturned_by) : undefined, card = change.filed && store.board && cardsById(store.board).get(change.filed.card_id)?.card.name;
  const words = change.filed ? card ? say(!change.filed.count ? "workbench.memory-page.did-new-card" : change.filed.made ? "workbench.memory-page.did-filed-new" : "workbench.memory-page.did-filed", { count: change.filed.count, card }) : say("workbench.memory-page.card-gone") : change.text ? say(change.account ? "workbench.memory-page.did-accounted" : change.pattern ? "workbench.memory-page.did-patterned" : DID[change.kind] ?? "workbench.memory-page.did-changed", { text: change.text }) : say("workbench.memory-page.did-gone");
  return `<li class="memory-line"><span>${e(words)}<small>${e([other ? say("workbench.memory-page.did-overturned", { text: other.text }) : change.reason, shortDay(change.at)].filter(Boolean).join(" · "))}</small></span>${change.state === "undone" ? `<span class="memory-hint">${e(say("workbench.memory-page.did-undone"))}</span>` : back}</li>`;
}
