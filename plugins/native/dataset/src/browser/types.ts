import type { DatasetTaken } from "../actions.js";
import type { DatasetColumn, DatasetGroup, DatasetRow, DatasetRowsPage, DatasetSummary, DatasetTable, DatasetTotal, DatasetVersionRecord } from "../contract.js";
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { UiClientScope as Scope, UiClientTranslate as Translate, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

export type { Scope, Translate };
/** The open table as the page holds it: its columns, one page of its rows and where that page stands. The other rows stay with the Host. */
export interface Dataset extends DatasetTable {
  readonly rows: readonly Row[];
  readonly at: Omit<DatasetRowsPage, "items">;
}
/** Rows that left the page during a save are checked by id, separately from the visible page. */
type CheckedPage = Dataset & { readonly outside?: readonly Row[] };
/** Which page of rows: the one after a cursor, the last one, or else the first; `size` when it holds more rows than a page usually does. */
export interface Place { readonly cursor?: string | null; readonly last?: boolean; readonly size?: number }
/** What the number columns add up to, over the whole table and for the rows gathered by one column. */
export interface Totals { readonly row_count: number; readonly totals: readonly DatasetTotal[]; readonly groups: { readonly items: readonly DatasetGroup[]; readonly next_cursor: string | null } | null }
export type Summary = DatasetSummary;
export type Column = DatasetColumn;
export type Row = DatasetRow;
export type Version = DatasetVersionRecord;

/** What the workbench hands Dataset's client: the shared host fields it uses. */
export interface DatasetHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "bindDirectoryPage" | "root" | "onRefresh" | "download" | "drafts" | "placeKey" | "pluginId" | "projectId" | "pluginRoute" | "invokeAction" | "readRefusal" | "confirmBox" | "showToast"> {
  mountPluginClient(root: HTMLElement): Scope | null;
}

/** The Host keeps a failed request’s structured reply in the response body. */
export type Failure = Error & { code?: string; body?: { details?: { json_invalid?: unknown; truncated?: unknown; text?: unknown } } };

/** One request to Dataset's routes; `path` is under the plugin (`/datasets`, `/datasets/<id>/versions`). */
export type DatasetRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** What the person has typed into the editor: the title, the description and the table as the cells hold it. */
export interface Draft { title: string; description: string; columns: Column[]; rows: Row[] }

/** Mounted elements. Optional controls are `null` when absent. */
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
  readonly viewSwitch: HTMLElement;
  readonly groupBy: HTMLSelectElement;
  readonly groupsEl: HTMLTableElement;
  readonly pager: HTMLElement;
  readonly rowsEmpty: HTMLElement;
  readonly aiPrompt: HTMLInputElement;
  readonly csvInput: HTMLTextAreaElement;
  readonly restoreQuotes: readonly HTMLInputElement[];
  readonly note: HTMLElement | null;
  readonly versionsEl: HTMLElement;
  readonly versionNote: HTMLInputElement;
  readonly confirmBox: HTMLDialogElement | null;
  readonly generateAi: HTMLButtonElement;
  readonly aiReason: HTMLElement;
  readonly importInput: HTMLInputElement | null;
}

/** The last column or row removed, for as long as it can be put back (`undo.ts`). */
export interface Removal {
  readonly table: string;
  readonly id: string;
  readonly before: readonly string[];
  /** The column as the page showed it, or the row with its cells. */
  readonly column?: Column;
  readonly row?: Row;
  /** Values at removal, keyed by row for a column and by column for a row. */
  readonly cells: Readonly<Record<string, string>>;
  /** Only what a preceding save did not store goes back over what the Host kept. */
  typed: Readonly<Record<string, string>>;
  /** What the Host took out, and the version it left. */
  kept?: { readonly taken: DatasetTaken; readonly version: number };
  /** The save that took it out got no answer, so what it held is not here. */
  lost?: true;
}

export interface DatasetState {
  preview: import("./panels.js").Preview | null;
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
  /** The save line beside the title (`followSave`), for the open table. */
  autosave: AutosaveController | null;
  /** The note on show says why a save failed: the next save that lands takes it back. */
  saveNote: boolean;
  aiAvailable: boolean;
  aiUnavailableReason: string;
  /** Counts the editors opened and closed, so an answer that arrives after the editor changed is dropped. */
  editorSeq: number;
  listSeq: number;
  /** What the filter was when the page of rows on screen was read. */
  query: string;
  /** The rows the person removed and the Host has not confirmed: the only rows a save takes away. One that is just not on screen is never among them. */
  readonly removedRows: Set<string>;
  removal: Removal | null;
  /** Counts the pages asked for: the last one asked for is the one shown. */
  pageSeq: number;
  /** The figures under the table, and the column its rows are gathered by while they are shown that way. */
  totals: Totals | null;
  grouped: boolean;
  /** Check the attempted edits after a lost reply, or just the later edits after a confirmed concurrent save. */
  pendingCheck: { sent: Draft; confirmed: boolean } | null;
  /** The columns asked for and not answered yet, each with its one-time key: the same ask sent again carries the same key until its column is added. */
  readonly columnAsks: Map<string, string>;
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
  readonly work: PageWork;
  readonly request: DatasetRequest;
  /** The table routes under this plugin. */
  readonly api: string;
  showNote(text: string, isError?: boolean, reply?: string): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  showFailure(error: unknown, fallback?: string, steps?: UiFailureSteps, reply?: string): void;
  /** What was just added washes once, so the eye finds it. */
  land(node: Element | null | undefined): void;
  /** Tells the placement bar what happened and where the result is. */
  placed(detail: Record<string, unknown>): void;
  /** The page's confirmation, always about losing something; true only for its OK button (and, with `run`, once that succeeded). */
  ask(message: string, okLabel: string, run?: () => Promise<unknown>): Promise<boolean>;
  /** While the whole table is being replaced (an import, a rollback) its fields take no typing: the answer takes their place. */
  replacing<T>(run: () => Promise<T>): Promise<T>;
  // Installed by the status part.
  publishContext(): void;
  paintStatus(record: Dataset): void;
  // Installed by the table part.
  columnsFromDom(): Column[];
  rowsFromDom(): Row[];
  readDraft(): Draft;
  renderTable(record: Dataset): void;
  showView(): void;
  renderTotals(): void;
  showPanel(panel: import("./panels.js").Panel, reset?: boolean): void;
  renderVersions(versions: readonly Version[], append: boolean): void;
  loadVersions(id: string, signal?: AbortSignal, more?: boolean): Promise<void>;
  // Installed by the list part.
  renderList(): void;
  markSelected(id: string): void;
  remember(record: Dataset, redraw: boolean): void;
  loadList(signal?: AbortSignal, more?: boolean): Promise<void>;
  listFailed(error: unknown): void;
  // Installed by the rows part.
  readRows(id: string, place?: Place, query?: string, signal?: AbortSignal): Promise<Dataset>;
  /** The page on screen as the Host holds it now. */
  readAgain(signal?: AbortSignal, sent?: Pick<Draft, "rows">): Promise<CheckedPage>;
  /** Stores what is typed, then shows another page of rows; the page on screen stays when it cannot be stored. False when it did not come to that. */
  turnTo(place: Place, query?: string): Promise<boolean>;
  loadTotals(more?: boolean): Promise<void>;
  // Installed by the editor part.
  fillEditor(record: Dataset, createdVersion?: number): Promise<void>;
  closeEditor(discardDrafts?: boolean): void;
  /** Clear only the submitted text, even if the person has switched tables or typed more since. */
  submitted(id: string, field: "aiPrompt" | "csvInput" | "versionNote", text: string): void;
  /** Brings a newer table into the open editor in place: what the person typed since `read` stays. `sent` is what the Host then held. */
  bringIn(record: CheckedPage, read?: Dataset, sent?: Pick<Draft, "title" | "description"> & { readonly columns: readonly Column[]; readonly rows: readonly Row[] }): void;
  unsaved(): boolean;
  save(): Promise<Dataset | null>;
  showSaveFailure(error: unknown): void;
  queueSave(): void;
  // Installed by the commands: opens the table the person chose, in place of one still being read.
  choose(id: string, quiet?: boolean): void;
}
