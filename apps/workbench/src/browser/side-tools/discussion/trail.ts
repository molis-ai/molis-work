import type { ImMessage, ImSearchPage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { matchInOriginal } from "@molis-ai/molis-work-design-system/workspace-frame";
import type { Reading } from "./reading.js";
import type { Room } from "./room.js";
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
  type Search,
  type Stop,
} from "./room-state.js";
import { atRest, drawerFor, focusBox, onPhone, pane, setDrawer, showMessages, uncover, type Steps } from "./steps.js";

const input = () => document.querySelector<HTMLInputElement>("[data-discussion-search]");
const list = () => document.querySelector<HTMLElement>("[data-discussion-search-results]");
const shownList = () => (list()?.checkVisibility() ? list()! : undefined);
const backButtonNode = () => document.querySelector<HTMLElement>("[data-discussion-back]");
const backButton = () => document.querySelector<HTMLElement>("[data-discussion-back]:not([hidden])");

/** Whatever had the focus may have left the page with what it stood in. */
function keepFocus(next: () => HTMLElement | null | undefined): void {
  const active = document.activeElement;
  if (atRest(active) || !active!.checkVisibility()) next()?.focus({ preventScroll: true });
}

/** Where looking for something starts: the box itself while it is in view, or the button that opens it. */
const searchStart = () => (input()?.checkVisibility() ? input() : document.querySelector<HTMLElement>("[data-discussion-find]"));

/** A topic goes by its name, also before anyone has written in it. */
const topicsFor = (state: DiscussionState, text: string) =>
  state.threads.filter(({ title }) => title.toLowerCase().includes(text.toLowerCase()));
const anyFound = (state: DiscussionState) =>
  Boolean(state.search && (state.search.items.length || topicsFor(state, state.search.text).length));

/** A long message starts a little before the words that were looked for. */
function excerpt(body: string, text: string): string {
  const at = matchInOriginal(body, text.toLowerCase())?.[0] ?? -1;
  return at > 60 ? "…" + cutTail(body, body.length - at + 30) : body;
}

/** Where the words were found. Those that someone quoted are shown, as that, where the message's own do not hold them. */
function foundIn(message: ImMessage, text: string): string {
  const holds = (words: string) => words.toLowerCase().includes(text.toLowerCase()),
    quoted = holds(message.body) ? undefined : message.excerpts?.find((one) => holds(one.text));
  return quoted ? globalThis.t.text("workbench.discussion.excerpt-only", { text: excerpt(quoted.text, text) }) : excerpt(wordsOf(message), text);
}

function foundRow(search: Search, id: string, from: string, text: string, open: () => void): HTMLButtonElement {
  const row = el("button", "mw-disc-topic-item mw-disc-result");
  row.type = "button";
  if (search.hit === id) row.setAttribute("aria-current", "true");
  row.append(el("span", "mw-disc-msg-time", from), el("span", "mw-disc-result-text", text));
  row.addEventListener("click", open);
  return row;
}

function renderSearchRows(
  state: DiscussionState,
  search: Search,
  openResult: (threadId: string, messageId: string) => void,
  readPage: (cursor: string | null) => Promise<void>,
): HTMLElement[] {
  const { t } = globalThis;
  const topicRow = ({ id }: ImThread) => {
    const row = foundRow(search, id, t.text("workbench.discussion.topic"), titleOf(state, id), () => openResult(id, ""));
    row.dataset.discussionTopicResult = id;
    return row;
  };
  const resultRow = (message: ImMessage) => {
    const from = [titleOf(state, message.thread_id || ""), message.author?.display_name, globalThis.format.date(message.created_at, "datetime")],
      row = foundRow(search, message.id, from.filter(Boolean).join(" · "), foundIn(message, search.text), () => openResult(message.thread_id || "", message.id));
    row.dataset.discussionResult = message.id;
    return row;
  };
  const nextPage = (label: string) => nextButton(label, () => void readPage(search.next));
  const rows: HTMLElement[] = [
    ...topicsFor(state, search.text).map(topicRow),
    ...search.items.map(resultRow),
  ];
  if (search.failed) rows.push(searchFailure(t.text("workbench.discussion.search-failed"), nextPage(t.text("common.control.retry"))));
  else if (search.next) rows.push(nextPage(t.text("workbench.discussion.search-more")));
  else if (!rows.length) {
    const none = el("p", "mw-disc-empty", t.text("workbench.discussion.search-empty"));
    none.setAttribute("role", "status");
    rows.push(none);
  }
  return rows;
}

function createRoomSearch(
  state: DiscussionState,
  rooms: Room,
  setSearch: (change: Partial<Search>) => void,
  openResult: (threadId: string, messageId: string) => void,
  paint: () => void,
) {
  const { t } = globalThis;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let drawn: Search | null | undefined;
  const readPage = async (cursor: string | null) => {
    const mine = state.search,
      project = projectId();
    if (!mine?.text) return;
    // Typed before the room is open, or after it was lost: it is opened first, and looked in then.
    const ready = await rooms.ensureReady(),
      { room } = state;
    if (state.search !== mine) return;
    if (!ready || !room) return setSearch({ answered: true, failed: true });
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
      setSearch({ items: [...mine.items, ...found.items], next: found.next_cursor, answered: true, failed: false });
      const count = state.search!.items.length + topicsFor(state, mine.text).length;
      if (count) window.molisAnnounce?.(t.text("workbench.discussion.search-found", { count }));
      if (seen >= 0) shownList()?.querySelectorAll<HTMLElement>("[data-discussion-result]")[seen]?.focus();
    } catch (error) {
      if (!current()) return;
      if (accessEnded(error)) rooms.readFailed(error);
      else setSearch({ answered: true, failed: true });
    }
  };
  const look = (typed: string) => {
    clearTimeout(timer);
    const text = typed.trim();
    state.search = text ? { text, items: [], next: null, answered: false, failed: false, hit: "" } : null;
    const field = input();
    if (field && field.value !== typed) field.value = typed;
    paint();
    if (text) timer = setTimeout(() => void readPage(null), 220);
  };
  const paintList = (target: HTMLElement) => {
    const { search } = state;
    if (drawn === search) return;
    drawn = search;
    target.hidden = !search;
    if (!search) return target.replaceChildren();
    if (!search.answered) return target.replaceChildren(el("p", "mw-disc-waiting", t.text("workbench.discussion.searching")));
    const rows = renderSearchRows(state, search, openResult, readPage);
    // They scroll with the lists they stand in.
    const scroller = target.closest<HTMLElement>("[data-discussion-drawer]") ?? target,
      { scrollTop } = scroller,
      name = (row: Element | null) => (row as HTMLElement | null)?.dataset.discussionResult ?? (row as HTMLElement | null)?.dataset.discussionTopicResult,
      focused = target.contains(document.activeElement) ? name(document.activeElement) : undefined;
    target.replaceChildren(...rows);
    scroller.scrollTop = scrollTop;
    if (focused) rows.find((row) => name(row) === focused)?.focus({ preventScroll: true });
  };
  return { look, paintList };
}

/** The bar says where it leads. While the results are in view beside the messages, it leads past them. */
function paintBackButton(state: DiscussionState): void {
  const stop = state.trail.at(-1),
    toResults = stop === "results" && anyFound(state) && !shownList();
  const button = document.querySelector<HTMLElement>("[data-discussion-back]");
  if (!button) return;
  button.hidden = !stop;
  const label = button.querySelector("span") ?? button,
    text = toResults ? globalThis.t.text("workbench.discussion.back-results") : globalThis.t.text("workbench.discussion.back-place");
  if (label.textContent !== text) label.textContent = text;
}

function bindTrailDom(
  state: DiscussionState,
  look: (typed: string) => void,
  leaveResults: () => void,
  back: () => void,
  paintBack: () => void,
): void {
  const field = input(),
    place = pane(),
    results = list();
  if (!field || !place || place.dataset.bound) return;
  place.dataset.bound = "1";
  field.addEventListener("input", () => look(field.value));
  field.parentElement!.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || composing(event)) return;
    // One step at a time: back to where they were reading, then the words, then the drawer.
    if (state.origin) leaveResults();
    else if (field.value) look("");
    else uncover();
    event.preventDefault();
    event.stopPropagation();
    keepFocus(searchStart);
  });
  // Away from the lists too, Escape takes the last step back, while there is one, before it puts the discussion away.
  place.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || composing(event)) return;
    const target = event.target as Element,
      typing = target.closest("input, textarea"),
      step = !typing && backButton();
    // What is open over a message closes first.
    if (target.closest("dialog[open], [popover]:popover-open, .mw-presentation__more[open]")) return;
    // Then the lists, from the box too, unless the step back is the one that leaves what was found in them.
    const lists = drawerFor();
    if (lists === "topics" || (lists && (!step || state.trail.at(-1) !== "results"))) {
      uncover();
      if (lists === "find") keepFocus(searchStart);
      else keepFocus(() => document.querySelector<HTMLElement>("[data-discussion-topics-toggle]"));
    } else if (step) back();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  // Opening or folding the results changes where the way back leads.
  if (results) new ResizeObserver(paintBack).observe(results);
  backButtonNode()?.addEventListener("click", back);
}

/**
 * Looking for a message and following one to where it came from. Every step away can be taken back: from the message to the
 * results it was opened from, and from there to where the person was reading.
 */
export function createTrail(state: DiscussionState, reading: Reading, rooms: Room, steps: () => Steps) {
  const paintBack = () => paintBackButton(state);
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
  const visit = async (threadId: string, messageId: string) => {
    steps().leave();
    showMessages();
    uncover();
    await rooms.selectTarget(threadId, messageId, true);
    paint();
    // Pressed among the messages, what led here has gone out of view with them.
    if (document.activeElement?.closest("[data-discussion-messages]")) backButton()?.focus({ preventScroll: true });
    else keepFocus(backButton);
  };
  /** Follows a quote, a shared reply or a topic's source to the message itself. */
  const follow = (threadId: string, messageId: string, from: Stop["from"]) => {
    state.trail = [...state.trail, stopHere(from)];
    return visit(threadId, messageId);
  };
  const beforeResults = () => {
    const at = state.trail.indexOf("results");
    return at < 0 ? state.trail : state.trail.slice(0, at);
  };
  const openResult = (threadId: string, messageId: string) => {
    state.origin ??= stopHere({ message: "", act: "" });
    // What led here before the search still leads back once the results are left.
    state.trail = [...beforeResults(), "results"];
    set({ hit: messageId || threadId });
    void visit(threadId, messageId);
  };
  const showResults = () => {
    setDrawer("find");
    shownList()?.querySelector<HTMLElement>("[aria-current=true]")?.focus();
    paint();
  };
  const returnTo = async (stop: Stop) => {
    const from = document.activeElement;
    await rooms.returnTo(stop);
    paint();
    // Reading it back can take a while: someone who has gone on to write or press something else keeps their place.
    const now = document.activeElement;
    if (now !== from && !atRest(now) && now!.checkVisibility()) return;
    const { message, act } = stop.from;
    const row = message ? `[data-message="${CSS.escape(message)}"] ` : "",
      acts = act ? [...document.querySelectorAll<HTMLElement>(row + `[data-discussion-act="${act}"]`)] : [];
    // What a conclusion rests on is folded in it, and was open when it was left from there.
    for (const node of acts) node.closest(".mw-disc-conclusion-sources")?.setAttribute("open", "");
    const opener = acts.find((node) => node.checkVisibility());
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
  /** A conversation chosen from the list, which folds: on to what they came to write, or on a phone to what was said. */
  const choose = (threadId: string) => {
    steps().leave();
    uncover();
    if (onPhone()) document.querySelector<HTMLElement>("[data-discussion-topics-toggle]")?.focus({ preventScroll: true });
    else focusBox();
    void rooms.selectTarget(threadId);
  };
  const back = () => {
    const stop = state.trail.at(-1);
    if (!stop) return;
    if (stop === "results") return anyFound(state) && !shownList() ? showResults() : leaveResults();
    state.trail = state.trail.slice(0, -1);
    void returnTo(stop);
  };
  const search = createRoomSearch(state, rooms, set, openResult, paint);
  function paint() {
    // Another project, or access that ended, took the words looked for with it.
    const field = input(),
      results = list();
    if (!state.search && field?.value.trim()) field.value = "";
    if (results) search.paintList(results);
    paintBack();
  }
  const bind = () => bindTrailDom(state, search.look, leaveResults, back, paintBack);
  return { bind, paint, follow, choose, end };
}
export type Trail = ReturnType<typeof createTrail>;
