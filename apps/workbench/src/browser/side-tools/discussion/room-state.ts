import { PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ImConclusionHead,
  ImExcerptOrigin,
  ImMember,
  ImMessage,
  ImMessagePage,
  ImRoom,
  ImThread,
} from "@molis-ai/molis-work-contracts/services/im";
import type { Place } from "./reading.js";
import type { DraftExcerpt } from "./drafts.js";

/** The message a draft answers. `state` is absent until its words have been read with today's access. */
export type Quote = { id: string; sequence: number } & (
  | { state?: undefined }
  | { state: "gone" }
  | { state: "read"; author: string; body: string }
);

/** Where the person was before they followed something, and what they pressed to follow it. */
export interface Stop {
  threadId: string;
  place: Place | null;
  back: number[];
  /** The message and the button in it, or the box, that led away. */
  from: { message: string; act: string };
}

/** What is being looked for, the same in both places. Replaced whole on every change. */
export interface Search {
  text: string;
  items: ImMessage[];
  next: string | null;
  /** An answer is here; until then an empty list says nothing. */
  answered: boolean;
  failed: boolean;
  /** The result the person opened last. */
  hit: string;
}

export interface DiscussionState {
  projectId: string;
  booted: boolean;
  booting: Promise<boolean> | null;
  member: ImMember | null;
  room: ImRoom | null;
  members: ImMember[];
  threads: ImThread[];
  unread: Record<string, boolean | number>;
  /** The newest version of each conclusion of the room; null when the service does not record any, or has not said. */
  conclusions: Map<string, ImConclusionHead> | null;
  /** The conclusion being written, by where its draft is kept and its name there; "" when none is. */
  note: string;
  /** How far this member has read each conversation, the main one under ""; null until the service has said. */
  positions: Record<string, number> | null;
  target: { kind: "main" | "thread"; threadId: string };
  /** One unbroken stretch of the open conversation. */
  messages: ImMessage[];
  /** The open conversation has been read; until then an empty list says nothing. */
  loaded: boolean;
  /** Earlier messages exist before the first one here. */
  older: boolean;
  /** More on either side could not be read, and waits for a retry or the next successful read. */
  moreFailed: boolean;
  /**
   * The cursors that led from the newest page back to this stretch; the last one is where the stretch ends. Empty when it runs
   * up to the newest message.
   */
  back: number[];
  /** The next read replaces the stretch instead of extending it. */
  stale: boolean;
  locate: string;
  search: Search | null;
  /** The way back: a place in a conversation, or the results a message was opened from. */
  trail: (Stop | "results")[];
  /** Where the person was before they opened a result. */
  origin: Stop | null;
  sourceMessage: ImMessage | null;
  quote: Quote | null;
  subjects: (ActionSubject & { label: string })[];
  /** Words from outside the chat that go with the next message. */
  excerpts: DraftExcerpt[];
  /** Attached objects seen with today's access, by kind and id: the name they go by now, or "" when not found. */
  checked: Map<string, string>;
  /** The last answer about where those words were taken from, the same way. */
  origins: Map<string, ImExcerptOrigin>;
  error: string | { cause: unknown };
  /** The error, while it says that the next one waits for the last to be settled. Reading the room does not settle that. */
  waiting: string;
  retryRefresh: (() => void) | null;
  /** Live updates have stopped: the discussion may be out of reach. */
  lost: boolean;
  seq: number;
}

export function createState(): DiscussionState {
  return {
    projectId: "",
    booted: false,
    booting: null,
    member: null,
    room: null,
    members: [],
    threads: [],
    unread: {},
    conclusions: null,
    note: "",
    positions: null,
    target: { kind: "main", threadId: "" },
    messages: [],
    loaded: false,
    older: false,
    moreFailed: false,
    back: [],
    stale: false,
    locate: "",
    search: null,
    trail: [],
    origin: null,
    sourceMessage: null,
    quote: null,
    subjects: [],
    excerpts: [],
    checked: new Map(),
    origins: new Map(),
    error: "",
    waiting: "",
    retryRefresh: null,
    lost: false,
    seq: 0,
  };
}

export const projectId = () => document.body?.dataset.projectId || "";
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
};
/** Puts `next` in `host`. A node that would look the same stays, so a press or the focus on it is not lost to a refresh. */
export function replaceChanged(host: HTMLElement, next: HTMLElement[], same = (_now: Element, _next: HTMLElement) => true): void {
  next.forEach((node, at) => {
    const now = host.children[at];
    if (now === node || (now && !next.includes(now as HTMLElement) && now.isEqualNode(node) && same(now, node))) return;
    if (now && !next.includes(now as HTMLElement)) now.replaceWith(node);
    else host.insertBefore(node, now ?? null);
  });
  while (host.children.length > next.length) host.lastElementChild!.remove();
}
/** A small button of the discussion's own lines. */
export function smallButton(label: string, run?: (button: HTMLButtonElement) => void, variant: "ghost" | "secondary" = "ghost") {
  const node = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", label);
  node.type = "button";
  if (run) node.addEventListener("click", () => run(node));
  return node;
}
/** Asks for what comes next, once. It keeps the focus while the answer is on its way, so the first of what comes can take it. */
export const nextButton = (label: string, run: () => void) =>
  smallButton(label, (button) => {
    if (button.ariaDisabled === "true") return;
    button.ariaDisabled = "true";
    run();
  });
/** A search that failed, with the way to ask again. */
export function searchFailure(text: string, retry: HTMLButtonElement): HTMLElement {
  const row = el("div", "mw-disc-search-error");
  row.setAttribute("role", "alert");
  row.append(el("span", "", text), retry);
  return row;
}
export const today = () => globalThis.format.date(new Date().toISOString(), "date");
/** When it was said: the time alone today, with its date on any other day. */
export const formatTime = (iso: string) =>
  iso ? globalThis.format.date(iso, globalThis.format.date(iso, "date") === today() ? "time" : "datetime") : "";
/** What someone said here in one piece: their own words, or without any the ones they quoted from outside, never as if they were their own. */
export const saidIn = ({ body, excerpts }: Pick<ImMessage, "body" | "excerpts">) =>
  body || (excerpts?.length ? globalThis.t.text("workbench.discussion.excerpt-only", { text: excerpts.map(({ text }) => text).join("\n") }) : "");
/** A reply shared to the main discussion: the topic it is from, who said it and what. */
export const sharedLine = (shared: NonNullable<ImMessage["shared_reply"]>, title = shared.thread_title) =>
  (title || "") +
  " · " +
  (shared.author?.display_name || "") +
  ": " +
  (saidIn(shared) || globalThis.t.text("workbench.discussion.objects-only"));
/** What a message says: its own words, the reply it shares, or that it only carries objects. */
export function wordsOf(message: ImMessage): string {
  const { shared_reply: shared } = message;
  return saidIn(message) || (shared && saidIn(shared) ? sharedLine(shared) : globalThis.t.text("workbench.discussion.objects-only"));
}
// Room order is creation order, even when the list is sorted by unread or recent activity.
// Threads are replaced as a group. Keep numbering and lookup linear across a long result list.
const namesByRoom = new WeakMap<ImThread[], Map<string, string>>();
function topicNames(threads: ImThread[]): Map<string, string> {
  const known = namesByRoom.get(threads);
  if (known) return known;
  const counts = new Map<string, number>(), names = new Map<string, string>();
  for (const { id, title } of threads) {
    const number = (counts.get(title) ?? 0) + 1;
    counts.set(title, number);
    names.set(id, number === 1 ? title : globalThis.t.text("workbench.discussion.numbered-topic", { number, title }));
  }
  namesByRoom.set(threads, names);
  return names;
}

/** What a conversation goes by: the topic's own name, or the project's main discussion. */
export const titleOf = ({ threads }: DiscussionState, threadId: string) =>
  threadId
    ? topicNames(threads).get(threadId) || globalThis.t.text("workbench.discussion.topic-untitled")
    : globalThis.t.text("workbench.discussion.main-title");
/** The project whose discussion this is, by the name the page has it under; the personal space is one too. */
export const spaceName = () => document.body?.dataset.projectTitle || "";
/** The personal space's discussion is read by nobody else, ever. */
const alone = () => projectId() === PERSONAL_SPACE_PROJECT_ID;
/** What an empty box says: where the words will be. */
export function writeHint(state: DiscussionState): string {
  const { threadId } = state.target;
  if (!threadId && (alone() || state.members.length < 2)) return globalThis.t.text("workbench.discussion.write-self");
  return globalThis.t.text("workbench.discussion.write-in", { name: threadId ? titleOf(state, threadId) : spaceName() });
}
/** Before the first message: what comes of what is written here, and who will read it. */
export const emptyWords = ({ members }: DiscussionState) =>
  alone() || members.length < 2
    ? globalThis.t.text("workbench.discussion.empty-self")
    : globalThis.t.text("workbench.discussion.empty-in", { space: spaceName() });
export const errorText = (error: unknown) =>
  molisWorkRequest.text(error, globalThis.t.text("workbench.discussion.request-failed"));
/** Says what went wrong. A failed request also brings its own next step and the number to report it by. */
export function showError(
  target: HTMLElement,
  error: DiscussionState["error"],
  fallback = globalThis.t.text("workbench.discussion.request-failed"),
): void {
  if (typeof error === "string") target.textContent = error;
  else molisWorkRequest.show(target, error.cause, fallback);
}
/** `reads`: asking again does no harm, so a lost answer is a failed read. Opening the room is one, though it is asked with a body. */
export const imApi = <T>(path: string, body?: unknown, reads = body === undefined) =>
  molisWorkRequest<T>("/im/api" + path, {
    ...(body === undefined ? {} : { body, readOnly: reads }),
    fallback: reads
      ? globalThis.t.text("workbench.discussion.read-failed")
      : globalThis.t.text("workbench.discussion.request-failed"),
  });

/** One conversation as one member sees it: account, project, room and topic. */
export const conversationKey = (state: DiscussionState) =>
  JSON.stringify([projectId(), state.member?.id ?? "", state.room?.id ?? "", state.target.threadId]);

export const accessEnded = (error: unknown) =>
  [401, 403].includes((error as { status?: number } | null)?.status ?? 0);
/** What the draft refers to cannot be read again until access is back. */
export const lostAccess = ({ error }: DiscussionState) => typeof error === "object" && accessEnded(error.cause);
export const pageReader = (path: string) => (before: number | null) =>
  imApi<ImMessagePage>(
    path + "/messages?limit=50" + (before === null ? "" : "&before=" + encodeURIComponent(before)),
  );
