import { bindDiffFolds, codeOf, isAbort, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { folderId, GITHUB_SLOT, pullId } from "../changes.js";
import type { PullCheck, PullDetail, PullFile, PullsAnswer, PullTalk } from "../schemas.js";
import { elsewhere, inFolder, inItem, request, type GitPage } from "./page.js";
import { failing, sectionHtml, threadHtml, type PullsState } from "./pulls-view.js";
import { fixing, type FixingPage, readFixes, sayTrouble } from "./pull-fixes.js";
import { clearPosted, loadReview, pressLine, putAway, readSends, type WritingPage, writing, written } from "./pull-writes.js";
import { folded, jotHtml, lineOf, lineTarget, movedHtml, NO_REVIEW, noteHtml, outgoing, reviewOut, type LinePlace } from "./pull-writes-view.js";

/** GitHub is asked again on its own only this long after the last answer: the working tree changes far more often than a pull request does. */
const FRESH_MS = 60_000;
/** While checks run in the open pull request, how often it is read again. */
const RUNNING_MS = 30_000;

interface Held extends PullsState {
  readonly scroll: { list: number; files: number; overview: number };
  workspace: string; readAt: number; ticket: number; detailTicket: number; timer: ReturnType<typeof setTimeout> | undefined; fixTimer: ReturnType<typeof setTimeout> | undefined;
  /** The thread the person asked to see at its line, until its file is there to show it. */
  seek: { readonly path: string; readonly anchor: string } | null; connection: AbortController | null;
  /** The element the platform draws its card over, carried from one drawing to the next, and what takes the card away. */
  readonly cardElement: { now: HTMLElement | null }; readonly asking: { now: AbortController | null }; shipping: FixingPage["state"]["shipping"] }
const held = new WeakMap<GitPage, Held>();
const fresh = (workspace: string): Held => ({ workspace, scroll: { list: 0, files: 0, overview: 0 }, readAt: 0, ticket: 0, detailTicket: 0, timer: undefined, fixTimer: undefined, fixes: null, starting: null, startingWith: null, fixTrouble: null, messages: new Map(), waits: null, shipping: null, switchable: false, seek: null, connection: null, answer: null, failed: false, reading: false, connecting: false, rest: false, open: null, detail: null, talk: null,
  detailFailed: false, talkFailed: false, items: new Set(), files: new Set(), patches: new Map(), checks: new Map(), more: new Set(), card: null, sends: [], checking: null, handling: new Map(), trouble: null, review: NO_REVIEW, posted: null, clock: 0, behind: false, method: null, cardElement: { now: null }, asking: { now: null } });
/** The state of the folder on show. Another folder starts anew. */
function stateOf(page: GitPage): Held {
  const now = held.get(page);
  if (now?.workspace === page.workspace) return now;
  now?.connection?.abort();
  if (now) putAway(now);
  page.inPlace = null;
  if (now) { clearTimeout(now.timer); clearTimeout(now.fixTimer); }
  const next = fresh(page.workspace);
  held.set(page, next);
  // The other folder's pull requests go at once: a press on one of them would open that number in this folder's repository.
  const section = box(page);
  restoreControls(page);
  section.innerHTML = "";
  section.hidden = true;
  page.home.toggleAttribute("data-pull-open", false);
  return next;
}
const current = (page: GitPage, state: Held) => page.lifetime.alive && held.get(page) === state && page.workspace === state.workspace;

// --- Drawing ---

const box = (page: GitPage) => page.q("[data-git-pulls]");
/** The repository refresh keeps its busy state and event binding in the reader. */
function restoreControls(page: GitPage): void {
  const create = page.q("[data-git-pr-open]");
  if (box(page).contains(create)) page.q(".git-where").append(create);
  if (box(page).contains(page.refreshButton)) {
    const menu = page.q(".git-more");
    menu.parentElement!.insertBefore(page.refreshButton, menu);
  }
}
const PLACES = "[data-pull-anchor], [data-pull-do], a[href]";
/** What an element is found again by once the section is drawn anew. */
const placeOf = (element: HTMLElement | null) => element && (element.dataset.pullAnchor ?? (element.dataset.pullDo ? `do:${element.dataset.pullDo}:${element.dataset.value}` : element.getAttribute("href")));
const anchored = (page: GitPage, name: string) => [...box(page).querySelectorAll<HTMLElement>(PLACES)].find(element => placeOf(element) === name);

/** Sections a pointer is down in, and what is to be drawn once nothing keeps it from it. */
const pressed = new WeakSet<GitPage>(), owed = new WeakMap<GitPage, { readonly at?: string }>();
/** What the person is writing in the section, once there is something in it. */
const beingWritten = (section: HTMLElement): boolean => { const at = document.activeElement; return at?.localName === "textarea" && section.contains(at) && (at as HTMLTextAreaElement).value !== ""; };
/** What is on show stays as it is for now: a pointer is down on it, or the person writes in it. */
const heldStill = (page: GitPage): boolean => pressed.has(page) || beingWritten(box(page));
/** After what is happening now: a click goes to what was pressed, and the focus to where it was moved. */
const drawOwed = (page: GitPage) => setTimeout(() => {
  const waits = owed.get(page), state = held.get(page);
  if (!page.lifetime.alive || heldStill(page)) return;
  if (state?.behind && !state.card && state.open !== null) { state.behind = false; void readDetail(page, state, state.open); }
  if (waits) { owed.delete(page); draw(page, waits.at); }
});
/**
 * Draws the section again. What the person is at stays where it is on the screen, and keeps the focus. Something read may come in between a press
 * and its release, or while the person writes: drawn then, the click would go nowhere, and the next words with it. So it waits for the release and for
 * the box to be left, unless the platform's card needs its place `atOnce`.
 */
function draw(page: GitPage, at?: string, atOnce = false): void {
  if (!atOnce && heldStill(page)) { const before = owed.get(page)?.at, waits = at ?? before; owed.set(page, waits === undefined ? {} : { at: waits }); return; }
  const state = stateOf(page), section = box(page), focused = document.activeElement instanceof HTMLElement && section.contains(document.activeElement) ? placeOf(document.activeElement.closest<HTMLElement>(PLACES)) ?? undefined : undefined;
  const hold = at ?? focused, before = hold === undefined ? undefined : anchored(page, hold)?.getBoundingClientRect().top;
  // The connection card is the platform's, over a place in this section: drawing it again would take the place away from under it.
  if (state.connecting) return;
  state.waits = waitsOf(page, state);
  restoreControls(page);
  const html = sectionHtml(state);
  section.innerHTML = html;
  section.querySelector(".pr-refresh")?.append(page.refreshButton);
  section.querySelector(".pr-group > h2")?.append(page.q("[data-git-pr-open]"));
  section.hidden = !html;
  hang(section, state);
  carryCard(state, section);
  // The card gone with its place, the review waits as any other does.
  if (!state.card) page.inPlace = null;
  sayTrouble(section, state);
  section.querySelectorAll<HTMLTextAreaElement>("textarea[data-fit]").forEach(field => window.molisFit?.(field));
  page.home.toggleAttribute("data-pull-open", state.open !== null || state.connecting);
  if (state.seek !== null && soughtLine(page, state)) return;
  // What had the focus may be gone, as "try again" is once it worked: the open pull request takes it.
  if (focused !== undefined) (anchored(page, focused) ?? anchored(page, `row:${state.open}`))?.focus({ preventScroll: true });
  if (before === undefined) return;
  const now = anchored(page, hold!)?.getBoundingClientRect().top;
  if (now !== undefined) page.home.scrollTop += now - before;
}

const waitsOf = (page: GitPage, state: Held): string | null => !page.waiting ? null : page.waiting.reviewId === state.shipping?.review ? state.shipping.fix : "other";
/** What waits for approval changed: an open pull request may offer to commit a fix, and only one review waits at a time. */
export function paintWaiting(page: GitPage): void {
  const state = held.get(page);
  if (state && current(page, state) && state.open !== null && state.fixes?.fixes.length && state.waits !== waitsOf(page, state)) draw(page);
}

/** Goes to what stands under a line once its file is read; to the file itself when the change on show no longer has that line. */
function soughtLine(page: GitPage, state: Held): boolean {
  const { path, anchor } = state.seek!, read = state.patches.get(path);
  if (read === undefined || read === "reading") return false;
  const place = anchored(page, anchor) ?? anchored(page, `file:${path}`);
  state.seek = null;
  if (!place) return false;
  reveal(page, place.dataset.pullAnchor!);
  return true;
}

/** The card stays over the same element: a new one would be a new card. Its place gone from the page, the card goes. */
function carryCard(state: Held, section: HTMLElement): void {
  const place = section.querySelector<HTMLElement>("[data-pull-card]"), { cardElement } = state;
  if (place && cardElement.now) place.replaceWith(cardElement.now); else if (place) cardElement.now = place;
  else if (state.card?.stage === "shown") putAway(state);
}

/** Puts under each line of a file whose change is on show what belongs to it: open threads, notes for a review, and what is being sent there. */
function hang(section: HTMLElement, state: Held): void {
  section.querySelectorAll<HTMLElement>("[data-pull-diff]").forEach(diff => {
    const rows = [...diff.querySelectorAll<HTMLElement>(".mw-diff-rows > li")], path = diff.dataset.pullDiff!;
    const under = ({ line, side }: Omit<LinePlace, "path">, html: string, anchor: string) => {
      const row = html && rows.find(one => one.querySelector(side === "before" ? ".mw-diff-before" : ".mw-diff-after")?.textContent === String(line));
      if (!row) return;
      let after: Element = row;
      while (after.nextElementSibling?.matches(".pr-hang")) after = after.nextElementSibling;
      const place = document.createElement("li");
      place.className = "pr-hang";
      place.dataset.pullAnchor = anchor;
      place.innerHTML = html;
      after.after(place);
    };
    for (const thread of state.talk?.threads ?? []) {
      if (!thread.resolved && !thread.outdated && thread.path === path && thread.line !== null) under({ line: thread.line, side: thread.side }, threadHtml(state, thread, true), `thread:${thread.id}`);
    }
    const head = state.detail!.head_sha;
    for (const note of folded(state.review).notes) if (note.path === path && note.commit !== head) under(note, movedHtml(note, true), `moved:${lineTarget(note)}`);
    for (const note of state.review.notes) if (note.path === path && note.commit === head) under(note, noteHtml(note, reviewOut(state)), `note:${lineTarget(note)}`);
    if (state.review.jot?.path === path && state.review.jot.commit === head) under(state.review.jot, jotHtml(state.review.jot), "jot-line");
    // A comment on a line of one's own pull request goes out from under that line, and so does what is known of the last one there.
    const targets = new Set([...[state.card?.place, state.trouble?.place].flatMap(place => place?.startsWith("line:") ? [place.slice("line:".length)] : []), ...state.sends.filter(send => send.kind === "line").map(send => send.target)]);
    for (const target of targets) {
      const at = lineOf(target);
      if (at?.path === path) under(at, outgoing(state, "line", target), `line:${target}`);
    }
  });
}

/** Brings what just opened into view: only as far as needed, or from its top when it is taller than the page. */
function reveal(page: GitPage, name: string): void {
  const element = anchored(page, name);
  if (!element) return;
  const box = element.getBoundingClientRect(), frame = page.home.getBoundingClientRect();
  const head = name === "open" ? 0 : (page.home.querySelector<HTMLElement>(".pr-toolbar")?.offsetHeight ?? 0) + 8, room = frame.height - 16 - head;
  const by = box.height > room || box.top < frame.top + head ? box.top - frame.top - head : box.bottom > frame.bottom - 16 ? box.bottom - frame.bottom + 16 : 0;
  if (by) page.home.scrollBy({ top: by, behavior: isCraftStill() ? "instant" : "smooth" });
}

// --- Reading ---

export async function readPulls(page: GitPage, asked = false): Promise<void> {
  if (!page.workspace || !page.lifetime.visible) return;
  const state = stateOf(page);
  if (state.connecting || !asked && (state.reading || state.answer && !state.failed && Date.now() - state.readAt < FRESH_MS)) { draw(page); if (!state.reading) openWanted(page); return; }
  const ticket = ++state.ticket;
  state.reading = true;
  const detail = asked && state.open !== null ? readDetail(page, state, state.open) : null;
  try {
    const answer = await request<PullsAnswer>(page, inFolder("/pulls", state.workspace));
    if (!current(page, state) || ticket !== state.ticket) return;
    state.answer = answer; state.failed = false; state.readAt = Date.now();
    const opened = answer.state === "ready" ? [...answer.open, ...answer.merged].find(pull => pull.number === state.open) : undefined;
    if (!opened) close(state);
    // The list is newer than what is on show of the open one: a push, a comment or a check since. A check that ends does not move the time of the last change.
    else if (!asked && state.detail && (opened.head_sha !== state.detail.head_sha || opened.updated_at > state.detail.updated_at || JSON.stringify(opened.checks) !== JSON.stringify(state.detail.checks))) void readDetail(page, state, opened.number);
  } catch (error) {
    if (!current(page, state) || ticket !== state.ticket || isAbort(error)) return;
    state.failed = true;
  } finally {
    if (ticket === state.ticket) state.reading = false;
  }
  draw(page);
  openWanted(page);
  await detail;
}

function close(state: Held): void {
  putAway(state);
  clearTimeout(state.fixTimer);
  clearTimeout(state.timer);
  state.seek = null;
  state.scroll.overview = state.scroll.files = 0;
  state.fixes = null; state.starting = null; state.fixTrouble = null;
  state.sends = []; state.checking = state.trouble = state.posted = null; state.behind = false; state.review = NO_REVIEW; state.method = null;
  state.open = null; state.detail = null; state.talk = null; state.detailFailed = state.talkFailed = false;
  state.handling = new Map();
  state.seek = null;
  state.items.clear(); state.files.clear(); state.patches.clear(); state.checks.clear(); state.more.clear();
}

/** Reads the open pull request and what people said on it. Results belong to a commit: once the head moves, what was read of the old one goes. */
async function readDetail(page: GitPage, state: Held, number: number): Promise<void> {
  const ticket = ++state.detailTicket, first = state.detail === null, signal = page.viewSignal;
  const here = () => !signal?.aborted && current(page, state) && ticket === state.detailTicket && state.open === number;
  const query = (path: string) => inFolder(`${path}?number=${number}`, state.workspace);
  clearTimeout(state.timer);
  // Read each time: a review can have gone out from another window, and then its draft here is not one any more.
  const [known] = await Promise.all([readSends(writes(page, state)), first ? loadReview(writes(page, state)).catch(() => undefined) : undefined]);
  if (!here()) return;
  // Without knowing what is on its way, the page cannot offer to write.
  if (first && !known) { state.detailFailed = true; draw(page); return; }
  if (known) clearPosted(writes(page, state));
  // Read both in parallel, but never attach a discussion to a different commit, whichever reply comes back first.
  const talk = request<PullTalk>(page, query("/pulls/discussion")).catch(error => isAbort(error) ? undefined : null);
  try {
    const detail = await request<PullDetail>(page, query("/pulls/detail"));
    if (!here()) return;
    // What the person approves, or writes about, is the commit on show: while a card is open or the page holds still, it goes on from a push only afterwards.
    if (state.detail && state.detail.head_sha !== detail.head_sha && (state.card && state.card.stage !== "sent" || heldStill(page))) { state.behind = true; return; }
    if (state.detail && state.detail.head_sha !== detail.head_sha) { state.patches.clear(); state.checks.clear(); for (const path of state.files) void readFile(page, state, path, detail); }
    if (state.talk && state.talk.head_sha !== detail.head_sha) { state.talk = null; state.talkFailed = false; }
    state.detail = detail; state.detailFailed = false;
    const answer = state.answer;
    if (answer?.state === "ready") state.answer = { ...answer, open: answer.open.map(pull => pull.number === number ? { ...pull, ...summaryOf(detail) } : pull), merged: answer.merged.map(pull => pull.number === number ? { ...pull, ...summaryOf(detail) } : pull) };
    // Start a requested review at the first change. All other visits start with the description.
    if (first && !detail.mine && detail.review_requested) {
      state.items.add("files");
      const path = detail.files[0]?.path;
      if (path) openFile(page, state, path);
    }
    if (state.items.has("checks")) for (const check of failing(detail)) void readCheck(page, state, check.id, check.kind);
    void readFixes(fixes(page, state));
  } catch (error) {
    if (!here() || isAbort(error)) return;
    state.detailFailed = true;
  }
  draw(page);
  if (first) reveal(page, "open");
  const discussion = await talk;
  if (!here() || discussion === undefined) return;
  if (discussion && discussion.head_sha === state.detail?.head_sha) {
    state.talk = discussion;
    state.talkFailed = false;
  } else state.talkFailed = true;
  draw(page);
  const again = () => { if (!here()) return; if (page.lifetime.visible && !inItem(page)) void readDetail(page, state, number); else wait(); };
  // While a file is open over the list it only waits on: what is on show then is not this.
  const wait = () => { state.timer = setTimeout(again, RUNNING_MS); };
  if (state.detail?.checks?.running) wait();
}
/** The fields a line of the list shows, from the newer read of the same pull request. */
const summaryOf = ({ title, state, draft, head, head_sha, base, checks, checks_unreadable, open_threads, review, mergeable, merge_state, can_merge, standing, here }: PullDetail) =>
  ({ title, state, draft, head, head_sha, base, checks, checks_unreadable, open_threads, review, mergeable, merge_state, can_merge, standing, here });

async function readFile(page: GitPage, state: Held, path: string, detail = state.detail): Promise<void> {
  const position = (detail?.files.findIndex(file => file.path === path) ?? -1) + 1;
  if (!detail || !position) { state.files.delete(path); return; }
  state.patches.set(path, "reading");
  const query = new URLSearchParams({ number: String(detail.number), path, position: String(position) });
  let read: PullFile | "failed" | "moved";
  try { read = await request<PullFile>(page, inFolder("/pulls/file?" + query, state.workspace)); }
  catch (error) { if (isAbort(error)) return; read = codeOf(error) === "git.changed" ? "moved" : "failed"; }
  if (!current(page, state) || state.detail?.number !== detail.number || state.detail.head_sha !== detail.head_sha) return;
  state.patches.set(path, read);
  draw(page);
}
function openFile(page: GitPage, state: Held, path: string): void {
  state.files.add(path);
  const read = state.patches.get(path);
  if (read === undefined || read === "failed") void readFile(page, state, path);
}

async function readCheck(page: GitPage, state: Held, id: string, kind: "run" | "status"): Promise<void> {
  // A status another service set says all it has in the list already.
  if (kind === "status" || typeof state.checks.get(id) === "object" || state.checks.get(id) === "reading") return;
  state.checks.set(id, "reading");
  let read: PullCheck | "failed";
  try { read = await request<PullCheck>(page, inFolder("/pulls/check?" + new URLSearchParams({ id }), state.workspace)); }
  catch (error) { if (isAbort(error)) return; read = "failed"; }
  if (!current(page, state) || !state.detail?.check_rows.some(check => check.id === id)) return;
  state.checks.set(id, read);
  draw(page);
}

/** The platform's card for the account Git reads and writes with, over a place of this page. Answers whether there is one now. */
export const askAccount = async (page: GitPage, place: HTMLElement, signal: AbortSignal): Promise<boolean> =>
  (await page.host.connectionNeed(place, { kind: "slot", slot_id: GITHUB_SLOT }, { signal })).status === "connected";

/** The platform's own card, in place: the person chooses or signs in to the account there. Connected, the list is read at once. */
async function connect(page: GitPage, state: Held): Promise<void> {
  const place = box(page).querySelector<HTMLElement>("[data-pull-connection]");
  if (!place || state.connecting) return;
  const asking = new AbortController();
  state.connecting = true; state.connection = asking;
  page.home.toggleAttribute("data-pull-open", true);
  let connected = false;
  try { connected = await askAccount(page, place, AbortSignal.any([asking.signal, page.lifetime.signal])); }
  catch (error) { if (!isAbort(error) && current(page, state)) state.failed = true; }
  finally { state.connecting = false; state.connection = null; }
  if (!current(page, state)) return;
  if (connected) await readPulls(page, true); else draw(page);
}

/** Whether the branch the folder is on has an open pull request, as the list was last read. */
export function hasPull(page: GitPage): boolean {
  const state = held.get(page), branch = page.summary?.branch;
  return state?.workspace === page.workspace && state.answer?.state === "ready" && state.answer.open.some(pull => !pull.from_fork && pull.head === branch);
}
/** Asked for before the list that has it was read, as when this page is opened on it: the folder is not known yet then. */
const wanted = new WeakMap<GitPage, number>();
// The directory chooses the folder before its read completes. A number alone might also exist in the previous repository.
const inRequestedFolder = (page: GitPage) => page.folder === undefined ? !page.elsewhere : page.workspace === page.folder;
/** Opens a pull request from the selected repository, reading its list again for a newly created one. */
export async function showPull(page: GitPage, number: number): Promise<void> {
  wanted.set(page, number);
  if (!inRequestedFolder(page)) return;
  if (page.workspace && listed(stateOf(page), number)) openWanted(page); else await readPulls(page, true);
}
/** The person went to something else meanwhile. */
export function leavePull(page: GitPage): void {
  wanted.delete(page);
  const state = held.get(page);
  if (state && current(page, state) && state.open !== null) {
    close(state);
    state.detailTicket++;
    draw(page, undefined, true);
    page.home.scrollTop = state.scroll.list;
  }
}
const listed = ({ answer }: Held, number: number) => answer?.state === "ready" && [...answer.open, ...answer.merged].some(pull => pull.number === number);
function openWanted(page: GitPage): void {
  const number = wanted.get(page), state = held.get(page);
  if (number === undefined || !state?.answer || !inRequestedFolder(page)) return;
  wanted.delete(page);
  if (!inItem(page) && state.open !== number && listed(state, number)) act(page, "open", String(number), false);
}

/** What writing needs of this page. */
const writes = (page: GitPage, state: Held): WritingPage => ({ page, state, current: () => current(page, state), draw: atOnce => draw(page, undefined, atOnce), reveal: name => reveal(page, name),
  again: () => readPulls(page, true) });

const fixes = (page: GitPage, state: Held): FixingPage => ({ page, state, current: () => current(page, state), draw: atOnce => draw(page, undefined, atOnce), reveal: name => reveal(page, name), again: () => readPulls(page, true) });

// --- What the person does ---

const toggle = (set: Set<string>, value: string) => { if (!set.delete(value)) set.add(value); };

/** A view owns its scroll position. An explicit jump takes precedence over that position. */
function navigate(page: GitPage, state: Held, files: boolean, anchor?: string): void {
  const was = state.items.has("files");
  state.scroll[was ? "files" : "overview"] = page.home.scrollTop;
  state.items.delete("status");
  if (files) {
    state.items.add("files");
    const first = state.detail?.files[0]?.path;
    if (!state.files.size && first) openFile(page, state, first);
  } else {
    state.items.delete("files");
    state.seek = null;
  }
  draw(page, undefined, true);
  page.home.scrollTop = state.scroll[files ? "files" : "overview"];
  if (anchor) {
    anchored(page, anchor)?.querySelector<HTMLButtonElement>('[data-pull-do="line"]')?.focus({ preventScroll: true });
    reveal(page, anchor);
  }
}

function act(page: GitPage, name: string, value: string, inFile: boolean): void {
  const state = stateOf(page);
  if (writing(writes(page, state), name, value, inFile) || fixing(fixes(page, state), name, value, inFile)) return;
  switch (name) {
    case "open": {
      const number = Number(value), again = state.open === number;
      if (!again && !listed(state, number)) return;
      if (state.open === null) state.scroll.list = page.home.scrollTop;
      wanted.delete(page);
      close(state);
      state.detailTicket++;
      if (!again) {
        state.open = number;
        if (box(page).clientWidth < 640) state.items.add("compact");
        if (page.layout === "split") state.items.add("split");
        page.host.recordSelected?.(folderId(pullId(number), elsewhere(page)), (state.answer?.state === "ready" ? [...state.answer.open, ...state.answer.merged].find(pull => pull.number === number)?.title : undefined) ?? `#${number}`);
        void readDetail(page, state, number);
      }
      if (again && state.answer?.state === "ready" && !state.answer.open.some(one => one.number === number && one.standing.turn === "you")) state.rest = true;
      draw(page, undefined, true);
      page.home.scrollTop = again ? state.scroll.list : 0;
      anchored(page, `row:${number}`)?.focus({ preventScroll: true });
      return;
    }
    case "refresh": page.refreshButton.click(); return;
    case "changes": navigate(page, state, true); return;
    case "overview": navigate(page, state, false); return;
    case "status":
      if (state.items.has("files")) navigate(page, state, false);
      toggle(state.items, "status");
      draw(page);
      if (state.items.has("status")) reveal(page, "side");
      return;
    case "layout":
      if (value === "split") state.items.add("split"); else state.items.delete("split");
      draw(page);
      return;
    case "comments": state.items.delete("hide-activity"); toggle(state.items, "comments"); draw(page, "activity"); return;
    case "fold": toggle(state.items, value); draw(page); return;
    case "activity": case "thread":
      state.items.delete("hide-activity");
      navigate(page, state, false, name === "thread" ? `discussion:${value}` : "activity");
      return;
    case "locate":
      if (state.detail?.files.some(file => file.path === value)) {
        openFile(page, state, value);
        draw(page);
        reveal(page, `file:${value}`);
      }
      return;
    case "rest": state.rest = !state.rest; draw(page, "rest"); return;
    case "item":
      if (value === "talk") { act(page, "activity", "", false); return; }
      state.items.delete("status");
      toggle(state.items, value);
      if (value === "checks" && state.items.has("checks") && state.detail) for (const check of failing(state.detail)) void readCheck(page, state, check.id, check.kind);
      draw(page);
      if (state.items.has(value)) reveal(page, `panel:${value}`);
      return;
    case "file": if (!state.files.delete(value)) openFile(page, state, value); draw(page, `file:${value}`); return;
    case "file-again": void readFile(page, state, value); draw(page, `file:${value}`); return;
    case "check": state.checks.delete(value); void readCheck(page, state, value, "run"); draw(page); return;
    case "more": toggle(state.more, value); draw(page, `more:${value}`); return;
    case "line": case "moved-open": {
      const path = name === "line" ? state.talk?.threads.find(one => one.id === value)?.path : lineOf(value)?.path;
      if (!path) return;
      state.scroll.overview = page.home.scrollTop;
      state.items.add("files");
      state.seek = { path, anchor: `${name === "line" ? "thread" : "moved"}:${value}` };
      openFile(page, state, path);
      draw(page);
      anchored(page, `file:${path}`)?.focus({ preventScroll: true });
      return;
    }
    case "again": if (state.open !== null) { state.detailFailed = false; if (!state.talk) state.talkFailed = false; void readDetail(page, state, state.open); draw(page); } return;
    case "list": void readPulls(page, true); return;
    case "connect": void connect(page, state); return;
  }
}

export function installPulls(page: GitPage): void {
  const section = box(page), { lifetime } = page;
  bindDiffFolds(section, { signal: lifetime.signal });
  // Like the local comparison, measure the pane when the workbench resizes this plugin frame.
  lifetime.listen(window, "resize", () => {
    const state = held.get(page);
    if (!state || state.open === null || !current(page, state) || !section.clientWidth) return;
    const compact = section.clientWidth < 640;
    if (compact === state.items.has("compact")) return;
    if (compact) state.items.add("compact"); else state.items.delete("compact");
    if (state.items.has("files")) draw(page);
  });
  lifetime.listen(section, "pointerdown", event => { const press = event as PointerEvent; if (press.button === 0 && !press.ctrlKey) pressed.add(page); });
  for (const over of ["pointerup", "pointercancel", "pointerleave", "contextmenu"]) lifetime.listen(page.host.root, over, () => { pressed.delete(page); drawOwed(page); });
  lifetime.listen(section, "focusout", () => { drawOwed(page); });
  lifetime.listen(section, "click", event => {
    const target = event.target as Element, button = target.closest<HTMLButtonElement>("[data-pull-do]");
    // Pressed after the page moved to another folder and before that one's are drawn: it names a pull request of the folder before.
    if (button && held.get(page)?.workspace !== page.workspace) return;
    if (button) {
      button.closest("details")?.removeAttribute("open");
      act(page, button.dataset.pullDo!, button.dataset.value ?? "", button.closest(".pr-hang") !== null);
      return;
    }
    const number = target.closest<HTMLElement>("[data-pull-diff] [data-line-side]"), state = held.get(page);
    if (number && state && current(page, state)) { pressLine(writes(page, state), { path: number.closest<HTMLElement>("[data-pull-diff]")!.dataset.pullDiff!, line: Number(number.dataset.line), side: number.dataset.lineSide as LinePlace["side"] }); return; }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (!link || !globalThis.molisWorkOpenExternalUrl) return;
    event.preventDefault();
    void globalThis.molisWorkOpenExternalUrl(link.href);
  });
  lifetime.listen(section, "input", event => { const state = held.get(page), field = event.target; if (state && current(page, state) && field instanceof HTMLTextAreaElement) { if (field.dataset.fixMessage) state.messages.set(field.dataset.fixMessage, field.value); else written(writes(page, state), field); } });
  lifetime.listen(section, "change", event => { const state = held.get(page), select = (event.target as Element).closest<HTMLSelectElement>("[data-pull-method]"); if (state && select) { state.method = select.value; draw(page); } });
  // The timer that reads running checks again does not run while the page is hidden; what may have finished meanwhile is read on return.
  // Read once the page has taken up the signal of this visit (`viewSignal`): the last one's has ended, and with it anything asked under it.
  lifetime.whenVisible(signal => {
    const state = held.get(page);
    queueMicrotask(() => {
      if (!state || !current(page, state) || state.open === null || signal.aborted) return;
      const { detail } = state, incomplete = detail ? !state.talk && !state.talkFailed : !state.detailFailed;
      if (incomplete || detail?.checks?.running) void readDetail(page, state, state.open);
      else {
        void readFixes(fixes(page, state));
        if (detail && state.items.has("checks")) {
          for (const check of failing(detail)) if (!state.checks.has(check.id)) void readCheck(page, state, check.id, check.kind);
        }
      }
      for (const path of state.files) if (!state.patches.has(path)) void readFile(page, state, path);
      // The card went with the last visit; what it asks still waits.
      if (state.card?.stage === "shown") void page.inPlace?.show();
    });
    return () => {
      // What was open at the end of this visit. A late abort must not clear a new visit's read.
      const last = held.get(page);
      if (!last) return;
      clearTimeout(last.timer);
      clearTimeout(last.fixTimer);
      for (const [id, value] of last.checks) if (value === "reading") last.checks.delete(id);
      for (const [path, value] of last.patches) if (value === "reading") last.patches.delete(path);
    };
  });
}
