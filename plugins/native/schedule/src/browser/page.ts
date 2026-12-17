import { createFailureToast } from "@molis-ai/molis-work-plugin-sdk/browser";
import { required } from "./dom.js";
import type { OperationReview, ScheduleHost, Translate } from "./types.js";

const uiText = globalThis.t;

/** Everything the Schedule client shares between its parts: the page's elements and what is open on it. */
export interface SchedulePage {
  readonly host: ScheduleHost;
  readonly readText: Translate;
  readonly failure: ReturnType<typeof createFailureToast>;
  readonly workbench: HTMLElement;
  readonly list: HTMLElement;
  /** The new/edit form, in the detail pane where a task's detail goes. */
  readonly pane: HTMLElement;
  readonly form: HTMLFormElement;
  readonly errorEl: HTMLElement;
  readonly operationDialog: HTMLDialogElement;
  readonly operationForm: HTMLFormElement;
  /** The task the dialog edits ("" while it makes a new one). */
  editingTaskId: string;
  /** A write of the dialog is on its way: nothing in it can be used or closed. */
  creating: boolean;
  operationReview: OperationReview | null;
  operationBusy: boolean;
  /** Number of in-flight row/detail writes or manual detail refreshes. */
  changing: number;
  /** Counts the openings of the form, so a readiness answer from an earlier one is not shown in this one. */
  hinting: number;
  /** Counts the reads of the page (refreshStage), so an answer that comes back after a later read's does not draw over it. */
  refreshing: number;
  /** Rows past the first page are shown (「显示更多」): a read of the whole page asks for as many rows as are shown. */
  extended: boolean;
  /** The latest read of the page: an earlier one that answers late takes its outcome instead of drawing. */
  latestRefresh: Promise<boolean> | null;
}

/** The page of a mounted Schedule client, or null when this root has no Schedule workbench. */
export function createPage(host: ScheduleHost): SchedulePage | null {
  const workbench = document.querySelector<HTMLElement>("[data-schedule-workbench]"), list = document.querySelector<HTMLElement>("[data-schedule-list]");
  if (!workbench || !list) return null;
  return {
    host, readText: uiText.text, workbench, list, failure: createFailureToast(workbench, host.scope),
    pane: required(workbench, "[data-schedule-create-pane]"),
    form: required<HTMLFormElement>(workbench, "[data-schedule-create-form]"),
    errorEl: required(workbench, "[data-schedule-create-error]"),
    operationDialog: required<HTMLDialogElement>(workbench, "[data-schedule-operation-dialog]"),
    operationForm: required<HTMLFormElement>(workbench, "[data-schedule-operation-form]"),
    editingTaskId: "", creating: false, operationReview: null, operationBusy: false, changing: 0, hinting: 0, refreshing: 0, extended: false, latestRefresh: null,
  };
}
