import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle } from "../session-title.js";
import { CODING_SESSION_ASKS, CODING_SESSION_MARKS } from "../../session-marks.js";
import { api } from "./request.js";
import { el, showFailure } from "../dom.js";
import { renderGoalFace } from "./goals.js";
import type { Page } from "./page.js";
import type { SessionRecord } from "./shapes.js";
import type { Page as ListPage } from "@molis-ai/molis-work-contracts/platform/refresh";

/** How many archived sessions one read brings; the person pages on from there. */
const ARCHIVED_PAGE = 50;

const NEEDS_YOU = Object.keys(CODING_SESSION_ASKS);
const BUSY = ["running", "paused", "waiting-answer", "waiting-approval", "queued"];
const pad = (n: number) => String(n).padStart(2, "0");

/** The filters double as the background-task overview: how many rounds are working and how many wait on you. */
function drawFilterCounts(page: Page) {
  const { directory, s } = page;
  const counts: Record<string, number> = {
    running: s.state.sessions.filter(session => session.state === "running").length,
    "needs-you": s.state.sessions.filter(session => session.checkpoint_busy || NEEDS_YOU.includes(session.state)).length,
  };
  directory.querySelectorAll<HTMLElement>("[data-coding-filter]").forEach(button => {
    const count = counts[button.dataset.codingFilter ?? ""];
    if (count === undefined) return;
    let badge = button.querySelector<HTMLElement>(".coding-filter-count");
    if (!badge) {
      badge = el("span", "", "coding-filter-count");
      button.append(badge);
    }
    badge.textContent = count ? String(count) : "";
    badge.hidden = !count;
  });
}

/** A new row of the session list: icon, title, time and state, filled by `drawRow`. */
function newRow(page: Page, session: SessionRecord): HTMLElement {
  const row = el("div", "", "mw-dir-row-wrap");
  const link = el("button", "", "mw-dir-row mw-dir-row--meta coding-session-row");
  link.type = "button";
  link.dataset.codingSession = session.session_id;
  const icon = el("span", "", "mw-dir-row__icon");
  icon.innerHTML = page.root.querySelector("[data-coding-face=sessions] svg")?.outerHTML || "";
  const copy = el("span", "", "mw-dir-row__copy"), headline = el("span", "", "mw-dir-row__headline");
  headline.append(el("strong", "", "coding-session-title"), el("time", "", "mw-dir-row__count coding-session-time"));
  copy.append(headline, el("small", "", "coding-session-state"));
  link.append(icon, copy); row.append(link);
  return row;
}

/** Local time: today reads as a clock time, earlier days as a date. */
function drawTime(time: HTMLTimeElement, updated: string) {
  if (time.dateTime === updated && time.title) return;
  const at = new Date(updated), now = new Date(), invalid = Number.isNaN(at.getTime());
  time.textContent = invalid ? updated.slice(5, 10) : at.toDateString() === now.toDateString() ? pad(at.getHours()) + ":" + pad(at.getMinutes()) : pad(at.getMonth() + 1) + "-" + pad(at.getDate());
  time.dateTime = updated;
  time.title = invalid ? updated : format.date(updated, "datetime-with-seconds");
}

/** The short word of a state that asks something of the person (CODING_SESSION_ASKS says which), one literal key each; "" for the rest. */
function shortWord(state: string): string {
  switch (CODING_SESSION_ASKS[state]) {
    case "coding.session.short.paused": return uiText.text("coding.session.short.paused");
    case "coding.session.short.waiting": return uiText.text("coding.session.short.waiting");
    case "coding.session.short.failed": return uiText.text("coding.session.short.failed");
    case "coding.session.short.reconcile": return uiText.text("coding.session.short.reconcile");
    default: return "";
  }
}

/**
 * What a session's state says: `before` (priority), the state's own `word`, and `after` (who holds its open plan steps, a
 * twin on the same Goal). Joined, they are the whole sentence: the chip's title, and what a screen reader hears. `short` is
 * what the row shows of it: the short word of a state that asks something of the person, nothing for a state that asks
 * nothing (it is its ring alone, so the name has the line; screen-polish §6.1, POLISH-23).
 */
function stateParts(page: Page, session: SessionRecord, visible: readonly SessionRecord[]): { before: string; word: string; after: string; short: string } {
  const { s } = page, steps = session.steps, only = (word: string, short: string) => ({ before: "", word, after: "", short });
  if (session.runtime_session_id && session.execution_state === null) return only(uiText.text("coding.session.lifecycle-unavailable"), uiText.text("coding.session.lifecycle-unavailable"));
  if (!session.archived && session.execution_state === "archived") return only(uiText.text("coding.session.lifecycle-incomplete"), uiText.text("coding.session.lifecycle-incomplete"));
  if (session.archived) return only(uiText.text("coding.directory.archived"), "");
  // Who is on the open plan steps, after the state: what waits on the person first.
  const holders = steps ? [steps.mine ? uiText.text("coding.steps.mine", { count: steps.mine }) : "", steps.subtasks ? uiText.text("coding.steps.subtasks", { count: steps.subtasks }) : "", steps.unowned ? uiText.text("coding.steps.unowned", { count: steps.unowned }) : ""].filter(Boolean).join(" · ") : "";
  // Two sessions under way on the same Goal may be doing the same thing twice.
  const twin = session.goal_id && BUSY.includes(session.state) ? visible.find(other => other !== session && other.goal_id === session.goal_id && BUSY.includes(other.state)) : null;
  return {
    before: session.priority ? uiText.text("coding.session.priority") : "",
    word: session.checkpoint_busy ? uiText.text("coding.session.rewind-pending") : s.SESSION_STATE[session.state] || session.state,
    after: (session.background_unreadable ? " · " + uiText.text("coding.session.background-unreadable") : "") + (holders ? " · " + holders : "") + (twin ? " · " + uiText.text("coding.session.twin", { title: sessionTitle(twin).slice(0, 16) }) : ""),
    short: shortWord(session.checkpoint_busy ? "waiting-approval" : session.state),
  };
}

/**
 * Writes the state into its chip without touching the ring the page mounted in it: 「优先」 (the person's own mark, always
 * shown), the short word of a state that asks for them (`data-word`, drawn by the styles and kept from screen readers: the
 * sentence already says it), and the whole sentence, read out.
 */
function drawState(mark: HTMLElement, parts: ReturnType<typeof stateParts>) {
  const label = (parts.before ? parts.before + " · " : "") + parts.word + parts.after, quiet = String(!parts.short && !parts.before);
  if (mark.title === label && mark.dataset.quiet === quiet && (mark.dataset.word ?? "") === parts.short) return;
  mark.title = label;
  mark.dataset.quiet = quiet;
  if (parts.short) mark.dataset.word = parts.short; else delete mark.dataset.word;
  const ring = mark.querySelector(":scope > .mw-state-ring"), piece = (text: string, className: string) => el("span", text, className);
  mark.replaceChildren(...(ring ? [ring] : []),
    ...(parts.before ? [piece(parts.before, "coding-session-pre"), piece(" · ", "mw-sr-only")] : []),
    piece(parts.word + parts.after, "mw-sr-only"));
}

function drawRow(page: Page, row: HTMLElement, session: SessionRecord, visible: readonly SessionRecord[]) {
  const { s } = page;
  let restore = row.querySelector<HTMLButtonElement>("[data-coding-restore]");
  if (session.archived || session.execution_state === "archived") {
    if (!restore) {
      restore = el("button", "", "mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only");
      restore.type = "button";
      restore.innerHTML = `<svg aria-hidden="true"><use href="#icon-undo"></use></svg>`;
      restore.dataset.codingRestore = session.session_id;
      row.append(restore);
    }
    const restoreLabel = uiText.text("coding.session.restore");
    restore.setAttribute("aria-label", restoreLabel);
    restore.title = restoreLabel;
  } else restore?.remove();
  const link = row.querySelector("[data-coding-session]"), selected = s.current === session.session_id;
  link?.setAttribute("aria-current", String(selected));
  link?.classList.toggle("is-selected", selected);
  const title = row.querySelector<HTMLElement>(".coding-session-title"), time = row.querySelector("time"), mark = row.querySelector<HTMLElement>(".coding-session-state");
  if (!title || !time || !mark) return;
  const shown = sessionTitle(session);
  if (title.textContent !== shown) title.textContent = shown;
  title.title = shown;
  drawTime(time, session.updated_at);
  drawState(mark, stateParts(page, session, visible));
  mark.dataset.state = session.checkpoint_busy ? "waiting-approval" : session.state;
  mark.dataset.mwState = session.checkpoint_busy ? "verify" : CODING_SESSION_MARKS[session.state as keyof typeof CODING_SESSION_MARKS]?.ring || "idle";
}

/** A session goes under the group of its Goal; a group is made the first time one of its sessions is on show. */
function placeInGroup(page: Page, list: Element, row: HTMLElement, session: SessionRecord) {
  const { s } = page, goalKey = session.goal_id || "";
  let group = s.directoryGroups.get(goalKey);
  if (!group) {
    group = el("section", "", "coding-session-group");
    group.append(el("h2", "", "mw-dir__heading"));
    s.directoryGroups.set(goalKey, group);
  }
  const groupTitle = session.goal_title || (session.goal_id ? uiText.text("coding.directory.goal-unavailable") : uiText.text("coding.directory.no-goal"));
  const heading = group.firstElementChild;
  if (heading && heading.textContent !== groupTitle) heading.textContent = groupTitle;
  if (!group.isConnected) list.append(group);
  if (row.parentElement !== group) group.append(row);
}

/** The list is reordered only when the underlying order changes, preserving pointer and focus targets. */
function reorder(page: Page, visible: readonly SessionRecord[]) {
  const { s } = page;
  for (const [key, group] of s.directoryGroups) {
    if (group.children.length === 1) {
      group.remove();
      s.directoryGroups.delete(key);
    }
  }
  for (const [goalKey, group] of s.directoryGroups) {
    const rows = visible.filter(session => (session.goal_id || "") === goalKey).map(session => s.directoryRows.get(session.session_id));
    rows.forEach((row, index) => {
      if (row && group.children[index + 1] !== row) group.insertBefore(row, group.children[index + 1] || null);
    });
  }
}

function matches(session: SessionRecord, needle: string, filter: string): boolean {
  if (!sessionTitle(session).toLocaleLowerCase().includes(needle)) return false;
  return filter === "all" || filter === "running" && session.state === "running" || filter === "needs-you" && Boolean(session.checkpoint_busy || NEEDS_YOU.includes(session.state));
}

/** The session list, grouped by Goal; rows are kept and updated in place. */
export function renderDirectory(page: Page) {
  const { directory, s } = page;
  renderGoalFace(page);
  const filter = directory.querySelector<HTMLElement>("[data-coding-filter][aria-pressed=true]")?.dataset.codingFilter || "all";
  drawFilterCounts(page);
  directory.querySelector("[data-coding-archived]")?.setAttribute("aria-pressed", String(Boolean(s.archivedDirectory)));
  const more = directory.querySelector<HTMLButtonElement>("[data-coding-archived-more]");
  if (more) { more.hidden = !s.archivedDirectory?.next_cursor; more.disabled = s.archivedDirectory?.loading === true; }

  const search = directory.querySelector<HTMLInputElement>("[data-coding-search]"), list = directory.querySelector("[data-coding-sessions]");
  if (!search || !list) return;
  const needle = search.value.trim().toLocaleLowerCase();
  // The first full read can land between pointerdown and pointerup. Adopt the projected links in place so
  // a click or keyboard focus survives this handoff, including when the restored tab reads its session first.
  if (!s.directoryClaimed) {
    if (!s.stateLoaded) {
      list.querySelectorAll<HTMLElement>("[data-coding-session]").forEach(link => {
        const selected = s.current === link.dataset.codingSession;
        link.setAttribute("aria-current", String(selected));
        link.classList.toggle("is-selected", selected);
      });
      return;
    }
    for (const group of list.querySelectorAll<HTMLElement>(".coding-session-group")) {
      s.directoryGroups.set(group.dataset.codingGoal ?? "", group);
      for (const row of group.querySelectorAll<HTMLElement>(".mw-dir-row-wrap")) {
        const id = row.querySelector<HTMLElement>("[data-coding-session]")?.dataset.codingSession;
        if (id) s.directoryRows.set(id, row);
      }
    }
    s.directoryClaimed = true;
  }
  const visible = (s.archivedDirectory?.rows ?? s.state.sessions).filter(session => matches(session, needle, s.archivedDirectory ? "all" : filter)), visibleIds = new Set(visible.map(session => session.session_id));
  for (const [id, row] of s.directoryRows) {
    if (!visibleIds.has(id)) {
      row.remove();
      s.directoryRows.delete(id);
    }
  }
  list.querySelector(".mw-empty")?.remove();
  if (!visible.length) {
    reorder(page, visible);
    const empty = el("div", "", "mw-empty");
    empty.append(el("p", needle ? uiText.text("coding.directory.no-match") : filter !== "all" ? uiText.text("coding.directory.none-of-kind") : uiText.text("coding.directory.empty")));
    list.append(empty);
    return;
  }
  for (const session of visible) {
    let row = s.directoryRows.get(session.session_id);
    if (!row) {
      row = newRow(page, session);
      s.directoryRows.set(session.session_id, row);
    }
    drawRow(page, row, session, visible);
    placeInGroup(page, list, row, session);
  }
  reorder(page, visible);
}


/**
 * Reads the owner's archived sessions: the first page, the next one (`more`), or `again` the rows already shown, in one read so a
 * refresh keeps what the person paged in. Leaving this directory drops a late answer.
 */
export async function loadArchivedDirectory(page: Page, mode: "first" | "more" | "again" = "first"): Promise<void> {
  const shown = page.s.archivedDirectory?.rows ?? [];
  if (mode === "again" && !page.s.archivedDirectory) return;
  // Read again, the rows shown stay until the answer replaces them.
  if (mode !== "more") page.s.archivedDirectory = { rows: mode === "again" ? shown : [], next_cursor: null, loading: false };
  const state = page.s.archivedDirectory;
  if (!state || state.loading || mode === "more" && !state.next_cursor) return;
  state.loading = true; directoryStatus(page);
  try {
    const result = await api<ListPage<SessionRecord>>(page, "/sessions?archived=true&page_size=" + Math.max(ARCHIVED_PAGE, mode === "again" ? shown.length : 0)
      + (mode === "more" ? "&cursor=" + encodeURIComponent(state.next_cursor!) : ""));
    if (page.s.archivedDirectory !== state) return;
    state.rows = mode === "more" ? [...state.rows, ...result.items] : [...result.items]; state.next_cursor = result.next_cursor;
  } catch (error) { directoryStatus(page, error); throw error; }
  finally { state.loading = false; renderDirectory(page); }
}

/** Directory commands can fail while the conversation's own header is hidden. */
export function directoryStatus(page: Page, error?: unknown): void {
  let notice = page.directory.querySelector<HTMLElement>("[data-coding-directory-status]");
  if (!notice) {
    notice = el("p", "", "coding-face-note"); notice.dataset.codingDirectoryStatus = ""; notice.setAttribute("role", "status");
    page.directory.querySelector("[data-coding-sessions]")?.after(notice);
  }
  notice.hidden = !error;
  if (error) showFailure(notice, error); else notice.textContent = "";
}
