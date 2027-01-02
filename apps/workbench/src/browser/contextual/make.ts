import type { ContextualDraft, ContextualDraftField } from "@molis-ai/molis-work-contracts/services/contextual";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { enablePlugin, spacePlugins } from "../browser-utils.js";
import { newRequestId, type Destination, type DraftAsk, type Drafted, type MadeOne, type Target } from "./api.js";
import type { MakeRequest, Wrote } from "./make-loader.js";
import {
  MAKE_STYLES,
  also,
  bringIn,
  incomplete,
  placeMakePanel,
  renderMakeFoot,
  renderMakePanelHtml,
  renderSeekTargets,
  reread,
  restandNeed,
  rowOf,
  sending,
  wordsOf,
  wroteIn,
  type MakeRow,
  type MakeSeek,
  type MakeViewSnapshot,
  type OffPluginEntry,
} from "./make-view.js";

/**
 * 「建」 (docs/design/whole-product, 119-1): what will be made from the words in hand, what it needs first and what is missing, then
 * one press. It opens at once on the person's own words, with no model; the person's model then reads them for a better name and what
 * the entry needs, and only fills what they have not touched. Nothing is written before the press.
 */

const uiText = globalThis.t;

interface Created { row: MakeRow; result: MadeOne }

interface MakeState {
  choice: string;
  named: { intake_id: string; plugin_id: string } | undefined;
  said: string;
  rows: MakeRow[];
  several: boolean;
  drafting: AbortController | undefined;
  read: Drafted | undefined;
  destinations: Destination[];
  off: OffPluginEntry[];
  chosenOff: OffPluginEntry | undefined;
  fallback: ContextualDraft["fallback"];
  failure: string;
  failureError?: unknown;
  saving: boolean;
  seek: MakeSeek | undefined;
  wrote: Wrote | undefined;
  move?: { original: readonly string[]; split?: Created[] };
  mine: boolean;
  pressing: boolean;
  owed: boolean;
  parked: string;
  finding: AbortController | undefined;
  findTimer: ReturnType<typeof setTimeout> | undefined;
}

function createMakeDrawer(
  panel: HTMLElement,
  request: MakeRequest,
  state: MakeState,
  ime: ReturnType<typeof createImeGuard>,
  signal: AbortSignal,
  focus: boolean,
  page: boolean,
) {
  const snapshot = (): MakeViewSnapshot => ({
    focus, page, choice: state.choice, said: state.said, rows: state.rows, several: state.several,
    drafting: Boolean(state.drafting), destinations: state.destinations, off: state.off, chosenOff: state.chosenOff,
    fallback: state.fallback, failure: state.failure, saving: state.saving, seek: state.seek, moveMade: state.move?.split?.length,
  });
  const drafts = (out: Drafted) => out.items ?? [out];
  /** The model's reading joins what is on the page: only fields the person has not written in change, and nothing once they press. */
  const join = (out: Drafted) => {
    state.fallback = out.fallback;
    const next = drafts(out);
    if (state.fallback) return;
    if (state.rows.length === 1 && next.length === 1) state.rows = [reread(state.rows[0]!, next[0]!, state.wrote)];
    else if (!state.mine) state.rows = next.map(rowOf);
  };
  const place = () => placeMakePanel(panel, request.rect);
  const hydrateFailure = () => {
    if (!state.failure || !state.failureError) return;
    const alert = panel.querySelector<HTMLElement>('.mw-make__note[role="alert"]');
    if (alert) molisWorkRequest.show(alert, state.failureError);
  };
  const list = () => { renderSeekTargets(panel, state.seek, state.failure); hydrateFailure(); };
  /** Redrawn whole; the field in use keeps its caret and what was typed is in `rows` already. */
  function draw() {
    if (ime.active() || state.pressing) { state.owed = true; return; }
    state.owed = false;
    if (state.read) { const out = state.read; state.drafting = state.read = undefined; join(out); }
    const active = panel.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
    const at = active?.dataset.field !== undefined ? `[data-row="${active.dataset.row}"][data-field="${CSS.escape(active.dataset.field)}"]`
      : active?.matches("[data-make-say]") ? "[data-make-say]" : active?.matches("[data-make-find]") ? "[data-make-find]" : active?.dataset.make ? `[data-make="${active.dataset.make}"]${active.dataset.key ? `[data-key="${CSS.escape(active.dataset.key)}"]` : ""}` : state.saving ? "" : state.parked;
    if (state.saving) state.parked = at || state.parked;
    const caret = active && "selectionStart" in active && active.type !== "date" ? [active.selectionStart, active.selectionEnd] as const : undefined;
    panel.innerHTML = renderMakePanelHtml(snapshot());
    panel.setAttribute("aria-busy", String(state.saving));
    window.molisEnhanceDateInputs?.(panel);
    hydrateFailure();
    list();
    // What is being saved is what was pressed: nothing on the page changes under it.
    if (state.saving) { for (const control of panel.querySelectorAll<HTMLInputElement>("input, textarea, select, button")) control.disabled = true; }
    else if (active || at) {
      const next = at ? panel.querySelector<HTMLInputElement>(at) : null;
      // Gone for now (the fields are being fetched): the panel holds the focus until what was in use is back.
      state.parked = next ? "" : at;
      (next ?? panel).focus({ preventScroll: true });
      if (next && caret) try { next.setSelectionRange(caret[0], caret[1]); } catch { /* A date field has no caret. */ }
    }
    place();
  }
  /** For news the person did not ask for just now: a date half typed has no value to keep, so it waits until they leave the field. */
  const drawLater = () => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.type === "date" && panel.contains(active)) state.owed = true;
    else draw();
  };
  /** Not under the person's hands: words being composed, or a press on its way to a button. */
  const settle = () => setTimeout(() => { if (state.owed && !signal.aborted) draw(); });
  /** A touch keyboard would cover what was just opened: there the person taps the field they want. */
  const aim = () => {
    if (panel !== document.activeElement && panel.contains(document.activeElement) || matchMedia("(pointer: coarse)").matches) return;
    panel.querySelector<HTMLElement>("[data-make-say], .mw-make__lead, [data-make=make]")?.focus({ preventScroll: true });
  };
  const updateFoot = () => { panel.querySelector("footer")!.innerHTML = renderMakeFoot(snapshot()); };
  return { draw, drawLater, settle, aim, place, list, updateFoot };
}

function createMakeOperations(
  request: MakeRequest,
  panel: HTMLElement,
  state: MakeState,
  signal: AbortSignal,
  space: string,
  ui: ReturnType<typeof createMakeDrawer>,
  close: (back?: "selection" | "focus" | false) => void,
) {
  const { api, from } = request, focus = "focus" in from ? from.focus : undefined;
  const say = (error: unknown) => { state.failureError = error; state.failure = molisWorkRequest.text(error) || " "; };
  const stop = () => { state.drafting?.abort(); state.drafting = state.read = undefined; };
  const begin = (): AbortController => { stop(); state.fallback = undefined; state.failure = ""; state.failureError = undefined; return state.drafting = new AbortController(); };
  const ask = (extra: Partial<DraftAsk>, id: string): DraftAsk => ({
    request_id: id, ...(state.choice ? { key: state.choice } : state.named), ...(state.several ? { several: true } : {}), ...extra,
    ...(focus ? { focus, ..."landing" in from && from.landing ? { landing: from.landing } : {} } : { said: state.said }),
  }) as DraftAsk;
  const drafts = (out: Drafted) => out.items ?? [out];
  /** The panel is gone (the person went to another page while it was saving): a card says what was not made, in their words. */
  const unmade = (left: readonly MakeRow[], why: unknown) => request.failed(uiText.text("workbench.make.not-made", { what: globalThis.listArg(left.map(wordsOf).filter(Boolean)) }), why);

  async function hear(turn: AbortController, answer: Promise<Drafted>) {
    try {
      const out = await answer;
      if (turn.signal.aborted) return;
      state.read = out;
    } catch (error) {
      if (turn.signal.aborted) return;
      say(error); state.drafting = undefined;
    }
    ui.drawLater();
  }
  async function draft() {
    if (state.rows.length === 1) state.wrote = also(state.wrote, wroteIn(state.rows[0]!));
    const turn = begin(), id = newRequestId();
    state.rows = []; state.mine = false; ui.draw();
    try {
      // Both start now. The person's own words are there at once; what the model says comes on top of them.
      const written = api.draft(ask({ as_written: true }, id), turn.signal), answer = api.draft(ask({ complete: true }, id), turn.signal);
      answer.catch(() => undefined);
      const first = await written;
      if (turn.signal.aborted) return;
      state.rows = drafts(first).map(rowOf);
      if (state.wrote && state.rows.length === 1) bringIn(state.wrote, state.rows[0]!);
      if (first.destinations) state.destinations = first.destinations;
      if (!state.choice && first.key) state.choice = first.key;
      ui.draw(); ui.aim();
      await hear(turn, answer);
    } catch (error) {
      if (turn.signal.aborted) return;
      say(error); state.drafting = undefined; ui.draw();
    }
  }
  function again() {
    if (!state.rows.length) { void draft(); return; }
    if (state.rows.length === 1) { state.wrote = also(state.wrote, wroteIn(state.rows[0]!)); state.mine = false; }
    const turn = begin(); ui.draw();
    void hear(turn, api.draft(ask({ complete: true }, newRequestId()), turn.signal));
  }
  function announce(created: Created[], notice: string) {
    const one = created[0]!.row, made = created.map(item => item.result);
    const tokens = made.flatMap(item => item.undo_token ?? []);
    const source = "focus" in from && state.destinations.length > 1 && tokens.length === made.length
      ? { ...from, key: state.choice || from.key } : undefined;
    const wrote = made.length !== 1 ? undefined : state.several ? wroteIn(one) : also(state.wrote, wroteIn(one));
    const words = made.length > 1 ? one.draft.provider_title : wordsOf(one);
    request.done({ title: made.length > 1 ? uiText.text("workbench.make.made-n", { n: made.length }) : uiText.text("workbench.context-bus.done-verb", { verb: one.draft.title }),
      detail: [words, notice].filter(Boolean).join(" · "), made,
      ...(source ? { elsewhere: unused => open({ ...request, from: source, instead: tokens, unused, wrote }) } : {}) });
  }
  // A move borrows the original card's undo. Return it on leaving, or spend it once every selected item has a receipt.
  function release() {
    const move = state.move;
    if (!move) return;
    state.move = undefined;
    if (move.split?.length) announce(move.split, uiText.text("workbench.make.move-kept"));
    request.unused?.();
  }
  async function replaceOriginal() {
    const move = state.move;
    state.move = undefined;
    let stays = false;
    for (const token of move?.original ?? []) await api.undo(token).catch(() => { stays = true; });
    return stays ? uiText.text("workbench.make.first-stays") : "";
  }
  async function make() {
    const chosen = state.rows.filter(row => row.keep);
    if (state.saving || !chosen.length || chosen.some(incomplete)) return;
    state.saving = true; stop(); state.failure = ""; ui.draw();
    try {
      const { made: out } = await api.make(chosen[0]!.draft, chosen.map(sending));
      const prior = state.move?.split, added: Created[] = [];
      for (const [index, row] of chosen.entries()) {
        const result = out[index];
        row.error = result ? result.error : uiText.text("common.error.unavailable");
        if (result && !row.error) added.push({ row, result });
      }
      // First press with confirmed output fixes the set. Zero confirmed items must not lock move progress or drop move state.
      if (state.move && state.several && !prior && added.length) {
        state.move.split = added;
        state.rows = chosen;
        state.fallback = undefined;
      } else if (prior) {
        prior.push(...added);
      }
      const split = state.move?.split, made = split ?? added;
      const left = (split ? state.rows : chosen).filter(row => !row.keep || row.error);
      // Edits dismiss cards and their undo tokens. Keep the receipts together until completion or departure.
      if (split && signal.aborted) release();
      else if (made.length && (!split || !left.length)) announce(made, await replaceOriginal());
      state.saving = false;
      if (!left.length) { close("focus"); return; }
      if (made.length) { state.rows = left; state.fallback = undefined; }
      if (signal.aborted) {
        release();
        const failed = chosen.filter(row => row.error);
        if (failed.length) unmade(failed, failed[0]!.error);
      } else ui.draw();
    } catch (error) {
      state.saving = false;
      if (signal.aborted) { release(); unmade(chosen, error); return; }
      say(error); ui.draw();
    }
  }
  async function put(target: Target) {
    if (state.saving || !focus) return;
    state.saving = true; state.failure = ""; ui.draw();
    try {
      const added = await api.put(focus, target);
      const notice = await replaceOriginal();
      state.saving = false;
      request.done({ title: uiText.text("workbench.context-bus.done-verb", { verb: target.verb }),
        detail: [target.title, notice].filter(Boolean).join(" · "), made: [added] });
      close("focus");
    } catch (error) {
      state.saving = false;
      if (signal.aborted) { release(); request.failed(uiText.text("workbench.make.not-made", { what: target.title }), error); return; }
      say(error); ui.draw();
    }
  }
  function find(query: string) {
    clearTimeout(state.findTimer); state.finding?.abort();
    const now = state.seek;
    if (!now) return;
    now.query = query;
    if (!query.trim()) { now.found = undefined; state.failure = ""; ui.list(); return; }
    const turn = state.finding = new AbortController(), current = () => state.seek === now && !turn.signal.aborted && !signal.aborted;
    const search = () => void now.ask(query.trim(), turn.signal).then(found => {
      if (!current()) return;
      now.found = found; state.failure = ""; ui.list();
      if (found.indexing && !found.targets.length) state.findTimer = setTimeout(search, 1_000);
    }, error => { if (current()) { say(error); ui.list(); } });
    state.findTimer = setTimeout(search, 180);
  }
  const look = (next: MakeSeek) => { state.seek = next; state.failure = ""; ui.draw(); panel.querySelector<HTMLElement>("[data-make-find]")?.focus(); };
  const pick = (at: number, item: ContextualDraftField) => look({
    label: uiText.text("workbench.make.find-any"), hint: "", query: "", ask: (query, stopSeek) => api.references([item.item_kind!], query, stopSeek),
    take(target) {
      const row = state.rows[at];
      if (row) { row.values[item.field] = target.subject.id; row.names[item.field] = target.title; row.touched.add(item.field); state.mine = true; }
      state.seek = undefined; ui.draw(); ui.aim();
    },
  });
  function go(key: string, owner?: MakeState["named"]) {
    if (state.move?.split) release();
    state.choice = key; state.named = owner; state.several = false; state.chosenOff = undefined;
    void draft();
  }
  async function turnOn() {
    const place = state.chosenOff;
    if (!place || state.saving) return;
    state.saving = true; state.failure = ""; ui.draw();
    try {
      await enablePlugin(space, place.plugin);
      state.off = state.off.filter(item => item !== place); state.saving = false;
      go("", { intake_id: place.intake, plugin_id: place.plugin });
    } catch (error) { state.saving = false; say(error); ui.draw(); }
  }
  return { stop, draft, again, make, release, put, find, look, pick, go, turnOn };
}

function bindMakePanelEvents(
  panel: HTMLElement,
  state: MakeState,
  ime: ReturnType<typeof createImeGuard>,
  signal: AbortSignal,
  ui: ReturnType<typeof createMakeDrawer>,
  ops: ReturnType<typeof createMakeOperations>,
  acts: Record<string, (control: HTMLElement) => void>,
  close: (back?: "selection" | "focus" | false) => void,
): void {
  panel.addEventListener("pointerdown", () => { state.pressing = true; }, { signal });
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => { setTimeout(() => { state.pressing = false; }); ui.settle(); }, { signal });
  panel.addEventListener("click", () => { state.pressing = false; }, { signal, capture: true });
  panel.addEventListener("click", event => {
    if (state.saving) return;
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-make]") : null;
    if (control && !(control as HTMLButtonElement).disabled) acts[control.dataset.make!]?.(control);
  }, { signal });
  panel.addEventListener("input", event => {
    const control = event.target as HTMLInputElement;
    if (control.matches("[data-make-find]")) { ops.find(control.value); return; }
    if (control.matches("[data-make-say]")) {
      state.said = control.value; state.wrote = undefined;
      if (state.rows.length || state.drafting || state.failure) { ops.stop(); state.rows = []; state.failure = ""; state.fallback = undefined; ui.draw(); }
      else for (const start of panel.querySelectorAll<HTMLButtonElement>("[data-make=draft]")) start.disabled = !state.said.trim();
      return;
    }
    const row = state.rows[Number(control.dataset.row)];
    if (!row) return;
    state.mine = true;
    if (control.dataset.keep !== undefined) row.keep = control.checked;
    else if (control.dataset.field) { row.values[control.dataset.field] = control.value; row.touched.add(control.dataset.field); if (row.moved === control.dataset.field) row.moved = undefined; restandNeed(control, row, row.draft.form.find(item => item.field === control.dataset.field)!); }
    ui.updateFoot();
  }, { signal });
  panel.addEventListener("change", event => {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    if (state.saving || !control.matches("[data-make-rest]") || !control.value) return;
    if (!control.value.startsWith("off:")) { ops.go(control.value); return; }
    if (state.move?.split) ops.release();
    state.chosenOff = state.off.find(item => "off:" + item.plugin === control.value);
    if (state.rows.length === 1) state.wrote = also(state.wrote, wroteIn(state.rows[0]!));
    ops.stop(); state.rows = []; state.failure = ""; ui.draw();
  }, { signal });
  panel.addEventListener("focusout", ui.settle, { signal });
  panel.addEventListener("compositionstart", () => ime.start(), { signal });
  panel.addEventListener("compositionend", event => { ime.ended(event.timeStamp); ui.settle(); }, { signal });
  panel.addEventListener("keydown", event => {
    // A key that belongs to the words being composed (Enter, Escape, arrows in the candidate list) is not for the panel.
    if (ime.isActive(event)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (state.saving) return; if (state.seek) acts.back!(panel); else close(); return; }
    const control = event.target as HTMLElement;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [...panel.querySelectorAll<HTMLElement>("[data-make-find], [data-make=take]")], at = items.indexOf(control);
      if (at >= 0) { event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]!.focus(); }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || !control.matches("input:not([type=checkbox])")) return;
    event.preventDefault();
    if (control.matches("[data-make-say]") && !state.rows.length) { if (state.said.trim()) void ops.draft(); }
    else if (control.matches("[data-make-find]")) panel.querySelector<HTMLElement>("[data-make=take]")?.focus();
    else void ops.make();
  }, { signal });
  // A press elsewhere puts it away without taking the focus back from where the person went.
  document.addEventListener("pointerdown", event => { if (!state.saving && !event.composedPath().includes(panel) && !(event.target instanceof Element && event.target.closest(".mw-menu, .mw-calendar"))) close(false); }, { signal, capture: true });
  window.addEventListener("blur", () => setTimeout(() => { if (!state.saving && document.activeElement?.tagName === "IFRAME") close(false); }), { signal });
  addEventListener("resize", ui.place, { signal });
  document.addEventListener("scroll", event => { if (!(event.target instanceof Node && panel.contains(event.target))) ui.place(); }, { signal, capture: true });
  document.addEventListener("molis-work:place-changed", () => close(false), { signal });
}

let closeOpen: (() => void) | undefined;

function open(request: MakeRequest): void {
  closeOpen?.();
  const { api, from } = request, focus = "focus" in from ? from.focus : undefined, page = "focus" in from ? undefined : from;
  const lifetime = new AbortController(), { signal } = lifetime;
  const panel = document.createElement("section");
  panel.className = "mw-make";
  panel.setAttribute("role", "dialog");
  panel.tabIndex = -1;
  panel.setAttribute("aria-label", uiText.text("workbench.make.label"));
  const space = document.body.dataset.projectId ?? "";

  const state: MakeState = {
    choice: "focus" in from ? from.key : "",
    named: page && { intake_id: page.intake_id, plugin_id: page.plugin_id },
    said: page?.text ?? "",
    rows: [], several: false, drafting: undefined, read: undefined,
    destinations: [], off: [], chosenOff: undefined, fallback: undefined, failure: "", saving: false, seek: undefined,
    wrote: request.wrote, move: request.instead ? { original: request.instead } : undefined, mine: false, pressing: false, owed: false, parked: "",
    finding: undefined, findTimer: undefined,
  };
  const close = (back: "selection" | "focus" | false = "selection") => {
    if (signal.aborted) return;
    ops.stop(); clearTimeout(state.findTimer); state.finding?.abort(); lifetime.abort(); panel.remove(); closeOpen = undefined;
    // One being saved answers for itself when it comes back.
    if (!state.saving) ops.release();
    request.back(back);
  };
  closeOpen = () => close(false);
  const ime = createImeGuard();
  const ui = createMakeDrawer(panel, request, state, ime, signal, Boolean(focus), Boolean(page));
  const ops = createMakeOperations(request, panel, state, signal, space, ui, close);
  const acts: Record<string, (control: HTMLElement) => void> = {
    make: () => void ops.make(),
    again: ops.again,
    draft: () => void ops.draft(),
    split: () => { state.several = true; void ops.draft(); },
    one: () => ops.go(state.choice, state.named),
    attach: () => ops.look({ label: uiText.text("workbench.make.find"), hint: uiText.text("workbench.make.find-hint"), query: "",
      ask: (query, stopSeek) => api.find(focus!, query, stopSeek), take: target => void ops.put(target) }),
    pick: control => { const at = Number(control.dataset.row), item = state.rows[at]?.draft.form.find(entry => entry.field === control.dataset.field); if (item) ops.pick(at, item); },
    back: () => { state.seek = undefined; state.failure = ""; ui.draw(); ui.aim(); },
    to: control => { if (!state.several || control.getAttribute("aria-pressed") !== "true") ops.go(control.dataset.key!); },
    take: control => { const target = state.seek?.found?.targets[Number(control.dataset.at)]; if (target) state.seek!.take(target); },
    models: () => { close(false); document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: "/settings/models" } })); },
    "turn-on": () => void ops.turnOn(),
  };
  bindMakePanelEvents(panel, state, ime, signal, ui, ops, acts, close);

  document.body.append(panel);
  if (page && !state.said.trim()) { ui.draw(); ui.aim(); }
  else void ops.draft();
  if (focus && space) void spacePlugins(space, signal).then(member => {
    if (!member) return;
    const on = new Set(member.plugins), names = readClientPluginTitles(document);
    state.off = readClientPluginDirectory(document).flatMap(({ id, sentence_intake: intake }) => intake && !on.has(id) ? [{ plugin: id, intake, name: names[id] ?? id }] : []);
    if (state.off.length && !signal.aborted) ui.drawLater();
  }).catch(() => undefined);
}

document.adoptedStyleSheets = [...document.adoptedStyleSheets, (() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(MAKE_STYLES); return sheet; })()];
globalThis.molisWorkMake = { open };
