import type { EditorView } from "prosemirror-view";
import { Fragment, type Node } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { applyPagesActions } from "./editor-transient.js";
import { paragraphNode } from "./editor-insert-menu.js";
import { applyProofreadToTransaction, proofreadSourceText } from "./proofread.js";
import { applyToPagesFrozen, freezePagesFocus, readPagesFocus, releasePagesFrozen, resolvePagesFrozen } from "./focus.js";
import type { EditorPopup } from "./editor-popup.js";
import type { PagesCommandPreset, PagesEditorMountOptions } from "./editor-types.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { editorRoom } from "./realtime-room.js";
import { t, actions } from "./editor-view-ui.js";
import type { PagesAiResult } from "./ai.js";

/** One line under the candidate's lead: a fact about the answer the person sees before applying it. */
const remark = (marker: string, text: string) => {
  const line = document.createElement("p");
  line.dataset[marker] = "";
  line.textContent = text;
  return line;
};

function replaceSelectionText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection;
  const parts = text.split(/\n{2,}/).map((part) => paragraphNode(part.trim())).filter((node) => node.textContent);
  const content = parts.length ? Fragment.from(parts) : Fragment.from(paragraphNode(text));
  const tr = view.state.tr.replaceWith(from, to, content);
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function docPlainText(doc: Node): string {
  const lines: string[] = [];
  doc.forEach((node) => {
    const text = node.textContent.trim();
    if (text) lines.push(text);
  });
  return lines.join("\n\n");
}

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
      const field = document.createElement("input");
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
        submission ??= { input: { title: t(options.translate, "pages.editor.translation"), text: area.value, request_id: crypto.randomUUID() }, uncertain: false };
        saving = true; area.readOnly = true; save.disabled = true;
        lead.className = ""; lead.textContent = t(options.translate, "pages.status.saving");
        try {
          await options.onCreateFromAi(submission.input, current);
          if (current()) hidePop();
        } catch (error) {
          if (!current()) return;
          // A definite input refusal can be edited. Otherwise retry the frozen request: its write may have committed.
          const status = statusOf(error);
          if (!submission.uncertain && status !== undefined && [400, 404, 413].includes(status)) submission = undefined;
          else submission.uncertain = true;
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
        if (!token) {
          replaceSelectionText(view, area.value);
        } else if (command === "proofread") {
          const at = resolvePagesFrozen(view, token);
          if (!at?.intact) { refuse(); return; }
          const tr = view.state.tr;
          const applied = applyProofreadToTransaction(tr, area.value);
          if (!applied.ok) {
            lead.textContent = t(options.translate, "pages.editor.proofread-structure-mismatch");
            lead.className = "pages-pop-error";
            return;
          }
          if (applied.changed) view.dispatch(tr.scrollIntoView());
          releasePagesFrozen(view, token);
        } else if (items) {
          // What the person typed is kept as typed; only an item they cleared is left out.
          const kept = items.map(field => field.value).filter(value => value.trim());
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
      const parts = focus.activity === "comparing" ? focus.targets.slice(-1) : focus.targets;
      range = { from: Math.min(...parts.map(part => Math.min(part.anchor, part.head))), to: Math.max(...parts.map(part => Math.max(part.anchor, part.head))) };
    }
    const whole = command === "translate_new" || command === "proofread";
    const selected = range ? view.state.doc.textBetween(range.from, range.to, "\n") : view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, "\n");
    const empty = !selected.trim();
    const text = command === "proofread" ? proofreadSourceText(view.state.doc)
      : whole || empty || wholeDoc ? docPlainText(view.state.doc) : selected;
    if (command === "proofread" && !text.trim()) {
      showPop();
      pop.innerHTML = `<p class="pages-pop-error">${escapeHtml(t(options.translate, "pages.editor.proofread-no-text"))}</p>`;
      placePop(view.coordsAtPos(range?.from ?? view.state.selection.from), "below", preset?.title || t(options.translate, "pages.editor.write"));
      return;
    }
    // Only proofreading rewrites the whole document. With nothing selected, the other commands read the whole
    // document but place their result after the paragraph the caret was in, as the menu always did at the caret.
    showPop();
    const tokenId = "ai-" + Date.now().toString(36);
    const token = command === "translate_new" ? null
      : (command === "proofread" ? freezePagesFocus(view, tokenId, { from: 0, to: view.state.doc.content.size }) : freezePagesFocus(view, tokenId, range))?.token ?? null;
    const mode = preset?.mode ?? (empty && command !== "proofread" ? "insert_after" : "replace");
    if (state.token && state.token !== token) releasePagesFrozen(view, state.token);
    state.token = token;
    const request = ++state.request;
    const controller = new AbortController();
    const { signal } = controller;
    state.aiRequest = controller;
    pop.innerHTML = `<p>${escapeHtml((preset?.title ? preset.title + " · " : "") + t(options.translate, "pages.editor.working"))}</p>`;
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
      const clearPresence = () => session?.aiPresence(false);
      session?.aiPresence(true);
      signal.addEventListener("abort", clearPresence, { once: true });
      try {
        const result = await options.runAi({ command: actual.command, text: wholeDoc ? text : actual.text ?? text, style: actual.style }, signal);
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
