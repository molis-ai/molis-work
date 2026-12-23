import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ImMember,
  ImMessage,
  ImMessagePage,
  ImRoom,
  ImRoomState,
  ImThread,
  ImThreadState,
} from "@molis-ai/molis-work-contracts/services/im";
import type { Reading } from "./reading.js";
import type { Drafts } from "./drafts.js";
import type { DiscussionView } from "./view.js";

/** The message a draft answers. `state` is absent until its words have been read with today's access. */
export type Quote = { id: string; sequence: number } & (
  | { state?: undefined }
  | { state: "gone" }
  | { state: "read"; author: string; body: string }
);

export interface DiscussionState {
  projectId: string;
  booted: boolean;
  booting: Promise<boolean> | null;
  member: ImMember | null;
  room: ImRoom | null;
  members: ImMember[];
  threads: ImThread[];
  unread: Record<string, boolean | number>;
  /** How far this member has read each conversation, the main one under ""; null until the service has said. */
  positions: Record<string, number> | null;
  target: { kind: "main" | "thread"; threadId: string };
  /** One unbroken stretch of the open conversation. */
  messages: ImMessage[];
  /** The open conversation has been read; until then an empty list says nothing. */
  loaded: boolean;
  /** Earlier messages exist before the first one here. */
  older: boolean;
  /** They could not be read, and wait for a retry or the next successful read. */
  olderFailed: boolean;
  /** Where a stretch of history ends; null when the stretch runs up to the newest message. */
  before: number | null;
  /** The next read replaces the stretch instead of extending it. */
  stale: boolean;
  locate: string;
  sourceMessage: ImMessage | null;
  quote: Quote | null;
  subjects: (ActionSubject & { label: string })[];
  /** Attached objects seen with today's access, by kind and id: the name they go by now, or "" when not found. */
  checked: Map<string, string>;
  dockedRight: boolean;
  bottomActive: boolean;
  error: string | { cause: unknown };
  retryRefresh: (() => void) | null;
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
    positions: null,
    target: { kind: "main", threadId: "" },
    messages: [],
    loaded: false,
    older: false,
    olderFailed: false,
    before: null,
    stale: false,
    locate: "",
    sourceMessage: null,
    quote: null,
    subjects: [],
    checked: new Map(),
    dockedRight: false,
    bottomActive: false,
    error: "",
    retryRefresh: null,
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
export const formatTime = (iso: string) => (iso ? globalThis.format.date(String(iso), "time") : "");
export const errorText = (error: unknown) =>
  molisWorkRequest.text(error, globalThis.t.text("workbench.discussion.request-failed"));
export const imApi = <T>(path: string, body?: unknown) =>
  molisWorkRequest<T>("/im/api" + path, {
    ...(body === undefined ? {} : { body }),
    fallback: globalThis.t.text("workbench.discussion.request-failed"),
  });

/** One conversation as one member sees it: account, project, room and topic. */
export const conversationKey = (state: DiscussionState) =>
  JSON.stringify([projectId(), state.member?.id ?? "", state.room?.id ?? "", state.target.threadId]);

function highlightMessage(id: string): void {
  for (const node of document.querySelectorAll<HTMLElement>(
    '.mw-disc-scroll > [data-message="' + CSS.escape(id) + '"]',
  )) {
    node.dataset.highlight = "true";
    setTimeout(() => {
      delete node.dataset.highlight;
    }, 1800);
  }
}

/** Takes everything read from the room off the page. The person's own draft is kept apart and stays. */
function forgetRoom(state: DiscussionState): void {
  state.booted = false;
  state.members = [];
  state.threads = [];
  state.unread = {};
  state.positions = null;
  state.seq++;
  state.before = null;
  state.stale = false;
  state.loaded = false;
  state.older = false;
  state.olderFailed = false;
  state.locate = "";
  state.messages = [];
  state.sourceMessage = null;
  // The draft still answers that message. Its words are read again if access returns.
  if (state.quote) state.quote = { id: state.quote.id, sequence: state.quote.sequence };
  state.checked = new Map();
  for (const input of document.querySelectorAll<HTMLInputElement>(
    "[data-discussion-search], [data-discussion-dock-search]",
  )) {
    input.value = "";
    input.dispatchEvent(new Event("input"));
  }
}

function resetStateForProject(state: DiscussionState): void {
  forgetRoom(state);
  state.booting = null;
  state.member = null;
  state.room = null;
  state.target = { kind: "main", threadId: "" };
  state.subjects = [];
  state.quote = null;
  state.error = "";
  state.retryRefresh = null;
}

function openRoomEventStream(roomId: string, scheduleRefresh: () => void): { close(): void } {
  if (typeof globalThis.molisWorkSubscribeShellEvents === "function") {
    let lost = false;
    return globalThis.molisWorkSubscribeShellEvents({
      frame: (frame) => {
        if (
          frame.kind === "reset" ||
          (frame.kind === "platform" && (frame.topic === "discussion" || frame.topic === "cloud-im"))
        )
          scheduleRefresh();
      },
      status: (status) => {
        if (status === "lost") lost = true;
        else if (status === "open" && lost) {
          lost = false;
          scheduleRefresh();
        }
      },
    });
  }
  const src = new EventSource("/im/api/rooms/" + encodeURIComponent(roomId) + "/events");
  const onChange = () => scheduleRefresh();
  for (const type of ["ready", "reset", "change"]) src.addEventListener(type, onChange);
  src.onmessage = onChange;
  return src;
}

export const accessEnded = (error: unknown) =>
  [401, 403].includes((error as { status?: number } | null)?.status ?? 0);
const pageReader = (path: string) => (before: number | null) =>
  imApi<ImMessagePage>(
    path + "/messages?limit=50" + (before === null ? "" : "&before=" + encodeURIComponent(before)),
  );

/** Reads the page that holds a message, walking back from `initial`. */
async function readPageOf(
  id: string,
  initial: { page: ImMessagePage; before: number | null },
  read: ReturnType<typeof pageReader>,
  current: () => boolean,
): Promise<typeof initial | null> {
  let { page, before } = initial;
  while (!page.messages.some((message) => message.id === id)) {
    const next = page.has_more ? page.next_before : null;
    if (next == null || (before !== null && next >= before)) return null;
    before = next;
    page = await read(before);
    if (!current()) return null;
  }
  return { page, before };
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
    { locate, before } = state;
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
    const visit = away ? await readPageOf(locate, { page: initial, before }, read, current) : null;
    if (!current()) return;
    if (visit) {
      state.messages = visit.page.messages;
      state.older = visit.page.has_more;
      state.before = visit.before;
    } else {
      let { messages, has_more: older } = initial;
      // Join what is already here, or go back to where the person stopped, so nothing in between is missing.
      const back = replace ? reading.reach() : (state.messages.at(-1)?.sequence ?? reading.reach());
      while (back !== null && older && messages[0]!.sequence > back) {
        const page = await read(messages[0]!.sequence);
        if (!current()) return;
        messages = [...page.messages, ...messages];
        older = page.has_more && page.messages.length > 0;
      }
      const kept = replace ? [] : state.messages.filter((m) => !messages.length || m.sequence < messages[0]!.sequence);
      state.messages = [...kept, ...messages];
      if (!kept.length) state.older = older;
    }
    const missing = away && !visit;
    state.locate = "";
    state.stale = false;
    state.loaded = true;
    state.error = missing ? globalThis.t.text("workbench.discussion.message-unavailable") : "";
    state.retryRefresh = null;
    state.olderFailed = false;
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
    view.paintDraft();
  }
  if (state.booted && state.room) return true;
  if (state.booting) return state.booting;
  // An answer for a project the person has left since is dropped, and never fills the one they are in now.
  const mine = () => state.booting === booting,
    here = () => mine() && projectId() === pid;
  const booting = (async () => {
    try {
      await molisWorkRequest("/projects/" + encodeURIComponent(pid) + "/api/im/connect", { body: {} }).catch(
        () => null,
      );
      const sess = await imApi<{ member: ImMember | null }>("/session");
      if (!here()) return false;
      state.member = sess?.member || null;
      state.booted = true;
      state.error = "";
      if (state.member) {
        const opened = await imApi<{ room: ImRoom | null }>("/projects/" + encodeURIComponent(pid) + "/room", {});
        if (!here()) return false;
        state.room = opened?.room || null;
        if (state.room) {
          await ops.refreshRoom();
          if (!here()) return false;
          ops.subscribe();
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
  let events: { close(): void } | null = null,
    eventsRoomId = "";
  let refreshTimer: ReturnType<typeof setTimeout> | undefined,
    refreshInFlight = false,
    refreshPending = false;
  let olderLoading = ""; // the conversation whose earlier messages are being read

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
  window.addEventListener("pagehide", closeEvents);
  window.addEventListener("beforeunload", closeEvents);

  const roomPath = (threadId = state.target.threadId) =>
    "/rooms/" + encodeURIComponent(state.room!.id) + (threadId ? "/threads/" + encodeURIComponent(threadId) : "");
  const refreshMessages = () => fetchRoomMessages(state, roomPath, view, reading);
  /** Adds the page before the first message here. After a failure it waits for the person to retry. */
  const loadOlder = async () => {
    const first = state.messages[0],
      key = conversationKey(state);
    if (!first || !state.room || !state.older || state.olderFailed || olderLoading === key) return;
    olderLoading = key;
    const current = () => key === conversationKey(state) && state.messages[0]?.id === first.id;
    try {
      const page = await pageReader(roomPath())(first.sequence);
      if (olderLoading === key) olderLoading = "";
      if (!current()) return;
      state.messages = [...page.messages, ...state.messages];
      state.older = page.has_more && page.messages.length > 0;
      paintAll();
    } catch (error) {
      if (olderLoading === key) olderLoading = "";
      if (!current()) return;
      if (accessEnded(error)) return readFailed(error);
      state.olderFailed = true;
      setError({ cause: error }, () => {
        state.olderFailed = false;
        setError("");
        void loadOlder();
      });
    }
  };
  const openLatest = () => {
    state.before = null;
    state.locate = "";
    state.stale = true;
    void refreshMessages().catch(readFailed);
  };
  const readFailed = (error: unknown) => {
    // Access ended: what it let the person see goes with it, and the next try connects again.
    if (accessEnded(error)) {
      forgetRoom(state);
      reading.reset();
    }
    setError({ cause: error }, retryRead);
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
  const runCoalescedRefresh = async () => {
    if (!state.room) return;
    if (refreshInFlight) {
      refreshPending = true;
      return;
    }
    refreshInFlight = true;
    try {
      await reread();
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
    events = openRoomEventStream(state.room.id, scheduleRefresh);
    eventsRoomId = state.room.id;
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

  const selectTarget = async (threadId: string, messageId = "") => {
    const nextId = threadId || "",
      changed = state.target.threadId !== nextId;
    // Asking for the conversation that is open already, from the other place or its own row, leaves the person where they are.
    if (changed || messageId) {
      state.target = { kind: nextId ? "thread" : "main", threadId: nextId };
      state.seq++;
      state.locate = messageId;
      reading.leave();
      if (state.before !== null && (changed || !state.messages.some((message) => message.id === messageId))) {
        state.before = null;
        state.stale = true;
      }
    }
    const target = state.target;
    if (changed) {
      drafts.load();
      state.messages = [];
      state.loaded = false;
      state.older = false;
      state.sourceMessage = null;
      state.olderFailed = false;
      paintAll();
    }
    try {
      const ready = await ensureReady();
      if (target !== state.target) return;
      if (ready) await refreshMessages();
      else paintAll();
    } catch (error) {
      if (target === state.target) readFailed(error);
    }
  };
  const reloadAfterSend = () => {
    const key = conversationKey(state),
      loading = refreshMessages(),
      request = state.seq;
    void loading.catch((error) => {
      if (key !== conversationKey(state) || request !== state.seq) return;
      if (accessEnded(error)) readFailed(error);
      else setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), reloadAfterSend);
    });
  };
  return {
    roomPath,
    reread,
    refreshMessages,
    readFailed,
    loadOlder,
    openLatest,
    selectTarget,
    ensureReady,
    closeEvents,
    reloadAfterSend,
  };
}
export type Room = ReturnType<typeof createRoom>;
