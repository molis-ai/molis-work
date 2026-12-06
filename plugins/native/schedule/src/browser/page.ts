import { required } from "./dom.js";
import type { UiTaskGrantsAreaState } from "@molis-ai/molis-work-contracts/platform/ui";
import type { OperationReview, Readiness, ReminderReview, ScheduleHost, Translate, TaskReads } from "./types.js";

const uiText = globalThis.t;

/** Everything the Schedule client shares between its parts: the page's elements and what is open on it. */
export interface SchedulePage {
  readonly host: ScheduleHost;
  readonly readText: Translate;
  readonly workbench: HTMLElement;
  readonly list: HTMLElement;
  /** The new/edit form, in the detail pane where a task's detail goes. */
  readonly pane: HTMLElement;
  readonly form: HTMLFormElement;
  readonly errorEl: HTMLElement;
  readonly recoveryDialog: HTMLDialogElement;
  readonly recoveryForm: HTMLFormElement;
  readonly recoveryError: HTMLElement;
  readonly operationDialog: HTMLDialogElement;
  readonly operationForm: HTMLFormElement;
  /** The task the dialog edits ("" while it makes a new one). */
  editingTaskId: string;
  /** A write of the dialog is on its way: nothing in it can be used or closed. */
  creating: boolean;
  recovery: ReminderReview | null;
  recovering: boolean;
  operationReview: OperationReview | null;
  operationBusy: boolean;
  /** Number of in-flight row/detail writes or manual detail refreshes. */
  changing: number;
  /** Counts the openings of the form, so a readiness answer from an earlier one is not shown in this one. */
  hinting: number;
  /** Counts the reads of what the tasks may read, so a late answer does not overwrite a later one. */
  reading: number;
  /** Counts the reads of the page (refreshStage), so an answer that comes back after a later read's does not draw over it. */
  refreshing: number;
  /** Rows past the first page are shown (「显示更多」): a read of the whole page asks for as many rows as are shown. */
  extended: boolean;
  /** The latest read of the page: an earlier one that answers late takes its outcome instead of drawing. */
  latestRefresh: Promise<boolean> | null;
  /** The task just created: its detail says once that what it reads is chosen there. */
  created: string;
  /** Whether the project has a workspace, once read: a task that reads files only needs one. */
  ready?: Readiness;
  /**
   * The last answer of `/grants`, by task, and the tasks on the list when it was asked: a redraw for new words says it again on the
   * new rows instead of asking again (TGA-22).
   */
  taskReads?: { readonly known: ReadonlyMap<string, TaskReads>; readonly rows: ReadonlySet<string> };
  /** The platform's reads area in the open task's detail (area.ts): its element, and what closes it. */
  area: { readonly element: HTMLElement; readonly control: AbortController } | null;
  /** What the person last changed in the area, by task, with the read of the list under way then (newer than that read's answer). */
  readonly changes: Map<string, { readonly state: UiTaskGrantsAreaState; readonly during: number }>;
}

/** The page of a mounted Schedule client, or null when this root has no Schedule workbench. */
export function createPage(host: ScheduleHost): SchedulePage | null {
  const workbench = document.querySelector<HTMLElement>("[data-schedule-workbench]"), list = document.querySelector<HTMLElement>("[data-schedule-list]");
  if (!workbench || !list) return null;
  return {
    host, readText: uiText.text, workbench, list,
    pane: required(workbench, "[data-schedule-create-pane]"),
    form: required<HTMLFormElement>(workbench, "[data-schedule-create-form]"),
    errorEl: required(workbench, "[data-schedule-create-error]"),
    recoveryDialog: required<HTMLDialogElement>(workbench, "[data-schedule-recovery-dialog]"),
    recoveryForm: required<HTMLFormElement>(workbench, "[data-schedule-recovery-form]"),
    recoveryError: required(workbench, "[data-schedule-recovery-error]"),
    operationDialog: required<HTMLDialogElement>(workbench, "[data-schedule-operation-dialog]"),
    operationForm: required<HTMLFormElement>(workbench, "[data-schedule-operation-form]"),
    editingTaskId: "", creating: false, recovery: null, recovering: false, operationReview: null, operationBusy: false, changing: 0, hinting: 0, reading: 0, refreshing: 0, extended: false, latestRefresh: null, created: "",
    area: null, changes: new Map(),
  };
}
