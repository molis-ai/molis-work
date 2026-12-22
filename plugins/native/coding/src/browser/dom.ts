import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiFailureSteps, UiClientScope, UiClientTranslate } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AgentStepBoard, AgentStepProgressSummary, AgentStepReportAuthor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sessionTitleText, type SessionTitleSource } from "../words.js";

/** A new element with the given text (none: empty) and class. */
export function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text = "", className = ""): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** Keep the page's context (what was kept, what may be stale) beside the request's own words and controls. */
export function showFailure(target: Element, error: unknown, context?: string, steps?: UiFailureSteps): void {
  if (isAbort(error)) return;
  molisWorkRequest.show(target, error, uiText.text("coding.error.request"), steps);
  if (context) target.prepend(context, " ");
}

/** A part the page's markup always has under a node; a missing one is a bug in the page, so it throws. */
export const part = requiredQuery(selector => "missing part: " + selector);

// Merged from browser/types.ts
export type Translate = UiClientTranslate;

/** The page's own lifetime (packages/ui-host client-lifecycle): its timers, listeners and requests end with the page. */
export interface Lifetime extends Pick<UiClientScope, "alive" | "visible" | "assertCurrent" | "signal" | "own" | "whenVisible"> {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, options?: boolean | AddEventListenerOptions): void;
  timeout(job: () => void, delay: number): number;
  clearTimeout(timer: number | undefined): void;
  observe<Observer extends MutationObserver | ResizeObserver | IntersectionObserver>(observer: Observer, target: Element, options?: MutationObserverInit): Observer;
  /** Reads `read` every `delay` ms while the page is visible; a failure goes to `onError`. */
  poll(read: (signal: AbortSignal) => unknown, delay: number, onError?: (error: unknown) => void): () => void;
  fetch(input: string, init?: RequestInit): Promise<Response>;
  /** Waits `ms`, or rejects when the page ends (or `signal` aborts) first. */
  delay(ms: number, signal?: AbortSignal): Promise<void>;
  nextFrame(): Promise<number>;
  frame(callback: (time: number) => void): number;
  cancelFrame(id: number): void;
}

/** One Element lookup under the Coding page's root; a missing element is a bug in the page, so it throws. */
export type Query = <Found extends Element = HTMLElement>(selector: string) => Found;

/** One request to the Coding routes (the path is under the plugin's own route); a failure is an Error that may carry the Host's `code`. */
export type Api = <Answer = unknown>(path: string, method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown, signal?: AbortSignal) => Promise<Answer>;

export type StatusMessage = string | { error: unknown; context?: string; steps?: UiFailureSteps };

/** What every piece of the Coding page gets from the page's client (src/browser/page.ts). */
export interface PagePorts {
  readonly lifetime: Lifetime;
  readonly translate: Translate;
  readonly q: Query;
  readonly api: Api;
  /** The session on show. */
  readonly current: () => string;
  readonly status: (text: StatusMessage, isError?: boolean) => void;
  /** Reads the session on show again. */
  readonly refresh: () => Promise<unknown>;
}

/** The shared receipt of the workbench (`host.receipts`): a link from a step or a bubble to the receipt Coding's conversation drew. */
export interface ReceiptLinks {
  link(container: Element, inputId: string, afterOpen?: () => void, kind?: "about" | "origin"): Node | null;
}

/** Draws the Host's review cards for the runs it is given in a container (`host.showReviews`). */
export type ShowReviews = (
  container: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null,
  scope?: { readonly runSession: string; readonly limit: number }, view?: { readonly lifetime: Lifetime; readonly signal?: AbortSignal },
) => unknown;

/** A model-facing explanation of a failure: what it was, and what to do. */
export interface FailureExplanation { readonly title: string; readonly hint: string }

// Merged from browser/shapes.ts
/** The JSON the Coding routes answer, as far as the page reads it (src/routes-*.ts write it). */

/** Who the Host says made a report: a kind the page words itself, the Host's own label, and a subtask's title. */
export type StepReportAuthor = AgentStepReportAuthor;

export interface StepReport { readonly by?: StepReportAuthor; readonly note: string; readonly at_ms?: number; readonly inputs?: readonly { readonly input_id: string }[] }

export type BoardProgressSummary = AgentStepProgressSummary;

export interface StepNode {
  readonly id: string;
  readonly title?: string;
  readonly state: string;
  readonly inserted?: AgentStepBoard["nodes"][number]["inserted"];
  readonly parent_id?: string;
  readonly story_points?: number | null;
  readonly estimate_source?: "agent" | "human";
  readonly estimate_reason?: string;
  readonly progress?: number;
  readonly progress_basis?: string;
  readonly skipped?: boolean;
  readonly scope_removed?: boolean;
  readonly unknown_outcome?: boolean;
  readonly owner?: AgentStepBoard["nodes"][number]["owner"];
  readonly depends_on?: readonly string[];
  /** The supplements that asked for the step. */
  readonly origins?: readonly { readonly input_id: string }[];
  readonly reports: readonly StepReport[];
}

export interface StepVerdict { readonly status: string; readonly notes: string; readonly revision: number; readonly taskboard_id: string; readonly board_version: number }

export interface PlanEntry {
  readonly run_id: string;
  readonly revision: number;
  readonly board_error?: string;
  readonly error?: string;
  readonly board?: { readonly taskboard_id: string; readonly plan: number; readonly version: number; readonly terminal?: boolean; readonly nodes: readonly StepNode[]; readonly progress_summary?: BoardProgressSummary };
  readonly plan?: { readonly content: { readonly title?: string; readonly steps: readonly { readonly title: string; readonly acceptance: string; readonly parent?: number; readonly story_points?: number; readonly estimate_source?: "agent" | "human"; readonly estimate_reason?: string }[] } };
  readonly verdicts?: Readonly<Record<string, StepVerdict>>;
}

export interface RunView { readonly ref: { readonly run_id: string }; readonly phase: string }

/** `GET /sessions/<id>`: the part of a session's read the step reports use. */
export interface SessionRead {
  readonly runs: readonly RunView[];
  readonly round_plans?: readonly PlanEntry[];
  readonly recovery_required?: boolean;
  readonly checkpoint_busy?: boolean;
}

/** What a person may change on a round's step graph; the Host checks each against the graph's version. */
export type Amendment =
  | { kind: "insert"; after: string; title: string; acceptance: string; origin?: string; mine?: true; parent_id?: string; story_points?: number; estimate_reason?: string }
  | { kind: "move"; node: string; direction: "up" | "down" }
  | { kind: "unblock"; node: string; note: string }
  | { kind: "skip"; node: string; reason: string }
  | { kind: "remove-scope"; node: string; reason: string }
  | { kind: "estimate"; node: string; story_points: number | null; reason?: string }
  | { kind: "progress"; node: string; progress: number; basis: string }
  | { kind: "assign"; node: string; to: "me" | "session" }
  | { kind: "resolve"; node: string; state: "succeeded" | "failed"; note: string }
  | { kind: "reconcile"; node: string; action: "confirm-done" | "rerun"; note: string };

/** A plan's identity across the rounds that continued it: its conversation board and which plan on it. */
export const planKey = (board: { readonly taskboard_id: string; readonly plan: number } | undefined) => board ? `${board.taskboard_id}#${board.plan}` : undefined;

// Merged from browser/session-title.ts
/**
 * A session title as a person reads it (`sessionTitleText`, `../session-title.js`): the untitled marker in the language of the
 * page, and the delegation mark beside the title of a session made for a delegation. Everything that shows a title to a person,
 * gives it to the shell or puts it in the Assistant's context goes through here; comparing, saving and the rename field keep the
 * raw value.
 */
export function sessionTitle(session: SessionTitleSource | null | undefined): string {
  return sessionTitleText(session, "");
}

// Merged from browser/matching.ts
/** Loose matching: every typed character in order, so "ctx" finds "上下文与用量 /usage" by its slash word too. */
export function matches(needle: string, ...hay: unknown[]): boolean {
  const word = needle.toLowerCase().trim();
  if (!word) return true;
  const characters = [...word];
  return hay.some(text => {
    const value = String(text || "").toLowerCase();
    if (value.includes(word)) return true;
    let at = 0;
    for (const char of value) {
      if (char === characters[at]) at++;
      if (at === characters.length) return true;
    }
    return false;
  });
}

/** The person is on a Mac (the keys are written ⌘ there). */
export const mac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** A shortcut as the platform writes it: `Mod+Alt+N` is ⌘⌥N on a Mac and Ctrl+Alt+N elsewhere. */
export function keyLabel(keys: string): string {
  const apple = mac();
  return keys.replace(/Mod/g, apple ? "⌘" : "Ctrl").replace(/Alt/g, apple ? "⌥" : "Alt").replace(/Shift/g, apple ? "⇧" : "Shift").replace(/\+/g, apple ? "" : "+");
}

// Merged from browser/step-actor.ts
/** Page words for a holder or report author; a subtask keeps its actual title, never the Host's label. */
export function stepActorText(_L: Translate, value: NonNullable<StepNode["owner"]> | StepReportAuthor): string {
  if (value.kind === "handover") return uiText.text("coding.board.reassigned");
  if (value.kind === "subtask") return value.title ? uiText.text("coding.board.holder-subtask", { title: value.title }) : uiText.text("coding.board.subtask");
  return value.kind === "session" ? uiText.text("coding.board.this-session") : value.kind === "person" ? uiText.text("coding.board.you") : value.kind === "none" ? uiText.text("coding.board.unclaimed") : uiText.text("coding.board.holder-other");
}
