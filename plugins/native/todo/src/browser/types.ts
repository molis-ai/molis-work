import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { TodoBatch, TodoCandidate, TodoChange, TodoItem } from "../contract.js";
import type { TodoQuickRead } from "../quick-entry.js";

export type { UiClientTranslate as Translate } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiClientTranslate as Translate, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

export type TodoClientHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "root" | "route" | "pluginRoute" | "pluginId" | "projectId" | "projectTitle" | "readRefusal" | "confirmBox" | "surfaceFor" | "invokeAction" | "scope" | "onRefresh" | "onOpenRecord">;

/** One request to the Todo routes; `path` is relative to the current plugin, or is a full `/api/…` path. */
export type TodoRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

export type TodoFlag = "overdue" | "due_today" | "planned_past" | "planned_today" | "stale";
export interface TodoRow extends TodoItem { readonly flags: readonly TodoFlag[] }

export interface ListPayload extends Page<TodoRow> {
  readonly total: number;
  readonly today: string;
  readonly counts: Record<string, number>;
}
export interface ItemPayload { readonly item: TodoItem; readonly change_id?: string | null }
export interface DetailPayload {
  readonly item: TodoItem;
  readonly history: Page<TodoChange>;
  readonly backlinks: Backlink[];
  readonly related: Pick<TodoItem, "id" | "status">[];
}
export interface Backlink { readonly item_id: string; readonly title: string; readonly relation: string | null }
export interface ReminderEntry { readonly item: TodoItem; readonly late: boolean }
export interface RevertPayload { readonly items: TodoItem[]; readonly removed_ids: string[] }

/** A work of the resident Assistant that relates to a todo, as the Assistant reports it. */
export interface AssistantWork {
  readonly work_id: string;
  readonly title: string;
  readonly state: string;
  readonly results?: readonly {
    readonly title: string;
    readonly state?: string;
    readonly open?: { readonly surface: string; readonly id: string } | null;
    readonly moved_to?: { readonly title?: string } | null;
  }[];
}

/** What a button remembers to undo the last change (one change, or a whole batch). */
export type UndoTarget = { change_id: string } | { batch_id: string };
/** Where `todo.note.view` goes after a todo was written down in a view the person is not looking at. */
export interface NoteView { readonly key: string; readonly id: string }
export interface NoteOptions { failure?: { error: unknown; steps?: UiFailureSteps }; undo?: UndoTarget | null; view?: NoteView }

/** The person's choices on one organizing candidate, kept until the batch is applied. */
export interface CandidateChoice {
  picked: boolean;
  editing: boolean;
  edits: Record<string, string | null | undefined>;
  accept: Set<string>;
}
export interface CandidateDecision {
  candidate_id: string;
  action: string;
  edits?: Record<string, string | null | undefined>;
  accept_protected?: string[];
}
export interface ApplyPayload { readonly change_batch_id: string; readonly results: readonly { readonly item_id: string | null }[] }

/** The Todo page's elements, found once; each is on the page the server drew. */
export interface TodoElements {
  readonly bench: HTMLElement;
  readonly list: HTMLElement;
  readonly rowsEl: HTMLElement;
  readonly empty: HTMLElement;
  readonly loading: HTMLElement;
  readonly summary: HTMLElement;
  readonly remindersBox: HTMLElement;
  readonly note: HTMLElement;
  readonly noteText: HTMLElement;
  readonly undoButton: HTMLButtonElement;
  readonly viewButton: HTMLButtonElement;
  readonly quick: HTMLFormElement;
  readonly quickInput: HTMLInputElement;
  readonly quickParts: HTMLElement;
  readonly quickSubmit: HTMLButtonElement;
  readonly search: HTMLInputElement;
  readonly batchBar: HTMLElement;
  readonly workspace: HTMLElement;
  readonly heading: HTMLElement;
  readonly saveStatus: HTMLElement;
  readonly detailNote: HTMLElement;
  readonly confirmBox: HTMLDialogElement;
  readonly reviewEl: HTMLElement;
  readonly reviewToggle: HTMLButtonElement;
}

export interface TodoState {
  view: string;
  query: string;
  items: TodoRow[];
  counts: Record<string, number>;
  today: string;
  listSeq: number;
  listCursor: string | null;
  listTotal: number;
  selected: TodoItem | null;
  works: AssistantWork[];
  history: Page<TodoChange>;
  backlinks: Backlink[];
  linkPool: TodoRow[];
  related: DetailPayload["related"];
  picked: Set<string>;
  undo: UndoTarget | null;
  noteView: NoteView | null;
  noteTimer: number;
  saveTimer: number;
  saving: Promise<void> | null;
  dirtyKeys: Set<string>;
  /**
   * What the open todo's title and notes were typed against: sent with each save so Todo merges by line what another
   * writer changed since (roadmap item 75). Moves on only once a save lands with nothing typed meanwhile.
   */
  read: { revision: number; title: string; notes: string } | null;
  busy: boolean;
  quickAttempt: { fingerprint: string; request_id: string } | null;
  dropped: Set<string>;
  /** The dates the model read in the quick entry's line, for exactly that line; a line typed since has none until it is read. */
  quickRead: { text: string; read: TodoQuickRead } | null;
  /** Only the latest opening paints: picking another item, or closing, before it answers keeps what came last. */
  detailTicket: number;
  reminders: ReminderEntry[];
  reminderSeq: number;
  batchSeq: number;
  batches: TodoBatch[];
  focusBatch: string;
  choices: Map<string, CandidateChoice>;
  /** The relation a newly picked link gets, as chosen in the link popover. */
  linkRelation: string;
}

/**
 * The page: its elements, state and the operations the parts call on each other. A part installs its own operations when the
 * client starts (list.ts, reminders.ts, review.ts, detail.ts, quick.ts); until then they are not callable, and every part is
 * installed before the first read goes out.
 */
export interface TodoPage {
  readonly host: TodoClientHost;
  readonly readText: Translate;
  readonly el: TodoElements;
  readonly state: TodoState;
  readonly request: TodoRequest;
  $<T extends Element = HTMLElement>(selector: string): T;
  field(name: string): HTMLInputElement | HTMLTextAreaElement;
  projectId(): string;
  statusName(status: string): string;
  dayDiff(date: string): number;
  dayLabel(date: string): string;
  timeLabel(iso: string): string;
  showFailure(error: unknown, fallback?: string, steps?: UiFailureSteps): void;
  showNote(text: string, options?: NoteOptions): void;
  /** A notice over the open todo; `reload` puts 重新读取 beside it (a conflict is answered where it is said). */
  detailHint(text: string): void;
  detailFailure(error: unknown, reload?: boolean): void;
  /** The page's own confirmation box; `danger` marks an action that destroys (DESIGN.md「Irreversible or external action」). */
  ask(message: string, okLabel: string, run?: () => Promise<unknown>, tone?: "primary" | "danger"): Promise<boolean>;
  tellAssistant(purpose: string, item: TodoItem, extra?: Record<string, unknown>): void;
  publishContext(): void;
  load(): Promise<void>;
  loadList(signal?: AbortSignal, more?: boolean): Promise<void>;
  renderList(): void;
  /** The view buttons with their counts, the summary and 「更多」, without drawing the rows again. */
  paintListChrome(): void;
  /** Says on each row whether it is picked, and shows the bar for the picked ones (select.ts). */
  paintPicks(): void;
  /** Ticks a todo done, or opens a done one again, from its row in the list (complete.ts). */
  completeRow(id: string): Promise<void>;
  renderBatch(): void;
  renderReminders(): void;
  loadReminders(signal?: AbortSignal): Promise<void>;
  loadBatches(signal?: AbortSignal): Promise<void>;
  renderReview(): void;
  openDetail(id: string, keepEdits?: boolean): Promise<void>;
  reloadDetail(id: string): Promise<boolean>;
  refreshDetail(signal: AbortSignal): Promise<void>;
  refreshLinkPool(signal?: AbortSignal): Promise<void>;
  moreHistory(): Promise<void>;
  closeDetail(): Promise<void>;
  flush(): Promise<void>;
  setStatus(id: string, status: string): Promise<void>;
  setBusy(value: boolean): void;
  renderQuick(): void;
  paintSave(): void;
  loadWorks(item: TodoItem, signal?: AbortSignal): Promise<void>;
  post<T = ItemPayload>(item: TodoItem, tail: string, body?: Record<string, unknown>): Promise<T>;
  candidateOf(id: string): { batch: TodoBatch; candidate: TodoCandidate } | null;
  queueSave(name: string): void;
  /** Repaints the notes kept beside the title and notes about what another writer changed (after the notes are edited). */
  paintOtherEdits(): void;
  material(item: TodoItem): { title: string; text: string };
  /** Draws what follows from the editor's current values: status, key dates, the side block, and which buttons show. */
  paintDraft(): void;
  /** Closes the open popover, if any; `focusBack` returns focus to the control it grew from. */
  closePop(focusBack?: boolean): void;
  /** True when the click belonged to a popover (opening, closing, or a choice inside one that is not a command). */
  popClick(target: Element): boolean;
  runBatch(change: Record<string, unknown>, doneText: (count: number) => string): Promise<void>;
}
