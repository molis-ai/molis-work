import type { createChoosers } from "./choosers.js";
import type { createHead } from "./head.js";
import type { ReadText, Session, Selection, Display, Editor, Store } from "./types.js";

import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
interface Options {
  display: Display;
  readText: ReadText;
  compose: HTMLElement;
  choices: ReturnType<typeof createChoosers>;
  targeting: Selection;
  store: Store;
  scoped: (name: string) => string;
  showWork: (id: string | null, about?: string | null) => Promise<void>;
  session: Session;
  editorState: Editor;
  heading: ReturnType<typeof createHead>;
  input: HTMLTextAreaElement;
}

export function createWorkItem({
  display, readText, compose, choices, targeting, store, scoped, showWork, session, editorState, heading, input,
}: Options) {
  /* 「在：事项名 ×」 pill in the composer's bottom row (MLN-16, BL-dialog-info-column-prototype-gaps #4):
     shows the active work item; pressing × clears it so the next Send goes to the whole project instead. */

  const pillXSvg = icon("x");
  const pill = document.createElement("span");
  pill.className = "work-item-pill";
  pill.dataset.workItemPill = "";
  pill.hidden = true;
  const pillLabel = document.createElement("span");
  pillLabel.className = "work-item-pill-label";
  const pillClear = document.createElement("button");
  pillClear.type = "button";
  pillClear.dataset.workItemPillClear = "";
  pillClear.innerHTML = pillXSvg;
  pill.append(pillLabel, pillClear);
  pillClear.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    editorState.itemScopeDismissed = true;
    paintItemPill();
    input.focus();
  });
  function paintItemPill() {
    const wi = !editorState.boundPage && !display.discussionMode && session.project && !editorState.itemScopeDismissed ? session.currentWorkItem : null;
    const clearText = readText("workbench.assistant-composer.clear-work-item");
    pillClear.setAttribute("aria-label", clearText);
    pillClear.title = clearText;
    if (!wi) { pill.hidden = true; return; }
    const labelText = readText("workbench.assistant-composer.in-work-item", { name: wi.name });
    if (pillLabel.textContent !== labelText) { pillLabel.textContent = labelText; pillLabel.title = labelText; }
    pill.hidden = false;
    const to = compose.querySelector<HTMLElement>(".mw-composer__to");
    const start = compose.querySelector<HTMLElement>(".mw-composer__start");
    const foot = compose.querySelector<HTMLElement>(".mw-composer__foot");
    if (to && pill.previousElementSibling !== to) to.after(pill);
    else if (!to && start && pill.parentElement !== start) start.append(pill);
    else if (!to && !start && foot && pill.parentElement !== foot) foot.prepend(pill);
  }
  const pillObserver = new MutationObserver(() => {
    if (!pill.hidden && !pill.isConnected) paintItemPill();
  });
  pillObserver.observe(compose, { childList: true, subtree: true });
  // The draft text already belongs to its receiver. Keep only the local editor position and an unsent choice of recipient.
  function savedItemEditor() {
    try { return session.currentWorkItem ? JSON.parse(store.get(scoped("item-editor"))!) : null; } catch { return null; }
  }
  function restoreItemEditor() {
    if (!editorState.mountedEditor && editorState.boundPage) {
      const tab = editorState.boundPage.itemTabId();
      if (tab) editorState.mountedEditor = "tab:" + tab;
    }
    const editor = savedItemEditor();
    if (editor && editor.mount === editorState.mountedEditor) {
      input.setSelectionRange(editor.start, editor.end, editor.direction);
      input.scrollTop = editor.top;
    }
  }
  function onComposerDraftRestored() {
    if (!editorState.mountedEditor && editorState.boundPage) {
      const tab = editorState.boundPage.itemTabId();
      if (tab) editorState.mountedEditor = "tab:" + tab;
    }
    editorState.draftRestoredMount = editorState.mountedEditor;
    restoreItemEditor();
  }
  function clearDraftRestoredMount() { editorState.draftRestoredMount = null; }
  input.addEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
  input.addEventListener("input", clearDraftRestoredMount);
  function rememberItemEditor() {
    if (!session.currentWorkItem || !editorState.mountedEditor) return;
    store.set(scoped("item-editor"), JSON.stringify({ mount: editorState.mountedEditor, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, top: input.scrollTop, recipient: !editorState.boundPage && !session.curId && targeting.talkDraft ? targeting.nextChar : undefined }));
  }
  // A window can close without pagehide. Keep the person's last selection while this input owns it.
  const rememberFocusedEditor = () => { if (document.activeElement === input) rememberItemEditor(); };
  input.addEventListener("select", rememberFocusedEditor);
  input.addEventListener("scroll", rememberFocusedEditor);
  window.addEventListener("pagehide", rememberItemEditor);
  function onWorkItemChanged(event: Event) {
    const detail = (event as CustomEvent<{ item_id?: string; item_name?: string }>).detail || {};
    const next = detail.item_id ? { id: detail.item_id, name: detail.item_name || detail.item_id } : null;
    const changed = (next?.id || null) !== (session.currentWorkItem?.id || null);
    if (changed) rememberItemEditor();
    session.currentWorkItem = next;
    if (changed) {
      targeting.nextChar = savedItemEditor()?.recipient;
      targeting.talkDraft = choices.roleKey(targeting.nextChar?.ref);
      editorState.itemScopeDismissed = false;
      // The conversation last in front for this item comes back; with none, a new conversation (no main one to fall back to).
      const remembered = store.get(scoped("current"));
      const target = remembered && session.works.some((work) => work.work_id === remembered) ? remembered : null;
      void showWork(target);
      // On reload, a framed receiver can restore its draft before mainline announces the active work item.
      if (session.currentWorkItem && editorState.draftRestoredMount && editorState.draftRestoredMount === editorState.mountedEditor) restoreItemEditor();
    }
    paintItemPill();
    heading.drawHead();
  }
  document.addEventListener("molis-work:work-item-changed", onWorkItemChanged);
  function disposeWorkItemPill() {
    document.removeEventListener("molis-work:work-item-changed", onWorkItemChanged);
    input.removeEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
    input.removeEventListener("input", clearDraftRestoredMount);
    input.removeEventListener("select", rememberFocusedEditor);
    input.removeEventListener("scroll", rememberFocusedEditor);
    window.removeEventListener("pagehide", rememberItemEditor);
    pillObserver.disconnect();
  }

  return { paintItemPill, disposeWorkItemPill };
}
