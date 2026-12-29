import type { EditorView } from "prosemirror-view";
import { composing, placeOverlay, statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FloatingAnchor } from "@molis-ai/molis-work-plugin-sdk/browser";
import { actions, applyPagesActions, dsIcon, keepFocus, openEditorComment, overlayRoot, ownPagesTransient, t } from "./editor-ui.js";
import type { PagesCommandPreset, PagesEditorMountOptions } from "./editor-ui.js";
import { applyToPagesFrozen, freezePagesFocus, pagesRangeText, readPagesFocus, releasePagesFrozen, resolvePagesFrozen } from "./focus.js";
import { fieldText } from "./whole-characters.js";
import type { Node } from "prosemirror-model";
import { runBlockCommand } from "./editor-block-menu.js";
import { blockPos, linkAt, setCalloutStyle, setComment, setLink, setTone, toneAt } from "./commands.js";
import { PAGES_CALLOUT_ICONS, PAGES_TONES, calloutIconFor, safePagesCalloutTone, safePagesHref } from "./schema-attrs.js";
import type { PagesAiResult } from "./schema-attrs.js";
import { TextSelection } from "prosemirror-state";
import { applyProofreadToTransaction, proofreadSourceText } from "./proofread.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { editorRoom } from "./realtime-room.js";

/**
 * The editor's popup: a selection's form or result. The context toolbar draws it under itself when it can
 * (`docked`); otherwise it sits in the stage. A writing request keeps its range frozen (`token`) while the popup
 * is open; closing the popup any way lets it go.
 */
export function createEditorPopup(options: PagesEditorMountOptions) {
  const pop = document.createElement("div");
  pop.className = "pages-pop";
  pop.hidden = true;
  overlayRoot().append(pop);

  let view!: EditorView;
  const state = { token: null as string | null, request: 0, aiRequest: null as AbortController | null, docked: false };
  let placement: { anchor: FloatingAnchor; mode: "above" | "below" } | undefined;
  const reflow = () => { if (!pop.hidden && !state.docked && placement) placeOverlay(pop, placement.anchor, placement.mode); };
  const backToStage = () => {
    const stage = overlayRoot();
    if (pop.parentElement !== stage) stage.append(pop);
  };
  const clearPop = (fromPanel = false) => {
    const restoreFocus = pop.contains(document.activeElement);
    pop.hidden = true;
    pop.replaceChildren();
    state.request += 1;
    state.aiRequest?.abort();
    state.aiRequest = null;
    placement = undefined;
    if (state.token) { releasePagesFrozen(view, state.token); state.token = null; }
    if (state.docked) { state.docked = false; pop.classList.remove("is-docked"); if (!fromPanel) options.openPanel?.({ node: null }); }
    backToStage();
    if (restoreFocus) view.focus();
  };
  let end: (fromPanel?: boolean) => void = clearPop;
  const hidePop = (fromPanel?: boolean) => end(fromPanel);
  const showPop = () => {
    hidePop();
    let fromPanel = false;
    window.addEventListener("resize", reflow);
    const stop = ownPagesTransient(view, () => { window.removeEventListener("resize", reflow); clearPop(fromPanel); });
    end = (panel = false) => { fromPanel = panel; stop(); };
    pop.hidden = false;
  };
  const anchorPop = (from: number, to: number) => {
    const token = crypto.randomUUID(); state.token = token; freezePagesFocus(view, token, { from, to }, true);
    return () => state.token === token && !view.isDestroyed ? resolvePagesFrozen(view, token) : null;
  };
  // `keep`: a result the person is waiting for stays where it is when they select something else.
  const placePop = (anchor: FloatingAnchor, mode: "above" | "below", label: string, keep = false) => {
    pop.hidden = false;
    state.docked = Boolean(options.openPanel?.({ node: pop, label, keep, onClose: () => hidePop(true) }));
    pop.classList.toggle("is-docked", state.docked);
    placement = { anchor, mode };
    reflow();
  };
  // A form that belongs to a block, not to a selection, takes the popup back to the stage.
  const reclaimPop = () => {
    if (!state.docked) return;
    state.docked = false;
    options.openPanel?.({ node: null });
    pop.classList.remove("is-docked");
    backToStage();
  };

  return { pop, state, showPop, hidePop, anchorPop, placePop, reclaimPop, mounted: (editor: EditorView) => { view = editor; } };
}

export type EditorPopup = ReturnType<typeof createEditorPopup>;

function applyComment(view: EditorView, from: number, to: number, text: string, id?: string): void {
  const body = text.trim();
  const nextId = id || (body ? crypto.randomUUID() : "");
  setComment(from, to, text, nextId)(view.state, view.dispatch.bind(view));
  view.focus();
}

function fillCalloutStyle(pop: HTMLElement, view: EditorView, at: () => ReturnType<typeof resolvePagesFrozen>, node: Node, anchor: HTMLElement, translate: PagesEditorMountOptions["translate"], hidePop: () => void): void {
  const choice = (className: string, on: boolean, name: string, style: Parameters<typeof setCalloutStyle>[1]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className + (on ? " is-on" : "");
    const label = t(translate, name);
    button.setAttribute("aria-label", label);
    button.title = label;
    button.addEventListener("mousedown", keepFocus);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      const target = at(); if (!target?.intact) return;
      runBlockCommand(view, setCalloutStyle(target.from, style));
      hidePop();
    });
    return button;
  };
  const iconHead = document.createElement("p");
  iconHead.className = "pages-menu-label";
  iconHead.textContent = t(translate, "pages.editor.icon");
  const grid = document.createElement("div");
  grid.className = "pages-icon-grid";
  const currentIcon = calloutIconFor(node.attrs.icon, node.attrs.tone);
  PAGES_CALLOUT_ICONS.forEach((item) => {
    const button = choice("pages-icon-pick", currentIcon === item.id, item.label, { icon: item.id });
    button.innerHTML = dsIcon(item.id);
    grid.append(button);
  });

  const toneHead = document.createElement("p");
  toneHead.className = "pages-menu-label";
  toneHead.textContent = t(translate, "pages.editor.color");
  const strip = document.createElement("div");
  strip.className = "pages-tone-strip";
  const currentTone = safePagesCalloutTone(node.attrs.tone);
  PAGES_TONES.forEach((tone) => {
    const button = choice("pages-tone", currentTone === tone.id, tone.label, { tone: tone.id });
    button.dataset.pagesTone = tone.id;
    strip.append(button);
  });

  pop.append(iconHead, grid, toneHead, strip);
  placeOverlay(pop, anchor.getBoundingClientRect(), "below");
}

/** The forms that belong to a block: its note, the colors of a selection, a callout's icon and tone. */
export function createBlockForms(popup: EditorPopup, options: PagesEditorMountOptions) {
  const { pop, showPop, hidePop, anchorPop, placePop, reclaimPop } = popup;

  const openNote = (view: EditorView, index: number) => {
    reclaimPop();
    const node = view.state.doc.child(index);
    const pos = blockPos(view.state.doc, index);
    showPop();
    const anchor = anchorPop(pos, pos + node.nodeSize);
    const area = document.createElement("textarea");
    area.className = "mw-input";
    area.rows = 4;
    area.placeholder = t(options.translate, "pages.comments.notes");
    const original = String(node.attrs.note || "");
    area.value = original;
    pop.append(area);
    pop.append(actions(options.translate, () => {
      const at = anchor(); if (!at?.intact) return;
      view.dispatch(view.state.tr.setNodeMarkup(at.from, undefined, { ...view.state.doc.nodeAt(at.from)?.attrs, note: fieldText(area.value, original).trim() }));
      hidePop();
    }, hidePop));
    placeOverlay(pop, view.coordsAtPos(pos + 1), "above");
    area.focus();
  };

  const openTone = (view: EditorView) => {
    showPop();
    const rows: Array<{ kind: "font_color" | "highlight"; label: string }> = [
      { kind: "font_color", label: t(options.translate, "pages.editor.text-color") },
      { kind: "highlight", label: t(options.translate, "pages.editor.background") },
    ];
    rows.forEach(({ kind, label }) => {
      const current = toneAt(view.state, kind);
      const head = document.createElement("p");
      head.className = "pages-menu-label";
      head.textContent = label;
      const strip = document.createElement("div");
      strip.className = "pages-tone-strip";
      const swatch = (tone: string, name: string) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pages-tone" + (current === tone ? " is-on" : "");
        button.dataset.pagesTone = tone || "none";
        button.dataset.pagesToneKind = kind;
        button.setAttribute("aria-label", name);
        button.title = name;
        strip.append(button);
      };
      swatch("", t(options.translate, "pages.editor.default"));
      PAGES_TONES.forEach((tone) => swatch(tone.id, t(options.translate, tone.label)));
      strip.addEventListener("mousedown", keepFocus);
      strip.addEventListener("click", (event) => {
        const button = (event.target as HTMLElement).closest<HTMLElement>("[data-pages-tone]");
        if (!button) return;
        event.preventDefault();
        const tone = button.dataset.pagesTone === "none" ? "" : String(button.dataset.pagesTone);
        runBlockCommand(view, setTone(kind, tone));
        hidePop();
      });
      pop.append(head, strip);
    });
    placePop(view.coordsAtPos(view.state.selection.from), "below", t(options.translate, "pages.editor.color"));
  };

  const openCalloutStyle = (view: EditorView, pos: number, anchor: HTMLElement) => {
    const node = view.state.doc.nodeAt(pos);
    if (!node) return;
    reclaimPop();
    showPop();
    fillCalloutStyle(pop, view, anchorPop(pos, pos + node.nodeSize), node, anchor, options.translate, hidePop);
  };

  return { openNote, openTone, openCalloutStyle };
}

/** The forms that belong to a selection of text: a link's address and a comment. */
export function createTextForms(popup: EditorPopup, options: PagesEditorMountOptions) {
  const { pop, showPop, hidePop, anchorPop, placePop } = popup;

  const openComment = (view: EditorView) => openEditorComment(view, { onComment: options.onComment,
    pop, showPop, anchorPop, translate: options.translate, actions, hidePop: () => hidePop(), applyComment, placePop });

  const openLink = (view: EditorView) => {
    const found = linkAt(view.state.doc, view.state.selection);
    if (!found) return;
    showPop();
    const anchor = anchorPop(found.from, found.to);
    const field = document.createElement("input");
    field.className = "mw-input";
    field.type = "url";
    field.setAttribute("aria-label", t(options.translate, "pages.editor.link"));
    field.placeholder = "https://";
    field.value = found.href;
    const error = document.createElement("p");
    error.className = "pages-pop-error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const commit = () => {
      const at = anchor(); if (!at?.intact) return;
      if (field.value.trim() && !safePagesHref(field.value)) {
        error.textContent = t(options.translate, "pages.editor.enter-a-valid-link-such-as-https-example-com");
        error.hidden = false;
        field.setAttribute("aria-invalid", "true");
        field.focus();
        return;
      }
      runBlockCommand(view, setLink(at.from, at.to, field.value));
      hidePop();
    };
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || composing(event)) return;
      event.preventDefault();
      commit();
    });
    pop.append(field, error);
    const row = actions(options.translate, commit, hidePop);
    if (found.href) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mw-btn mw-btn--ghost";
      remove.textContent = t(options.translate, "pages.editor.remove-link");
      remove.addEventListener("click", () => {
        const at = anchor(); if (!at?.intact) return;
        runBlockCommand(view, setLink(at.from, at.to, ""));
        hidePop();
      });
      row.prepend(remove);
    }
    pop.append(row);
    placePop(view.coordsAtPos(found.from), "below", t(options.translate, "pages.editor.link"));
    field.focus();
    field.select();
  };

  return { openComment, openLink };
}

/** One line under the candidate's lead: a fact about the answer the person sees before applying it. */
const remark = (marker: string, text: string) => {
  const line = document.createElement("p");
  line.dataset[marker] = "";
  line.textContent = text;
  return line;
};

/** The whole document for a writing command: each paragraph, list item and table cell on its own, with its line breaks and the documents it names. */
const docPlainText = (doc: Node): string => pagesRangeText(doc, 0, doc.content.size, "\n\n").trim();

/** A writing request and the candidate it brings back, shown in the editor's popup. */
export function createEditorAi(popup: EditorPopup, options: PagesEditorMountOptions) {
  const { pop, state, showPop, hidePop, placePop } = popup;

  // The candidate goes to the range the person asked about, frozen when they asked; if that text changed while the
  // model was working, nothing is written anywhere (specs/archive/contextual-interaction §3.4, AC-C04/C05).
  const showCandidate = (view: EditorView, command: string, result: Pick<PagesAiResult, "text" | "not_shorter" | "items" | "json_invalid" | "truncated">, token: string | null, mode: "replace" | "insert_after", okLabel?: string) => {
    const request = state.request, current = () => state.request === request;
    let saving = false, submission: { input: { title: string; text: string; request_id: string }; uncertain: boolean } | undefined;
    pop.hidden = false;
    pop.replaceChildren();
    const lead = document.createElement("p");
    lead.textContent = t(options.translate, "pages.editor.draft");
    const area = document.createElement("textarea");
    area.className = "mw-input";
    area.rows = 8;
    area.value = result.text;
    pop.append(lead);
    // A “更短” rewrite that is not shorter is still offered: the person sees that and decides.
    if (result.not_shorter) pop.append(remark("pagesNotShorter", t(options.translate, "pages.editor.not-shorter")));
    // Cut short at the model's output limit: the platform's one sentence, never read as a format error (104-1b).
    if (result.truncated) pop.append(remark("pagesTruncated", t(options.translate, "common.model.answer-truncated")));
    else if (command === "actions" && result.json_invalid) pop.append(remark("pagesUnlisted", t(options.translate, "pages.editor.actions-unlisted")));
    // Action items come back as the model's list; the person edits, clears or keeps each before any task is made.
    const items = command === "actions" && result.items ? result.items.map(item => {
      const field = document.createElement("textarea");
      field.rows = 1; field.dataset.fit = "";
      field.className = "mw-input"; field.value = item; field.setAttribute("aria-label", t(options.translate, "pages.editor.action-item"));
      return field;
    }) : undefined;
    if (items) {
      const list = document.createElement("ol");
      list.className = "pages-ai-items";
      list.append(...items.map(field => { const row = document.createElement("li"); row.append(field); return row; }));
      pop.append(list);
    } else pop.append(area);
    const refuse = () => {
      lead.textContent = t(options.translate, "pages.editor.this-content-changed-while-waiting-so-nothing-was-written");
      lead.className = "pages-pop-error";
    };
    const dismiss = () => { if (token) releasePagesFrozen(view, token); hidePop(); };
    const controls = actions(options.translate, async () => {
      const session = editorRoom(view);
      if (!current() || saving) return;
      if (session && !session.canUseAi) {
        lead.textContent = t(options.translate, "pages.realtime.ai-unavailable");
        return;
      }
      if (command === "translate_new") {
        if (!options.onCreateFromAi) return;
        const attempt = submission ??= { input: { title: t(options.translate, "pages.editor.translation"), text: fieldText(area.value, result.text), request_id: crypto.randomUUID() }, uncertain: false };
        saving = true; area.readOnly = true; save.disabled = true;
        lead.className = ""; lead.textContent = t(options.translate, "pages.status.saving");
        try {
          const created = await options.onCreateFromAi(attempt.input, current);
          if (created === false && current()) {
            if (!attempt.uncertain) submission = undefined;
            lead.textContent = t(options.translate, "pages.editor.draft");
            return;
          }
          if (current()) hidePop();
        } catch (error) {
          if (!current()) return;
          // A definite input refusal can be edited. Otherwise retry the frozen request: its write may have committed.
          const status = statusOf(error);
          if (!attempt.uncertain && stepOf(error) !== "check_result" && status !== undefined && [400, 404, 413].includes(status)) submission = undefined;
          else attempt.uncertain = true;
          lead.className = "pages-pop-error";
          molisWorkRequest.show(lead, error, submission ? t(options.translate, "pages.editor.save-unconfirmed") : t(options.translate, "pages.error.save"));
          save.textContent = t(options.translate, "pages.action.retry");
        } finally {
          saving = false;
          if (current()) { save.disabled = false; area.readOnly = Boolean(submission); }
        }
        return;
      }
      const applyCandidate = () => {
        if (!token) { refuse(); return; }
        if (command === "proofread") {
          const at = resolvePagesFrozen(view, token);
          if (!at?.intact) { refuse(); return; }
          const tr = view.state.tr;
          const applied = applyProofreadToTransaction(tr, area.value, at);
          if (!applied.ok) {
            lead.textContent = t(options.translate, "pages.editor.proofread-structure-mismatch");
            lead.className = "pages-pop-error";
            return;
          }
          if (applied.changed) view.dispatch(tr.scrollIntoView());
          releasePagesFrozen(view, token);
        } else if (items) {
          // What the person typed is kept as typed; only an item they cleared is left out.
          const kept = items.map((field, index) => fieldText(field.value, result.items![index]!)).filter(value => value.trim());
          if (!kept.length) { hidePop(); return; }
          if (!applyPagesActions(view, token, kept, mode)) { refuse(); return; }
        } else {
          const applied = applyToPagesFrozen(view, token, area.value, mode);
          if (!applied.ok) { refuse(); return; }
          // The caret goes to the end of what was written, with nothing selected: the format bar does not come back
          // where the popup was, so a second click (a double click, say) cannot land on it.
          const end = Math.min(applied.to, view.state.doc.content.size);
          view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(end), -1)));
        }
        hidePop();
      };
      if (!session) applyCandidate();
      else {
        session.aiWriting = true;
        session.aiPresence(true);
        try { applyCandidate(); }
        finally { session.aiWriting = false; session.aiPresence(false); }
      }
    }, dismiss, command === "translate_new" ? "pages.editor.save-as-a-new-page" : okLabel);
    const save = controls.querySelector<HTMLButtonElement>(".mw-btn--primary")!;
    pop.append(controls);
    placePop(view.coordsAtPos((token ? resolvePagesFrozen(view, token)?.from : undefined) ?? view.state.selection.from), "below", t(options.translate, "pages.editor.draft"), true);
  };

  const runAiCommand = async (view: EditorView, command: string, style?: string, preset?: PagesCommandPreset) => {
    const session = editorRoom(view);
    if (!options.runAi) return;
    if (session && !session.canUseAi) {
      showPop();
      pop.textContent = t(options.translate, "pages.realtime.ai-unavailable");
      placePop(view.coordsAtPos(view.state.selection.from), "below", t(options.translate, "pages.editor.write"));
      return;
    }
    // From the bar: the range is what the reported focus covered, and only while that is still the focus.
    let range: { from: number; to: number } | undefined;
    let block = false;
    // A whole-document action (整篇) acts on all of the current text, whatever is selected; nothing to have changed.
    const wholeDoc = preset?.scope === "object";
    if (wholeDoc) range = { from: 0, to: view.state.doc.content.size };
    else if (preset?.localId !== undefined) {
      const focus = readPagesFocus(view.state);
      if (!focus || focus.local_id !== preset.localId) {
        showPop();
        pop.innerHTML = `<p class="pages-pop-error">${escapeHtml(t(options.translate, "pages.editor.what-you-had-selected-has-changed-select-it-again"))}</p>`;
        placePop(view.coordsAtPos(view.state.selection.from), "below", t(options.translate, "pages.editor.write"));
        return;
      }
      // A comparison acts on the part selected last; the part set aside stays as it is.
      block = focus.granularity === "block";
      const parts = focus.activity === "comparing" ? focus.targets.slice(-1) : focus.targets;
      range = { from: Math.min(...parts.map(part => Math.min(part.anchor, part.head))), to: Math.max(...parts.map(part => Math.max(part.anchor, part.head))) };
    }
    const whole = command === "translate_new" || command === "proofread";
    // Preparing a whole-document action can take time. Keep the document as it was when the person chose it.
    const { doc, selection } = view.state;
    const { from, to } = range ?? selection;
    const selected = pagesRangeText(doc, from, to);
    const empty = !selected.trim();
    const text = command === "proofread" ? proofreadSourceText(doc)
      : whole || empty || wholeDoc ? docPlainText(doc) : selected;
    if (command === "proofread" && !text.trim()) {
      showPop();
      pop.innerHTML = `<p class="pages-pop-error">${escapeHtml(t(options.translate, "pages.editor.proofread-no-text"))}</p>`;
      placePop(view.coordsAtPos(range?.from ?? view.state.selection.from), "below", preset?.title || t(options.translate, "pages.editor.write"));
      return;
    }
    // Only proofreading rewrites the whole document. With nothing selected, the other commands read the whole
    // document but place their result after the paragraph the caret was in, as the menu always did at the caret.
    showPop();
    const tokenId = crypto.randomUUID();
    // A blank paragraph has no text range. Track its caret too, so a later selection is never overwritten.
    const caret = view.state.selection.empty && !range && !view.state.selection.$from.parent.content.size;
    const token = command === "translate_new" ? null
      : (command === "proofread" ? freezePagesFocus(view, tokenId, { from: 0, to: view.state.doc.content.size }) : freezePagesFocus(view, tokenId, range, caret))?.token ?? null;
    const mode = preset?.mode ?? (empty && command !== "proofread" ? "insert_after" : "replace");
    if (state.token && state.token !== token) releasePagesFrozen(view, state.token);
    state.token = token;
    const request = ++state.request;
    const controller = new AbortController();
    const { signal } = controller;
    state.aiRequest = controller;
    const working = wholeDoc || whole || (empty && !range) ? t(options.translate, "pages.editor.working-document")
      : block ? t(options.translate, "pages.editor.working-block") : t(options.translate, "pages.editor.working-selection");
    pop.innerHTML = `<p>${escapeHtml((preset?.title ? preset.title + " · " : "") + working)}</p>`;
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "mw-btn mw-btn--secondary";
    cancel.dataset.pagesAiCancel = "";
    cancel.textContent = t(options.translate, "pages.action.cancel");
    cancel.addEventListener("click", () => hidePop());
    pop.append(cancel);
    // Started from outside the editor (the context toolbar): the popup opens under the toolbar, or at the frozen range when there is none.
    if (preset) placePop(view.coordsAtPos(range?.from ?? view.state.selection.from), "below", preset.title || t(options.translate, "pages.editor.write"), true);
    try {
      // The exact command may come from the offer the Host prepared for this very selection.
      const actual: { command: string; style?: string; text?: string } = preset?.prepare ? await preset.prepare() : { command, style };
      if (request !== state.request) return;
      if (session && !session.canUseAi) throw new Error(t(options.translate, "pages.realtime.ai-unavailable"));
      const runText = actual.command === "proofread" ? proofreadSourceText(doc)
        : wholeDoc ? text : actual.text ?? text;
      if (actual.command === "proofread" && !runText.trim()) {
        if (token) { releasePagesFrozen(view, token); if (state.token === token) state.token = null; }
        pop.innerHTML = `<p class="pages-pop-error">${escapeHtml(t(options.translate, "pages.editor.proofread-no-text"))}</p>`;
        placePop(view.coordsAtPos(range?.from ?? view.state.selection.from), "below", preset?.title || t(options.translate, "pages.editor.write"));
        return;
      }
      const clearPresence = () => session?.aiPresence(false);
      session?.aiPresence(true);
      signal.addEventListener("abort", clearPresence, { once: true });
      try {
        const result = await options.runAi({ command: actual.command, text: runText, style: actual.style }, signal);
        // Closed or replaced while the model worked: this result is no longer wanted.
        if (request !== state.request) return;
        showCandidate(view, actual.command, result, token, mode, preset?.okLabel);
      } finally {
        signal.removeEventListener("abort", clearPresence);
        if (!signal.aborted) clearPresence();
      }
    } catch (error) {
      if (token) releasePagesFrozen(view, token);
      if (request !== state.request) return;
      const problem = document.createElement("p");
      problem.className = "pages-pop-error";
      molisWorkRequest.show(problem, error, t(options.translate, "pages.editor.could-not-write"));
      pop.replaceChildren(problem);
    } finally {
      if (state.aiRequest === controller) state.aiRequest = null;
    }
  };

  return { runAiCommand };
}
