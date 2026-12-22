import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ImMember,
  ImMessage,
  ImMessagePage,
  ImReadState,
  ImRoom,
  ImRoomState,
  ImThread,
  ImThreadState,
} from "@molis-ai/molis-work-contracts/services/im";
import type { DiscussionView } from "./view.js";

export interface DiscussionState {
  projectId: string;
  booted: boolean;
  booting: Promise<boolean> | null;
  member: ImMember | null;
  room: ImRoom | null;
  members: ImMember[];
  threads: ImThread[];
  unread: Record<string, boolean | number>;
  target: { kind: "main" | "thread"; threadId: string };
  messages: ImMessage[];
  before: number | null;
  locate: string;
  sourceMessage: ImMessage | null;
  quote: { id: string; author: string; body: string } | null;
  subjects: (ActionSubject & { label: string })[];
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
    target: { kind: "main", threadId: "" },
    messages: [],
    before: null,
    locate: "",
    sourceMessage: null,
    quote: null,
    subjects: [],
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
export const errorText = (error: unknown) =>
  molisWorkRequest.text(error, globalThis.t.text("workbench.discussion.request-failed"));
export const imApi = <T>(path: string, body?: unknown) =>
  molisWorkRequest<T>("/im/api" + path, {
    ...(body === undefined ? {} : { body }),
    fallback: globalThis.t.text("workbench.discussion.request-failed"),
  });

type Draft = Pick<DiscussionState, "subjects"> & { text: string };

export function createDrafts(state: DiscussionState) {
  // A project has one room, so its draft is known while that room is still opening.
  const draftKey = (threadId = state.target.threadId) =>
    "molis.discussion.draft:" + (projectId() || "home") + ":" + (threadId || "main");
  const readDraft = (key = draftKey()): Draft => {
    const empty: Draft = { text: "", subjects: [] };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return empty;
      const value = JSON.parse(raw);
      return typeof value?.text === "string" &&
        Array.isArray(value.subjects) &&
        value.subjects.every(
          (s: Draft["subjects"][number]) =>
            typeof s?.id === "string" && typeof s.kind === "string" && typeof s.label === "string",
        )
        ? value
        : empty;
    } catch {
      return empty;
    }
  };
  const submissionKey = (key: string) => key + ":submission:" + state.member?.id;
  const writeDraft = (text: string, key = draftKey(), subjects?: Draft["subjects"]) => {
    try {
      const previous = readDraft(key);
      // A late write from the bottom editor belongs to the topic it was bound to.
      const attached = subjects ?? (key === draftKey() ? state.subjects : previous.subjects);
      if (previous.text.trim() !== text.trim() || JSON.stringify(previous.subjects) !== JSON.stringify(attached))
        localStorage.removeItem(submissionKey(key));
      if (text || attached.length) localStorage.setItem(key, JSON.stringify({ text, subjects: attached }));
      else localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  };
  const syncDockDraft = (key: string, text: string, kept: boolean) => {
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (input?.dataset.draftFor !== key) return;
    if (input.value !== text) input.value = text;
    input.toggleAttribute("data-draft-kept", kept);
  };
  const draftAdapter = (threadId?: string) => {
    const key = draftKey(threadId);
    return {
      read: async () => readDraft(key).text,
      write: async (text: string) => {
        const kept = writeDraft(text, key);
        syncDockDraft(key, text, kept);
        if (!kept) throw Error(globalThis.t.text("workbench.discussion.request-failed"));
      },
      sent: async () => {
        /* sendMessage clears only the acknowledged draft. */
      },
    };
  };
  document.addEventListener("molis-work:draft-flush", () => {
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (state.dockedRight && !state.bottomActive && input?.dataset.draftFor === draftKey()) {
      input.toggleAttribute("data-draft-kept", writeDraft(input.value, input.dataset.draftFor));
    }
  });
  const saveSubjects = () => {
    const key = draftKey();
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    const text = input?.dataset.draftFor === key ? input.value : readDraft(key).text;
    const kept = writeDraft(text, key);
    if (input?.dataset.draftFor === key) input.toggleAttribute("data-draft-kept", kept);
  };
  return { draftKey, submissionKey, readDraft, writeDraft, draftAdapter, syncDockDraft, saveSubjects };
}
export type Drafts = ReturnType<typeof createDrafts>;

function highlightMessage(id: string): void {
  for (const node of document.querySelectorAll<HTMLElement>(
    '.mw-disc-scroll > [data-message="' + CSS.escape(id) + '"]',
  )) {
    node.dataset.highlight = "true";
    if (node.checkVisibility()) node.scrollIntoView({ block: "center" });
    setTimeout(() => {
      delete node.dataset.highlight;
    }, 1800);
  }
}

function resetStateForProject(state: DiscussionState, clearSubmissions: () => void): void {
  state.booted = false;
  state.booting = null;
  state.member = null;
  state.room = null;
  state.members = [];
  state.threads = [];
  state.unread = {};
  state.seq++;
  state.before = null;
  state.locate = "";
  state.messages = [];
  state.sourceMessage = null;
  state.quote = null;
  state.subjects = [];
  state.error = "";
  state.retryRefresh = null;
  clearSubmissions();
  for (const input of document.querySelectorAll<HTMLInputElement>(
    "[data-discussion-search], [data-discussion-dock-search]",
  )) {
    input.value = "";
    input.dispatchEvent(new Event("input"));
  }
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

async function fetchRoomMessages(
  state: DiscussionState,
  draftKey: Drafts["draftKey"],
  roomPath: (threadId?: string) => string,
  view: DiscussionView,
  markRead: () => Promise<void>,
): Promise<void> {
  if (!state.room) return;
  const mine = ++state.seq,
    key = draftKey();
  const current = () => mine === state.seq && key === draftKey();
  const threadId = state.target.threadId,
    locate = state.locate;
  const path = roomPath(threadId) + "/messages?limit=50";
  const read = (before: number | null) =>
    imApi<ImMessagePage>(path + (before === null ? "" : "&before=" + encodeURIComponent(before)));
  let before = state.before;
  try {
    const [initial, readState, threadState] = await Promise.all([
      read(before),
      imApi<ImReadState>("/rooms/" + encodeURIComponent(state.room.id) + "/read").catch(() => null),
      threadId ? imApi<ImThreadState>(roomPath(threadId)).catch(() => null) : Promise.resolve(null),
    ]);
    if (!current()) return;
    let page = initial;
    while (locate && !page.messages.some((m) => m.id === locate) && page.has_more) {
      const next = page.next_before;
      if (next == null || (before !== null && next >= before)) break;
      before = next;
      page = await read(before);
      if (!current()) return;
    }
    const missing = locate && !page.messages.some((m) => m.id === locate);
    state.locate = "";
    state.before = missing ? null : before;
    state.messages = (missing ? initial : page).messages;
    state.error = missing ? globalThis.t.text("workbench.discussion.message-unavailable") : "";
    state.retryRefresh = null;
    if (readState?.unread) state.unread = readState.unread;
    state.sourceMessage = threadState?.context?.at(-1) || null;
    view.paintAll();
    if (locate && !missing) highlightMessage(locate);
    if ((state.bottomActive || view.visibleInSide()) && state.before === null && state.messages.length) void markRead();
  } catch (error) {
    if (current()) throw error;
  }
}

async function bootRoom(
  state: DiscussionState,
  readDraft: Drafts["readDraft"],
  view: DiscussionView,
  ops: {
    clearSubmissions: () => void;
    closeEvents: () => void;
    refreshRoom: () => Promise<void>;
    subscribe: () => void;
    retryRead: () => Promise<void>;
  },
): Promise<boolean> {
  const pid = projectId();
  if (!pid) {
    ops.closeEvents();
    return false;
  }
  if (state.projectId && state.projectId !== pid) {
    ops.closeEvents();
    resetStateForProject(state, ops.clearSubmissions);
  }
  if (state.projectId !== pid) {
    state.projectId = pid;
    // Typing starts before the room answers, so the saved words and objects are in place first.
    state.subjects = readDraft().subjects;
    view.paintDraft();
  }
  if (state.booted && state.room) return true;
  if (state.booting) return state.booting;
  state.booting = (async () => {
    try {
      await molisWorkRequest("/projects/" + encodeURIComponent(pid) + "/api/im/connect", { body: {} }).catch(
        () => null,
      );
      const sess = await imApi<{ member: ImMember | null }>("/session");
      state.member = sess?.member || null;
      state.booted = true;
      state.error = "";
      if (state.member) {
        const opened = await imApi<{ room: ImRoom | null }>("/projects/" + encodeURIComponent(pid) + "/room", {});
        state.room = opened?.room || null;
        if (state.room) {
          await ops.refreshRoom();
          ops.subscribe();
        } else view.paintAll();
      } else view.paintAll();
      return Boolean(state.room);
    } catch (error) {
      view.setError({ cause: error }, ops.retryRead);
      view.paintAll();
      return false;
    } finally {
      state.booting = null;
    }
  })();
  return state.booting;
}

async function markRoomRead(
  state: DiscussionState,
  lastRead: Map<string, string>,
  draftKey: Drafts["draftKey"],
  view: DiscussionView,
): Promise<void> {
  if (!state.room || !state.messages.length) return;
  const last = state.messages.at(-1),
    room = state.room.id,
    key = draftKey();
  if (!last || lastRead.get(key) === last.id) return;
  lastRead.set(key, last.id);
  try {
    const readState = await imApi<ImReadState>("/rooms/" + encodeURIComponent(room) + "/read", {
      client_id: crypto.randomUUID(),
      message_id: last.id,
    });
    if (draftKey() !== key || lastRead.get(key) !== last.id) return;
    if (readState?.unread) {
      const wasUnread = state.unread[state.target.threadId];
      state.unread = readState.unread;
      if (wasUnread) view.paintTopics();
    }
    view.emitState();
  } catch {
    if (lastRead.get(key) === last.id) lastRead.delete(key);
  }
}

export function createRoom(
  state: DiscussionState,
  { draftKey, readDraft }: Drafts,
  view: DiscussionView,
  clearSubmissions: () => void,
) {
  const { setError, paintAll } = view;
  let events: { close(): void } | null = null,
    eventsRoomId = "";
  let refreshTimer: ReturnType<typeof setTimeout> | undefined,
    refreshInFlight = false,
    refreshPending = false;
  const lastRead = new Map<string, string>();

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
  const markRead = () => markRoomRead(state, lastRead, draftKey, view);
  const refreshMessages = () => fetchRoomMessages(state, draftKey, roomPath, view, markRead);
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
      await refreshRoom();
    } catch (error) {
      setError({ cause: error }, retryRead);
      paintAll();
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
    if (!state.room) await ensureReady();
    else await runCoalescedRefresh();
  };
  const ensureReady = () =>
    bootRoom(state, readDraft, view, { clearSubmissions, closeEvents, refreshRoom, subscribe, retryRead });

  const selectTarget = async (threadId: string, messageId = "") => {
    const nextId = threadId || "",
      changed = state.target.threadId !== nextId;
    state.target = { kind: nextId ? "thread" : "main", threadId: nextId };
    const target = state.target;
    state.seq++;
    state.before = null;
    state.locate = messageId;
    for (const stream of document.querySelectorAll<HTMLElement>(
      "[data-discussion-messages], [data-discussion-dock-messages]",
    ))
      stream.dataset.follow = "following";
    if (changed) {
      state.subjects = readDraft().subjects;
      state.quote = null;
      state.messages = [];
      state.sourceMessage = null;
      paintAll();
    }
    try {
      const ready = await ensureReady();
      if (target !== state.target) return;
      if (ready) await refreshMessages();
      else paintAll();
    } catch (error) {
      setError({ cause: error }, retryRead);
      paintAll();
    }
  };
  const reloadAfterSend = () => {
    const key = draftKey(),
      loading = refreshMessages(),
      request = state.seq;
    void loading.catch(() => {
      if (key === draftKey() && request === state.seq)
        setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), reloadAfterSend);
    });
  };
  return { roomPath, refreshRoom, retryRead, refreshMessages, selectTarget, ensureReady, closeEvents, reloadAfterSend };
}
export type Room = ReturnType<typeof createRoom>;

type SendResult = { state: "sent" } | { state: "failed"; message: string };
interface Submission {
  signature: string;
  id: string;
  pending?: Promise<SendResult> | null;
}

export function createSender(state: DiscussionState, drafts: Drafts, view: DiscussionView, roomSession: Room) {
  const { draftKey, submissionKey, readDraft, writeDraft, syncDockDraft } = drafts;
  const { setError, paintAll } = view;
  const { ensureReady, reloadAfterSend, roomPath } = roomSession;
  const submissions = new Map<string, Submission>();
  const savedSubmission = (key: string): Pick<Submission, "signature" | "id"> | null => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {
      return null;
    }
  };
  const sendMessage = async (messageText: string): Promise<SendResult> => {
    const body = String(messageText || "").trim();
    const target = state.target,
      thread = target.threadId,
      room = state.room?.id,
      project = projectId();
    const quote = state.quote,
      subjects = state.subjects.slice();
    if (!body && !state.subjects.length)
      return { state: "failed", message: globalThis.t.text("workbench.discussion.write-placeholder") };
    if (!(await ensureReady()) || !state.room)
      return {
        state: "failed",
        message:
          typeof state.error === "object"
            ? errorText(state.error.cause)
            : state.error || globalThis.t.text("workbench.discussion.request-failed"),
      };
    if (project !== projectId() || thread !== state.target.threadId || (room && room !== state.room.id))
      return { state: "failed", message: globalThis.t.text("workbench.discussion.request-failed") };
    const key = draftKey();
    const payload = {
      body,
      ...(quote ? { quote_id: quote.id } : {}),
      ...(subjects.length ? { subjects: subjects.map((s) => ({ kind: s.kind, id: s.id })) } : {}),
    };
    const signature = JSON.stringify(payload),
      receiptKey = submissionKey(key);
    let entry = submissions.get(receiptKey);
    if (entry?.signature !== signature) {
      const saved = savedSubmission(receiptKey);
      const id =
        saved?.signature === signature && typeof saved.id === "string" && saved.id ? saved.id : crypto.randomUUID();
      entry = { signature, id };
      submissions.set(receiptKey, entry);
    }
    if (entry.pending) return entry.pending;
    const kept = writeDraft(messageText, key, subjects);
    syncDockDraft(key, messageText, kept);
    try {
      localStorage.setItem(receiptKey, JSON.stringify({ signature, id: entry.id }));
    } catch {
      /* in-memory id still shared */
    }
    entry.pending = (async (): Promise<SendResult> => {
      try {
        await imApi(roomPath() + "/messages", { ...payload, client_id: entry.id });
      } catch (error) {
        const message = errorText(error);
        if (target === state.target && key === draftKey() && submissions.get(receiptKey) === entry)
          setError({ cause: error });
        return { state: "failed", message };
      }
      if (submissions.get(receiptKey) !== entry) return { state: "sent" };
      submissions.delete(receiptKey);
      const unsent = (items: DiscussionState["subjects"]) =>
        items.filter((item) => !subjects.some((sent) => sent.kind === item.kind && sent.id === item.id));
      const saved = savedSubmission(receiptKey);
      if (saved?.id === entry.id) {
        try {
          localStorage.removeItem(receiptKey);
        } catch {
          /* confirmed send stays confirmed */
        }
      }
      if (!saved || saved.id === entry.id) {
        const draft = readDraft(key);
        const text = draft.text === messageText ? "" : draft.text;
        const keptNext = writeDraft(text, key, unsent(draft.subjects));
        const dock = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
        if (dock?.value === messageText) syncDockDraft(key, "", keptNext);
      }
      if (key === draftKey()) {
        if (state.quote === quote) state.quote = null;
        state.subjects = unsent(state.subjects);
        if (target === state.target) {
          setError("");
          state.locate = "";
          state.before = null;
        }
        paintAll();
        if (!state.locate) reloadAfterSend();
      }
      return { state: "sent" };
    })().finally(() => {
      entry.pending = null;
    });
    return entry.pending;
  };
  return { sendMessage, clearSubmissions: () => submissions.clear() };
}
export type Sender = ReturnType<typeof createSender>;
