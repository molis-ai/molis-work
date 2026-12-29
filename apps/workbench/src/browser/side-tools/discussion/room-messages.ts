import type { ImMessage, ImMessagePage, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts } from "./drafts.js";
import type { Reading } from "./reading.js";
import {
  accessEnded,
  conversationKey,
  imApi,
  pageReader,
  type DiscussionState,
  type Stop,
} from "./room-state.js";
import type { DiscussionView } from "./view.js";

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

async function addOlderPage(
  state: DiscussionState,
  roomPath: (threadId?: string) => string,
  current: () => boolean,
): Promise<void> {
  const page = await pageReader(roomPath())(state.messages[0]!.sequence);
  if (!current()) return;
  state.messages = [...page.messages, ...state.messages];
  state.older = page.has_more && page.messages.length > 0;
}

/** Goes on from a stretch of history along the pages that led to it. */
async function addNewerPage(
  state: DiscussionState,
  roomPath: (threadId?: string) => string,
  reading: Reading,
  current: () => boolean,
): Promise<void> {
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
}

function clearMessages(state: DiscussionState): void {
  state.messages = [];
  state.loaded = false;
  state.older = false;
  state.moreFailed = false;
}

/** Turns to a conversation; nothing of the one just left stays on screen while it opens. */
function turnTo(state: DiscussionState, drafts: Drafts, threadId: string, leaveConversation?: () => void): void {
  const changed = state.target.threadId !== threadId;
  state.target = { kind: threadId ? "thread" : "main", threadId };
  state.seq++;
  state.locate = "";
  if (!changed) return;
  leaveConversation?.();
  state.waiting = "";
  drafts.load();
  clearMessages(state);
  state.sourceMessage = null;
}

export interface RoomMessagesOps {
  roomPath: (threadId?: string) => string;
  ensureReady: () => Promise<boolean>;
  readFailed: (error: unknown) => void;
  clearWanted: () => void;
  leaveConversation?: () => void;
}

export function createRoomMessages(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  reading: Reading,
  ops: RoomMessagesOps,
) {
  const { setError, paintAll } = view;
  let loadingMore = ""; // the conversation whose earlier or later messages are being read

  const refreshMessages = async () => {
    await fetchRoomMessages(state, ops.roomPath, view, reading);
    if (!state.retryRefresh) ops.clearWanted();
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
      if (accessEnded(error)) return ops.readFailed(error);
      state.moreFailed = true;
      setError({ cause: error }, () => {
        state.moreFailed = false;
        setError("");
        void loadMore(side, add);
      });
    }
  };
  const loadOlder = async () => {
    if (state.older) await loadMore(0, (current) => addOlderPage(state, ops.roomPath, current));
  };
  const loadNewer = async () => {
    if (state.back.length) await loadMore(-1, (current) => addNewerPage(state, ops.roomPath, reading, current));
  };
  const openLatest = () => {
    ops.clearWanted();
    state.back = [];
    state.locate = "";
    state.stale = true;
    void refreshMessages().catch(ops.readFailed);
  };
  const readTarget = async () => {
    const { target } = state;
    try {
      const ready = await ops.ensureReady();
      if (target !== state.target) return;
      if (ready) await refreshMessages();
      else paintAll();
    } catch (error) {
      if (target === state.target) ops.readFailed(error);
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
      turnTo(state, drafts, threadId, ops.leaveConversation);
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
    turnTo(state, drafts, threadId, ops.leaveConversation);
    if (!here) {
      state.back = back;
      state.stale = true;
      // Until the read is in, nothing is placed among messages that are about to be replaced.
      ops.leaveConversation?.();
      clearMessages(state);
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
      if (accessEnded(error)) ops.readFailed(error);
      else {
        setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), reloadAfterSend);
        // Nor can what was saved just before be seen.
        view.paintNotices();
      }
    });
  };
  return {
    refreshMessages,
    loadOlder,
    loadNewer,
    openLatest,
    selectTarget,
    returnTo,
    reloadAfterSend,
  };
}
