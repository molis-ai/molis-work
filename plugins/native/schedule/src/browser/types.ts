import type { UiClientScope, UiClientTranslate, UiPageView, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

export type Translate = UiClientTranslate;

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
