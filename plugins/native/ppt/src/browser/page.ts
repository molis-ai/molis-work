import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { compareTupleKeys, createDirectoryState, isAbort, pluginRequest, requiredQuery, textCell, type DirectoryState } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { createPageWork, type PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { PptChartState, PptImage, PptRecord, PptSlide } from "../contract.js";
import { DEFAULT_PAGE_SIZE } from "../outline-helpers.js";

const uiText = globalThis.t;

export type Ppt = PptRecord;
export type Slide = PptSlide;

/** What the workbench hands PPT's client: the shared host fields it uses. */
export type PptHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "onRefresh" | "actionAvailability" | "download" | "printDocument" | "pluginId" | "projectId" | "pluginRoute" | "confirmBox" | "scope" | "showToast">;

/** A failed request: the Host's plain Error with its `code`. */
export type Failure = Error & { code?: string; body?: { details?: { json_invalid?: unknown; truncated?: unknown; text?: unknown } } };

/** One request to PPT's routes; `path` is under the plugin (`/ppt`, `/ppt/<id>/pptx`). */
export type PptRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** The fixed ordinal is a directory projection. A local edit only replaces deck fields. */
export type DirectoryEntry = PptRecord & { fixed_ordinal?: number };

export type Directory = DirectoryState<DirectoryEntry>;

/** Mounted elements. Optional controls are `null` when absent. */
export interface Elements {
  readonly bench: HTMLElement;
  readonly list: HTMLElement;
  readonly rowsEl: HTMLElement;
  readonly directoryError: HTMLElement;
  readonly empty: HTMLElement;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly slideCount: HTMLElement | null;
  readonly titleInput: HTMLTextAreaElement;
  readonly descriptionInput: HTMLTextAreaElement;
  readonly colorPrimary: HTMLElement;
  readonly colorBackground: HTMLElement;
  readonly colorText: HTMLElement;
  readonly slideList: HTMLElement;
  readonly slideTitle: HTMLTextAreaElement;
  readonly slideBullets: HTMLTextAreaElement;
  readonly slideNotes: HTMLTextAreaElement;
  /** The picture and the chart of the slide being written. */
  readonly visualsEl: HTMLElement;
  readonly previewEl: HTMLElement;
  readonly note: HTMLElement | null;
  readonly confirmDialog: HTMLDialogElement | null;
  readonly outBox: HTMLDialogElement | null;
  readonly outlineForm: HTMLFormElement | null;
}

export type OutlineMode = "local" | "ai";
export type OutlineKind = "text" | "page";

/** The outline request in flight: what it was started with, so an answer that arrives after the dialog moved on is dropped. */
export interface OutlineAttempt {
  readonly controller: AbortController;
  readonly submit: HTMLButtonElement;
  readonly label: string;
  readonly id: string;
  readonly revision: number;
  readonly mode: OutlineMode;
  readonly source: OutlineKind;
  readonly text: string;
}

export interface PptState {
  directory: Directory;
  /** The deck open in the editor, as the Host last gave it, with what has been typed since drawn over it. */
  selected: Ppt | null;
  /** The deck as the Host last returned it: a save says what changed since, and which version it read. */
  read: Ppt | null;
  unconfirmed?: Ppt;
  slideKey: string;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Edits made, and the edits a save has taken: a deck is unsaved while the first is ahead of the second. */
  editRev: number;
  savedRev: number;
  saveRun: Promise<Ppt | null> | null;
  saveError: unknown;
  /** Deck id observed removed from this partition while a save of it was still in flight. */
  removedId: string | null;
  /** The save line beside the title (`followSave`), for the open deck. */
  autosave: AutosaveController | null;
  /** A successful save or another pin attempt only clears its own note. */
  noteOwner: "" | "save" | "pin";
  aiAvailable: boolean;
  aiUnavailableReason: string;
  /** How each chart compares with its table, by slide; a slide not in it is still being asked about. */
  chartStates: ReadonlyMap<string, PptChartState>;
  editorSeq: number;
  outlineMode: OutlineMode;
  outlineKind: OutlineKind;
  outline: OutlineAttempt | null;
  closePicker?: () => void;
}

/**
 * The page the parts share. The parts that draw, load and save install their operations on it (`installStatus`, `installSlides`,
 * `installList`, `installEditor`, `installOutline`, `installPresent`) before the page is used.
 */
export interface PptPage {
  readonly host: PptHost;
  readonly el: Elements;
  readonly s: PptState;
  readonly work: PageWork;
  readonly request: PptRequest;
  /** The deck routes under this plugin. */
  readonly api: string;
  showFailure(error: unknown, fallback?: string, owner?: "pin"): void;
  showSaveFailure(error: unknown): void;
  showNote(text: string, isError?: boolean, owner?: "pin"): void;
  /** What was just added washes once, so the eye finds it. */
  land(node: Element | null | undefined): void;
  /** Tells the placement bar what happened and where the result is. */
  placed(detail: Record<string, unknown>): void;
  /** The shared confirmation box, always about losing something; with `run` the request goes out inside it and a refusal is said there. */
  ask(message: string, okLabel: string, run?: () => Promise<unknown>): Promise<boolean>;
  /** The deck in the editor; it is a mistake to ask for it when none is open. */
  open(): Ppt;
  // Installed by the status part.
  publishContext(): void;
  paintStatus(record: Ppt): void;
  // Installed by the slides part.
  currentSlide(): Slide | undefined;
  slidesFromEditor(): Slide[];
  setColor(root: Element | null, value: string): void;
  liveRecord(): Ppt;
  paintView(record: Ppt): void;
  /** Brings the chosen slide into view in the preview, which scrolls by itself. */
  showCurrentCard(): void;
  renderSlideList(record: Ppt): void;
  syncSlideLabel(): void;
  fillSlideFields(slide: Slide | undefined): void;
  // Installed by the list part.
  renderList(): void;
  markSelected(id: string): void;
  remember(record: Ppt): void;
  loadList(more?: boolean): Promise<void>;
  refresh(event: RefreshEvent): Promise<void>;
  listFailed(error: unknown): void;
  // Installed by the editor part.
  fillEditor(record: Ppt, createdVersion?: number): void;
  closeEditor(): void;
  unsaved(): boolean;
  save(): Promise<Ppt | null>;
  queueSave(): void;
  /** Changes the deck by something other than typing: what is typed is stored first, and no save goes out beside it. */
  change(run: (deckUrl: string) => Promise<{ presentation: Ppt }>, signal?: AbortSignal): Promise<void>;
  // Installed by the visuals part.
  paintVisuals(slide: Slide | undefined): void;
  /** A picture's address once its bytes are here; until then nothing, and the page is drawn again when they are. */
  pictureUrl(record: Ppt, image: PptImage): string;
  /** Waits for every picture of a deck, for what is drawn once and not again. */
  picturesReady(record: Ppt): Promise<void>;
  checkCharts(): Promise<void>;
  // Installed by the outline part.
  openOutline(): void;
  closeOutline(): void;
  paintOutlineModes(): void;
  refreshOutlineSource(signal: AbortSignal): Promise<void>;
  // Installed by the present part.
  present(record: Ppt, start: number): void;
  printDeck(record: Ppt): Promise<void>;
}

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `PPT page is missing ${selector}`);
export { textCell };

/** The first line of a text. */
export const firstLine = (value: string): string => value.trim().split(/\r|\n/u, 1)[0]!.trim();

/** Textareas expose LF even if the saved field used CRLF. Keep the original while its contents are unchanged. */
export const fieldText = (field: HTMLTextAreaElement, original: string): string =>
  field.value === original.replace(/\r\n?/gu, "\n") ? original : field.value;

export const deckTitle = (title?: string): string => title || uiText.text("ppt.deck.untitled");

export const deckUrl = (page: PptPage, id: string, tail = ""): string => `${page.api}/${encodeURIComponent(id)}${tail}`;

export function pagePath(path: string, size: number, cursor: string | null): string {
  return path + "?page_size=" + size + (cursor === null ? "" : "&cursor=" + encodeURIComponent(cursor));
}

const keyOf = (row: PptRecord) => [row.updated_at, row.id] as const;

/** The visible prefix and its continuation. Serialize page reads with targeted updates so neither can undo the other. */
function createDirectory(): Directory {
  return createDirectoryState<DirectoryEntry>({
    pageSize: DEFAULT_PAGE_SIZE,
    idOf: row => row.id,
    keyOf,
    compare: (a, b) => compareTupleKeys(a, b, true),
  });
}

/** PPT's routes carry the current project and accept an individual generation request's abort signal. */
function pptRequest(host: PptHost): PptRequest {
  return pluginRequest(host, {
    project: { id: () => host.projectId(), missing: () => uiText.text("ppt.error.no-project"), includeInRequest: true },
    readRefusal: true,
    scope: host.scope,
    fallback: () => uiText.text("ppt.error.request"),
  });
}

const elementsOf = (bench: HTMLElement): Elements => {
  const optional = <T extends Element>(selector: string) => bench.querySelector<T>(selector);
  return {
    bench,
    list: required(bench, "[data-ppt=directory]"),
    rowsEl: required(bench, "[data-ppt-rows]"),
    directoryError: required(bench, "[data-ppt-directory-error]"),
    empty: required(bench, "[data-ppt-empty]"),
    workspace: required(bench, "[data-ppt-stage-workspace]"),
    titleEl: required(bench, "[data-ppt-editor-title]"),
    statusEl: required(bench, "[data-ppt-editor-status]"),
    titleInput: required(bench, "[data-ppt-title]"),
    descriptionInput: required(bench, "[data-ppt-description]"),
    colorPrimary: required(bench, "[data-ppt-color-primary]"),
    colorBackground: required(bench, "[data-ppt-color-background]"),
    colorText: required(bench, "[data-ppt-color-text]"),
    slideCount: optional("[data-ppt-slide-count]"),
    slideList: required(bench, "[data-ppt-slide-list]"),
    slideTitle: required(bench, "[data-ppt-slide-title]"),
    slideBullets: required(bench, "[data-ppt-slide-bullets]"),
    slideNotes: required(bench, "[data-ppt-slide-notes]"),
    visualsEl: required(bench, "[data-ppt-visuals]"),
    previewEl: required(bench, "[data-ppt-preview]"),
    note: optional("[data-ppt-note]"),
    confirmDialog: optional("[data-ppt-confirm]"),
    outBox: optional("[data-ppt-outline-dialog]"),
    outlineForm: optional("[data-ppt-outline-form]"),
  };
};

const initialState = (): PptState => ({
  directory: createDirectory(), selected: null, read: null, slideKey: "", saveTimer: undefined, editRev: 0, savedRev: 0, saveRun: null, saveError: null, removedId: null, autosave: null, noteOwner: "",
  aiAvailable: false, aiUnavailableReason: "", chartStates: new Map(), editorSeq: 0, outlineMode: "local", outlineKind: "text", outline: null,
});

const notInstalled = (name: string) => () => { throw new Error(`PPT page: ${name} is not installed`); };

function updateNote(page: PptPage, owner: PptState["noteOwner"], isError: boolean, hidden: boolean, draw?: (note: HTMLElement) => void): void {
  const { note } = page.el;
  if (!note) return;
  page.s.noteOwner = owner;
  note.hidden = hidden;
  note.classList.toggle("is-error", isError);
  draw?.(note);
  if (isError && !hidden) note.scrollIntoView({ block: "nearest" });
}

/** The same deck-save recovery in the editor and any dialog waiting for it. */
export function saveSteps(page: PptPage, error: unknown, failed = page.showSaveFailure, saved?: () => void) {
  const retry = () => {
    if (page.s.saveError !== error) return;
    page.s.saveError = null;
    void page.save().then(saved, failed);
  };
  return { retry, retry_save: retry, check_result: retry };
}

/** Page modules share the mounted elements, state and requests. */
export function createPage(host: PptHost, bench: HTMLElement): PptPage {
  const el = elementsOf(bench), s = initialState();
  const page: PptPage = {
    host, el, s, work: createPageWork(bench), request: pptRequest(host), api: "/ppt",
    showFailure(error, fallback = uiText.text("ppt.error.request"), owner) {
      if (isAbort(error)) return;
      updateNote(page, owner ?? "", true, false, note => molisWorkRequest.show(note, error, fallback));
    },
    showSaveFailure(error) {
      if (isAbort(error)) return;
      updateNote(page, "save", true, false, note => molisWorkRequest.show(note, error, uiText.text("ppt.save.failed"), saveSteps(page, error)));
    },
    showNote(text, isError, owner) {
      updateNote(page, owner ?? "", Boolean(isError && text), !text, note => { note.textContent = text || ""; });
    },
    land(node) { if (node) window.molisCraft?.land(node); },
    placed(detail) { window.dispatchEvent(new CustomEvent("molis:placement-result", { detail })); },
    ask(message, okLabel, run) {
      const dialog = el.confirmDialog;
      if (!dialog) return Promise.resolve(false);
      const ok = required<HTMLElement>(dialog, "[data-confirm-ok]");
      required(dialog, "[data-confirm-text]").textContent = message;
      ok.textContent = okLabel;
      return host.confirmBox(dialog, ok, run);
    },
    open(): Ppt {
      if (!s.selected) throw new Error("PPT page: no deck is open");
      return s.selected;
    },
    publishContext: notInstalled("publishContext"), paintStatus: notInstalled("paintStatus"),
    currentSlide: notInstalled("currentSlide"), slidesFromEditor: notInstalled("slidesFromEditor"), setColor: notInstalled("setColor"),
    liveRecord: notInstalled("liveRecord"), paintView: notInstalled("paintView"), showCurrentCard: notInstalled("showCurrentCard"),
    renderSlideList: notInstalled("renderSlideList"), syncSlideLabel: notInstalled("syncSlideLabel"), fillSlideFields: notInstalled("fillSlideFields"),
    renderList: notInstalled("renderList"), markSelected: notInstalled("markSelected"), remember: notInstalled("remember"),
    loadList: notInstalled("loadList"), refresh: notInstalled("refresh"), listFailed: notInstalled("listFailed"),
    fillEditor: notInstalled("fillEditor"), closeEditor: notInstalled("closeEditor"), unsaved: notInstalled("unsaved"), save: notInstalled("save"), queueSave: notInstalled("queueSave"), change: notInstalled("change"),
    paintVisuals: notInstalled("paintVisuals"), pictureUrl: notInstalled("pictureUrl"), picturesReady: notInstalled("picturesReady"), checkCharts: notInstalled("checkCharts"),
    openOutline: notInstalled("openOutline"), closeOutline: notInstalled("closeOutline"), paintOutlineModes: notInstalled("paintOutlineModes"), refreshOutlineSource: notInstalled("refreshOutlineSource"),
    present: notInstalled("present"), printDeck: notInstalled("printDeck"),
  };
  return page;
}

/** What the person sees of the open deck's state, and what the Assistant is told about it. */
export function installStatus(page: PptPage): void {
  const { el, s } = page;

  /** The deck on screen, for the placement bar and the Assistant: identity, version, unsaved edits. */
  page.publishContext = () => {
    const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: number; title: string }; unsaved?: boolean } = {
      plugin_id: page.host.pluginId, surface_title: uiText.text("ppt.directory.name"),
    };
    if (s.selected) {
      context.object = { kind: "presentation", id: s.selected.id, version: s.selected.version, title: fieldText(el.titleInput, s.selected.title) };
      if (page.unsaved()) context.unsaved = true;
    }
    el.bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };

  /** How many slides there are, and what a reload and the Assistant are told. The save line beside the title paints itself (editor.ts). */
  page.paintStatus = (record: Ppt) => {
    // The deck's fields save themselves, so a reload (a language switch) loses nothing there, unless a save failed.
    el.workspace.querySelector("[data-ppt-kept]")?.toggleAttribute("data-draft-kept", !s.saveError);
    const count = (record.slides || []).length;
    if (el.slideCount) { el.slideCount.textContent = String(count); el.slideCount.title = uiText.text("ppt.slides.count", { count }); }
    if (s.selected && s.selected.id === record.id) page.publishContext();
  };
}
