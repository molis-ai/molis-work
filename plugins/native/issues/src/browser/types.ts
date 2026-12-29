import type { UiClientScope, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { DraftStore, DraftUpdateOptions, FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { CreatedIssue, Issue, IssueImage, IssueSummary } from "../store.js";
import type { IssueNote } from "./note.js";

export type { CreatedIssue, Issue, IssueImage, IssueSummary };

/** The common request lifetime plus the mounted page's event and timer ownership. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
  timeout(callback: () => void, delay: number): number;
  clearTimeout(id: number | undefined): void;
}

/** The page the person was on, as the shell reports it: a report, never proof of what was on screen. */
export interface PageReport { readonly url: string | null; readonly title: string | null }

/** What the workbench hands the Issue page's client. */
export type IssuesHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "bindDirectoryPage" | "root" | "side" | "route" | "pluginRoute" | "pluginId" | "drafts" | "confirmBox" | "readRefusal" | "onRefresh" | "showToast" | "returns"> & {
  mountPluginClient(root: HTMLElement): Scope | null;
  status?(state: string): void;
  page?(): unknown;
};

export type CaptureState = "organizing" | "attention";
/**
 * Why a capture waits for the person: Issue asked a question (`question`), named it but left the type to them (`pick`), or could not
 * name it (`failed`). The first two are the person's turn; a failure is said quietly (DESIGN.md: amber only for the person's turn).
 */
export type CaptureWait = "failed" | "question" | "pick";
/** A capture that has not become a record yet: the words and pictures, and where it stands. */
export interface Pending {
  id: string;
  text: string;
  images: IssueImage[];
  page: PageReport | null;
  state?: CaptureState;
  note?: IssueNote;
  failure?: unknown;
  missingShots?: boolean;
  kind?: CaptureWait;
  restored?: boolean;
  manual?: boolean;
  /** Fields changed since the last capture request, including changes awaiting a receipt check after reload. */
  edited?: (keyof EditorData)[];
  shots?: number;
  card?: { title: string; type: string };
}

/** What the editor is open on: a saved record, or a capture that still needs the person. */
export type Current = Issue | Pending;

export interface EditorData { title: string; type: string; description: string; images: IssueImage[] }
/** What fills the editor: a saved record, a capture, or a suggestion over the person's own words. */
export interface FillData { title?: string; type?: string; text?: string; description?: string; images?: IssueImage[] }

export interface ReviewJob { readonly target: Current | null; readonly data: EditorData; readonly controller: AbortController }
/** `type: null`: the model named no type Issue knows; the person keeps or picks one. */
export interface NamedResult { status: "named"; title: string; type: string | null }
/** The model gave a title but no type Issue knows: nothing was saved, and the person picks the type. */
export interface TitledResult { status: "needs_type"; title: string }
export interface QuestionResult { status: "needs_input"; question: string }
export interface SavedResult { status: "saved"; issue: CreatedIssue }

export interface MediaZoom {
  state(): string;
  fitsAtActual(): boolean;
  actual(): void;
  fit(keep?: boolean): void;
  dispose(): void;
}

declare global {
  var molisFit: ((area: HTMLElement) => void) | undefined;
  var molisDropZone: ((form: HTMLElement, on: (active: boolean) => void) => void) | undefined;
  var molisMediaZoom: ((view: HTMLElement, image: HTMLImageElement, options: { onChange(state: string): void }) => MediaZoom | undefined) | undefined;
}

export interface IssuesElements {
  readonly root: HTMLElement;
  readonly home: HTMLElement;
  readonly detail: HTMLElement;
  readonly composer: HTMLFormElement;
  readonly editor: HTMLFormElement;
  readonly list: HTMLElement;
  readonly gone: HTMLElement;
  readonly desc: HTMLTextAreaElement;
  readonly titleInput: HTMLTextAreaElement;
  readonly detailInput: HTMLTextAreaElement;
}

export interface IssuesState {
  rows: IssueSummary[];
  next: string | null;
  pending: Pending[];
  current: Current | null;
  editing: boolean;
  saving: boolean;
  images: IssueImage[];
  edits: IssueImage[];
  fresh: string | null;
  dirtyRows: Set<string>;
  readEpoch: number;
  reported: string;
  importing: number;
  restoring: boolean;
  review: ReviewJob | null;
  held: Set<string>;
}

/**
 * The page: its elements, state and the operations the parts call on each other. A part installs its own operations when the
 * client starts (list.ts, detail.ts, images.ts, capture.ts, review.ts); every part is installed before the page is used.
 */
export interface IssuesPage {
  readonly host: IssuesHost;
  readonly scope: Scope;
  readonly el: IssuesElements;
  readonly state: IssuesState;
  readonly mac: boolean;
  /** The page's drafts: the composer's words (`composerDraft`) and its screenshots, kept across a reload. */
  readonly drafts: DraftStore;
  readonly composerDraft: FormDraft;
  $<T extends HTMLElement = HTMLElement>(key: string): T;
  api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  read(id: string, signal?: AbortSignal): Promise<Issue>;
  run(work: () => Promise<unknown>): void;
  /** A line on the workbench's own toast queue; `undo` puts 撤销 on it. */
  toast(text: string, undo?: () => Promise<void>): void;
  primary(key: string, yes?: boolean): void;
  confirm(title: string, text: string, label: string, run?: () => Promise<unknown>): Promise<boolean>;
  /** The note above the editor; `ask` when it is Issue asking the person something (the person's turn). */
  flag(note?: IssueNote, missingShots?: boolean, failure?: unknown, ask?: boolean): void;
  pick(type?: string): void;
  fit(area: HTMLElement): void;
  values(): EditorData;
  changed(): Partial<EditorData>;
  draft(): boolean;
  ready(): void;
  fill(data: FillData): void;
  mode(): void;
  show(issue: Issue): void;
  open(id: string): Promise<void>;
  back(signal?: AbortSignal): Promise<void>;
  render(): void;
  /** Runs what draws the list, or needs what was just drawn in it, once no press is on it: a row drawn again under a press takes the click with it. */
  listSettled(draw: () => void): void;
  loadMore(): Promise<void>;
  refreshList(signal: AbortSignal, ids?: ReadonlySet<string>): Promise<void>;
  refreshDetail(signal: AbortSignal): Promise<void>;
  remember(): void;
  shots(items: IssueImage[], editable: boolean): string;
  paint(): void;
  pictures(change?: (items: IssueImage[]) => IssueImage[], options?: DraftUpdateOptions): Promise<void>;
  stopReview(): Promise<void>;
  reviewIssue(): Promise<void>;
  submit(): Promise<void>;
  checkCapture(item: Pending): Promise<void>;
  keep(item: Pending, data: EditorData): Promise<void>;
  redo(item: Pending): Promise<void>;
  abandon(item: Pending): Promise<void>;
  save(): Promise<void>;
}
