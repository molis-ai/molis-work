import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Node } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import { SURFACE_LANDING_AT_EVENT, type ContextActionChosen, type SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import { placeOverlay, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { headingPath, pagesRangeText } from "./focus.js";
import { landingLines, wholeEnds } from "./whole-characters.js";

/**
 * Pages as the landing on the left (specs/context-program §3.4, §21.8 steps 3 and 5).
 *
 * - It tells the context row where something in hand would go in the open document (`molis:surface-landing`): the
 *   selection, the cursor once the person has been in the editor, else the end; with the saved version the positions
 *   belong to. Reported again whenever the document, its saving or the selection changes; none while edits are unsaved.
 * - When the person chooses to put something here (an `attach.` candidate the row hands over), it shows what will be
 *   written at that place and writes nothing itself: confirming runs the choice through the Host (`run`, bound by the row
 *   to the landing it was ranked with) and shows the saved document. If the document changed after the landing was
 *   reported, nothing is written and the person chooses the place again.
 * - When the bar asks where something would go (`molis:surface-landing-flash`: a way to put it here is hovered or focused),
 *   the landing shows itself once without covering the text: a copper line at the cursor or the end, a light background
 *   under a selection. Not again while it shows, and not at all when the person asked for less motion.
 * - While something is dragged over the document (`molis:landing-at`), it answers where letting go would put it and draws a
 *   line there. What is let go is previewed and confirmed like any other choice, at the place it was let go.
 */
const PLUGIN_ID = "94020ba8-1177-4976-a21a-f2ee58b702e2";
const AROUND = 200;

interface PagesLandingPort {
  readonly bench: HTMLElement;
  readonly signal?: AbortSignal;
  readonly view: () => EditorView | null;
  /** The open document as saved; null when nothing is open, this editor cannot show it, or edits are not saved yet. */
  readonly open: () => { readonly id: string; readonly version: number; readonly title: string } | null;
  /** Shows the document as it is now stored. */
  readonly refresh: (id: string) => Promise<unknown>;
  readonly translate: (text: string) => string;
}

interface Reported { readonly key: string; readonly doc: Node | null; readonly from: number; readonly to: number }
const NONE: Reported = { key: "", doc: null, from: 0, to: 0 };
/** What a Pages landing action is prepared with (landing-actions.ts), as far as the preview shows it. */
type Prepared = { id?: string; expected_version?: number; anchor?: number; head?: number; text?: string; source?: { title?: string }; object?: { title?: string } } | undefined;

const landingOf = (doc: Node, open: { readonly id: string; readonly version: number; readonly title: string }, position: "selection" | "cursor" | "end", from: number, to: number) => ({
  pane_id: "", plugin_id: PLUGIN_ID, object: { kind: "pages_document", id: open.id, title: open.title }, position, version: open.version,
  targets: [{ kind: "text_range" as const, role: "paragraph" as const, text: position === "selection" ? pagesRangeText(doc, from, to) : "", anchor: from, head: to }],
  surroundings: { heading_path: headingPath(doc, from), before: wholeEnds(pagesRangeText(doc, Math.max(0, from - AROUND), from).slice(-AROUND)), after: wholeEnds(pagesRangeText(doc, to, Math.min(doc.content.size, to + AROUND)).slice(0, AROUND)) },
});

export function mountPagesLanding(port: PagesLandingPort): { report(): void } {
  const options = port.signal ? { signal: port.signal } : undefined;
  let pop: { box: HTMLElement; id: string; view: EditorView } | null = null;
  const close = () => { pop?.box.remove(); pop = null; };
  let touched = "";
  let shown = NONE;
  /** Where the last drag over the document would have landed; the choice made by letting go names it by its position, as long as this is still its text. */
  let aimed = NONE;
  const send = (detail: unknown) => port.bench.dispatchEvent(new CustomEvent("molis:surface-landing", { bubbles: true, detail }));
  const report = (reclaim = false) => {
    const view = port.view(), open = port.open();
    if (port.signal?.aborted) return;
    if (pop && (pop.id !== open?.id || pop.view !== view)) close();
    if (!view || !open) { if (shown.key) { shown = NONE; send(null); } return; }
    if (view.hasFocus()) touched = open.id;
    const { doc, selection } = view.state;
    const position = !selection.empty ? "selection" : touched === open.id ? "cursor" : "end";
    const from = position === "end" ? doc.content.size : selection.from, to = position === "selection" ? selection.to : from;
    const key = [open.id, open.version, open.title, position, from, to].join(" ");
    if (!reclaim && key === shown.key && doc.eq(shown.doc ?? doc)) { shown = { ...shown, doc }; return; }
    shown = { key, doc, from, to };
    send(landingOf(doc, open, position, from, to));
  };

  // Focusing the same caret can switch the active pane without a selection transaction.
  port.bench.addEventListener("focusin", event => {
    const view = port.view();
    if (view && event.target === view.dom && view.hasFocus()) report(true);
  }, options);

  const preview = async (chosen: ContextActionChosen, view: EditorView, id: string) => {
    close();
    const box = document.createElement("div"), at = chosen.landing!.targets?.[0], base = aimed.doc?.eq(view.state.doc) && at?.anchor === aimed.from && at.head === aimed.to ? aimed : shown;
    pop = { box, id, view };
    const here = () => !port.signal?.aborted && pop?.box === box && port.view() === view && port.open()?.id === id;
    const current = () => here() && base.doc && view.state.doc.eq(base.doc) && port.open()?.version === chosen.landing!.version;
    box.className = "pages-pop";
    box.role = "dialog";
    box.ariaLabel = chosen.title;
    box.innerHTML = '<p role="status"></p><div class="pages-landing-preview" hidden></div><div class="pages-pop-actions"><button type="button" class="mw-btn mw-btn--ghost"></button><button type="button" class="mw-btn mw-btn--primary" hidden></button></div>';
    const lead = box.querySelector("p")!, text = box.querySelector<HTMLElement>(".pages-landing-preview")!, [cancel, ok] = [...box.querySelectorAll("button")] as [HTMLButtonElement, HTMLButtonElement];
    const fail = (error?: unknown) => {
      if (!here()) return;
      molisWorkRequest.show(lead, error, moved);
      lead.className = "pages-pop-error";
      ok.hidden = true;
    };
    const moved = uiText.text("pages.landing.moved");
    lead.textContent = uiText.text("pages.landing.preparing");
    cancel.textContent = uiText.text("pages.action.cancel");
    cancel.onclick = close;
    (port.bench.querySelector("[data-pages-stage-workspace]") ?? port.bench).append(box);
    placeOverlay(box, view.coordsAtPos(Math.min(base.from, view.state.doc.content.size)), "below");
    let input: Prepared;
    try { input = (await chosen.prepare()).input as Prepared; } catch (error) { return fail(error); }
    if (!here()) return;
    const words = input?.object ? input.object.title : input?.text;
    if (!current() || !input || input.id !== id || input.expected_version !== chosen.landing!.version || typeof words !== "string" ||
      Math.min(input.anchor!, input.head!) !== base.from || Math.max(input.anchor!, input.head!) !== base.to) return fail();
    lead.textContent = chosen.title;
    // Each paragraph as it will be written; a quote looks as Pages draws one, with where it came from under it.
    if (input.source) text.classList.add("pages-quote");
    const lines = [...landingLines(words), ...(input.source?.title ? ["— " + input.source.title] : [])];
    text.replaceChildren(...lines.map(line => Object.assign(document.createElement("p"), { textContent: line, className: input.object ? "pages-landing-link" : "" })));
    ok.textContent = uiText.text("pages.landing.put-in");
    text.hidden = ok.hidden = false;
    let attempted = false, written = false;
    ok.onclick = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      lead.className = "";
      lead.textContent = uiText.text("common.reading.working");
      try {
        if (!written) {
          // The previous reply may have been lost after a successful write. Re-read the saved version before any retry.
          if (attempted && port.open()?.id === id) await port.refresh(id);
          if (!here()) return;
          if (!current()) {
            fail();
            if (attempted) lead.textContent = uiText.text("pages.landing.changed");
            return;
          }
          attempted = true;
          await chosen.run!();
          written = true;
        }
        if (!here()) return;
        await port.refresh(id);
        if (pop?.box === box) close();
      } catch (error) {
        if (!here()) return;
        if (written) lead.textContent = uiText.text("pages.landing.refresh-failed");
        else molisWorkRequest.show(lead, error, uiText.text("pages.landing.failed"));
        lead.className = "pages-pop-error";
        ok.textContent = written ? uiText.text("pages.landing.reload") : uiText.text("pages.action.retry");
        ok.disabled = false;
        ok.focus();
      }
    };
    ok.focus();
  };

  window.addEventListener("molis:assistant-context-action-chosen", (event) => {
    const chosen = (event as CustomEvent<ContextActionChosen>).detail, view = port.view(), open = port.open();
    if (!chosen?.landing || typeof chosen.run !== "function" || chosen.landing.plugin_id !== PLUGIN_ID || !view || !open ||
      chosen.landing.object.kind !== "pages_document" || chosen.landing.object.id !== open.id) return;
    event.preventDefault();
    void preview(chosen, view, open.id);
  }, options);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && pop) close(); }, options);
  let line: HTMLElement | null = null;
  port.signal?.addEventListener("abort", () => { close(); line?.remove(); }, { once: true });
  const lineAt = (view: EditorView, pos: number, name: string) => {
    const at = view.coordsAtPos(Math.min(pos, view.state.doc.content.size)), mark = document.createElement("span");
    mark.className = name;
    mark.style.cssText = `left:${at.left - 1}px;top:${at.top}px;height:${at.bottom - at.top}px`;
    document.body.append(mark);
    return mark;
  };
  port.bench.addEventListener(SURFACE_LANDING_AT_EVENT, (event) => {
    const { point, answer } = (event as CustomEvent<SurfaceLandingAt>).detail, view = port.view(), open = port.open();
    line?.remove(); line = null;
    if (!point) return;
    if (!view || !view.dom.contains(event.target as globalThis.Node)) return;
    if (!open) return answer(null, uiText.text("pages.landing.unsaved"));
    const found = view.posAtCoords({ left: point.x, top: point.y });
    if (!found) return;
    const { doc } = view.state, pos = found.pos;
    aimed = { key: "", doc, from: pos, to: pos };
    line = lineAt(view, pos, "pages-landing-aim");
    answer(landingOf(doc, open, "cursor", pos, pos));
  }, options);
  let flashing = false;
  port.bench.addEventListener("molis:surface-landing-flash", () => {
    const view = port.view(), { key, from, to } = shown;
    if (flashing || !view || !key || isCraftStill()) return;
    flashing = true;
    let clear = () => {};
    if (from === to) {
      const mark = lineAt(view, from, "pages-landing-flash");
      clear = () => mark.remove();
    } else if (CSS.highlights) {
      const range = document.createRange(), start = view.domAtPos(from), end = view.domAtPos(to);
      range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
      const highlight = new Highlight(range);
      CSS.highlights.set("pages-landing", highlight);
      clear = () => { if (CSS.highlights.get("pages-landing") === highlight) CSS.highlights.delete("pages-landing"); };
    }
    setTimeout(() => { clear(); flashing = false; }, 640);
  }, options);
  return { report };
}
