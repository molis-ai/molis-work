import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { NotificationPutOff } from "@molis-ai/molis-work-contracts/services/notifications";
import type { BackgroundTaskRow, WorkLineEvent, WorkPathStep } from "@molis-ai/molis-work-contracts/services/mainline";
import type { MainlineContentEntryView, MainlineViewResponse } from "../mainline-ui.js";

/** What waits on the person and what is under way, as this window last read it: the bar at the bottom, its cards and this page show the one state. */
export interface MattersLine {
  read(): { readonly events: readonly WorkLineEvent[]; readonly tasks: readonly BackgroundTaskRow[]; readonly putOffs: readonly NotificationPutOff[]; readonly state: "loading" | "ready" | "error" };
  /** The tasks that ask the person something they put off: they do not count as waiting for them now. */
  quiet(): readonly BackgroundTaskRow[];
  /** What stopped for the person with no task behind it, but for what they put off. */
  stopped(): readonly ActionSubject[];
  /** While the matters show, the line is the whole project's and not only that of the matter in hand. */
  whole(on: boolean): void;
  changed(run: () => void): () => void;
  /** The questions of these tasks, drawn and answered as everywhere else. */
  questions(tasks: readonly BackgroundTaskRow[]): string;
  /** Opens the times something can be put off to. */
  putOff(step: Pick<WorkPathStep, "subject" | "title" | "event" | "asks">, from: HTMLElement, within: HTMLElement): void;
  /** Leaves it until its owner says something new about it, or until then where nobody will. */
  passOver(step: Pick<WorkPathStep, "subject" | "title" | "event" | "asks">, until?: string): void;
  takeBack(id: string): void;
}

/** POST also carries queries. A lost reply to a query is safe to read again. */
export function matterRequests(request: UiRequest, host: { route(path: string): string }) {
  const post = (readOnly: boolean) => <T = unknown>(path: string, body: Record<string, unknown> = {}) =>
    request<T>(host.route(path), { method: "POST", body, readOnly });
  return { read: post(true), call: post(false) };
}

export interface MattersHost extends ReturnType<typeof matterRequests> {
  readonly projectId: string;
  readonly line: MattersLine;
  readonly view: { read(): MainlineViewResponse; readonly state: () => "idle" | "loading" | "error" | "ready"; refresh(): Promise<MainlineViewResponse | null>; changed(run: () => void): () => void };
  /** One that says on its way how far it is. Stopped, it ends there. */
  stream<T = unknown>(path: string, signal: AbortSignal, progress: (event: { stage: string; progress: number }) => void): Promise<T>;
  toast(message: unknown, error?: boolean): void;
  undoable(message: string, undo: () => void): void;
  openPlace(place: { readonly kind?: string; readonly surface: string; readonly id: string | null; readonly title: string }): void;
  /** `beside`: next to what is in front, which stays. */
  openObject(subject: ActionSubject, beside?: boolean): Promise<boolean>;
  pluginTitle(surface: string): string;
  /** What is in front of the person now. */
  front(): { readonly surface: string; readonly id: string | null } | null;
  openPage(): boolean;
  /** Hands the matter to the Assistant, in a new conversation that belongs to it. */
  ask(words: string, itemId: string): Promise<boolean>;
  /** Lets a conversation of the Assistant's that stopped for the person go on, in these words, whichever one is on the page. */
  goOn(workId: string, words: string): Promise<void>;
  putIn(itemId: string, entries?: readonly MainlineContentEntryView[]): void;
  /** Runs when anything in the project changed, whichever plugin's it is. */
  heard(run: () => void): void;
  /** The column at the left, which the line may stand in. Lending it changes nothing the person keeps: given back, it is as they had it. */
  readonly column: { readonly list: HTMLElement | null; isOpen(): boolean; lend(on: boolean): void; changed(run: () => void): void };
}
