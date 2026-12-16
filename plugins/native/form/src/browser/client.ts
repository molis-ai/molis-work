import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { generated, onClick, rereadForm, selectForm } from "./commands.js";
import { formDraft } from "./draft.js";
import { collectAnswers, missingRequired } from "./fields.js";
import { closeEditor, listFailed, loadList, paintModel, refreshForm } from "./list.js";
import { type FormPage, formPage, hasUnsaved } from "./page.js";
import { clearCopyMark, fillOptions } from "./questions.js";
import { formRequest } from "./request.js";
import { importAnswers, submitPreview } from "./results.js";
import { queueSave, save } from "./save.js";
import { draftNote, setBusy, showFailure, showNote } from "./status.js";
import type { FormClientHost } from "./types.js";

/** Answers typed in the preview: remembered as unsent, and a required-field note goes once nothing required is empty. */
const markAnswersChanged = (page: FormPage) => {
  page.dirty = true;
  if (page.noteScope === "required" && !missingRequired(page.previewQuestions, collectAnswers(page.previewEl))) showNote(page, "", false);
};

const listen = (page: FormPage) => {
  const { bench } = page;
  bench.addEventListener("click", (event) => void onClick(page, event));
  bench.addEventListener("input", (event) => {
    if (page.busy) return;
    const target = event.target as Element;
    if (target.closest("[data-form-pane=preview]")) { markAnswersChanged(page); return; }
    if (target.closest("[data-form-ai-prompt]")) return;
    clearCopyMark(target.closest<HTMLElement>("[data-form-question]"));
    if (target.closest("[data-form-title], [data-form-description], [data-form-question]")) queueSave(page);
  });
  bench.addEventListener("change", (event) => {
    if (page.busy) return;
    const target = event.target as HTMLSelectElement;
    if (target.closest("[data-form-pane=preview]")) { markAnswersChanged(page); return; }
    clearCopyMark(target.closest<HTMLElement>("[data-form-question]"));
    if (target.closest("[data-form-question]")) queueSave(page);
    if (target.matches("[data-question-type]")) {
      const row = target.closest("[data-form-question]")!;
      const existing = [...row.querySelectorAll<HTMLInputElement>("[data-option-label]")].map((input) => ({
        id: input.dataset.optionId || "",
        label: input.value,
      }));
      fillOptions(page, row, target.value, existing);
    }
  });
  page.previewForm.addEventListener("submit", (event) => { event.preventDefault(); void submitPreview(page); });
  const { importInput } = page;
  importInput?.addEventListener("change", () => void importAnswers(page, importInput));
  const { host } = page, { signal } = host.scope;
  if (host.onRefresh) host.scope.own(host.onRefresh(event => refreshForm(page, event)));
  let selection: AbortController | undefined;
  // Opening a selected form is a command like a row click: it holds the editor busy for its whole length.
  let holding: AbortController | undefined;
  bench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; panel?: string; intent?: string; quiet?: boolean }>).detail;
    if (!detail) return;
    const panel = detail.panel === "preview" || detail.panel === "results" || detail.panel === "editor" ? detail.panel : undefined;
    const id = detail.itemId ?? (panel ? page.sel?.id : detail.itemId);
    if (id === undefined) return;
    selection?.abort();
    if (id === null) { if (page.sel && !hasUnsaved(page) && !page.savePromise) closeEditor(page); return; }
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    if (page.sel?.id === id && (!panel || page.tab === panel)) return;
    const mine = selection = new AbortController();
    const current = AbortSignal.any([signal, mine.signal]);
    // A click command already running keeps its own hold.
    if (!page.busy || holding) { holding = mine; setBusy(page, true); }
    void selectForm(page, id, panel ?? "editor", current).catch((error: Error) => {
      if (current.aborted) return;
      if (!(detail.quiet || detail.intent === "restore") || statusOf(error) !== 404) showNote(page, error.message, true);
    }).finally(() => {
      if (holding !== mine) return;
      holding = undefined;
      if (!signal.aborted) setBusy(page, false);
    });
  }, { signal });
  // Before the bar moves this form, store the editor. Preview answers stay unsent. A failed save cancels the move.
  window.addEventListener("molis:placement-flush", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === "form" && page.sel?.id === detail.object.id) detail.settle?.push(save(page));
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => {
    void host.actionAvailability({ capability_id: "form.questions.draft" }).then(ai => {
      if (!signal.aborted) paintModel(page, ai.available, ai.available ? null : ai.reason);
    }).catch((error: Error) => { if (!signal.aborted) showNote(page, error.message, true); });
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (page.sel && hasUnsaved(page)) {
      event.preventDefault(); event.returnValue = "";
    }
  }, { signal });
  // The form's editor fields save after a pause: a reload (e.g. switching language or account) saves them now and waits for it.
  saveOnDraftFlush(document, () => page.sel ? save(page) : null, signal);
};

/**
 * The Forms page in the workbench: the list of forms, the editor, the preview, the results and the full-screen fill page.
 * Built with esbuild into the plugin's client pack (src/client.ts reads the bundle); type-checked by tsconfig.browser.json.
 */
export function formClient(host: FormClientHost): void {
  const bench = document.querySelector<HTMLElement>("[data-form=workbench]");
  if (!bench) return;
  const request = formRequest(host);
  const page = formPage(host, request, bench);
  page.draft = formDraft({ host, request, readText: page.readText, ask: page.one("[data-form-draft-ask]")!, prompt: page.aiPrompt,
    button: page.one<HTMLButtonElement>("[data-form-generate-ai]")!, form: () => page.sel, done: (record) => generated(page, record),
    note: (text, isError) => draftNote(page, text, isError), failure: (error, steps) => showFailure(page, error, steps, "draft"),
    reread: () => rereadForm(page) });
  listen(page);
  void loadList(page).catch((error: Error) => { showNote(page, error.message, true); listFailed(page, error); });
}
