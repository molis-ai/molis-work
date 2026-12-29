import { isAbort, pluginRequest, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork, type PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
// The type brings `window.molisCopy` and `window.molisFit`, which the workbench page provides; nothing of the package is bundled.
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { UiClientScope, UiFailureSteps, UiPageView, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { LingguangConversation, LingguangMessage, LingguangSpark, LingguangSparkSummary } from "../contract.js";

const uiText = globalThis.t;

export type Spark = LingguangSpark;
/** A list row: the spark without its body, which is read when the spark is opened. */
export type SparkSummary = LingguangSparkSummary;
export type Conversation = LingguangConversation;
export type Message = LingguangMessage;
/** The view's lifetime, from the browser Host's mount scope: what is started with it ends with it. */
export type Scope = UiClientScope;

/** What the workbench hands 灵光's client: the shared host fields it uses, the mount scope and the closing registration. */
export interface LingguangHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "side" | "onRefresh" | "onOpenRecord" | "placeKey" | "pickMaterialText" | "route" | "pluginRoute" | "pluginId" | "readRefusal" | "surfaceFor" | "showToast"> {
  mountPluginClient(root: HTMLElement): Scope | null;
  readonly view: Pick<UiPageView<HTMLElement>, "onClosing">;
}

/** A failed request: the Host's plain Error with its `code`, HTTP `status` and parsed `body` (the extra detail a refusal carries). */
export type Failure = Error & { status?: number; code?: string };

/** One request to 灵光's routes (`path` is under the plugin: `/sparks`) or to a platform route (a path that starts with `/api/`). */
export type LingguangRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

/** What reading a file or a page returned: the text, and anything it could not read. */
export interface Reading { text: string; title?: string; partial?: boolean; issues?: readonly string[] }
export interface ConversationPayload { conversation: Conversation; sparks?: readonly Spark[]; messages?: readonly Message[] }

export type SaveState = "saved" | "unsaved" | "saving" | "failed";
/** A creation may finish in the same space after the person has chosen another idea. */
export interface Opening { here(): boolean; current(): boolean }

/** Elements shared by the page modules after mounting. */
export interface Elements {
  readonly workbench: HTMLElement;
  readonly list: HTMLElement;
  readonly rowsEl: HTMLElement;
  readonly empty: HTMLElement;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly titleInput: HTMLTextAreaElement;
  readonly bodyInput: HTMLTextAreaElement;
  readonly editorPane: HTMLElement;
  readonly chatPane: HTMLElement;
  readonly selectionBar: HTMLElement;
  readonly selectedCountEl: HTMLElement;
  readonly note: HTMLElement;
  readonly confirmDialog: HTMLDialogElement;
  readonly saveStatus: HTMLElement;
  readonly views: HTMLElement;
  readonly talk: HTMLElement;
  readonly contextEl: HTMLElement;
  readonly messagesEl: HTMLElement;
  readonly chatForm: HTMLFormElement;
  readonly chatInput: HTMLTextAreaElement;
  readonly readingDialog: HTMLDialogElement;
  readonly linkDialog: HTMLDialogElement;
  readonly fileInput: HTMLInputElement;
  readonly askForm: HTMLFormElement;
  readonly askInput: HTMLTextAreaElement;
}

/**
 * The open spark: the copy the Host last gave for it (what a discard is judged against), and the words the fields stand on, which is
 * what the next save says it started from (`stored` is the title the Host held then: an emptied one is stored as the first line).
 */
export interface EditorBase {
  record: Spark;
  read: { title: string; body: string; stored: string };
  unconfirmed?: { title: string; body: string };
  /** The title can be retried as an undo until the person types a different one. */
  undoTitle?: { from: string; title: string; shown: string };
}

export interface LingguangState {
  records: SparkSummary[];
  /** The rows picked for an action on several; the open spark is not one of them. One set for the page's life (`bindListboxSelection`). */
  readonly picks: Set<string>;
  /** The spark open in the editor. */
  selected: Spark | null;
  editorBase: EditorBase | null;
  /** The person is composing in the body (an input method). */
  composing: boolean;
  conversation: Conversation | null;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  openSeq: number;
  editSeq: number;
  listSeq: number;
  nextCursor: string | null;
  saveQueue: Promise<unknown>;
  /** What the open spark stands at; the save line beside the title paints itself (`followSave`) from the write that is out. */
  saveState: SaveState;
  writing: Promise<unknown> | null;
  autosave: AutosaveController | null;
  sending: boolean;
  /** Sparks 「记下」 made blank, with the title the Host gave them (W2-18 decision 6). */
  fresh: Map<string, string>;
  /** Where each spark went (a document, a Goal, a todo), filled after paint from the placement ledger. */
  fates: Map<string, string>;
  shownMessages?: { spark: string; messages: readonly Message[] };
  loadingFor: Promise<void> | null;
  /** A spark asked for by link, a tab or a workflow step, and whether the workbench said so quietly. */
  wantedId: string | null;
  wantedByLink: boolean | "quiet";
}

/**
 * The page the parts share. The parts that draw and load install their operations on it (`installEditor`, `installList`,
 * `installMaterial`, `installChat`) before the page is used.
 */
export interface LingguangPage {
  readonly host: LingguangHost;
  readonly life: Scope;
  readonly el: Elements;
  readonly s: LingguangState;
  readonly request: LingguangRequest;
  readonly work: PageWork;
  /** The spark routes under this plugin. */
  readonly api: string;
  showNote(text: string, isError?: boolean): void;
  /** Something done that asks nothing more: the workbench's own toast. */
  say(text: string): void;
  showFailure(error: unknown, fallback?: string, steps?: UiFailureSteps): void;
  /** The brainstorm or the text; `several` is a brainstorm about more than one spark, which has no text of its own to go back to. */
  showChat(on: boolean, several?: boolean): void;
  /** The line that asks what the Assistant should do with this spark. */
  showAsk(open: boolean): void;
  ask(message: string, okLabel: string): Promise<boolean>;
  /** Tells the placement bar a spark was made. */
  placed(detail: { verb: string; title: string; object: { kind: string; id: string } }): void;
  // Installed by the editor part.
  fillEditor(record: Spark): void;
  /** A later selection, including a trip back to the same view, supersedes a delayed opening. */
  beginOpening(view: "create" | "brainstorm"): Opening;
  createSpark(opening: Opening, reading?: { title: string; body: string }): Promise<boolean>;
  resumeEditor(id: string): void;
  closeWorkspace(): void;
  save(): Promise<Spark | null>;
  /** Saves before leaving the editor; on save failure asks the person whether to discard unsaved edits and leave. */
  leaveEditing(): Promise<boolean>;
  queueSave(): void;
  dropBlank(id: string | undefined): Promise<void>;
  leaveBlank(): Promise<void>;
  leaveOnFold(): void;
  // Installed by the list part.
  loadList(signal?: AbortSignal, more?: boolean): Promise<void>;
  renderList(): void;
  /** Puts a spark the Host returned into the list (first when new) and refreshes its row; `base` is the editor it was saved from. */
  remember(record: Spark, base: { record: Spark } | null): void;
  markSelected(id: string): void;
  /** Paints the picked rows and the bar that acts on them. */
  paintPicks(): void;
  openWanted(signal?: AbortSignal | void): Promise<boolean>;
  listFailed(error: unknown): void;
  // Installed by the material part.
  readMaterial(path: string, payload: Record<string, unknown>): Promise<Reading | null>;
  askLink(): Promise<string | null>;
  keepReading(reading: Reading, fallbackTitle: string, origin: string, opening: Opening): Promise<void>;
  // Installed by the chat part.
  refreshConversation(signal: AbortSignal): Promise<boolean>;
  /** Talks about these sparks; about the open one, its text stays one press away. */
  openBrainstorm(ids: readonly string[]): Promise<void>;
  closeBrainstorm(): void;
  switchRequest(id?: string): void;
  handOver(purpose: "suggest" | "delegate"): Promise<void>;
  copySparks(button: Element, ids: readonly string[]): Promise<void>;
}

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Lingguang page is missing ${selector}`);

/** A short card: who or what it is, then its text. */
export function textCard(head: string, text: string, className?: string): HTMLElement {
  const card = document.createElement("article"), title = document.createElement("strong"), body = document.createElement("p");
  if (className) card.className = className;
  title.textContent = head;
  body.textContent = text;
  card.append(title, body);
  return card;
}

/** Opens a modal confirmation/input dialog and resolves when closed or when the view scope ends. */
export function askDialog<T>(dialog: HTMLDialogElement, life: Scope, result: (accepted: boolean) => T, beforeShow?: () => void): Promise<T> {
  if (!life.alive) return Promise.resolve(result(false));
  dialog.returnValue = "cancel";
  return new Promise<T>((resolve) => {
    const finish = (accepted: boolean) => {
      dialog.removeEventListener("close", onClose);
      life.signal?.removeEventListener("abort", onAbort);
      resolve(result(accepted));
    };
    const onClose = () => finish(dialog.returnValue === "ok");
    const onAbort = () => { if (dialog.open) dialog.close(); finish(false); };
    dialog.addEventListener("close", onClose);
    life.signal?.addEventListener("abort", onAbort, { once: true });
    dialog.showModal();
    beforeShow?.();
  });
}

function elementsOf(workbench: HTMLElement): Elements {
  const $ = <T extends Element = HTMLElement>(selector: string): T => required<T>(workbench, selector);
  return {
    workbench, list: $("[data-lingguang=directory]"), rowsEl: $("[data-lingguang-rows]"), empty: $("[data-lingguang-empty]"),
    workspace: $("[data-lingguang-stage-workspace]"), titleEl: $("[data-lingguang-editor-title]"), titleInput: $("[data-lingguang-title]"),
    bodyInput: $("[data-lingguang-body]"), editorPane: $("[data-lingguang-pane=editor]"), chatPane: $("[data-lingguang-pane=chat]"),
    selectionBar: $("[data-lingguang-selection]"), selectedCountEl: $("[data-selection-count]"), note: $("[data-lingguang-note]"),
    confirmDialog: $("[data-lingguang-confirm]"), saveStatus: $("[data-lingguang-save-status]"),
    views: $("[data-lingguang-views]"), talk: $("[data-lingguang-talk]"), contextEl: $("[data-lingguang-context]"), messagesEl: $("[data-lingguang-messages]"),
    chatForm: $("[data-lingguang-chat]"), chatInput: $("[data-lingguang-chat-input]"), readingDialog: $("[data-lingguang-reading]"),
    linkDialog: $("[data-lingguang-link]"), fileInput: $("[data-lingguang-file]"), askForm: $("[data-lingguang-ask]"),
    askInput: $("[data-lingguang-ask-input]"),
  };
}

const freshState = (): LingguangState => ({
  records: [], picks: new Set(), selected: null, editorBase: null, composing: false, conversation: null, saveTimer: undefined, listSeq: 0, nextCursor: null,
  saveQueue: Promise.resolve(), saveState: "saved", writing: null, autosave: null, sending: false, fresh: new Map(), fates: new Map(), loadingFor: null,
  wantedId: null, wantedByLink: false, openSeq: 0, editSeq: 0,
});

/** The page the parts share. The parts that draw and load install their operations on it before the page is used. */
export function createPage(host: LingguangHost, life: Scope, workbench: HTMLElement): LingguangPage {
  const el = elementsOf(workbench);
  const request: LingguangRequest = pluginRequest(host, { scope: life, readRefusal: true, fallback: () => uiText.text("lingguang.error.request") });
  const page = {
    host, life, el, s: freshState(), request, work: createPageWork(workbench), api: "/sparks",
    showNote(text: string, isError?: boolean) {
      el.note.hidden = !text;
      el.note.textContent = text || "";
      el.note.classList.toggle("is-error", Boolean(isError && text));
    },
    say(text: string) { if (host.showToast) host.showToast(text); else page.showNote(text); },
    // A failure reads as the platform shows one: its words, its diagnostic ID, and the next step it names that this page can take.
    showFailure(error: unknown, fallback = uiText.text("lingguang.error.request"), steps?: UiFailureSteps) {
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
      if (open) window.molisFit?.(el.askInput);
      el.workbench.querySelector<HTMLElement>("[data-lingguang-ask-toggle]")?.setAttribute("aria-expanded", String(open));
    },
    ask(message: string, okLabel: string) {
      required(el.confirmDialog, "[data-confirm-text]").textContent = message;
      required(el.confirmDialog, "[data-confirm-ok]").textContent = okLabel;
      return askDialog(el.confirmDialog, life, accepted => accepted);
    },
    placed(detail: { verb: string; title: string; object: { kind: string; id: string } }) {
      window.dispatchEvent(new CustomEvent("molis:placement-result", { detail }));
    },
  } as LingguangPage;
  return page;
}
