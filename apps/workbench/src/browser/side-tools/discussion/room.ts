import type { ImMember, ImMessagePage, ImReadState, ImRoom, ImRoomState, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import { imApi, projectId, type DiscussionState } from "./model.js";
import type { Drafts } from "./drafts.js";
import type { DiscussionView } from "./view.js";

export function createRoom(state: DiscussionState, { draftKey, readDraft }: Drafts, view: DiscussionView, clearSubmissions: () => void) {
  const { setError, paintAll, emitState } = view;
  let events: { close(): void } | null = null,
    eventsRoomId = "";
  let refreshTimer: ReturnType<typeof setTimeout> | undefined,
    refreshInFlight = false,
    refreshPending = false;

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

  const lastRead = new Map<string, string>();
  const markRead = async () => {
    if (!state.room || !state.messages.length) return;
    const last = state.messages.at(-1);
    const room = state.room.id,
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
      emitState();
    } catch {
      if (lastRead.get(key) === last.id) lastRead.delete(key);
    }
  };

  const highlight = (id: string) => {
    for (const node of document.querySelectorAll<HTMLElement>('.mw-disc-scroll > [data-message="' + CSS.escape(id) + '"]')) {
      node.dataset.highlight = "true";
      if (node.checkVisibility()) node.scrollIntoView({ block: "center" });
      setTimeout(() => {
        delete node.dataset.highlight;
      }, 1800);
    }
  };

  const refreshMessages = async () => {
    if (!state.room) return;
    const mine = ++state.seq,
      key = draftKey();
    const current = () => mine === state.seq && key === draftKey();
    const threadId = state.target.threadId,
      locate = state.locate;
    const path = roomPath(threadId) + "/messages?limit=50";
    const read = (before: number | null) => imApi<ImMessagePage>(path + (before === null ? "" : "&before=" + encodeURIComponent(before)));
    let before = state.before;
    try {
      const [initial, readState, threadState] = await Promise.all([
        read(before),
        imApi<ImReadState>("/rooms/" + encodeURIComponent(state.room.id) + "/read").catch(() => null),
        threadId ? imApi<ImThreadState>(roomPath(threadId)).catch(() => null) : Promise.resolve(null),
      ]);
      if (!current()) return;
      // Keep only the matching window. Background refreshes use the same cursor until "Latest".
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
      paintAll();
      if (locate && !missing) highlight(locate);
      const visible = state.bottomActive || (state.dockedRight && document.body?.dataset.sideOpen === "true");
      if (visible && state.before === null && state.messages.length) void markRead();
    } catch (error) {
      if (current()) throw error;
    }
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

  const scheduleRefresh = () => {
    if (refreshTimer || !state.room) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void runCoalescedRefresh();
    }, 150);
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
    if (typeof globalThis.molisWorkSubscribeShellEvents === "function") {
      let lost = false;
      events = globalThis.molisWorkSubscribeShellEvents({
        frame: (frame) => {
          if (frame.kind === "reset" || (frame.kind === "platform" && (frame.topic === "discussion" || frame.topic === "cloud-im"))) {
            scheduleRefresh();
          }
        },
        status: (status) => {
          if (status === "lost") lost = true;
          else if (status === "open" && lost) {
            lost = false;
            scheduleRefresh();
          }
        },
      });
      eventsRoomId = state.room.id;
      return;
    }
    const src = new EventSource("/im/api/rooms/" + encodeURIComponent(state.room.id) + "/events");
    const onChange = () => {
      scheduleRefresh();
    };
    for (const type of ["ready", "reset", "change"]) src.addEventListener(type, onChange);
    src.onmessage = onChange;
    events = src;
    eventsRoomId = state.room.id;
  };

  const ensureReady = async () => {
    const pid = projectId();
    if (!pid) {
      closeEvents();
      return false;
    }
    if (state.projectId && state.projectId !== pid) {
      closeEvents();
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
      for (const input of document.querySelectorAll<HTMLInputElement>("[data-discussion-search], [data-discussion-dock-search]")) {
        input.value = "";
        input.dispatchEvent(new Event("input"));
      }
    }
    state.projectId = pid;
    if (state.booted && state.room) return true;
    if (state.booting) return state.booting;
    state.booting = (async () => {
      try {
        await molisWorkRequest("/projects/" + encodeURIComponent(pid) + "/api/im/connect", { body: {} }).catch(() => null);
        const sess = await imApi<{ member: ImMember | null }>("/session");
        state.member = sess?.member || null;
        state.booted = true;
        state.error = "";
        if (state.member) {
          const opened = await imApi<{ room: ImRoom | null }>("/projects/" + encodeURIComponent(pid) + "/room", {});
          state.room = opened?.room || null;
          if (state.room) {
            state.subjects = readDraft().subjects;
            await refreshRoom();
            subscribe();
          } else paintAll();
        } else {
          paintAll();
        }
        return Boolean(state.room);
      } catch (error) {
        setError({ cause: error }, retryRead);
        paintAll();
        return false;
      } finally {
        state.booting = null;
      }
    })();
    return state.booting;
  };

  // Retry the read in the current room. When connect failed there is no room to read yet.
  const retryRead = async () => {
    if (!state.room) await ensureReady();
    else await runCoalescedRefresh();
  };

  const selectTarget = async (threadId: string, messageId = "") => {
    const nextId = threadId || "";
    const changed = state.target.threadId !== nextId;
    state.target = { kind: nextId ? "thread" : "main", threadId: nextId };
    const target = state.target;
    state.seq++;
    state.before = null;
    state.locate = messageId;
    for (const stream of document.querySelectorAll<HTMLElement>("[data-discussion-messages], [data-discussion-dock-messages]"))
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

  // Once the server acknowledges a write, recovery only reads the conversation.
  const reloadAfterSend = () => {
    const key = draftKey();
    const loading = refreshMessages();
    const request = state.seq;
    void loading.catch(() => {
      if (key === draftKey() && request === state.seq) setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), reloadAfterSend);
    });
  };

  return { roomPath, refreshRoom, retryRead, refreshMessages, selectTarget, ensureReady, closeEvents, reloadAfterSend };
}

export type Room = ReturnType<typeof createRoom>;
