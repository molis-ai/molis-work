import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiClientScope, UiFailureSteps, UiPageView, UiPluginClientHost, UiRequestScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFailureToast, isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";

/** What the workbench hands Schedule's client: the shared host fields it uses, its stage data and confirm dialog. */
export interface ScheduleHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "route" | "confirm" | "onRefresh" | "pluginRoute" | "pluginId"> {
  readonly scope?: UiClientScope;
  readonly view: Pick<UiPageView<HTMLElement>, "initial" | "readData">;
  mountPluginClient(root: HTMLElement): UiClientScope | null;
}

/** Which kind of row is open: a conversation task, or an alarm another plugin registered (and the operations on it). */
export type RowKind = "task" | "job";

/** What the new-task form and a task's detail hint at: a `false` says that is not set up yet. */
export type Readiness = Partial<Record<"model" | "workspace", boolean>>;

export interface TaskAnswer { readonly task: { readonly task_id: string } }

/** The operation recovery decision being reviewed in the dialog. */
export interface OperationReview { readonly id: string; readonly decision: string; input: { decision: string; occurrence_due_at?: string } | null }

/** Everything the Schedule client shares between its parts: the page's elements and what is open on it. */
export interface SchedulePage {
  readonly host: ScheduleHost;
  readonly scope: UiClientScope;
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

/** One POST of a JSON body that must succeed (`path` follows the plugin's route): the answer, or an error that says why in the Host's words. */
export const post = <T = unknown>(host: ScheduleHost, path: string, body: Record<string, unknown>, fallback: string, scope: UiRequestScope | undefined = host.scope): Promise<T> =>
  molisWorkRequest<T>(host.pluginRoute(path), { method: "POST", body, fallback, ...(scope ? { scope } : {}) });

/** One read of a route (`path` follows the plugin's route). */
export const read = <T>(host: ScheduleHost, path: string, signal?: AbortSignal, scope: UiRequestScope | undefined = host.scope): Promise<T> =>
  molisWorkRequest<T>(host.pluginRoute(path), { ...(signal ? { signal } : {}), ...(scope ? { scope } : {}) });

export const scheduleDate = (at: string) => format.date(at, "month-day-time");
export const required = requiredQuery(selector => `Schedule page: ${selector} is missing`);

/** The detail on show for a row, by the id its `data-schedule-detail` carries. */
export const detailOf = (workbench: ParentNode, id: string): HTMLElement | undefined =>
  [...workbench.querySelectorAll<HTMLElement>("[data-schedule-detail]")].find(item => item.dataset.scheduleDetail === id);

/** Says why an action on a detail did not happen, under that detail's buttons. */
export function showActionStatus(from: Element, fallback: string, error?: unknown, steps?: UiFailureSteps): void {
  const status = from?.closest("[data-schedule-detail]")?.querySelector<HTMLElement>("[data-schedule-action-status]");
  if (status) showFailure(status, error, fallback, steps);
}

export function showFailure(slot: HTMLElement, error: unknown, fallback: string, steps?: UiFailureSteps): void {
  if (isAbort(error)) return;
  slot.hidden = false;
  molisWorkRequest.show(slot, error, fallback, steps);
}

/** A one-line message in a dialog's error slot; an empty message hides it. */
export function showMessage(slot: HTMLElement, message: string): void {
  slot.textContent = message;
  slot.hidden = !message;
}
