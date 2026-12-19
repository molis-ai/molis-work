import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InboxView } from "./workbench.js";

export type InboxHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginRoute" | "route" | "view" | "openItem" | "openPlugin" | "surfaceFor" | "showToast" | "invokeAction" | "onRefresh">;

export interface InboxState {
  /** The status the list shows (the view buttons over it). */
  view: InboxView;
  /** What the person searched for, trimmed for matching only: the field keeps what they typed. */
  query: string;
  /** The rows picked in the list (its multi-select), by entry key. */
  picked: Set<string>;
  /** The entry open in the reading page, or "" while the list is shown. */
  selected: string;
}

/** What the parts of the page share. client.ts makes it; views.ts, select.ts and handle.ts install their parts on it. */
export interface InboxPage {
  readonly host: InboxHost;
  readonly root: HTMLElement;
  readonly state: InboxState;
  q<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T | null;
  all<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T[];
  /** Every row, in the list's order. */
  rows(): HTMLElement[];
  /** The rows the view and the search show, in order. */
  shownRows(): HTMLElement[];
  rowOf(key: string): HTMLElement | null;
  /** A status write of the person's own: it is not given up when they open another entry or go back to the list. */
  write(key: string, status: AttentionStatus, revision?: number): Promise<{ revision: number; status: AttentionStatus }>;
  /** Reads these entries again and draws them (their rows and details); the open entry stays open. */
  refreshEntries(keys: readonly string[]): Promise<void>;
  /** Opens an entry in the reading page; `focus` puts the keyboard on its title. */
  open(key: string, focus?: boolean): void;
  /** Back to the list; `focusRow` puts the keyboard on the row that was open. */
  collapse(focusRow?: boolean): void;
  /** The view, the counts, the rows shown, the empty state and the pager, from the rows as they are now. */
  applyView(): void;
  setView(view: InboxView): void;
  paintPicks(): void;
  /** Handles (or opens again) the entry of a row from its mark. */
  toggleRow(key: string): Promise<void>;
  /** The detail's 「标记已处理」「忽略」「重新打开」. */
  handleDetail(button: HTMLButtonElement): Promise<void>;
  /** The picked rows' bar. */
  batch(action: string, button: HTMLButtonElement): Promise<void>;
}

export const isActive = (status: string | undefined) => status === "open" || status === "in_progress";
/** Whether a status belongs in a view. */
export const inView = (status: string | undefined, view: InboxView) => view === "all" || (view === "open" ? isActive(status) : status === view);
export const keyOf = (row: HTMLElement) => row.dataset.inboxEntryKey ?? "";
export const titleOf = (row: HTMLElement | null | undefined) => row?.dataset.frameAssetTitle ?? "";
/** Motion is held still by the person's setting, or by the workbench (tests, a page in the background). */
export const still = () => document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
