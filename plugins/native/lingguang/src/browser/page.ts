import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { required } from "./dom.js";
import { lingguangRequest } from "./request.js";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Elements, LingguangHost, LingguangPage, LingguangState, Scope } from "./types.js";

const uiText = globalThis.t;

function elementsOf(workbench: HTMLElement): Elements {
  const $ = <T extends Element = HTMLElement>(selector: string): T => required<T>(workbench, selector);
  return {
    workbench, list: $("[data-lingguang=directory]"), rowsEl: $("[data-lingguang-rows]"), empty: $("[data-lingguang-empty]"),
    workspace: $("[data-lingguang-stage-workspace]"), titleEl: $("[data-lingguang-editor-title]"), titleInput: $("[data-lingguang-title]"),
    bodyInput: $("[data-lingguang-body]"), editorPane: $("[data-lingguang-pane=editor]"), chatPane: $("[data-lingguang-pane=chat]"),
    selectionBar: $("[data-lingguang-selection]"), selectedCountEl: $("[data-selection-count]"), note: $("[data-lingguang-note]"),
    confirmDialog: $("[data-lingguang-confirm]"), saveStatus: $("[data-lingguang-save-status]"),
    todoButton: $("[data-lingguang-todo]"), views: $("[data-lingguang-views]"), talk: $("[data-lingguang-talk]"), contextEl: $("[data-lingguang-context]"), messagesEl: $("[data-lingguang-messages]"),
    chatForm: $("[data-lingguang-chat]"), chatInput: $("[data-lingguang-chat-input]"), readingDialog: $("[data-lingguang-reading]"),
    linkDialog: $("[data-lingguang-link]"), fileInput: $("[data-lingguang-file]"), askForm: $("[data-lingguang-ask]"),
    askInput: $("[data-lingguang-ask-input]"),
  };
}

const freshState = (): LingguangState => ({
  records: [], picks: new Set(), selected: null, editorBase: null, conversation: null, saveTimer: undefined, listSeq: 0, nextCursor: null,
  saveQueue: Promise.resolve(), saveState: "saved", writing: null, autosave: null, sending: false, fresh: new Map(), fates: new Map(), shownMessages: [], loadingFor: null,
  wantedId: null, wantedByLink: false,
});

/** The page the parts share. The parts that draw and load install their operations on it before the page is used. */
export function createPage(host: LingguangHost, life: Scope, workbench: HTMLElement): LingguangPage {
  const readText = uiText.text;
  const el = elementsOf(workbench);
  const page = {
    host, readText, life, el, s: freshState(), request: lingguangRequest(host, life), work: createPageWork(workbench), api: "/sparks",
    showNote(text: string, isError?: boolean) {
      el.note.hidden = !text;
      el.note.textContent = text || "";
      el.note.classList.toggle("is-error", Boolean(isError && text));
    },
    say(text: string) { if (host.showToast) host.showToast(text); else page.showNote(text); },
    // A failure reads as the platform shows one: its words, its diagnostic ID, and the next step it names that this page can take.
    showFailure(error: unknown, fallback = readText("lingguang.error.request"), steps?: UiFailureSteps) {
      if (!life.alive || isAbort(error)) return;
      el.note.hidden = false;
      el.note.classList.add("is-error");
      molisWorkRequest.show(el.note, error, fallback, steps);
    },
    showChat(on: boolean, several = false) {
      el.editorPane.hidden = on;
      el.chatPane.hidden = !on;
      // What was said about the view just left does not follow to the next one.
      page.showNote("");
      // What acts on one open spark has nothing to act on while several are talked about.
      el.workspace.querySelectorAll<HTMLElement>("[data-lingguang-one]").forEach(part => { part.hidden = several; });
      if (several) page.showAsk(false);
      for (const [selector, current] of [["[data-lingguang-text]", !on], ["[data-lingguang-brainstorm-current]", on]] as const) {
        const tab = el.views.querySelector<HTMLElement>(selector);
        tab?.classList.toggle("is-current", current);
        tab?.setAttribute("aria-selected", String(current));
      }
    },
    showAsk(open: boolean) {
      el.askForm.hidden = !open;
      el.workbench.querySelector<HTMLElement>("[data-lingguang-ask-toggle]")?.setAttribute("aria-expanded", String(open));
    },
    ask: (message: string, okLabel: string) => new Promise<boolean>((resolve) => {
      if (!life.alive) { resolve(false); return; }
      const dialog = el.confirmDialog;
      required(dialog, "[data-confirm-text]").textContent = message;
      required(dialog, "[data-confirm-ok]").textContent = okLabel;
      dialog.returnValue = "cancel";
      const finish = (accepted: boolean) => {
        dialog.removeEventListener("close", onClose);
        life.signal?.removeEventListener("abort", onAbort);
        resolve(accepted);
      };
      const onClose = () => finish(dialog.returnValue === "ok");
      const onAbort = () => { if (dialog.open) dialog.close(); finish(false); };
      dialog.addEventListener("close", onClose);
      life.signal?.addEventListener("abort", onAbort, { once: true });
      dialog.showModal();
    }),
    placed(detail: { verb: string; title: string; object: { kind: string; id: string } }) {
      window.dispatchEvent(new CustomEvent("molis:placement-result", { detail }));
    },
  } as LingguangPage;
  return page;
}
