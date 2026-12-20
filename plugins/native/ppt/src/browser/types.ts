import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { Directory } from "./directory.js";
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { PptRecord, PptSlide } from "../contract.js";
import type { UiClientTranslate as Translate, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

export type { Translate };
export type Ppt = PptRecord;
export type Slide = PptSlide;

/** What the workbench hands PPT's client: the shared host fields it uses. */
export type PptHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "onRefresh" | "actionAvailability" | "download" | "printDocument" | "pluginId" | "projectId" | "pluginRoute" | "confirmBox" | "scope">;

/** A failed request: the Host's plain Error with its `code`. */
export type Failure = Error & { code?: string; body?: { details?: { json_invalid?: unknown; truncated?: unknown; text?: unknown } } };

/** One request to PPT's routes; `path` is under the plugin (`/ppt`, `/ppt/<id>/pptx`). */
export type PptRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** What the person has typed into the editor: the deck's title, description, colors and slides as the fields hold them. */
export interface Draft {
  title: string;
  description: string;
  color_primary: string;
  color_background: string;
  color_text: string;
  slides: Slide[];
}

/** Mounted elements. Optional controls are `null` when absent. */
export interface Elements {
  readonly bench: HTMLElement;
  readonly list: HTMLElement;
  readonly rowsEl: HTMLElement;
  readonly empty: HTMLElement;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly slideCount: HTMLElement | null;
  readonly titleInput: HTMLInputElement;
  readonly descriptionInput: HTMLTextAreaElement;
  readonly colorPrimary: HTMLElement;
  readonly colorBackground: HTMLElement;
  readonly colorText: HTMLElement;
  readonly slideList: HTMLElement;
  readonly slideTitle: HTMLInputElement;
  readonly slideBullets: HTMLTextAreaElement;
  readonly slideNotes: HTMLTextAreaElement;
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
  /** The note on show says why a save failed: the next save that lands takes it back. */
  saveNote: boolean;
  aiAvailable: boolean;
  aiUnavailableReason: string;
  editorSeq: number;
  outlineMode: OutlineMode;
  outlineKind: OutlineKind;
  outline: OutlineAttempt | null;
}

/**
 * The page the parts share. The parts that draw, load and save install their operations on it (`installStatus`, `installSlides`,
 * `installList`, `installEditor`, `installOutline`, `installPresent`) before the page is used.
 */
export interface PptPage {
  readonly host: PptHost;
  readonly readText: Translate;
  readonly el: Elements;
  readonly s: PptState;
  readonly work: PageWork;
  readonly request: PptRequest;
  /** The deck routes under this plugin. */
  readonly api: string;
  showFailure(error: unknown, fallback?: string): void;
  showSaveFailure(error: unknown): void;
  showNote(text: string, isError?: boolean): void;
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
  draftFromDom(): Draft;
  paintView(record: Ppt): void;
  /** Brings the chosen slide into view in the preview, which scrolls by itself. */
  showCurrentCard(): void;
  renderSlideList(record: Ppt): void;
  syncSlideLabel(): void;
  fillSlideFields(slide: Slide | undefined): void;
  // Installed by the list part.
  renderList(): void;
  markSelected(id: string): void;
  remember(record: Ppt, redraw: boolean): void;
  loadList(more?: boolean): Promise<void>;
  refresh(event: RefreshEvent): Promise<void>;
  listFailed(error: unknown): void;
  // Installed by the editor part.
  fillEditor(record: Ppt): void;
  closeEditor(): void;
  unsaved(): boolean;
  save(): Promise<Ppt | null>;
  queueSave(): void;
  // Installed by the outline part.
  openOutline(): void;
  paintOutlineModes(): void;
  refreshOutlineSource(signal: AbortSignal): Promise<void>;
  // Installed by the present part.
  present(record: Ppt, start: number): void;
  printDeck(record: Ppt): void;
}
