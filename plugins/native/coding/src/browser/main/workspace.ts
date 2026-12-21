import { roundTask } from "../../rounds.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { listArg, format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { status, api, sessionPath } from "./helpers.js";
import type { Page } from "./page.js";
import { sessionTitle, el, showFailure } from "../dom.js";
import { CODING_SESSION_ASKS, CODING_SESSION_MARKS } from "../../words.js";
import { renderGoalFace } from "./goals.js";
import type { SessionRecord, RunView } from "./shapes.js";
import type { Page as ListPage } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingRoundTally, type ChangeTally, type RoundNet, type RoundWrite } from "../../net-change.js";
import { editedPaths } from "../../page/timeline.js";

interface WorkspaceSyncState {
  seq: number;
  syncedId: string | undefined;
}

const syncByPage = new WeakMap<Page, WorkspaceSyncState>();

function syncStateOf(page: Page): WorkspaceSyncState {
  let entry = syncByPage.get(page);
  if (!entry) {
    entry = { seq: 0, syncedId: undefined };
    syncByPage.set(page, entry);
  }
  return entry;
}

/** Whether embedded Files and Git on `page` are already synced to `workspaceId`. */
export function isWorkspaceSynced(page: Page, workspaceId: string): boolean {
  return Boolean(workspaceId) && syncStateOf(page).syncedId === workspaceId;
}

/** Forget the synced directory and supersede any in-flight workspace switch on `page`. */
export function clearWorkspaceSync(page: Page): void {
  const sync = syncStateOf(page);
  sync.seq += 1;
  sync.syncedId = undefined;
}

/**
 * The embedded Files and Git show the folder the page's new rounds run in. Which folder they show is this page's own state: the
 * project keeps no browsing choice, and rounds the Assistant starts run in the project's output (SSC-17).
 */
export async function useProjectWorkspace(page: Page, id: string) {
  const { host, lifetime } = page;
  const sync = syncStateOf(page);
  const seq = ++sync.seq;
  sync.syncedId = undefined;
  try {
    await host.selectWorkspace(id);
    if (lifetime.alive && seq === sync.seq) {
      sync.syncedId = id;
      page.refs.filesFace?.follow(id);
    }
  } catch (error) {
    if (seq === sync.seq) sync.syncedId = undefined;
    throw error;
  }
  lifetime.assertCurrent();
}

/**
 * Opening a session, or pointing it at another directory, has the embedded Files and Git show that directory, so they always show
 * where the open session's next round runs. A directory that is no longer authorized is left alone.
 */
export async function followWorkspace(page: Page) {
  const { s } = page;
  const target = s.state.workspaces?.find(item => item.workspace_id === s.workspaceId && item.realpath_verified);
  // A state read can already describe this directory while the embedded Git still shows the output folder.
  if (!target) return;
  const sync = syncStateOf(page);
  const targetId = target.workspace_id;
  if (sync.syncedId === targetId) {
    s.state.workspace = target;
    return;
  }
  const seq = ++sync.seq;
  sync.syncedId = undefined;
  try {
    await page.host.selectWorkspace(targetId);
    page.lifetime.assertCurrent();
    if (seq !== sync.seq || s.workspaceId !== targetId) return;
    sync.syncedId = targetId;
    page.refs.filesFace?.follow(targetId);
    s.state.workspace = target;
  } catch (error) {
    if (seq === sync.seq) sync.syncedId = undefined;
    if (!page.lifetime.alive || seq !== sync.seq || s.workspaceId !== targetId) return;
    status(page, { error, context: uiText.text("coding.workspace.files-git-unchanged", { reason: uiText.text("coding.workspace.switch-failed-why") }) });
  }
}

/** The header names the folder; the full path stays one hover away. */
export function showWorkspace(page: Page, path: string | null | undefined, fallback: string) {
  const { q, root, turns } = page;
  const label = q("[data-coding-workspace-label]"), name = path ? path.split("/").filter(Boolean).at(-1) ?? "" : fallback;
  // The header says where in two words: the repository's folder and the branch it is on (screen-polish §6.4).
  const readiness = page.s.state.environment_readiness;
  const branch = path && readiness && readiness.status !== "unavailable" && readiness.is_git_repo && readiness.branch && (!readiness.canonical_path || readiness.canonical_path === path) ? readiness.branch : "";
  label.innerHTML = (path ? `<svg aria-hidden="true"><use href="#icon-${branch ? "git-branch" : "folder"}"></use></svg>` : "") + "<span></span>";
  const text = label.lastChild;
  if (text) text.textContent = branch ? name + " · " + branch : name;
  label.title = path || "";
  label.dataset.empty = String(!path);
  root.dataset.codingWorkspaceName = path ? name : "";
  turns.querySelectorAll("[data-coding-welcome-workspace]").forEach(node => {
    node.textContent = path ? name : uiText.text("coding.welcome.workspace");
    if (node.parentElement) node.parentElement.title = path || "";
  });
}

// Merged from browser/main/directory.ts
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

// Merged from browser/main/change-tally.ts
/** Per page: the rounds whose lines are known, and the rounds already asked about (so none is asked twice). */
const known = new WeakMap<Page, { tallies: Map<string, ChangeTally>; asked: Set<string> }>();
const memory = (page: Page) => {
  let own = known.get(page);
  if (!own) known.set(page, own = { tallies: new Map(), asked: new Set() });
  return own;
};
const key = (sessionId: string, runId: string) => sessionId + "\n" + runId;

/** A round's lines on this page's current session, or null while they have not been read or cannot be said exactly. */
export function changeTally(page: Page, runId: string): ChangeTally | null {
  return memory(page).tallies.get(key(page.s.current, runId)) ?? null;
}

/** Keeps what a read of a round's changes says of its lines; answers whether that changed what the page knew. */
export function noteChangeTally(page: Page, sessionId: string, runId: string, writes: readonly RoundWrite[], nets: readonly RoundNet[]): boolean {
  const { tallies } = memory(page), id = key(sessionId, runId), before = tallies.get(id), next = codingRoundTally(writes, nets);
  if (next) tallies.set(id, next); else tallies.delete(id);
  return JSON.stringify(before ?? null) !== JSON.stringify(next);
}

/** What the stats-only read of a round's changes answers (`coding.changesets.read` with `stats`): lines per file, no text. */
interface RoundStats { readonly added_lines: number; readonly removed_lines: number; readonly files: readonly { readonly path: string; readonly added_lines: number; readonly removed_lines: number }[] }

/**
 * Reads the lines of the newest round once it has ended with files written (screen-polish §6.3: the round's one line says
 * 「修改 3 个文件 +24 −6」). The read asks for the lines alone (`?stats=1`, 方案乙): the service counts them by the same rule as
 * the change reader's net view and sends no text of any file. One read per round for the life of the page, never repeated and
 * never polled; a round whose changes cannot be read, or whose lines cannot be said exactly, keeps saying how many files it
 * wrote. A round still waiting for its interrupted writes to be checked is not asked: its changes cannot be read until then,
 * and it is asked once the check is done. `redraw` runs when the count arrives for the round still on show.
 */
export function readChangeTally(page: Page, run: RunView, redraw: () => void): void {
  const sessionId = page.s.current, runId = run.ref.run_id, own = memory(page), id = key(sessionId, runId);
  if (!isTerminalAgentPhase(run.phase) || !editedPaths(run).length || own.tallies.has(id) || own.asked.has(id)) return;
  own.asked.add(id);
  const signal = page.s.viewSignal;
  void api<{ stats: RoundStats | null }>(page, sessionPath(sessionId, runId) + "/changeset?stats=1").then(({ stats }) => {
    // No count to show: it cannot be said exactly (null), or nothing reached the disk (no files).
    if (!stats?.files.length) return;
    own.tallies.set(id, { added: stats.added_lines, removed: stats.removed_lines, files: stats.files.map(file => ({ path: file.path, added: file.added_lines, removed: file.removed_lines })) });
    if (page.lifetime.alive && page.s.current === sessionId) redraw();
  }, error => {
    // Switching sessions or hiding the tab aborts the read: clear asked so returning to this session asks once.
    if (signal?.aborted || page.s.current !== sessionId || (error instanceof Error && error.name === "AbortError")) own.asked.delete(id);
  });
}

// Merged from browser/main/changed-files.ts
/**
 * The first thing the results panel says (screen-polish §6.5): the files the newest round wrote, each with the lines it
 * added and removed once they are known. A row opens the round's changes, like the round's own 「看改动」; so does the
 * count on the header's 「结果与审查」. A round still under way lists nothing: its changes can be read only once it ends.
 */
export function renderChanged(page: Page): void {
  const { q, s } = page, section = q("[data-coding-changed]"), list = q("[data-coding-changed-list]"), count = q("[data-coding-results-count]");
  const run = s.lastRun, paths = run && isTerminalOrReconcilingAgentPhase(run.phase) ? editedPaths(run) : [];
  count.hidden = !paths.length;
  count.textContent = paths.length ? String(paths.length) : "";
  const baseLabel = q("[data-coding-results-label]").textContent || uiText.text("coding.results.title");
  q("[data-coding-results-open]").setAttribute("aria-label", baseLabel + (paths.length ? " · " + uiText.text("coding.round.card.delivered-files", { count: paths.length }) : ""));
  section.hidden = !paths.length;
  if (!run || !paths.length) { list.replaceChildren(); delete list.dataset.content; return; }
  const tally = changeTally(page, run.ref.run_id), lines = new Map(tally?.files.map(file => [file.path, file]));
  const content = JSON.stringify([run.ref.run_id, paths, tally]);
  if (list.dataset.content === content) return;
  list.dataset.content = content;
  q("[data-coding-changed-round]").textContent = uiText.text("coding.turn.number", { number: s.allRuns.length });
  list.replaceChildren(...paths.map(path => {
    const row = el("button", "", "coding-changed-file"), cut = path.lastIndexOf("/"), name = el("span", "", "coding-change-path"), file = lines.get(path);
    row.type = "button";
    row.dataset.codingChangeOpen = run.ref.run_id;
    row.dataset.codingChangePath = path;
    row.title = path;
    if (cut >= 0) name.append(el("span", path.slice(0, cut + 1), "coding-change-dir"));
    name.append(el("b", path.slice(cut + 1)));
    row.append(name);
    if (file) {
      const counts = el("span", "", "coding-change-counts");
      counts.append(el("ins", "+" + file.added), el("del", "−" + file.removed));
      row.append(counts);
    }
    return row;
  }));
}

// Merged from browser/main/click-commit.ts
/** The person's own request, which opens the rule draft: the task the round serves, as Coding recorded it (rounds.ts). */
const requestOf = (run: RunView): string => roundTask(run);

/**
 * A message drafted by rule from the round, for when the model's draft is not there: the person's request opens it whole (decision 91;
 * Git takes its first line as the subject, and the person edits the draft before committing), then the points of its answer and the
 * files it wrote.
 */
function ruleDraft(_page: Page, run: RunView): string {
  const asked = requestOf(run).trim(), answer = [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text || "";
  const points = answer.split("\n").map(line => line.replace(/^[#>*\-\s\d.、]+/, "").replace(/[*`]/g, "").trim()).filter(line => line.length > 4).slice(0, 5);
  const files = [...new Set(run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed" && item.target).map(item => item.target))];
  return [asked, "", ...points.map(point => "- " + point), "", uiText.text("coding.commit.files"), ...files.map(file => "- " + file)].join("\n").trim();
}

interface CommitDraft { draft: string; note: string; error?: unknown; truncated: boolean }

/** The model drafts from every recent round that changed files (a call that costs a little); the rule draft stays as the fallback. */
async function modelDraft(page: Page, id: string, run: RunView, fallback: string): Promise<CommitDraft | null> {
  const { lifetime, refs } = page;
  try {
    const [provider_id, model_id] = JSON.parse(refs.composerModels.value() || "[]") as [string?, string?];
    const result = await api<{ message: string; truncated: boolean; rounds: readonly number[]; usage?: { input: number; output: number } }>(page, sessionPath(id, run.ref.run_id) + "/commit-draft", "POST", { provider_id, model_id });
    const rounds = listArg(result.rounds.map(String)), tokens = result.usage ? format.number(result.usage.input + result.usage.output) : "";
    return { draft: result.message, truncated: result.truncated, note: result.usage ? uiText.text("coding.commit.drafted-usage", { rounds, tokens }) : uiText.text("coding.commit.drafted", { rounds, tokens }) };
  } catch (error) {
    if (!lifetime.alive || isAbort(error)) return null;
    return { draft: fallback, truncated: false, note: uiText.text("coding.commit.draft-failed"), error };
  }
}

/** Checks upfront whether this round can actually be handed to Git, before spending paid model tokens on a draft. */
function commitHandoffTarget(page: Page, run: RunView): { workspace_id: string } | null {
  if (typeof page.host.offerCommitDraft !== "function") {
    status(page, uiText.text("coding.commit.git-unavailable"), true);
    return null;
  }
  // A round that ran in one of the Host's worktrees changed files there, and Git shows only the project's folders: its draft is not
  // handed to another folder, where it does not belong.
  if (run.frozen.directories?.execution.kind === "worktree") {
    status(page, uiText.text("coding.commit.git-worktree"), true);
    return null;
  }
  const ownWorkspace = (page.s.state.workspaces || []).find(item => item.canonical_path === run.frozen.directory?.canonical_path);
  if (!ownWorkspace) {
    status(page, uiText.text("coding.commit.original-directory-gone"), true);
    return null;
  }
  return ownWorkspace;
}

/** Hands the drafted message to Git, which works on the project's directory: point it at the round's own directory first. */
async function handToGit(page: Page, run: RunView, result: CommitDraft) {
  const { draft, note, error: draftError, truncated } = result;
  const notice = (message: string) => truncated ? `${message} ${uiText.text("coding.timeline.truncated")}` : message;
  const { directory, s } = page;
  const ownWorkspace = commitHandoffTarget(page, run);
  const originalSession = s.current;
  if (!ownWorkspace || typeof page.host.offerCommitDraft !== "function") return;
  try {
    const outcome = await page.host.offerCommitDraft(ownWorkspace.workspace_id, draft);
    if (!page.lifetime.alive || s.current !== originalSession) return;
    await useProjectWorkspace(page, ownWorkspace.workspace_id);
    directory.querySelector<HTMLElement>("[data-coding-face=files]")?.click();
    const context = notice(outcome === "suggested" ? uiText.text("coding.commit.suggestion-saved") : note);
    status(page, draftError ? { error: draftError, context } : context, truncated);
  } catch (error) {
    if (!page.lifetime.alive || s.current !== originalSession) return;
    status(page, { error, context: notice(uiText.text("coding.commit.handoff-failed")), steps: {
      retry: () => {
        if (s.current !== originalSession) return;
        status(page, "");
        void handToGit(page, run, result);
      },
    } });
  }
}

/** Committing a round's changes happens in Git, under Host review; the round only drafts the message. */
export async function commitRound(page: Page, target: HTMLButtonElement) {
  const { s } = page, run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingCommitRound);
  if (!run || run.light || target.disabled) return;
  if (!commitHandoffTarget(page, run)) return;
  const id = s.current, fallback = ruleDraft(page, run);
  target.disabled = true;
  status(page, uiText.text("coding.commit.drafting"));
  try {
    const drafted = await modelDraft(page, id, run, fallback);
    if (!drafted || id !== s.current) return;
    await handToGit(page, run, drafted);
  } finally {
    target.disabled = false;
  }
}
