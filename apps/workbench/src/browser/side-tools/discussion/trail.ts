import type { ImMessage, ImSearchPage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { Reading } from "./reading.js";
import {
  accessEnded,
  el,
  imApi,
  projectId,
  nextButton,
  searchFailure,
  titleOf,
  wordsOf,
  type DiscussionState,
  type Room,
  type Search,
  type Stop,
} from "./room.js";
import { onPhone, setDrawer, showMessages, turnSide, uncover, type Steps } from "./steps.js";

const inputs = () =>
  document.querySelectorAll<HTMLInputElement>("[data-discussion-search], [data-discussion-dock-search]");
const lists = () =>
  document.querySelectorAll<HTMLElement>("[data-discussion-search-results], [data-discussion-dock-search-results]");
const shownList = () => [...lists()].find((list) => list.checkVisibility());
const backButton = () =>
  [...document.querySelectorAll<HTMLElement>("[data-discussion-back]")].find((node) => node.checkVisibility());

/** A long message starts a little before the words that were looked for. */
function excerpt(body: string, text: string): string {
  const at = body.toLowerCase().indexOf(text.toLowerCase());
  return at > 60 ? "…" + cutTail(body, body.length - at + 30) : body;
}

/** Where the words were found. Those that someone quoted are shown, as that, where the message's own do not hold them. */
function foundIn(message: ImMessage, text: string): string {
  const holds = (words: string) => words.toLowerCase().includes(text.toLowerCase()),
    quoted = holds(message.body) ? undefined : message.excerpts?.find((one) => holds(one.text));
  return quoted ? globalThis.t.text("workbench.discussion.excerpt-only", { text: excerpt(quoted.text, text) }) : excerpt(wordsOf(message), text);
}

/**
 * Looking for a message and following one to where it came from. Every step away can be taken back: from the message to the
 * results it was opened from, and from there to where the person was reading.
 */
export function createTrail(state: DiscussionState, reading: Reading, rooms: Room, steps: () => Steps) {
  const { t } = globalThis;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drawn = new WeakMap<HTMLElement, Search | null>();

  const set = (change: Partial<Search>) => {
    state.search = { ...state.search!, ...change };
    paint();
  };
  const stopHere = (from: Stop["from"]): Stop => ({
    threadId: state.target.threadId,
    place: reading.now(),
    back: state.back,
    from,
  });
  /** Whatever had the focus may have left the page with what it stood in. */
  const keepFocus = (next: () => HTMLElement | null | undefined) => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.checkVisibility()) next()?.focus({ preventScroll: true });
  };
  /** Where looking for something starts: the box itself while it is in view, or the button that opens it. */
  const searchStart = () =>
    [...inputs()].find((input) => input.checkVisibility()) ??
    // Spread over the page, the assistant's panel has a button of its own for them.
    [
      ...document.querySelectorAll<HTMLElement>(
        state.dockedRight
          ? "[data-discussion-dock-topics-toggle]"
          : "[data-assistant-side-toggle], [data-assistant-info-toggle]",
      ),
    ].find((button) => button.checkVisibility());
  const visit = async (threadId: string, messageId: string) => {
    steps().leave();
    // What goes with the next message stays in view while the messages are folded away, and can be followed from there.
    showMessages(state);
    uncover();
    await rooms.selectTarget(threadId, messageId, true);
    paint();
    // Pressed among the messages, what led here has gone out of view with them.
    if (document.activeElement?.closest("[data-discussion-messages], [data-discussion-dock-messages]")) backButton()?.focus({ preventScroll: true });
    else keepFocus(backButton);
  };
  /** Follows a quote, a shared reply or a topic's source to the message itself. */
  const follow = (threadId: string, messageId: string, from: Stop["from"]) => {
    state.trail = [...state.trail, stopHere(from)];
    void visit(threadId, messageId);
  };
  const openResult = (threadId: string, messageId: string) => {
    state.origin ??= stopHere({ message: "", act: "" });
    // What led here before the search still leads back once the results are left.
    state.trail = [...beforeResults(), "results"];
    set({ hit: messageId || threadId });
    void visit(threadId, messageId);
  };

  const beforeResults = () => {
    const at = state.trail.indexOf("results");
    return at < 0 ? state.trail : state.trail.slice(0, at);
  };
  const openLists = () => {
    if (state.dockedRight) setDrawer(true);
    else turnSide();
  };
  const showResults = () => {
    openLists();
    shownList()?.querySelector<HTMLElement>("[aria-current=true]")?.focus();
    paint();
  };
  const returnTo = async (stop: Stop) => {
    const from = document.activeElement;
    await rooms.returnTo(stop);
    paint();
    // Reading it back can take a while: someone who has gone on to write or press something else keeps their place.
    const now = document.activeElement;
    if (now && now !== from && now !== document.body && now.checkVisibility()) return;
    const { message, act } = stop.from;
    // It was opened from the list of conclusions: that list is what comes back, unless it is still beside the messages.
    if (act.startsWith("conclusion-") && ![...document.querySelectorAll("[data-discussion-conclusions]")].some((node) => node.checkVisibility())) openLists();
    const row = message ? `[data-message="${CSS.escape(message)}"] ` : "",
      opener = act
        ? [...document.querySelectorAll<HTMLElement>(row + `[data-discussion-act="${act}"]`)].find((node) =>
            node.checkVisibility(),
          )
        : undefined;
    if (opener) opener.focus({ preventScroll: true });
    else keepFocus(searchStart);
  };
  /** Leaves the results for where the person was before they opened one. What they typed is there the next time. */
  const leaveResults = () => {
    const { origin } = state;
    state.trail = beforeResults();
    state.origin = null;
    if (state.search?.hit) set({ hit: "" });
    uncover();
    if (origin) void returnTo(origin);
    else paint();
  };
  /**
   * They went on to the newest message by themselves: the way back ends there. What was looked for is still in its list. `keep`
   * steps stay, for a conclusion that waits for them in another conversation.
   */
  const end = (keep: number) => {
    state.trail = state.trail.slice(0, keep);
    if (state.trail.includes("results")) return paintBack();
    state.origin = null;
    if (state.search?.hit) set({ hit: "" });
    else paintBack();
  };
  /** A conversation chosen from the list. At the bottom the list can stand over the messages, and on a phone it leaves them no room anywhere. */
  const choose = (threadId: string) => {
    steps().leave();
    if (!state.dockedRight || onPhone()) {
      uncover();
      keepFocus(searchStart);
    }
    void rooms.selectTarget(threadId);
  };
  const back = () => {
    const stop = state.trail.at(-1);
    if (!stop) return;
    if (stop === "results") return anyFound() && !shownList() ? showResults() : leaveResults();
    state.trail = state.trail.slice(0, -1);
    void returnTo(stop);
  };

  const readPage = async (cursor: string | null) => {
    const mine = state.search,
      project = projectId();
    if (!mine?.text) return;
    // Typed before the room is open, or after it was lost: it is opened first, and looked in then.
    const ready = await rooms.ensureReady(),
      { room } = state;
    if (state.search !== mine) return;
    if (!ready || !room) return set({ answered: true, failed: true });
    const page = cursor ? "&cursor=" + encodeURIComponent(cursor) : "";
    // Another word, another project or access that ended replaces what is being looked for; a late answer is for none of them.
    const current = () =>
      state.search?.text === mine.text &&
      state.search.items === mine.items &&
      state.room?.id === room.id &&
      project === projectId();
    try {
      const found = await imApi<ImSearchPage>(
        "/rooms/" + encodeURIComponent(room.id) + "/search?q=" + encodeURIComponent(mine.text) + "&page_size=12" + page,
      );
      if (!current()) return;
      const seen = shownList()?.contains(document.activeElement) ? mine.items.length : -1;
      set({ items: [...mine.items, ...found.items], next: found.next_cursor, answered: true, failed: false });
      const count = state.search!.items.length + topicsFor(mine.text).length;
      if (count) window.molisAnnounce?.(t.text("workbench.discussion.search-found", { count }));
      if (seen >= 0) shownList()?.querySelectorAll<HTMLElement>("[data-discussion-result]")[seen]?.focus();
    } catch (error) {
      if (!current()) return;
      if (accessEnded(error)) rooms.readFailed(error);
      else set({ answered: true, failed: true });
    }
  };
  const look = (typed: string) => {
    clearTimeout(timer);
    const text = typed.trim();
    state.search = text ? { text, items: [], next: null, answered: false, failed: false, hit: "" } : null;
    for (const input of inputs()) if (input.value !== typed) input.value = typed;
    paint();
    if (text) timer = setTimeout(() => void readPage(null), 220);
  };

  /** A topic goes by its name, also before anyone has written in it. */
  const topicsFor = (text: string) => state.threads.filter(({ title }) => title.toLowerCase().includes(text.toLowerCase()));
  const anyFound = () => Boolean(state.search && (state.search.items.length || topicsFor(state.search.text).length));
  const foundRow = (search: Search, id: string, from: string, text: string, open: () => void) => {
    const row = el("button", "mw-disc-topic-item mw-disc-result");
    row.type = "button";
    if (search.hit === id) row.setAttribute("aria-current", "true");
    row.append(el("span", "mw-disc-msg-time", from), el("span", "mw-disc-result-text", text));
    row.addEventListener("click", open);
    return row;
  };
  const topicRow = ({ id, title }: ImThread, search: Search) => {
    const row = foundRow(search, id, t.text("workbench.discussion.topics-heading"), title, () => openResult(id, ""));
    row.dataset.discussionTopicResult = id;
    return row;
  };
  const resultRow = (message: ImMessage, search: Search) => {
    const from = [titleOf(state, message.thread_id || ""), message.author?.display_name, globalThis.format.date(message.created_at, "datetime")],
      row = foundRow(search, message.id, from.filter(Boolean).join(" · "), foundIn(message, search.text), () => openResult(message.thread_id || "", message.id));
    row.dataset.discussionResult = message.id;
    return row;
  };
  const nextPage = (label: string, { next }: Search) =>
    nextButton(label, () => void readPage(next));
  const paintList = (list: HTMLElement) => {
    const { search } = state;
    if (drawn.get(list) === search) return;
    drawn.set(list, search);
    list.hidden = !search;
    if (!search) return list.replaceChildren();
    if (!search.answered) return list.replaceChildren(el("p", "mw-disc-waiting", t.text("workbench.discussion.searching")));
    const rows: HTMLElement[] = [
      ...topicsFor(search.text).map((thread) => topicRow(thread, search)),
      ...search.items.map((message) => resultRow(message, search)),
    ];
    if (search.failed)
      rows.push(searchFailure(t.text("workbench.discussion.search-failed"), nextPage(t.text("common.control.retry"), search)));
    else if (search.next) rows.push(nextPage(t.text("workbench.discussion.search-more"), search));
    else if (!rows.length) {
      const none = el("p", "mw-disc-empty", t.text("workbench.discussion.search-empty"));
      none.setAttribute("role", "status");
      rows.push(none);
    }
    // They scroll with the lists they stand in.
    const scroller = list.closest<HTMLElement>("[data-discussion-dock-drawer], [data-discussion-side]") ?? list,
      { scrollTop } = scroller,
      name = (row: Element | null) => (row as HTMLElement | null)?.dataset.discussionResult ?? (row as HTMLElement | null)?.dataset.discussionTopicResult,
      focused = list.contains(document.activeElement) ? name(document.activeElement) : undefined;
    list.replaceChildren(...rows);
    scroller.scrollTop = scrollTop;
    if (focused) rows.find((row) => name(row) === focused)?.focus({ preventScroll: true });
  };
  /** The bar says where it leads. While the results are in view beside the messages, it leads past them. */
  const paintBack = () => {
    const stop = state.trail.at(-1),
      toResults = stop === "results" && anyFound() && !shownList();
    for (const button of document.querySelectorAll<HTMLElement>("[data-discussion-back]")) {
      button.hidden = !stop;
      const label = button.querySelector("span") ?? button,
        text = toResults ? t.text("workbench.discussion.back-results") : t.text("workbench.discussion.back-place");
      if (label.textContent !== text) label.textContent = text;
    }
  };
  function paint() {
    // Another project, or access that ended, took the words looked for with it.
    if (!state.search) for (const input of inputs()) if (input.value.trim()) input.value = "";
    for (const list of lists()) paintList(list);
    paintBack();
  }

  const bind = () => {
    for (const input of inputs()) {
      if (input.dataset.bound) continue;
      input.dataset.bound = "1";
      input.addEventListener("input", () => look(input.value));
      const panel = input.parentElement!;
      panel.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || composing(event)) return;
        const drawer = panel.closest<HTMLElement>("[data-discussion-dock-drawer]");
        // One step at a time: back to where they were reading, then the words, then the drawer.
        if (state.origin) leaveResults();
        else if (input.value) look("");
        else if (drawer) uncover();
        else return;
        event.preventDefault();
        event.stopPropagation();
        keepFocus(searchStart);
      });
    }
    // Away from the lists too, Escape takes the last step back, while there is one, before it puts the discussion away.
    for (const place of document.querySelectorAll<HTMLElement>(
      "[data-discussion-dock], [data-discussion-bottom], [data-discussion-carried]",
    )) {
      if (place.dataset.backBound) continue;
      place.dataset.backBound = "1";
      place.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.defaultPrevented || composing(event)) return;
        const target = event.target as Element,
          typing = target.closest("input, textarea"),
          step = !typing && backButton();
        // What is open over a message closes first.
        if (target.closest("dialog[open], [popover]:popover-open, .mw-presentation__more[open]")) return;
        // Then the lists on the right, from the box too, unless the step back is the one that leaves what was found in them.
        if (place.querySelector("[data-discussion-dock-drawer]:not([hidden])") && (!step || state.trail.at(-1) !== "results")) {
          uncover();
          keepFocus(searchStart);
        } else if (step) back();
        else return;
        event.preventDefault();
        event.stopPropagation();
      });
    }
    for (const list of lists()) {
      if (list.dataset.bound) continue;
      list.dataset.bound = "1";
      // Opening or folding the lists changes where the way back leads.
      new ResizeObserver(paintBack).observe(list);
    }
    for (const button of document.querySelectorAll<HTMLElement>("[data-discussion-back]")) {
      if (button.dataset.bound) continue;
      button.dataset.bound = "1";
      button.addEventListener("click", back);
    }
  };
  return { bind, paint, follow, choose, end };
}
export type Trail = ReturnType<typeof createTrail>;
