import { PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ImConclusionHead,
  ImExcerptOrigin,
  ImMember,
  ImMessage,
  ImMessagePage,
  ImRoom,
  ImRoomState,
  ImThread,
  ImThreadState,
} from "@molis-ai/molis-work-contracts/services/im";
import type { Place, Reading } from "./reading.js";
import type { DraftExcerpt, Drafts } from "./drafts.js";
import type { DiscussionView } from "./view.js";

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
  dockedRight: boolean;
  bottomActive: boolean;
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
    dockedRight: false,
    bottomActive: false,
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
/** Who can read it; nothing until its members have been read. */
function readers({ members, member }: DiscussionState): string {
  if (alone()) return globalThis.t.text("workbench.discussion.only-you");
  if (members.length === 1 && members[0]!.id === member?.id) return globalThis.t.text("workbench.discussion.just-you-now");
  return members.length ? globalThis.t.text("workbench.discussion.member-count", { count: members.length }) : "";
}
/** What the open conversation is headed with, on the right and at the bottom: its name, then the space it is in and who can read it. */
export const headOf = (state: DiscussionState) => ({
  title: titleOf(state, state.target.threadId),
  note: [spaceName(), readers(state)].filter(Boolean).join(" · "),
});
/** What an empty box says: where the words will be. */
export function writeHint(state: DiscussionState): string {
  const { threadId } = state.target;
  if (alone() && !threadId) return globalThis.t.text("workbench.discussion.write-self");
  return globalThis.t.text("workbench.discussion.write-in", { name: threadId ? titleOf(state, threadId) : spaceName() });
}
/** Before the first message: who will read it. */
export const emptyWords = () =>
  alone()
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

const highlights = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
function highlightMessage(id: string): void {
  for (const node of document.querySelectorAll<HTMLElement>(
    '.mw-disc-scroll > [data-message="' + CSS.escape(id) + '"]',
  )) {
    // Come to twice in a row, it stays marked for as long as the second time asks.
    clearTimeout(highlights.get(node));
    node.dataset.highlight = "true";
    highlights.set(
      node,
      setTimeout(() => {
        delete node.dataset.highlight;
      }, 1800),
    );
  }
}

/** Takes everything read from the room off the page. The person's own draft is kept apart and stays. */
function forgetRoom(state: DiscussionState): void {
  state.booted = false;
  state.members = [];
  state.threads = [];
  state.unread = {};
  state.conclusions = null;
  state.positions = null;
  state.seq++;
  state.back = [];
  state.stale = false;
  state.loaded = false;
  state.older = false;
  state.moreFailed = false;
  state.locate = "";
  state.search = null;
  state.trail = [];
  state.origin = null;
  state.messages = [];
  state.sourceMessage = null;
  // The draft still answers that message. Its words are read again if access returns.
  if (state.quote) state.quote = { id: state.quote.id, sequence: state.quote.sequence };
  state.checked = new Map();
  state.origins = new Map();
  // It names what is in the project, and picks for a draft that can no longer be sent here.
  document.querySelector<HTMLDialogElement>("[data-discussion-object-dialog][open]")?.close();
}

function resetStateForProject(state: DiscussionState): void {
  forgetRoom(state);
  state.booting = null;
  state.member = null;
  state.room = null;
  state.target = { kind: "main", threadId: "" };
  state.subjects = [];
  state.excerpts = [];
  state.quote = null;
  state.error = state.waiting = "";
  state.retryRefresh = null;
}

interface RoomEventStream {
  close(): void;
  direct?: boolean;
}

function openRoomEventStream(
  state: DiscussionState,
  roomId: string,
  scheduleRefresh: () => void,
  onRevoked: () => void,
): RoomEventStream {
  state.lost = false;
  if (typeof globalThis.molisWorkSubscribeShellEvents === "function") {
    return globalThis.molisWorkSubscribeShellEvents({
      frame: (frame) => {
        if (
          frame.kind === "reset" ||
          (frame.kind === "platform" && (frame.topic === "discussion" || frame.topic === "cloud-im"))
        )
          scheduleRefresh();
      },
      status: (status) => {
        if (status === "lost") {
          state.lost = true;
          // A conclusion cannot be taken back, so whoever writes one is told at once when the discussion cannot be reached.
          if (state.note) scheduleRefresh();
        } else if (status === "open" && state.lost) {
          state.lost = false;
          scheduleRefresh();
        }
      },
    });
  }
  const src = new EventSource("/im/api/rooms/" + encodeURIComponent(roomId) + "/events");
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    src.close();
  };
  const onChange = () => scheduleRefresh();
  for (const type of ["ready", "reset", "change"]) src.addEventListener(type, onChange);
  src.addEventListener("revoked", () => {
    close();
    onRevoked();
  });
  src.onmessage = onChange;
  return { close, direct: true };
}

export const accessEnded = (error: unknown) =>
  [401, 403].includes((error as { status?: number } | null)?.status ?? 0);
/** What the draft refers to cannot be read again until access is back. */
export const lostAccess = ({ error }: DiscussionState) => typeof error === "object" && accessEnded(error.cause);
const pageReader = (path: string) => (before: number | null) =>
  imApi<ImMessagePage>(
    path + "/messages?limit=50" + (before === null ? "" : "&before=" + encodeURIComponent(before)),
  );

/** Reads the page that holds a message, walking back from `initial`. */
async function readPageOf(
  id: string,
  initial: { page: ImMessagePage; back: number[] },
  read: ReturnType<typeof pageReader>,
  current: () => boolean,
): Promise<typeof initial | null> {
  let { page, back } = initial;
  while (!page.messages.some((message) => message.id === id)) {
    const next = page.has_more ? page.next_before : null,
      last = back.at(-1);
    if (next == null || (last !== undefined && next >= last)) return null;
    back = [...back, next];
    page = await read(next);
    if (!current()) return null;
  }
  return { page, back };
}
/** Goes on reading towards the beginning until `to` is in hand, so nothing in between is missing. */
async function readBackTo(
  to: number | null,
  { messages, has_more: older }: Pick<ImMessagePage, "messages" | "has_more">,
  read: ReturnType<typeof pageReader>,
  current: () => boolean,
): Promise<{ messages: ImMessage[]; older: boolean } | null> {
  while (to !== null && older && messages[0]!.sequence > to) {
    const page = await read(messages[0]!.sequence);
    if (!current()) return null;
    messages = [...page.messages, ...messages];
    older = page.has_more && page.messages.length > 0;
  }
  return { messages, older };
}

async function fetchRoomMessages(
  state: DiscussionState,
  roomPath: (threadId?: string) => string,
  view: DiscussionView,
  reading: Reading,
): Promise<void> {
  if (!state.room) return;
  const mine = ++state.seq,
    key = conversationKey(state);
  const current = () => mine === state.seq && key === conversationKey(state);
  const threadId = state.target.threadId,
    { locate, back } = state,
    before = back.at(-1) ?? null;
  const read = pageReader(roomPath(threadId));
  try {
    const [initial, , threadState] = await Promise.all([
      read(before),
      reading.refresh().catch(() => {}),
      threadId ? imApi<ImThreadState>(roomPath(threadId)).catch(() => null) : Promise.resolve(null),
    ]);
    if (!current()) return;
    const replace = state.stale || !state.loaded,
      away = Boolean(locate) && (replace || !state.messages.some((message) => message.id === locate));
    const visit = away ? await readPageOf(locate, { page: initial, back }, read, current) : null;
    if (!current()) return;
    // They read on meanwhile, past a message that could not be read before (`reading.ts`): this is a refresh now, and moves nobody.
    if (locate && !state.locate) return fetchRoomMessages(state, roomPath, view, reading);
    // A later page joined meanwhile: this answer ends where the stretch ended before, and would cut that page off again.
    if (back !== state.back) return fetchRoomMessages(state, roomPath, view, reading);
    // Join what is already here, or go back to where the person stopped, so nothing in between is missing. A message found on
    // the newest page is among what says how much is unread, so none of that may be missing either.
    const seen = replace ? undefined : state.messages.at(-1)?.sequence,
      to = visit ? (visit.back.length ? null : reading.unreadFrom()) : (seen ?? reading.reach()),
      joined = await readBackTo(to, visit?.page ?? initial, read, current);
    if (!joined) return;
    if (back !== state.back) return fetchRoomMessages(state, roomPath, view, reading);
    const { messages, older } = joined,
      kept =
        visit || replace ? [] : state.messages.filter((m) => !messages.length || m.sequence < messages[0]!.sequence);
    state.messages = [...kept, ...messages];
    if (!kept.length) state.older = older;
    if (visit) state.back = visit.back;
    const missing = away && !visit;
    // Asked for while this was read, it is for the read that follows.
    if (state.locate === locate) state.locate = "";
    state.stale = false;
    state.loaded = true;
    state.error = missing ? globalThis.t.text("workbench.discussion.message-unavailable") : state.waiting;
    state.retryRefresh = null;
    state.moreFailed = false;
    state.sourceMessage = threadState?.context?.at(-1) || null;
    if (replace || locate) reading.arrive(missing ? "" : locate);
    reading.count();
    view.paintAll();
    view.checkAttached();
    if (locate && !missing) highlightMessage(locate);
  } catch (error) {
    if (current()) throw error;
  }
}

async function bootRoom(
  state: DiscussionState,
  loadDraft: () => void,
  view: DiscussionView,
  ops: {
    closeEvents: () => void;
    refreshRoom: () => Promise<void>;
    subscribe: () => void;
    left: () => void;
    readFailed: (error: unknown) => void;
  },
): Promise<boolean> {
  const pid = projectId();
  if (!pid) {
    ops.closeEvents();
    return false;
  }
  if (state.projectId && state.projectId !== pid) {
    ops.closeEvents();
    resetStateForProject(state);
    // Nothing of the project just left stays on screen while the next one opens.
    ops.left();
    view.paintAll();
  }
  if (state.projectId !== pid) {
    state.projectId = pid;
    // Typing starts before the room answers, so the saved words and objects are in place first.
    loadDraft();
    // So does whose space it is, and what the box is called.
    view.paintPlace();
    view.paintDraft();
  }
  if (state.booted && state.room) return true;
  if (state.booting) return state.booting;
  // An answer for a project the person has left since is dropped, and never fills the one they are in now.
  const mine = () => state.booting === booting,
    here = () => mine() && projectId() === pid;
  const booting = (async () => {
    try {
      // It says who the person is here. Unanswered, they are not known yet, which is not the same as being new.
      await molisWorkRequest("/projects/" + encodeURIComponent(pid) + "/api/im/connect", {
        body: {},
        readOnly: true,
        fallback: globalThis.t.text("workbench.discussion.read-failed"),
      });
      const sess = await imApi<{ member: ImMember | null }>("/session");
      if (!here()) return false;
      state.member = sess?.member || null;
      state.booted = true;
      state.error = "";
      if (state.member) {
        const opened = await imApi<{ room: ImRoom | null }>("/projects/" + encodeURIComponent(pid) + "/room", {}, true);
        if (!here()) return false;
        state.room = opened?.room || null;
        if (state.room) {
          // Before the first read, which can fail and be tried again: what comes in from now on is heard either way.
          ops.subscribe();
          await ops.refreshRoom();
          if (!here()) return false;
        } else view.paintAll();
      } else view.paintAll();
      return Boolean(state.room);
    } catch (error) {
      if (here()) ops.readFailed(error);
      return false;
    } finally {
      if (mine()) state.booting = null;
    }
  })();
  state.booting = booting;
  return booting;
}

export function createRoom(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  reading: Reading,
) {
  const { setError, paintAll } = view;
  let events: RoomEventStream | null = null,
    eventsRoomId = "";
  let refreshTimer: ReturnType<typeof setTimeout> | undefined,
    refreshInFlight = false,
    refreshPending = false;
  let loadingMore = ""; // the conversation whose earlier or later messages are being read
  /**
   * The message they asked for that could not be read. The next read still takes them there, until they read on by themselves
   * (`reading.ts`); after that only asking again does, however often it has failed since. Any read that succeeds ends it.
   */
  let wanted: { key: string; id: string } | null = null;

  const closeEvents = () => {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    if (events) {
      try {
        events.close();
      } catch {
        /* already closed */
      }
      events = null;
      eventsRoomId = "";
    }
  };
  // Not before the page is really left: someone asked whether to leave can stay, and what others say still comes in.
  window.addEventListener("pagehide", closeEvents);

  const roomPath = (threadId = state.target.threadId) =>
    "/rooms/" + encodeURIComponent(state.room!.id) + (threadId ? "/threads/" + encodeURIComponent(threadId) : "");
  const refreshMessages = async () => {
    await fetchRoomMessages(state, roomPath, view, reading);
    if (!state.retryRefresh) wanted = null;
  };
  /** Adds a page on one side of the messages here. After a failure it waits for the person to retry. */
  const loadMore = async (side: 0 | -1, add: (current: () => boolean) => Promise<void>): Promise<void> => {
    const key = conversationKey(state),
      { back } = state,
      edge = state.messages.at(side)?.id;
    // While these messages wait to be replaced, a page beside them would be thrown away and asked for again.
    if (!edge || !state.room || state.stale || state.moreFailed || loadingMore === key) return;
    loadingMore = key;
    const current = () =>
      key === conversationKey(state) && back === state.back && !state.stale && state.messages.at(side)?.id === edge;
    try {
      await add(current);
      if (loadingMore === key) loadingMore = "";
      if (key === conversationKey(state)) paintAll();
    } catch (error) {
      if (loadingMore === key) loadingMore = "";
      if (!current()) return;
      if (accessEnded(error)) return readFailed(error);
      state.moreFailed = true;
      setError({ cause: error }, () => {
        state.moreFailed = false;
        setError("");
        void loadMore(side, add);
      });
    }
  };
  const addOlder = async (current: () => boolean) => {
    const page = await pageReader(roomPath())(state.messages[0]!.sequence);
    if (!current()) return;
    state.messages = [...page.messages, ...state.messages];
    state.older = page.has_more && page.messages.length > 0;
  };
  /** Goes on from a stretch of history along the pages that led to it. */
  const addNewer = async (current: () => boolean) => {
    const read = pageReader(roomPath()),
      back = state.back.slice(0, -1),
      { messages: here } = state,
      end = here.at(-1)!.sequence;
    // The newest page may have moved on since: read back to where this stretch ends.
    const page = await read(back.at(-1) ?? null);
    if (!current()) return;
    const next = await readBackTo(state.back.at(-1)!, page, read, current);
    if (!next) return;
    let whole = { messages: [...here, ...next.messages.filter(({ sequence }) => sequence > end)], older: state.older };
    if (!back.length) {
      // At the newest message again, where the messages here say what is unread: none of those may be missing above.
      const full = await readBackTo(reading.reach(true), { ...whole, has_more: whole.older }, read, current);
      if (!full) return;
      whole = full;
    }
    // The end of a stretch is not the end of the conversation: joining the rest leaves the person at the line they are on.
    const place = back.length ? undefined : reading.now();
    state.messages = whole.messages;
    state.older = whole.older;
    state.back = back;
    if (place !== undefined) reading.resume(place, true);
    reading.count();
  };
  const loadOlder = async () => {
    if (state.older) await loadMore(0, addOlder);
  };
  const loadNewer = async () => {
    if (state.back.length) await loadMore(-1, addNewer);
  };
  const openLatest = () => {
    wanted = null;
    state.back = [];
    state.locate = "";
    state.stale = true;
    void refreshMessages().catch(readFailed);
  };
  const readFailed = (error: unknown) => {
    // Access ended: what it let the person see goes with it, and the next try connects again.
    // A direct fallback EventSource has no shared shell stream to hear recovery on, so close it to avoid 401/403 reconnect loops.
    if (accessEnded(error)) {
      if (events?.direct) closeEvents();
      forgetRoom(state);
      reading.reset();
    }
    const key = conversationKey(state);
    if (state.locate) wanted = { key, id: state.locate };
    // Somewhere else: what an earlier read was for is no longer what this one is about.
    else if (!state.retryRefresh || wanted?.key !== key || accessEnded(error)) wanted = null;
    setError({ cause: error }, () => {
      if (wanted?.key === conversationKey(state)) state.locate = wanted.id;
      return retryRead();
    });
    paintAll();
  };
  const refreshRoom = async () => {
    if (!state.room) return;
    const room = state.room.id,
      project = projectId();
    const info = await imApi<ImRoomState>("/rooms/" + encodeURIComponent(room));
    if (room !== state.room?.id || project !== projectId()) return;
    state.room = info.room || state.room;
    state.members = info.members || [];
    state.threads = info.threads || [];
    state.conclusions = info.conclusions ? new Map(info.conclusions.map((head) => [head.conclusion_id, head])) : null;
    await refreshMessages();
  };
  /** After a write that landed: its own failure is a failed read, not a failed write. */
  const reread = async () => {
    const room = state.room?.id;
    try {
      await refreshRoom();
    } catch (error) {
      if (room === state.room?.id) readFailed(error);
    }
  };
  const scheduleRefresh = () => {
    if (refreshTimer || !state.room) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void runCoalescedRefresh();
    }, 150);
  };
  /** Another page has made this browser somebody else here. Taking that back unasked would cut that page off, so it waits for the person. */
  const handedOn = async () => {
    const now = await imApi<{ member: ImMember | null }>("/session").catch(() => null);
    return Boolean(now?.member && state.member && now.member.id !== state.member.id);
  };
  const runCoalescedRefresh = async () => {
    if (!state.room) return;
    if (refreshInFlight) {
      refreshPending = true;
      return;
    }
    refreshInFlight = true;
    try {
      if (state.booted || state.projectId !== projectId()) await reread();
      // Access had ended and something moved again: connecting says whether it is back, and as whom.
      else if (!(await handedOn()) && state.projectId === projectId()) await ensureReady();
    } finally {
      refreshInFlight = false;
      if (refreshPending && state.room) {
        refreshPending = false;
        scheduleRefresh();
      }
    }
  };
  const subscribe = () => {
    if (!state.room) {
      closeEvents();
      return;
    }
    if (events) {
      if (eventsRoomId === state.room.id) return;
      closeEvents();
    }
    const roomId = state.room.id;
    const stream = openRoomEventStream(state, roomId, scheduleRefresh, () => {
      if (events !== stream) return;
      closeEvents();
      void (async () => {
        try {
          await refreshRoom();
          if (state.booted && state.room?.id === roomId && !events) subscribe();
        } catch (error) {
          if (roomId === state.room?.id) {
            if (!accessEnded(error)) {
              forgetRoom(state);
              reading.reset();
            }
            readFailed(error);
          }
        }
      })();
    });
    events = stream;
    eventsRoomId = roomId;
  };
  const retryRead = async () => {
    if (!state.room || !state.booted) await ensureReady();
    else await runCoalescedRefresh();
  };
  const ensureReady = () =>
    bootRoom(state, drafts.load, view, {
      closeEvents,
      refreshRoom,
      subscribe,
      left: reading.reset,
      readFailed,
    });

  const clearMessages = () => {
    state.messages = [];
    state.loaded = false;
    state.older = false;
    state.moreFailed = false;
  };
  /** Turns to a conversation; nothing of the one just left stays on screen while it opens. */
  const turnTo = (threadId: string) => {
    const changed = state.target.threadId !== threadId;
    state.target = { kind: threadId ? "thread" : "main", threadId };
    state.seq++;
    state.locate = "";
    if (!changed) return;
    state.waiting = "";
    drafts.load();
    clearMessages();
    state.sourceMessage = null;
  };
  const readTarget = async () => {
    const { target } = state;
    try {
      const ready = await ensureReady();
      if (target !== state.target) return;
      if (ready) await refreshMessages();
      else paintAll();
    } catch (error) {
      if (target === state.target) readFailed(error);
    }
  };
  /** Opens a conversation, at `messageId` when there is one. Unless they are to be led back, the way back ends here. */
  const selectTarget = async (threadId: string, messageId = "", keepTrail = false) => {
    const changed = state.target.threadId !== threadId;
    // Asking for the conversation that is open already, from the other place or its own row, leaves the person where they are.
    if (changed || messageId) {
      if (!keepTrail) {
        state.trail = [];
        state.origin = null;
      }
      turnTo(threadId);
      state.locate = messageId;
      reading.leave();
      if (state.back.length && (changed || !state.messages.some((message) => message.id === messageId))) {
        state.back = [];
        state.stale = true;
      }
      if (changed) paintAll();
    }
    await readTarget();
  };
  /** Puts the person back where a stop says they were. */
  const returnTo = async ({ threadId, place, back }: Stop) => {
    const here =
      state.target.threadId === threadId &&
      state.loaded &&
      !state.stale &&
      (place ? state.messages.some((message) => message.id === place.id) : !state.back.length);
    turnTo(threadId);
    if (!here) {
      state.back = back;
      state.stale = true;
      // Until the read is in, nothing is placed among messages that are about to be replaced.
      clearMessages();
    }
    reading.resume(place);
    state.moreFailed = false;
    setError("");
    paintAll();
    // Already here: the person is back at once, and what came meanwhile joins behind them.
    const read = readTarget();
    if (!here) await read;
  };
  const reloadAfterSend = () => {
    const key = conversationKey(state),
      loading = refreshMessages(),
      request = state.seq;
    void loading.catch((error) => {
      if (key !== conversationKey(state) || request !== state.seq) return;
      if (accessEnded(error)) readFailed(error);
      else {
        setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), reloadAfterSend);
        // Nor can what was saved just before be seen.
        view.paintNotices();
      }
    });
  };
  return {
    roomPath,
    reread,
    refreshMessages,
    readFailed,
    loadOlder,
    loadNewer,
    openLatest,
    selectTarget,
    returnTo,
    ensureReady,
    closeEvents,
    scheduleRefresh,
    reloadAfterSend,
  };
}
export type Room = ReturnType<typeof createRoom>;
