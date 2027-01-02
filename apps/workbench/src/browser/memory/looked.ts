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

/** What one conversation keeps out, the same under each of its answers on the page. Undefined while it is not known. */
const skips = new Map<string, { out: ReadonlySet<string> | undefined; /** Presses asked so far, those not answered yet, and the latest one answered. */ presses: number; under: number; latest: number; readonly shown: Set<() => void> }>();
const skipsOf = (session: MemorySessionTarget) => { const key = conversationPath(session, "skip"), known = skips.get(key) ?? { out: undefined, presses: 0, under: 0, latest: 0, shown: new Set() }; skips.set(key, known); return known; };

const button = (label: string, act: string, pressed?: boolean, quiet = false) =>
  renderButton({ label, size: "sm", variant: quiet ? "ghost" : "secondary", ...(pressed ? { icon: "check" as const } : {}), attrs: { "data-memory-looked-act": act, ...(pressed === undefined ? {} : { "aria-pressed": String(pressed) }) } });

export const mountLooked: MountLooked = (place, { session }, within, opened) => {
  // Goes with its place: an answer drawn anew, or a conversation left, takes it along.
  const own = new AbortController(), signal = AbortSignal.any([within, own.signal]);
  const kept = skipsOf(session), busy = new Set<string>(), ids = () => place.dataset.memoryLooked!.split(" ");
  /** What the person is rewording here, each by its memory: several can be open at once. */
  const editing = new Map<string, { text: string; why?: string }>();
  let skipFailed = false;
  const path = (what: "skipped" | "skip") => conversationPath(session, what);
  const failed = (error: unknown) => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); };
  const body = (row: MemoryBoardRow): string => {
    if (store.leaving(row.memory_id)) return `<div class="memory-noted"><span>${e(say("workbench.memory-page.forgotten"))}</span>${button(say("common.control.undo"), "back")}</div>`;
    const draft = editing.get(row.memory_id);
    if (draft) return `<div class="memory-looked__edit"><textarea class="mw-input" rows="3" aria-label="${e(say("workbench.memory-page.words"))}">${e(draft.text)}</textarea>${draft.why ? `<p class="memory-hint" role="alert">${e(draft.why)}</p>` : ""}
      <div class="memory-noted">${button(say("common.control.save"), "save")}${button(say("common.control.cancel"), "cancel", undefined, true)}</div></div>`;
    const out = !!kept.out?.has(row.memory_id), off = row.state !== "active" || isOver(row);
    const since = place.dataset.memoryChanged?.split(" ").includes(row.memory_id);
    return `${since ? `<p class="memory-hint">${e(say("workbench.memory-page.changed-since"))}</p>` : ""}${row.said && row.said !== row.text ? `<blockquote class="memory-said">${e(row.said)}</blockquote>` : ""}${out ? `<p class="memory-hint" role="status">${e(say("workbench.memory-page.skip-on"))}</p>` : ""}
      <div class="memory-noted">${off ? "" : button(say("workbench.memory-page.every-time"), "always", !!row.always) + (kept.out ? button(say("workbench.memory-page.skip"), "skip", out) : "") + button(say("workbench.memory-page.reword"), "edit", undefined, true)}${button(say("workbench.memory-page.forget-this"), "forget", undefined, true)}${button(say("workbench.memory-page.manage"), "more", undefined, true)}</div>`;
  };
  const line = (id: string): string => {
    const row = store.row(id);
    if (!row) return `<p class="memory-hint" data-reading-key="${e(id)}">${e(say(store.reading ? "workbench.memory-page.reading" : store.failure ? "workbench.memory-page.unread" : "workbench.memory-page.gone"))}</p>`;
    const tag = kept.out?.has(id) ? say("workbench.memory-page.skip-tag") : tagOf(row);
    return `<details class="memory-looked__row" data-reading-key="${e(id)}" data-memory-looked-row="${e(id)}"><summary><span class="memory-looked__words">${e(row.text)}</span>${tag ? `<span class="memory-row__tag">${e(tag)}</span>` : ""}</summary>${body(row)}</details>`;
  };
  const draw = () => {
    if (signal.aborted) return;
    if (!place.isConnected) { own.abort(); return; }
    const retry = store.failure && !store.reading || skipFailed && !kept.out;
    const status = retry ? `<p class="memory-hint" role="alert">${e(say("workbench.memory-page.unread"))} ${button(say("workbench.memory-page.read-again"), "retry")}</p>`
      : store.board ? "" : `<p class="memory-hint" role="status">${e(say("workbench.memory-page.reading"))}</p>`;
    paintReading(place, status + (store.board ? ids().map(line).join("") : ""));
  };
  const settle = ({ skipped }: { skipped: string[] }) => { kept.out = new Set(skipped); for (const shown of [...kept.shown]) shown(); };
  /** Of several presses the latest one answered says what is so in the end. */
  const setSkip = async (id: string, skip: boolean) => {
    const mine = ++kept.presses; kept.under++;
    try { const answer = await molisWorkRequest<{ skipped: string[] }>(path("skip"), { body: { memory_id: id, skip, operation_id: crypto.randomUUID() } }); if (mine > kept.latest) { kept.latest = mine; settle(answer); } } finally { kept.under--; }
  };
  /** What was read beside a press may be from before it: then the press's own answer stands. */
  const readSkips = async () => {
    const { presses, under } = kept;
    skipFailed = false;
    try {
      const answer = await molisWorkRequest<{ skipped: string[] }>(path("skipped"), { signal });
      if (!signal.aborted && !under && presses === kept.presses) settle(answer);
    } catch { skipFailed = true; draw(); }
  };
  /** One noted since the memories were last read is not on that reading yet. */
  const readMissing = () => { if (!store.reading && (!store.board || ids().some(id => !store.row(id)))) void store.load(); };
  const save = async (id: string, row: HTMLElement) => {
    const field = row.querySelector("textarea")!, draft = editing.get(id)!, sent = field.value, text = sent.trim();
    if (!text || text === store.row(id)?.text) { editing.delete(id); draw(); return; }
    draft.text = sent;
    try {
      await applyChange({ memory_id: id, action: "update", text });
      if (field.value === sent && draft.text === sent) editing.delete(id);
    } catch (error) { draft.why = molisWorkRequest.text(error); }
    draw();
  };
  const ACTS: Record<string, (id: string, row: HTMLElement) => unknown> = {
    always: id => change({ memory_id: id, action: "always", always: !store.row(id)?.always }),
    skip: id => setSkip(id, !kept.out?.has(id)), forget: id => forget([id]), back: id => takeBack(id), save, more: id => { openSide({ view: "one", id }); },
    edit: (id, row) => { editing.set(id, { text: store.row(id)?.text ?? "" }); draw(); row.querySelector("textarea")?.focus(); }, cancel: id => { editing.delete(id); draw(); },
  };
  place.addEventListener("input", event => {
    const field = event.target as HTMLTextAreaElement, id = field.closest<HTMLElement>("[data-memory-looked-row]")?.dataset.memoryLookedRow;
    const draft = id && editing.get(id);
    if (draft) draft.text = field.value;
  }, { signal });
  place.addEventListener("click", event => {
    const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-looked-act]"), row = pressed?.closest<HTMLElement>("[data-memory-looked-row]"), id = row?.dataset.memoryLookedRow;
    if (pressed?.dataset.memoryLookedAct === "retry") {
      if (skipFailed) void readSkips();
      if (store.failure && !store.reading) void store.load();
      draw();
      return;
    }
    if (!pressed || !row || !id || busy.has(id)) return;
    busy.add(id);
    void Promise.resolve(ACTS[pressed.dataset.memoryLookedAct!]?.(id, row)).catch(failed).finally(() => busy.delete(id));
  }, { signal });
  place.addEventListener("toggle", event => { if ((event.target as HTMLDetailsElement).open) opened?.(); }, { signal, capture: true });
  store.watch(draw, signal); kept.shown.add(draw);
  const named = new MutationObserver(() => { readMissing(); draw(); });
  named.observe(place, { attributes: true, attributeFilter: ["data-memory-looked", "data-memory-changed"] });
  signal.addEventListener("abort", () => { named.disconnect(); kept.shown.delete(draw); }, { once: true });
  readMissing(); draw();
  // Not known just now, whether one is kept out is not offered: a press must not say the opposite of what is so.
  void readSkips();
};
