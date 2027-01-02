import type {} from "@molis-ai/molis-work-plugin-sdk";
import {
  compareTupleKeys, createDirectoryState, createElement, isAbort, pluginRequest, textCell,
  type createRecordList, type DirectoryState as BaseDirectoryState,
} from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork, type PageWork, type SaveWatcher } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiFailureSteps, UiPluginClientHost, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { DEFAULT_PAGE_SIZE, type ResultAnalysis } from "../pagination.js";
import type { FormRecord, FormSubmissionRecord } from "../contract.js";
import type { answerSheet } from "./results.js";
import type { formDraft } from "./draft.js";
import type { createTableLink } from "./table.js";

const uiText = globalThis.t;

export type FormClientHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "bindDirectoryPage" | "root" | "scope" | "onRefresh" | "actionAvailability" | "download" | "pluginId" | "projectId" | "route" | "pluginRoute" | "interaction" | "confirm" | "confirmBox" | "showToast">;

/** One request to the Forms routes; `path` follows `/forms`. A failure is an Error with the Host's `code` and `details`. */
export type FormRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string, pressed?: boolean) => Promise<T>;
export type FormFailure = Error & { code?: string; details?: unknown };
export type FormList = Page<FormRecord> & { ai_available?: boolean; ai_unavailable_reason?: string | null };
export type FormAnswer = { form: FormRecord };
/** Only the directory holds the ordinal. Editing the draft leaves its current directory label in place. */
export type DirectoryEntry = FormRecord & { fixed_ordinal?: number };

export { createElement as make, textCell };
export const formPath = (id: string, tail = "") => "/" + encodeURIComponent(id) + tail;
export const formTitle = (record: { readonly title: string }) => record.title || uiText.text("form.untitled");
export const pagePath = (path: string, size: number, cursor: string | null) =>
  path + "?page_size=" + size + (cursor === null ? "" : "&cursor=" + encodeURIComponent(cursor));

/** Requests to this project's Forms routes; `path` follows `/forms`. */
export function formRequest(host: FormClientHost): FormRequest {
  const request = pluginRequest(host, {
    project: { id: () => host.projectId(), missing: () => uiText.text("form.error.no-project"), includeInRequest: true },
    fallback: () => uiText.text("form.error.request"),
  });
  return async <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string, pressed?: boolean) => {
    try {
      return await request<T>(method, "/forms" + path, body, signal, key, pressed);
    } catch (error) {
      const failure = error as UiRequestFailure & FormFailure;
      const answer = failure?.body;
      if (answer && typeof answer === "object") failure.details = (answer as { details?: unknown }).details;
      throw error;
    }
  };
}

/** The visible prefix and its continuation. Serialize page reads with targeted updates so neither can undo the other. */
export type DirectoryState = BaseDirectoryState<DirectoryEntry>;

export const createDirectory = (): DirectoryState => createDirectoryState<DirectoryEntry>({
  pageSize: DEFAULT_PAGE_SIZE,
  idOf: row => row.id,
  keyOf: row => [row.updated_at, row.id] as const,
  compare: (left, right) => compareTupleKeys(left, right, true),
});

/**
 * One Forms page: its host, the nodes it paints and what it remembers between events. Every part of the client
 * (src/browser/*) takes this one object; nothing else holds page state.
 */
export interface FormPage {
  readonly host: FormClientHost;
  readonly request: FormRequest;
  readonly bench: HTMLElement;
  readonly one: <T extends Element = HTMLElement>(selector: string) => T | null;
  readonly list: HTMLElement | null;
  readonly rowsEl: HTMLElement;
  /** Draws the rows and marks the open one (`formList`). */
  readonly rows: ReturnType<typeof createRecordList>;
  readonly empty: HTMLElement | null;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly titleInput: HTMLTextAreaElement;
  readonly descriptionInput: HTMLTextAreaElement;
  readonly questionsEl: HTMLElement;
  readonly aiPrompt: HTMLTextAreaElement;
  readonly note: HTMLElement | null;
  readonly previewEl: HTMLElement;
  readonly previewForm: HTMLFormElement;
  readonly summaryEl: HTMLElement;
  readonly resultListEl: HTMLElement;
  readonly statsEl: HTMLElement;
  readonly importInput: HTMLInputElement | null;
  readonly confirmDialog: HTMLDialogElement | null;
  directory: DirectoryState;
  sel: FormRecord | null;
  tab: string;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  editRev: number;
  savedRevision: number;
  savePromise: Promise<FormRecord | null> | null;
  saveError: FormFailure | null;
  editorSeq: number;
  /** The save line beside the title (`createSaveWatcher`), for the open form. */
  autosave: SaveWatcher | null;
  readonly work: PageWork;
  aiAvailable: boolean;
  aiUnavailableReason: string;
  trial?: ReturnType<typeof answerSheet>;
  answerRev: number;
  noteScope: string;
  resultsSeq: number;
  resultRead: Promise<void>;
  resultDepth: number;
  resultCursor: string | null;
  resultIndex: number;
  resultTotal: number;
  submissions: FormSubmissionRecord[];
  statistics?: ResultAnalysis["statistics"];
  /** 「AI 生成题目」, bound once the page exists (it reports back through the page). */
  draft: ReturnType<typeof formDraft> | null;
  /** The table the answers go to, bound once the page exists. */
  tables: ReturnType<typeof createTableLink> | null;
}

/** Finds the page's nodes under `bench`; the state starts empty. `rows` draws its directory. */
export function formPage(host: FormClientHost, request: FormRequest, bench: HTMLElement, rows: (page: FormPage) => FormPage["rows"]): FormPage {
  const one = <T extends Element = HTMLElement>(selector: string) => bench.querySelector<T>(selector);
  const page: Omit<FormPage, "rows"> = {
    host, request, bench, one,
    rowsEl: one("[data-form-rows]")!,
    list: one("[data-form=directory]"),
    empty: one("[data-form-empty]"),
    workspace: one("[data-form-stage-workspace]")!,
    titleEl: one("[data-form-editor-title]")!,
    statusEl: one("[data-form-editor-status]")!,
    titleInput: one<HTMLTextAreaElement>("[data-form-title]")!,
    descriptionInput: one<HTMLTextAreaElement>("[data-form-description]")!,
    questionsEl: one("[data-form-questions]")!,
    aiPrompt: one<HTMLTextAreaElement>("[data-form-ai-prompt]")!,
    note: one("[data-form-note]"),
    previewEl: one("[data-form-preview]")!,
    previewForm: one<HTMLFormElement>("[data-form-pane=preview]")!,
    summaryEl: one("[data-form-result-summary]")!,
    resultListEl: one("[data-form-result-list]")!,
    statsEl: one("[data-form-result-stats]")!,
    importInput: one<HTMLInputElement>("[data-form-import-files]"),
    confirmDialog: one<HTMLDialogElement>("[data-form-confirm]"),
    directory: createDirectory(), sel: null, tab: "editor", saveTimer: undefined, editRev: 0, savedRevision: 0, savePromise: null, saveError: null, editorSeq: 0,
    autosave: null, work: createPageWork(bench), aiAvailable: false, aiUnavailableReason: "", answerRev: 0,
    noteScope: "", resultsSeq: 0, resultRead: Promise.resolve(), resultCursor: null, resultDepth: DEFAULT_PAGE_SIZE,
    resultIndex: 0, resultTotal: 0, submissions: [], draft: null, tables: null,
  };
  return Object.assign(page, { rows: rows(page as FormPage) });
}

/** Unsaved edits, a failed save or a half-filled preview: leaving now would lose something. */
export const hasUnsaved = (page: FormPage) => Boolean(page.saveError || page.editRev > page.savedRevision || page.answerRev);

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
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: uiText.text("form.directory.name") };
  const { sel } = page;
  if (sel) {
    context.object = { kind: "form", id: sel.id, version: sel.version, title: page.titleInput.value || formTitle(sel) };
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
    state.textContent = collecting ? uiText.text("form.collect.on") : uiText.text("form.collect.stopped");
  }
  const start = one("[data-form-publish]");
  const hasQuestions = page.questionsEl.childElementCount > 0;
  one("[data-form-question-count]")!.textContent = uiText.text("form.list.question-count", { count: page.questionsEl.childElementCount });
  if (hasQuestions && page.noteScope === "empty-collection") showNote(page, "", false);
  if (start) { start.hidden = collecting || !hasQuestions; start.textContent = record.status === "closed" ? uiText.text("form.collect.restart") : uiText.text("form.collect.start"); }
  const fill = one("[data-form-fill]");
  if (fill) fill.hidden = !collecting;
  const close = one("[data-form-close]");
  if (close) close.hidden = !collecting;
};

/** Collecting, and what a reload or the Assistant is told about unsaved edits. The save line paints itself (`watchSave`). */
export const paintStatus = (page: FormPage, record: FormRecord) => {
  const kept = page.bench.querySelector("[data-form-kept]");
  if (kept) {
    if (page.saveError) kept.removeAttribute("data-draft-kept");
    else kept.setAttribute("data-draft-kept", "");
  }
  paintCollect(page, record);
  if (page.sel && page.sel.id === record.id) publishContext(page);
};

/** The page's confirmation dialog, through the shared box; resolves true only for its OK button (and, with `run`, once that succeeded). */
export const ask = (page: FormPage, message: string, okLabel: string, run?: () => Promise<unknown>) => {
  // Every question this page asks here is about losing something, so its answer is always the danger button.
  const dialog = page.confirmDialog;
  if (!dialog) return Promise.resolve(false);
  const ok = dialog.querySelector<HTMLElement>("[data-confirm-ok]")!;
  dialog.querySelector("[data-confirm-text]")!.textContent = message;
  ok.textContent = okLabel;
  return page.host.confirmBox(dialog, ok, run);
};

export const markTrial = (page: FormPage) => {
  if (++page.answerRev === 1) publishContext(page);
};

export const clearTrial = (page: FormPage) => {
  page.trial = undefined;
  page.answerRev = 0;
  page.previewEl.replaceChildren();
};

export const setTab = (page: FormPage, next: string) => {
  if (page.trial && next !== "preview") {
    clearTrial(page);
    publishContext(page);
  }
  page.tab = next;
  page.workspace.dataset.view = next;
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
