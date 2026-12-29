import type { MemoryBoardRow, MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { conversationPath, openSide } from "./open.js";
import { applyChange, change, forget, say, store, takeBack } from "./store.js";
import { e, isOver, tagOf } from "./words.js";

/**
 * 「已查看 n 条记忆」 opened (116-4): which ones they were, each opening where it stands to what the person said, and there reworded, forgotten,
 * given every time or kept out of this conversation. The Assistant's page and every plugin's conversation draw it from here.
 */
export interface LookedAbout { readonly session: MemorySessionTarget }
/** `place` names the memories (`data-memory-looked`): an answer still being written adds to them. */
export type MountLooked = (place: HTMLElement, about: LookedAbout, signal: AbortSignal, opened?: () => void) => void;

const button = (label: string, act: string, pressed?: boolean, quiet = false) =>
  renderButton({ label, size: "sm", variant: quiet ? "ghost" : "secondary", ...(pressed ? { icon: "check" as const } : {}), attrs: { "data-memory-looked-act": act, ...(pressed === undefined ? {} : { "aria-pressed": String(pressed) }) } });

export const mountLooked: MountLooked = (place, { session }, within, opened) => {
  // Goes with its place: an answer drawn anew, or a conversation left, takes it along.
  const own = new AbortController(), signal = AbortSignal.any([within, own.signal]);
  const skipped = new Set<string>(), busy = new Set<string>();
  let editing: { id: string; why?: string } | undefined, known = false;
  const path = (what: "skipped" | "skip") => conversationPath(session, what);
  const failed = (error: unknown) => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); };
  const body = (row: MemoryBoardRow): string => {
    if (store.leaving(row.memory_id)) return `<div class="memory-noted"><span>${e(say("workbench.memory-page.forgotten"))}</span>${button(say("common.control.undo"), "back")}</div>`;
    if (editing?.id === row.memory_id) return `<div class="memory-looked__edit"><textarea class="mw-input" rows="3" aria-label="${e(say("workbench.memory-page.words"))}">${e(row.text)}</textarea>${editing.why ? `<p class="memory-hint" role="alert">${e(editing.why)}</p>` : ""}
      <div class="memory-noted">${button(say("common.control.save"), "save")}${button(say("common.control.cancel"), "cancel", undefined, true)}</div></div>`;
    const out = skipped.has(row.memory_id), off = row.state !== "active" || isOver(row);
    return `${row.said && row.said !== row.text ? `<blockquote class="memory-said">${e(row.said)}</blockquote>` : ""}${out ? `<p class="memory-hint" role="status">${e(say("workbench.memory-page.skip-on"))}</p>` : ""}
      <div class="memory-noted">${off ? "" : button(say("workbench.memory-page.every-time"), "always", !!row.always) + (known ? button(say("workbench.memory-page.skip"), "skip", out) : "") + button(say("workbench.memory-page.reword"), "edit", undefined, true)}${button(say("workbench.memory-page.forget-this"), "forget", undefined, true)}${button(say("workbench.memory-page.manage"), "more", undefined, true)}</div>`;
  };
  const line = (id: string): string => {
    const row = store.row(id);
    if (!row) return store.board ? `<p class="memory-hint" data-reading-key="${e(id)}">${e(say("workbench.memory-page.gone"))}</p>` : "";
    const tag = skipped.has(id) ? say("workbench.memory-page.skip-tag") : tagOf(row);
    return `<details class="memory-looked__row" data-reading-key="${e(id)}" data-memory-looked-row="${e(id)}"><summary><span class="memory-looked__words">${e(row.text)}</span>${tag ? `<span class="memory-row__tag">${e(tag)}</span>` : ""}</summary>${body(row)}</details>`;
  };
  const draw = () => {
    if (signal.aborted) return;
    if (!place.isConnected) { own.abort(); return; }
    paintReading(place, store.board ? place.dataset.memoryLooked!.split(" ").map(line).join("") : `<p class="memory-hint" role="${store.failure ? "alert" : "status"}">${e(say(store.failure ? "workbench.memory-page.unread" : "workbench.memory-page.reading"))}</p>`);
  };
  const setSkip = async (id: string, skip: boolean) => {
    const answer = await molisWorkRequest<{ skipped: string[] }>(path("skip"), { body: { memory_id: id, skip, operation_id: crypto.randomUUID() } });
    skipped.clear(); for (const one of answer.skipped) skipped.add(one);
    draw();
  };
  const save = async (id: string, row: HTMLElement) => {
    const text = row.querySelector("textarea")!.value.trim();
    if (!text || text === store.row(id)?.text) { editing = undefined; draw(); return; }
    // Refused, the words stay where the person wrote them, with why.
    try { await applyChange({ memory_id: id, action: "update", text }); editing = undefined; store.patch(id, { text }); }
    catch (error) { editing = { id, why: molisWorkRequest.text(error) }; }
    draw();
  };
  const ACTS: Record<string, (id: string, row: HTMLElement) => unknown> = {
    always: id => change({ memory_id: id, action: "always", always: !store.row(id)?.always }).then(done => { if (done) store.patch(id, { always: done.memory?.always }); }),
    skip: id => setSkip(id, !skipped.has(id)), forget: id => forget([id]), back: id => takeBack(id), save, more: id => { openSide({ view: "one", id }); },
    edit: (id, row) => { editing = { id }; draw(); row.querySelector("textarea")?.focus(); }, cancel: () => { editing = undefined; draw(); },
  };
  place.addEventListener("click", event => {
    const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-looked-act]"), row = pressed?.closest<HTMLElement>("[data-memory-looked-row]"), id = row?.dataset.memoryLookedRow;
    if (!pressed || !row || !id || busy.has(id)) return;
    busy.add(id);
    void Promise.resolve(ACTS[pressed.dataset.memoryLookedAct!]?.(id, row)).catch(failed).finally(() => busy.delete(id));
  }, { signal });
  place.addEventListener("toggle", event => { if ((event.target as HTMLDetailsElement).open) opened?.(); }, { signal, capture: true });
  store.watch(draw, signal);
  const named = new MutationObserver(draw);
  named.observe(place, { attributes: true, attributeFilter: ["data-memory-looked"] });
  signal.addEventListener("abort", () => named.disconnect(), { once: true });
  if (!store.board && !store.reading) void store.load(); else draw();
  // Not known just now, whether one is kept out is not offered: a press must not say the opposite of what is so.
  void molisWorkRequest<{ skipped: string[] }>(path("skipped"), { signal }).then(answer => { for (const one of answer.skipped) skipped.add(one); known = true; draw(); }, () => undefined);
};
