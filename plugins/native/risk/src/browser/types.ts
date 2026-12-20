import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { DraftStore, FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { RiskEvent, RiskLevel, RiskLink, RiskRecord, RiskRow, RiskStatus } from "../model.js";
import type { RiskReview } from "../review.js";

export type { ActionSubject, RiskEvent, RiskLevel, RiskLink, RiskRecord, RiskReview, RiskRow, RiskStatus };

/** The common request lifetime plus the mounted page's event and timer ownership. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the risk page's client. */
export type RiskHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "onRefresh" | "root" | "side" | "mount" | "drafts" | "invokeAction" | "openItem" | "openPlugin" | "surfaceFor" | "view" | "confirm" | "readRefusal">
  & Partial<Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "showToast">> & {
  mountPluginClient(root: HTMLElement): Scope | null;
};

interface OverviewFilter {
  status: "open" | "all" | "closed";
  impact: RiskLevel | "";
  owner_name: string;
  linked: "" | "some" | "none";
  /** One exact object chosen from the search source; takes precedence over `linked` when set. */
  linkedSubject: ActionSubject | null;
  linkedLabel: string;
}

export interface RiskPageState {
  /** `idle` is the side view before anything was opened in it. */
  view: "overview" | "record" | "new" | "idle";
  filter: OverviewFilter;
  rows: RiskRow[];
  /** Under the default view with nothing open: whether closed risks exist, so the page does not say there are none. */
  anyClosed: boolean;
  owners: string[];
  next: string | null;
  /** The overview could not be read: says so, never shows zero risks. */
  overviewError: { error: unknown } | null;
  loading: boolean;
  record: { risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] } | null;
  recordError: { error: unknown } | null;
  review: { state: "ok" | "unavailable"; review: RiskReview | null } | null;
  reviewError: { error: unknown } | null;
  /** The record last asked for, so a failed read can be tried again. */
  recordId: string;
  editing: boolean;
  pop: "" | "status" | "review" | "link" | "linked";
  /** While the review picker is open: what it holds, kept across a redraw of the page. */
  reviewPick: ReviewPick | null;
  busy: boolean;
  /** Monotonic counters so late responses from superseded overview or record reads never overwrite the active view. */
  overviewEpoch: number;
  recordEpoch: number;
  /** In-progress note text on the open record, kept across in-place re-renders (such as language switches). */
  noteDraft: string;
}

/** The review picker's own date: the day picked (`YYYY-MM-DD`, empty until one is), the month it shows and the time of day typed. */
export interface ReviewPick { day: string; year: number; month: number; time: string }

/** What the edit form holds. */
export interface RiskDraft { title: string; statement: string; impact: RiskLevel; likelihood: RiskLevel; treatment: string; owner_name: string }

export interface RiskPage {
  host: RiskHost;
  scope: Scope;
  root: HTMLElement;
  /** Where the page draws (inside the root, beside its style sheet). */
  body: HTMLElement;
  /** The one-risk view in the side panel (design C) rather than the stage. */
  side: boolean;
  state: RiskPageState;
  /** The page's drafts at the platform (`host.drafts`), one store for every form draft it keeps. */
  drafts: DraftStore;
  /** The open risk's note, kept at the platform until it is added (`formDraft`): a reload or a language switch gives it back. */
  note: FormDraft | null;
  /** The draft being written in the new/edit form, owned by this mounted page instance. */
  draft: RiskDraft;
  /** Embedded surface slots currently mounted in this page's body. */
  linkSlots: { dispose(): void } | null;
  /** Debounce timer and request sequence for this page's link search picker. */
  searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchSeq: number;
  render(): void;
  /** A risk action, refused or failed in the person's words. */
  call<O>(capability: string, input: unknown): Promise<O>;
  toast(message: string, failed?: boolean): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  failure(error: unknown, steps?: UiFailureSteps): void;
  /** Reads what is on screen again (the open risk, or the overview): how a write whose outcome is not known is checked. */
  recheck?: () => Promise<void>;
  /** Runs work; a failure becomes a toast. */
  run(work: () => Promise<unknown>): void;
}
