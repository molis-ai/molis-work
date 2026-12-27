import type { ImMessage, ImReadState } from "@molis-ai/molis-work-contracts/services/im";
import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { conversationKey, el, imApi, type DiscussionState } from "./room.js";

/** A message and where it stood in the view: pixels below the top edge, or the share of it already scrolled past. */
export interface Place {
  id: string;
  sequence: number;
  offset: number;
  passed: number;
}

/** What stays in view of the message before the first unread one (the approved 132-1 sample). */
const CONTEXT_PX = 40;

const rowsOf = (stream: HTMLElement) => [...stream.querySelectorAll<HTMLElement>(":scope > [data-message]")];
const rowOf = (stream: HTMLElement, id: string) =>
  stream.querySelector<HTMLElement>(':scope > [data-message="' + CSS.escape(id) + '"]');

/** The first row that reaches below `edge`. Rows are in order, so a long history costs a few measurements. */
function firstBelow(rows: HTMLElement[], edge: number): number {
  let start = 0,
    end = rows.length;
  while (start < end) {
    const mid = (start + end) >> 1;
    if (rows[mid]!.getBoundingClientRect().bottom <= edge) start = mid + 1;
    else end = mid;
  }
  return start;
}

/** Where the person left each conversation, on this device. Nothing saved means they were at the latest message. */
const saved = (key: string): Place | null => {
  try {
    const place = JSON.parse(localStorage.getItem("molis.discussion.place:" + key) ?? "null");
    return typeof place?.id === "string" &&
      [place.sequence, place.offset, place.passed].every((value) => Number.isFinite(value))
      ? place
      : null;
  } catch {
    return null;
  }
};
const save = (key: string, place: Place | null) => {
  try {
    if (place) localStorage.setItem("molis.discussion.place:" + key, JSON.stringify(place));
    else localStorage.removeItem("molis.discussion.place:" + key);
  } catch {
    /* The place still holds in this window. */
  }
};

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

/**
 * The bottom conversation and the right side show the same messages, one at a time. This keeps the one place the person
 * is at, puts it back in whichever of the two is on screen, and counts as read only what they could see there.
 * `molisFollow` owns the scrolling itself (scroll-ownership in specs/visual-ui-experience).
 */
export function createReading(state: DiscussionState, actions: ReadingActions) {
  const streams = new Map<HTMLElement, HTMLElement | null>();
  let shown: HTMLElement | null = null, // the stream that holds the place now
    key = "", // the conversation it holds it for
    here: Place | null = null,
    found = "", // a message the person was taken to and has not scrolled away from
    toEnd = false, // the person asked for the newest message and is not there yet
    mark: number | null = null, // messages after this were unread when the person arrived
    finished = true, // everything marked has been read
    set = -1, // where this code last put the stream, to tell the person's own scrolling apart
    covered = false,
    newest = "", // the last message when the stream was last settled
    moves = 0; // how many times the person scrolled somewhere themselves
  const positions = createReadPositions(state, () => {
    count();
    actions.changed();
  });

  const owner = (stream: HTMLElement): ScrollFollower | undefined =>
    window.molisFollow?.(stream, {
      onChange: (now) => {
        // The end of a stretch of history is not the newest message: there is nothing to follow from there.
        if (now === "following" && state.back.length) owner(stream)?.release();
        else paintLatest();
      },
    });
  const following = (stream: HTMLElement) => owner(stream)?.state === "following" && !state.back.length;
  const visible = () => {
    const open = [...streams.keys()].filter((stream) => stream.checkVisibility({ visibilityProperty: true }));
    return open.find((stream) => stream === shown) ?? open[0] ?? null;
  };
  /** The loaded messages run up to the newest one, not a stretch of history. */
  const atLatest = () => !state.back.length && !state.stale;
  const others = (message: ImMessage) => message.author?.id !== state.member?.id;
  /** Someone else's messages the person has not reached; none are claimed before the service has said where they were. */
  const unread = (after = positions.position()): ImMessage[] =>
    state.positions ? state.messages.filter((message) => message.sequence > after && others(message)) : [];
  /** What is unread in the open conversation comes after this; null when nothing is. Someone new to it starts at its first message. */
  const unreadFrom = (): number | null => {
    const target = state.target.threadId;
    return state.positions && (state.unread[target] ?? true) ? (state.positions[target] ?? 0) : null;
  };
  // A visit can start in the middle of the unread stretch and end several pages before the newest
  // message. Only a contiguous stretch from the read position to the end can say how many.
  const coversUnread = (after: number) =>
    atLatest() && (!state.older || (state.messages[0]?.sequence ?? Infinity) <= after);
  /** In the open conversation the messages themselves say how many are unread; elsewhere the service does. */
  const count = () => {
    if (state.loaded && state.positions && coversUnread(positions.position()))
      state.unread = { ...state.unread, [state.target.threadId]: unread().length };
  };

  const measure = (stream: HTMLElement): Place | null => {
    const rows = rowsOf(stream),
      top = stream.getBoundingClientRect().top,
      row = rows[firstBelow(rows, top)],
      message = row && state.messages.find((item) => item.id === row.dataset.message);
    if (!row || !message) return null;
    const box = row.getBoundingClientRect(),
      offset = box.top - top;
    return {
      id: message.id,
      sequence: message.sequence,
      offset: Math.max(0, offset),
      passed: offset < 0 && box.height ? -offset / box.height : 0,
    };
  };
  /** Put a message back where it stood. The two places differ in width, so a half-read one goes by its share. */
  const put = (stream: HTMLElement, place: Place): boolean => {
    const row = rowOf(stream, place.id);
    if (!row) return false;
    const box = row.getBoundingClientRect(),
      wanted = place.offset - place.passed * box.height,
      delta = box.top - stream.getBoundingClientRect().top - wanted;
    if (Math.abs(delta) >= 1) {
      owner(stream)?.restore(stream.scrollTop + delta);
      owner(stream)?.release();
    }
    set = stream.scrollTop;
    return true;
  };
  const toBottom = (stream: HTMLElement) => stream.scrollHeight - stream.scrollTop - stream.clientHeight;
  /** Keep the line being read where it is while the rows around it change. Call the result once they have. */
  const hold = (stream: HTMLElement) => {
    if (stream !== shown || following(stream)) return () => {};
    // With nothing left below and all of it read, the person is at the end however they got there, unless they are selecting words.
    const last = rowsOf(stream).at(-1)?.dataset.message,
      done = state.messages.some((message) => message.id === last && message.sequence <= positions.position());
    if (done && !found && atLatest() && toBottom(stream) <= 1 && getSelection()?.isCollapsed !== false) {
      owner(stream)?.resume();
      here = null;
      return () => {};
    }
    const place = measure(stream);
    return () => {
      if (place) put(stream, place);
    };
  };

  const drawDivider = (stream: HTMLElement) => {
    const old = stream.querySelector<HTMLElement>(":scope > [data-discussion-unread]");
    const since = mark === null || !coversUnread(mark) ? [] : unread(mark),
      row = since.length ? rowOf(stream, since[0]!.id) : null;
    if (!row) return old?.remove();
    const line = old ?? el("div", "mw-disc-unread-line"),
      text = globalThis.t.text("workbench.discussion.unread-count", { count: since.length });
    line.dataset.discussionUnread = "";
    line.setAttribute("role", "separator");
    line.ariaLabel = text;
    if (line.textContent !== text) line.textContent = text;
    if (row.previousElementSibling !== line) row.before(line);
  };
  /** New messages that came while the person was reading back, or away, start a new stretch once the last one is read. */
  const remark = (away: boolean) => {
    if (!unread().length) finished = true;
    else if (finished && away) {
      mark = positions.position();
      finished = false;
    }
  };

  const unreadBelow = (stream: HTMLElement) => {
    const first = atLatest() ? unread()[0] : undefined,
      row = first && rowOf(stream, first.id);
    return row && row.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom ? row : null;
  };
  /** Read messages still lie between the view and the first unread one. Otherwise the person is already at it. */
  const unreadApart = (stream: HTMLElement) => {
    const rows = rowsOf(stream),
      row = unreadBelow(stream),
      before = row && rows[rows.indexOf(row) - 1];
    return Boolean(before && before.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom);
  };
  /** A search hit can lie past messages the person has not reached: the first of them is above the view. */
  const unreadAbove = (stream: HTMLElement) => {
    const first = atLatest() && !following(stream) ? unread()[0] : undefined,
      row = first && rowOf(stream, first.id);
    return Boolean(row && row.getBoundingClientRect().bottom <= stream.getBoundingClientRect().top);
  };
  function paintLatest() {
    const stream = shown,
      button = stream && streams.get(stream);
    if (!stream || !button) return;
    const above = unreadAbove(stream);
    const gone =
      !state.messages.length ||
      (!above && atLatest() && (following(stream) || toBottom(stream) <= 1));
    // It goes once they are there: the keyboard stays with the messages it led to.
    if (gone && button === document.activeElement) stream.focus({ preventScroll: true });
    button.hidden = gone;
    const text = above || unreadBelow(stream)
      ? globalThis.t.text("workbench.discussion.unread-count", { count: unread().length })
      : globalThis.t.text("workbench.discussion.back-latest");
    if (button.textContent !== text) button.textContent = text;
  }

  const unreadHeight = (stream: HTMLElement) => {
    const first = unread()[0],
      row = first && rowOf(stream, first.id);
    if (!row) return 0;
    return stream.scrollHeight - stream.scrollTop - (row.getBoundingClientRect().top - stream.getBoundingClientRect().top);
  };
  const landUnread = (stream: HTMLElement) => {
    const first = unread()[0],
      row = first && rowOf(stream, first.id);
    if (!row) return false;
    const line = row.previousElementSibling?.matches("[data-discussion-unread]") ? row.previousElementSibling : row;
    const delta = line.getBoundingClientRect().top - stream.getBoundingClientRect().top - CONTEXT_PX;
    owner(stream)?.restore(Math.max(0, stream.scrollTop + delta));
    return true;
  };
  const land = (stream: HTMLElement, now: string) => {
    if (key !== now) {
      here = found ? null : saved(now);
      mark = null;
      finished = true;
    }
    key = now;
    shown = stream;
    if (!found && !toEnd) remark(true);
    drawDivider(stream);
    const row = found && rowOf(stream, found),
      back = !row && !toEnd && here && put(stream, here) ? here : null;
    if (row) {
      owner(stream)?.release();
      row.scrollIntoView({ block: "center" });
    } else if (back) owner(stream)?.release();
    else if (toEnd || !landUnread(stream)) {
      owner(stream)?.resume();
      stream.scrollTop = stream.scrollHeight;
    }
    toEnd = false;
    set = stream.scrollTop;
    // The end of a stretch of history can stop short of the place: the view is taller until the button to the latest is back under it.
    here = back ?? (following(stream) ? null : measure(stream));
  };

  const isCovered = (row: HTMLElement, stream: HTMLElement, top: number) => {
    const box = row.getBoundingClientRect(),
      hit = document.elementFromPoint(box.left + box.width / 2, Math.max(box.bottom - 2, top + 1));
    return !hit || !stream.contains(hit);
  };
  /** Move the read position to the last message in view, unless that would skip over one the person never saw. */
  const see = () => {
    const stream = shown;
    // Nothing is known to be read or unread until the service has said where this member was.
    if (!stream || !state.positions || document.visibilityState === "hidden") return;
    if (!stream.checkVisibility({ visibilityProperty: true })) return;
    const rows = rowsOf(stream),
      view = stream.getBoundingClientRect(),
      first = firstBelow(rows, view.top);
    const read = positions.position();
    let last = first - 1;
    covered = false;
    while (last + 1 < rows.length && rows[last + 1]!.getBoundingClientRect().bottom <= view.bottom + 1) {
      covered = state.messages[last + 1]!.sequence > read && isCovered(rows[last + 1]!, stream, view.top);
      if (covered) break;
      last++;
    }
    const message = state.messages[last],
      atEnd = !found && atLatest() && last === rows.length - 1;
    // Going to the end reads everything. Merely having the last message in view, after a search hit, does not.
    const went = atEnd && (toEnd || following(stream));
    if (atEnd) toEnd = false;
    if (!message || message.sequence <= read) return;
    if (!went) {
      const missed = state.messages.findIndex((item) => item.sequence > read && others(item));
      if ((missed >= 0 && missed < first) || (state.older && state.messages[0]!.sequence > read)) return;
    }
    positions.advance(message);
    remark(false);
    count();
    actions.changed();
    paintLatest();
  };

  const look = (stream: HTMLElement) => {
    paintLatest();
    see();
    if (state.older && stream.scrollTop < stream.clientHeight) void actions.loadOlder();
    if (state.back.length && toBottom(stream) < stream.clientHeight) void actions.loadNewer();
  };
  /** After the messages, the conversation or what is on screen changed. */
  const settle = () => {
    const stream = state.loaded ? visible() : null,
      now = conversationKey(state);
    // The line and the count belong to the messages they were about, and leave the page with them.
    if (!state.loaded)
      for (const [each, button] of streams) {
        each.querySelector(":scope > [data-discussion-unread]")?.remove();
        if (button) button.hidden = true;
      }
    for (const row of stream ? rowsOf(stream) : [])
      if (!measured.has(row)) {
        measured.add(row);
        sizes.observe(row);
      }
    if (!stream) {
      if (state.loaded) toEnd = false;
      shown = null;
      mark = null;
      finished = true;
      return;
    }
    if (!window.molisFollow) return;
    listen(stream);
    const last = state.messages.at(-1)?.id ?? "",
      came = last !== newest;
    // Until it is known how far the person had read, nothing here has been shown as new: it still comes when that is known.
    newest = state.positions ? last : "";
    if (stream !== shown || key !== now) land(stream, now);
    else {
      const kept = following(stream);
      remark(!kept || document.visibilityState === "hidden");
      const keep = hold(stream);
      drawDivider(stream);
      keep();
      if (kept && atLatest() && document.visibilityState !== "hidden") {
        // More came at once than fits (a reconnect, a very long message): start at the first instead of passing it by.
        // Without anything new it is the person who came down to the end, past what they chose not to read.
        if (came && !toEnd && unreadHeight(stream) > stream.clientHeight) {
          land(stream, now);
          return look(stream);
        }
        owner(stream)?.pin();
        // New messages are about to scroll into view; the scroll says what can be seen once they have.
        if (stream.scrollHeight - stream.scrollTop - stream.clientHeight > 1) return paintLatest();
      }
    }
    look(stream);
  };

  /** They read on by themselves: a message that could not be read before is not where the next refresh takes them. */
  const readOn = () => {
    if (state.retryRefresh) state.locate = "";
  };
  const scrolled = (stream: HTMLElement) => {
    if (stream !== shown || key !== conversationKey(state)) return;
    if (Math.abs(stream.scrollTop - set) >= 1) {
      set = -1;
      moves++;
      found = "";
      if (!following(stream)) toEnd = false;
      // At the end already, it is the follower that moves, when a line under the messages takes some of their room.
      if (here || !following(stream)) readOn();
      here = following(stream) ? null : measure(stream);
      // A stretch of history opened from a search or a link is a visit, not where the person left off.
      if (atLatest()) save(key, here);
    }
    look(stream);
  };
  const listening = new WeakSet<HTMLElement>();
  /**
   * The follower hears a scroll first, so that arriving at the end is known as that here. Heard the other way round, the line above
   * was kept as the place, and the button that leaves with the arrival put the person back just short of the end.
   */
  const listen = (stream: HTMLElement) => {
    if (listening.has(stream) || !owner(stream)) return;
    listening.add(stream);
    stream.addEventListener("scroll", () => scrolled(stream), { passive: true });
  };
  /** Take the person to the newest message once it is there: they sent one, or asked for it. */
  const end = () => {
    found = "";
    here = null;
    toEnd = true;
    save(conversationKey(state), null);
    actions.ended();
    if (shown && atLatest()) {
      if (toBottom(shown) <= 1) toEnd = false;
      owner(shown)?.toLatest();
      set = shown.scrollTop;
    }
  };
  // A card, an image or a translation changes a row's height after it was drawn. The browser's own anchoring is off here
  // (this module owns every shift, see `micro-rules.ts`), so the line being read is put back before the frame is shown.
  const measured = new WeakSet<HTMLElement>(),
    widths = new WeakMap<Element, number>();
  const sizes = new ResizeObserver((entries) => {
    // A row that changed width was laid out again, by a dragged edge say. Nobody opened anything in it.
    const opened = new Set<Element>();
    for (const { target, contentRect } of entries) {
      if (widths.get(target) === contentRect.width) opened.add(target);
      widths.set(target, contentRect.width);
    }
    if (!shown || key !== conversationKey(state)) return;
    const view = shown.getBoundingClientRect(),
      row = document.activeElement?.closest<HTMLElement>("[data-message]"),
      box = row && shown.contains(row) ? row.getBoundingClientRect() : null,
      focused = box && box.bottom > view.top && box.top < view.bottom;
    if (following(shown)) {
      // Opening a card at the end is reading that card, not waiting for what comes after it.
      if (focused && opened.has(row!)) {
        owner(shown)?.release();
        here = measure(shown);
      } else if (document.visibilityState !== "hidden") owner(shown)?.pin();
    }
    // While a row in view has the focus, the card that grows keeps that row in place itself (`project-position.ts`).
    else if (here && (!focused || !opened.size)) put(shown, here);
    paintLatest();
  });
  const watch = (stream: HTMLElement | null, latest: HTMLElement | null) => {
    if (!stream || streams.has(stream)) return;
    streams.set(stream, latest);
    // Showing, hiding and resizing all arrive here, after the layout that caused them.
    new ResizeObserver(() => {
      if (stream === shown && here && stream.checkVisibility()) put(stream, here);
      settle();
    }).observe(stream);
    latest?.addEventListener("click", () => {
      readOn();
      if (state.back.length) {
        end();
        actions.openLatest();
      } else if (unreadAbove(stream) || unreadApart(stream)) {
        remark(true);
        drawDivider(stream);
        landUnread(stream);
      } else end();
    });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      // What comes from here on was not there when they asked for the newest.
      toEnd = false;
      return;
    }
    // Back at the page: messages that came meanwhile start where the person stopped, not at their end.
    if (shown && !here && unread().length) shown = null;
    settle();
  });
  for (const type of ["pointerup", "keyup", "transitionend", "animationend"])
    document.addEventListener(type, () => covered && requestAnimationFrame(see), { capture: true, passive: true });

  return {
    watch,
    hold,
    settle,
    end,
    /** Whether the person is still where they were when this was called; they may read on while a send is out. */
    staying: () => {
      const from = moves;
      return () => from === moves;
    },
    count,
    unreadFrom,
    /** A notice about a message further down isn't in front of someone reading history. */
    showing: (id?: string) => {
      const stream = visible();
      if (!stream || !state.loaded) return false;
      if (!id) return true;
      const row = rowOf(stream, id);
      if (!row) return false;
      const view = stream.getBoundingClientRect(), bottom = row.getBoundingClientRect().bottom;
      return bottom > view.top && bottom <= view.bottom + 1 && !isCovered(row, stream, view.top);
    },
    /** Something in the open conversation was new as the person came to it, read since or not. */
    news: () => mark !== null,
    refresh: async () => {
      await positions.refresh();
      void positions.send();
    },
    /** How far back the conversation has to be read before the person can be put where they belong. */
    reach: (latest = !state.back.length): number | null => {
      if (toEnd) return null;
      const now = conversationKey(state),
        place = key === now ? here : saved(now);
      if (place && !latest) return place.sequence;
      const unread = unreadFrom();
      return place && unread !== null ? Math.min(place.sequence, unread) : (place?.sequence ?? unread);
    },
    /** Where the person is in the open conversation; null at its end. */
    now: (): Place | null => {
      const now = conversationKey(state);
      if (key !== now) return saved(now);
      // Out of view, behind a step say, the place is the one it was left at.
      return !shown ? here : following(shown) ? null : measure(shown);
    },
    /** The next time the open conversation is placed, it is placed here. A visit is not where the person left off, and is not kept as that. */
    resume: (place: Place | null, visiting = false) => {
      found = "";
      toEnd = false;
      shown = null;
      mark = null;
      finished = true;
      here = place;
      key = conversationKey(state);
      if (!state.back.length && !visiting) save(key, place);
    },
    /** The messages were replaced: place the person again, at `id` when they were taken to one. */
    arrive: (id = "") => {
      // A divider is a landmark for this read, not a fresh claim about a past search hit.
      if (id && finished) mark = null;
      found = id;
      shown = null;
    },
    /** Another conversation, or another message in this one, was asked for. */
    leave: () => {
      found = "";
      toEnd = false;
      shown = null;
    },
    reset: () => {
      positions.reset();
      shown = null;
      key = "";
      here = null;
      found = "";
      toEnd = false;
      mark = null;
      finished = true;
    },
  };
}
export type Reading = ReturnType<typeof createReading>;
