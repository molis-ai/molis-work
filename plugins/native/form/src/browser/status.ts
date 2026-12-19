import type { FormRecord } from "../contract.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AutosaveState } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { make } from "./dom.js";
import { type FormPage, hasUnsaved } from "./page.js";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";

const uiText = globalThis.t;

/** The editor's one note line; `scope` says which later success may clear it (save, publication, required, draft). */
export const showNote = (page: FormPage, text: string, isError: boolean, scope = "") => {
  page.noteScope = text ? scope : "";
  const { note } = page;
  if (!note) return;
  note.hidden = !text;
  note.textContent = text || "";
  note.classList.toggle("is-error", Boolean(isError && text));
  if (isError && text) note.scrollIntoView({ block: "nearest" });
};

/** A failure on the note line as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export const showFailure = (
  page: Pick<FormPage, "note" | "noteScope"> & { readonly host?: { readonly scope?: { readonly alive?: boolean } } },
  error: unknown,
  { steps, scope = "", fallback }: { steps?: UiFailureSteps; scope?: string; fallback?: string } = {},
) => {
  if (page.host?.scope?.alive === false || isAbort(error)) return;
  page.noteScope = scope;
  const { note } = page;
  if (!note) return;
  note.hidden = false;
  molisWorkRequest.show(note, error, fallback ?? uiText.text("form.error.request"), steps);
  note.classList.add("is-error");
  note.scrollIntoView({ block: "nearest" });
};

/** The 「AI 生成题目」 words on the note line: they always show; `""` takes back only a note the draft put there, never a save's or a publication's. */
export const draftNote = (page: FormPage, text: string, isError: boolean) => (text || page.noteScope === "draft") && showNote(page, text, isError, "draft");

/** Tell the workbench what just happened, so it can say where the result is and what comes next. */
export const placed = (detail: Record<string, unknown>) => { window.dispatchEvent(new CustomEvent("molis:placement-result", { detail })); };

/** The form on screen, for the placement bar and the Assistant. */
export const publishContext = (page: FormPage) => {
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: "Forms" };
  const { sel } = page;
  if (sel) {
    context.object = { kind: "form", id: sel.id, version: sel.version, title: page.titleInput.value || sel.title || uiText.text("form.untitled") };
    if (hasUnsaved(page)) context.unsaved = true;
  }
  page.bench.setAttribute("data-assistant-context", JSON.stringify(context));
};

const paintCollect = (page: FormPage, record: FormRecord) => {
  const { one } = page;
  const collecting = record.status === "published";
  const state = one("[data-form-collect-state]");
  if (state) {
    // Not collecting yet is what 「开始收集」 already says.
    state.hidden = record.status === "draft";
    state.dataset.mwState = collecting ? "running" : "stopped";
    state.className = "form-collect-state mw-status mw-status--plain mw-status--" + (collecting ? "progress" : "quiet");
    state.textContent = collecting ? uiText.text("form.list.collecting") : uiText.text("form.collect.stopped");
    state.title = collecting ? uiText.text("form.collect.on") : "";
  }
  const start = one("[data-form-publish]");
  if (start) { start.hidden = collecting; start.textContent = record.status === "closed" ? uiText.text("form.collect.restart") : uiText.text("form.collect.start"); }
  const fill = one("[data-form-fill]");
  if (fill) fill.hidden = !collecting;
  const close = one("[data-form-close]");
  if (close) close.hidden = !collecting;
};

/** Collecting, and what a reload or the Assistant is told about unsaved edits. The save line paints itself (`paintSave`). */
export const paintStatus = (page: FormPage, record: FormRecord) => {
  const kept = page.bench.querySelector("[data-form-kept]");
  if (kept) {
    if (page.saveError) kept.removeAttribute("data-draft-kept");
    else kept.setAttribute("data-draft-kept", "");
  }
  paintCollect(page, record);
  if (page.sel && page.sel.id === record.id) publishContext(page);
};

/**
 * The save line beside the title, in the platform's five states: nothing at rest, then unsaved, saving (past 250ms), saved (for a
 * moment), or failed with a way to try again in place. Why it failed is on the note line.
 */
export const paintSave = (page: FormPage, state: AutosaveState) => {
  const { statusEl } = page;
  statusEl.className = "mw-status mw-status--plain mw-status--" + (state === "error" ? "blocked" : "quiet");
  if (state === "idle") { statusEl.removeAttribute("data-mw-state"); statusEl.replaceChildren(); return; }
  statusEl.dataset.mwState = state === "error" ? "failed" : state === "dirty" ? "unsaved" : state;
  statusEl.textContent = state === "error" ? uiText.text("form.save.failed") : state === "saving" ? uiText.text("form.save.saving")
    : state === "dirty" ? uiText.text("form.save.unsaved") : uiText.text("form.save.saved");
  if (state !== "error") return;
  const retry = make("button", "mw-btn mw-btn--link", uiText.text("form.save.retry"));
  retry.type = "button";
  retry.dataset.formRetrySave = "";
  statusEl.append(retry);
};

/** The page's confirmation dialog, through the shared box; resolves true only for its OK button (and, with `run`, once that succeeded). */
export const ask = (page: FormPage, message: string, okLabel: string, run?: () => Promise<unknown>) => {
  // Every question this page asks here is about losing something, so its answer is always the danger button.
  const dialog = page.confirmDialog;
  if (!dialog) return Promise.resolve(false);
  const ok = dialog.querySelector<HTMLElement>("[data-confirm-ok]")!;
  dialog.querySelector("[data-confirm-text]")!.textContent = message; ok.textContent = okLabel;
  return page.host.confirmBox(dialog, ok, run);
};

export const setTab = (page: FormPage, next: string) => {
  page.tab = next;
  showNote(page, "", false);
  page.bench.querySelectorAll<HTMLElement>("[data-form-tab]").forEach((button) => {
    const on = button.dataset.formTab === next;
    button.classList.toggle("is-current", on);
    button.setAttribute("aria-selected", String(on));
  });
  page.bench.querySelectorAll<HTMLElement>("[data-form-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.formPane !== next;
  });
};
