import type { ImMember, ImRoom, ImRoomState } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts } from "./drafts.js";
import type { Reading } from "./reading.js";
import { createRoomMessages } from "./room-messages.js";
import { accessEnded, conversationKey, imApi, projectId, type DiscussionState } from "./room-state.js";
import type { DiscussionView } from "./view.js";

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

/** Hears of changes on the page's shared stream: what others say here, and that the page itself came back. */
function openRoomEventStream(state: DiscussionState, scheduleRefresh: () => void): { close(): void } {
  state.lost = false;
  return globalThis.molisWorkSubscribeShellEvents!({
    frame: (frame) => {
      if (
        frame.kind === "reset" ||
        (frame.kind === "platform" && (frame.topic === "discussion" || frame.topic === "cloud-im") &&
          (frame.partition_id === null || frame.partition_id === state.projectId))
      )
        scheduleRefresh();
    },
    status: (status) => {
      if (status === "lost") {
        state.lost = true;
        // Words cannot be saved while the discussion is out of reach, so whoever writes a decision is told at once.
        if (state.note) scheduleRefresh();
      } else if (status === "open" && state.lost) {
        state.lost = false;
        scheduleRefresh();
      }
    },
  });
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

/** Another page has made this browser somebody else here. Taking that back unasked would cut that page off, so it waits for the person. */
async function handedOn(state: DiscussionState): Promise<boolean> {
  const now = await imApi<{ member: ImMember | null }>("/session").catch(() => null);
  return Boolean(now?.member && state.member && now.member.id !== state.member.id);
}

export function createRoom(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  reading: Reading,
  leaveConversation?: () => void,
) {
  const { setError, paintAll } = view;
  let events: { close(): void } | null = null,
    eventsRoomId = "";
  let refreshTimer: ReturnType<typeof setTimeout> | undefined,
    refreshInFlight = false,
    refreshPending = false;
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
  const readFailed = (error: unknown) => {
    // Access ended: what it let the person see goes with it, and the next try connects again.
    if (accessEnded(error)) {
      forgetRoom(state);
      leaveConversation?.();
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
  const messages = createRoomMessages(state, drafts, view, reading, {
    roomPath,
    ensureReady: () => ensureReady(),
    readFailed,
    clearWanted: () => {
      wanted = null;
    },
    ...(leaveConversation ? { leaveConversation } : {}),
  });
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
    await messages.refreshMessages();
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
      if (state.booted || state.projectId !== projectId()) await reread();
      // Access had ended and something moved again: connecting says whether it is back, and as whom.
      else if (!(await handedOn(state)) && state.projectId === projectId()) await ensureReady();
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
    events = openRoomEventStream(state, scheduleRefresh);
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
      left: () => {
        leaveConversation?.();
        reading.reset();
      },
      readFailed,
    });

  return {
    roomPath,
    reread,
    refreshMessages: messages.refreshMessages,
    readFailed,
    loadOlder: messages.loadOlder,
    loadNewer: messages.loadNewer,
    openLatest: messages.openLatest,
    selectTarget: messages.selectTarget,
    returnTo: messages.returnTo,
    ensureReady,
    closeEvents,
    scheduleRefresh,
    reloadAfterSend: messages.reloadAfterSend,
  };
}
export type Room = ReturnType<typeof createRoom>;
