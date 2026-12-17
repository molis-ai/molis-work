import type { DatasetColumn, DatasetRecord, DatasetRow, DatasetSummary, DatasetVersionRecord } from "../contract.js";
import type { UiClientScope as Scope, UiClientTranslate as Translate, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

export type { Scope, Translate };
export type Dataset = DatasetRecord;
export type Summary = DatasetSummary;
export type Column = DatasetColumn;
export type Row = DatasetRow;
export type Version = DatasetVersionRecord;

/** What the workbench hands Dataset's client: the shared host fields it uses. */
export interface DatasetHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "root" | "onRefresh" | "download" | "pluginId" | "projectId" | "pluginRoute" | "readRefusal"> {
  mountPluginClient(root: HTMLElement): Scope | null;
}

/** The Host keeps a failed request’s structured reply in the response body. */
export type Failure = Error & { code?: string; body?: { details?: { json_invalid?: unknown; truncated?: unknown; text?: unknown } } };

/** One request to Dataset's routes; `path` is under the plugin (`/datasets`, `/datasets/<id>/versions`). */
export type DatasetRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** What the person has typed into the editor: the title, the description and the table as the cells hold it. */
export interface Draft { title: string; description: string; columns: Column[]; rows: Row[] }

/** The elements mounted by the browser client. Those that may be missing are `null`: the page works without them. */
export interface Elements {
  readonly bench: HTMLElement;
  readonly list: HTMLElement;
  readonly rowsEl: HTMLElement;
  readonly openError: HTMLElement;
  readonly empty: HTMLElement;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly titleInput: HTMLTextAreaElement;
  readonly descInput: HTMLTextAreaElement;
  readonly tableEl: HTMLTableElement;
  readonly tableEmpty: HTMLElement | null;
  readonly filterEmpty: HTMLElement | null;
  readonly filterInput: HTMLInputElement;
  readonly toolbar: HTMLElement | null;
  readonly columnName: HTMLInputElement | null;
  readonly columnType: HTMLSelectElement | null;
  readonly aiPrompt: HTMLInputElement;
  readonly csvInput: HTMLTextAreaElement;
  readonly note: HTMLElement | null;
  readonly versionsEl: HTMLElement;
  readonly versionNote: HTMLInputElement;
  readonly confirmBox: HTMLDialogElement | null;
  readonly generateAi: HTMLButtonElement;
  readonly aiReason: HTMLElement;
  readonly importInput: HTMLInputElement | null;
}

export interface DatasetState {
  /** The directory: each table counted, not carried (its columns and rows are read when it opens). */
  records: Summary[];
  /** The table open in the editor, as the Host last gave it, with what has been typed since drawn over it. */
  selected: Dataset | null;
  /** The table as the Host last returned it: a save says what changed since, and which version it read. */
  read: Dataset | null;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Edits made, and the edits a save has taken: a table is unsaved while the first is ahead of the second. */
  editRev: number;
  savedRev: number;
  saveRun: Promise<Dataset | null> | null;
  saveError: unknown;
  busy: boolean;
  aiAvailable: boolean;
  aiUnavailableReason: string;
  /** Counts the editors opened and closed, so an answer that arrives after the editor changed is dropped. */
  editorSeq: number;
  listSeq: number;
  /** The rows the last drawing put on screen: a drawn row gone from the screen was removed, a row not drawn is kept as it was. */
  renderedRowIds: Set<string>;
  /** How many of the rows the filter lets through are drawn, and the table that count is for. */
  rowWindow: number;
  windowFor: string;
  /** The column asked for and its one-time key: the same ask sent again carries the same key until a column is added. */
  columnAttempt: { readonly fingerprint: string; readonly key: string } | null;
}

/**
 * The page the parts share. The parts that draw, load and save install their operations on it (`installStatus`, `installTable`,
 * `installList`, `installEditor`) before the page is used.
 */
export interface DatasetPage {
  readonly host: DatasetHost;
  readonly scope: Scope;
  readonly readText: Translate;
  readonly el: Elements;
  readonly s: DatasetState;
  readonly request: DatasetRequest;
  /** The table routes under this plugin. */
  readonly api: string;
  showNote(text: string, isError?: boolean, reply?: string): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  showFailure(error: unknown, fallback?: string, steps?: UiFailureSteps, reply?: string): void;
  arrive<T extends HTMLElement | null | undefined>(node: T): T;
  /** Tells the placement bar what happened and where the result is. */
  placed(detail: Record<string, unknown>): void;
  ask(message: string, okLabel: string): Promise<boolean>;
  // Installed by the status part.
  publishContext(): void;
  paintStatus(record: Dataset): void;
  setBusy(value: boolean): void;
  // Installed by the table part.
  columnsFromDom(): Column[];
  rowsFromDom(): Row[];
  readDraft(): Draft;
  renderTable(record: Dataset, options?: { readonly fromTop?: boolean }): void;
  showMoreRows(): void;
  renderVersions(versions: readonly Version[], append: boolean): void;
  loadVersions(id: string, signal?: AbortSignal, more?: boolean): Promise<void>;
  // Installed by the list part.
  renderList(): void;
  markSelected(id: string): void;
  remember(record: Dataset, redraw: boolean): void;
  loadList(signal?: AbortSignal, more?: boolean): Promise<void>;
  listFailed(error: unknown): void;
  // Installed by the editor part.
  fillEditor(record: Dataset): Promise<void>;
  closeEditor(): void;
  save(): Promise<Dataset | null>;
  queueSave(): void;
}
