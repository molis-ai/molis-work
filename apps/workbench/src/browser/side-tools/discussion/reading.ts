import type { ImMessage, ImReadState } from "@molis-ai/molis-work-contracts/services/im";
import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import {
  adjustForRowResize, atLatest, clearUnreadOverlays, coversUnreadStretch, createViewportObservers,
  drawUnreadDivider, findVisibleStream, handleLatestClick, holdStreamPlace, isRowShowing, measurePlace,
  paintLatestButton, type Place, placeInStream, putPlace, savedPlace, savePlace, scanVisibleUnread,
  toBottom, unreadFromPosition, unreadMessages, unreadSpanHeight,
} from "./reading-viewport.js";
import { conversationKey, imApi, type DiscussionState } from "./room-state.js";

export type { Place };

/**
 * How far this member has read each conversation. Positions only move forward. An answer that arrives after a later one
 * cannot say what is unread now, so it is asked for again.
 */
function createReadPositions(state: DiscussionState, changed: () => void) {
  const seen = new Map<string, number>(),
    waiting = new Map<string, string>();
  let asked = 0,
    taken = 0,
    epoch = 0,
    sending = false;
  const position = (target = state.target.threadId) =>
    Math.max(state.positions?.[target] ?? 0, seen.get(target) ?? 0);
  const readPath = () => "/rooms/" + encodeURIComponent(state.room!.id) + "/read";

  const take = (answer: ImReadState | null, issued: number) => {
    if (!answer?.positions) return;
    const known = state.positions ?? {},
      next = { ...known };
    for (const [target, sequence] of Object.entries(answer.positions))
      next[target] = Math.max(next[target] ?? 0, sequence);
    state.positions = next;
    if (issued < taken) {
      void refresh().then(changed, () => {});
      return;
    }
    taken = issued;
    state.unread = Object.fromEntries(
      Object.entries(answer.unread ?? {}).map(([target, unread]) => [
        target,
        (answer.positions[target] ?? 0) < (known[target] ?? 0) ? (state.unread[target] ?? false) : unread,
      ]),
    );
  };
  const ask = async (body?: unknown) => {
    const issued = ++asked,
      mine = epoch;
    const answer = await imApi<ImReadState>(readPath(), body);
    if (mine === epoch) take(answer, issued);
  };
  const refresh = () => ask();

  const send = async (): Promise<void> => {
    const next = waiting.entries().next().value;
    if (sending || !next || !state.room) return;
    const [target, id] = next,
      sequence = seen.get(target) ?? 0,
      mine = epoch;
    waiting.delete(target);
    sending = true;
    let recorded = false;
    try {
      await ask({ client_id: crypto.randomUUID(), message_id: id });
      recorded = (state.positions?.[target] ?? 0) >= sequence;
    } catch {
      /* Reported again below. */
    }
    if (mine !== epoch) return;
    sending = false;
    // Not recorded (offline, refused): it stays read here and goes again with the next refresh.
    if (!recorded && !waiting.has(target)) waiting.set(target, id);
    changed();
    if (recorded) void send();
  };
  const advance = (message: ImMessage) => {
    seen.set(state.target.threadId, message.sequence);
    waiting.set(state.target.threadId, message.id);
    void send();
  };
  const reset = () => {
    epoch++;
    sending = false;
    seen.clear();
    waiting.clear();
  };
  return { position, refresh, send, advance, reset };
}

interface ReadingActions {
  /** The unread state of a conversation changed. */
  changed(): void;
  loadOlder(): Promise<void>;
  loadNewer(): Promise<void>;
  /** The person went to the newest message by themselves. */
  ended(): void;
  /** Leave a stretch of history for the newest messages. */
  openLatest(): void;
}

function reachSequence(state: DiscussionState, toEnd: boolean, key: string, here: Place | null, latest: boolean): number | null {
  if (toEnd) return null;
  const now = conversationKey(state), place = key === now ? here : savedPlace(now);
  if (place && !latest) return place.sequence;
  const unread = unreadFromPosition(state);
  return place && unread !== null ? Math.min(place.sequence, unread) : (place?.sequence ?? unread);
}

/** In the open conversation the messages themselves say how many are unread; elsewhere the service does. */
function countConversationUnread(state: DiscussionState, readPos: number): void {
  if (state.loaded && state.positions && coversUnreadStretch(state, readPos))
    state.unread = { ...state.unread, [state.target.threadId]: unreadMessages(state, readPos).length };
}

function streamOwner(state: DiscussionState, stream: HTMLElement, onPaintLatest: () => void): ScrollFollower | undefined {
  return window.molisFollow?.(stream, {
    onChange: (now) => {
      // The end of a stretch of history is not the newest message: there is nothing to follow from there.
      if (now === "following" && state.back.length) streamOwner(state, stream, onPaintLatest)?.release();
      else onPaintLatest();
    },
  });
}

/**
 * The bottom conversation and the right side show the same messages, one at a time. This keeps the one place the person
 * is at, puts it back in whichever of the two is on screen, and counts as read only what they could see there.
 * `molisFollow` owns the scrolling itself (scroll-ownership in specs/visual-ui-experience).
 */
export function createReading(state: DiscussionState, actions: ReadingActions) {
  const streams = new Map<HTMLElement, HTMLElement | null>(), listening = new WeakSet<HTMLElement>();
  let shown: HTMLElement | null = null, key = "", here: Place | null = null, found = "", toEnd = false,
    mark: number | null = null, finished = true, set = -1, covered = false, newest = "", moves = 0;
  const count = () => countConversationUnread(state, positions.position());
  const positions = createReadPositions(state, () => { count(); actions.changed(); });
  const paintLatest = () => paintLatestButton(shown, shown && streams.get(shown), state, positions.position(), shown ? following(shown) : false);
  const owner = (stream: HTMLElement) => streamOwner(state, stream, paintLatest);
  const following = (stream: HTMLElement) => owner(stream)?.state === "following" && !state.back.length;
  /** New messages that came while the person was reading back, or away, start a new stretch once the last one is read. */
  const remark = (away: boolean) => {
    const readPos = positions.position();
    if (!unreadMessages(state, readPos).length) finished = true;
    else if (finished && away) { mark = readPos; finished = false; }
  };
  const put = (stream: HTMLElement, place: Place): boolean => {
    const top = putPlace(stream, place, owner);
    if (top === null) return false;
    set = top;
    return true;
  };
  const hold = (stream: HTMLElement) => stream !== shown || following(stream) ? () => {}
    : holdStreamPlace(stream, state, positions.position(), found, owner, put, (place) => { here = place; });
  const land = (stream: HTMLElement, now: string) => {
    if (key !== now) { here = found ? null : savedPlace(now); mark = null; finished = true; }
    key = now; shown = stream;
    if (!found && !toEnd) remark(true);
    drawUnreadDivider(stream, state, mark);
    [set, here] = placeInStream(stream, state, positions.position(), found, toEnd, here, owner, following, put);
    toEnd = false;
  };
  /** Move the read position to the last message in view, unless that would skip over one the person never saw. */
  const see = () => {
    if (!shown || !state.positions || document.visibilityState === "hidden" || !shown.checkVisibility({ visibilityProperty: true })) return;
    const readPos = positions.position();
    const [hitCover, message, atEnd, missed] = scanVisibleUnread(shown, state, readPos, found, toEnd, following(shown));
    covered = hitCover;
    if (atEnd) toEnd = false;
    if (!message || message.sequence <= readPos || missed) return;
    positions.advance(message); remark(false); count(); actions.changed(); paintLatest();
  };
  const look = (stream: HTMLElement) => {
    paintLatest(); see();
    if (state.older && stream.scrollTop < stream.clientHeight) void actions.loadOlder();
    if (state.back.length && toBottom(stream) < stream.clientHeight) void actions.loadNewer();
  };
  const readOn = () => { if (state.retryRefresh) state.locate = ""; };
  const scrolled = (stream: HTMLElement) => {
    if (stream !== shown || key !== conversationKey(state)) return;
    if (Math.abs(stream.scrollTop - set) >= 1) {
      set = -1; moves++; found = "";
      if (!following(stream)) toEnd = false;
      if (here || !following(stream)) readOn();
      here = following(stream) ? null : measurePlace(stream, state);
      if (atLatest(state)) savePlace(key, here);
    }
    look(stream);
  };
  /** The follower hears a scroll first, so that arriving at the end is known as that here. */
  const listen = (stream: HTMLElement) => {
    if (listening.has(stream) || !owner(stream)) return;
    listening.add(stream);
    stream.addEventListener("scroll", () => scrolled(stream), { passive: true });
  };
  const settle = () => {
    const stream = state.loaded ? findVisibleStream(streams, shown) : null, now = conversationKey(state);
    if (!state.loaded) clearUnreadOverlays(streams);
    observeRows(stream);
    if (!stream) { if (state.loaded) toEnd = false; shown = null; mark = null; finished = true; return; }
    if (!window.molisFollow) return;
    listen(stream);
    const last = state.messages.at(-1)?.id ?? "", came = last !== newest;
    newest = state.positions ? last : "";
    if (stream !== shown || key !== now) land(stream, now);
    else {
      const kept = following(stream);
      remark(!kept || document.visibilityState === "hidden");
      const keep = hold(stream);
      drawUnreadDivider(stream, state, mark);
      keep();
      if (kept && atLatest(state) && document.visibilityState !== "hidden") {
        if (came && !toEnd && unreadSpanHeight(stream, state, positions.position()) > stream.clientHeight) { land(stream, now); return look(stream); }
        owner(stream)?.pin();
        if (toBottom(stream) > 1) return paintLatest();
      }
    }
    look(stream);
  };
  const end = () => {
    found = ""; here = null; toEnd = true; savePlace(conversationKey(state), null); actions.ended();
    if (shown && atLatest(state)) { if (toBottom(shown) <= 1) toEnd = false; owner(shown)?.toLatest(); set = shown.scrollTop; }
  };
  const [observeRows, bindStream] = createViewportObservers(
    (opened) => {
      if (!shown || key !== conversationKey(state)) return;
      adjustForRowResize(shown, state, opened, following(shown), here, owner, put, (next) => { here = next; });
      paintLatest();
    },
    () => {
      if (document.visibilityState === "hidden") { toEnd = false; return; }
      if (shown && !here && unreadMessages(state, positions.position()).length) shown = null;
      settle();
    },
    () => covered && requestAnimationFrame(see),
  );
  const watch = (stream: HTMLElement | null, latest: HTMLElement | null) => {
    if (!stream || streams.has(stream)) return;
    streams.set(stream, latest);
    bindStream(
      stream,
      latest,
      () => { if (stream === shown && here && stream.checkVisibility()) put(stream, here); settle(); },
      () => {
        readOn();
        handleLatestClick(stream, state, positions.position(), following(stream), () => { remark(true); return mark; }, owner, end, actions.openLatest);
      },
    );
  };
  return {
    watch, hold, settle, end, count,
    reach: (latest = !state.back.length) => reachSequence(state, toEnd, key, here, latest),
    staying: () => { const from = moves; return () => from === moves; },
    unreadFrom: () => unreadFromPosition(state),
    showing: (id?: string) => { const s = findVisibleStream(streams, shown); return Boolean(s && state.loaded && (!id || isRowShowing(s, id))); },
    news: () => mark !== null,
    refresh: async () => { await positions.refresh(); void positions.send(); },
    now: (): Place | null => { const now = conversationKey(state); return key !== now ? savedPlace(now) : !shown ? here : following(shown) ? null : measurePlace(shown, state); },
    resume: (place: Place | null, visiting = false) => { found = ""; toEnd = false; shown = null; mark = null; finished = true; here = place; key = conversationKey(state); if (!state.back.length && !visiting) savePlace(key, place); },
    arrive: (id = "") => { if (id && finished) mark = null; found = id; shown = null; },
    leave: () => { found = ""; toEnd = false; shown = null; },
    reset: () => { positions.reset(); shown = null; key = ""; here = null; found = ""; toEnd = false; mark = null; finished = true; },
  };
}
export type Reading = ReturnType<typeof createReading>;
