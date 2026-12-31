import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Page as ListPage } from "@molis-ai/molis-work-contracts/platform/refresh";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { archivedListHtml, homeListHtml, savedListHtml, welcomeHtml, type WelcomePlace } from "../../page/home-list.js";
import { sessionTitle, showFailure } from "../dom.js";
import { noteCreatedSession } from "./configuration.js";
import { api, controls, wayNow } from "./helpers.js";
import type { Page } from "./page.js";
import { tellAssistant } from "./read.js";
import { load } from "./select.js";
import type { ArtifactRow, SessionRecord } from "./shapes.js";

/** How many archived conversations one read brings; the person pages on from there. */
const ARCHIVED_PAGE = 50;

/** One of the two is on show: the conversation on hand, or the front page, whose box writes to the conversation nobody has begun. */
export function showTalk(page: Page, on: boolean): void {
  const { q, root, s } = page;
  root.dataset.codingDetail = String(on);
  if (s.sessionOnShow === on) return;
  s.sessionOnShow = on;
  // What the next round is given stands with the page on show, over the box it goes with.
  const given = q("[data-coding-next-round]"), resume = root.querySelector<HTMLElement>("[data-coding-resume]");
  if (on) q("[data-coding-input]").before(given); else q("[data-coding-home-next]").append(given);
  if (resume) placeResume(page, resume);
  tellAssistant(page);
}

/** The question whether to send what waited for a model stands with the page on show: it is as often asked on the front page. */
export function placeResume({ q, s }: Page, resume: HTMLElement): void {
  q(s.sessionOnShow ? "[data-coding-composer]" : "[data-coding-home-next]").prepend(resume);
}

/** Leaves the conversation for the front page. */
export function showHome(page: Page): void {
  page.root.dataset.codingResults = "false";
  showTalk(page, false);
  void page.refs.draft.flush().catch(error => homeStatus(page, error));
  renderHome(page);
  controls(page);
  void settleHome(page);
}

/** Opens the front page in this tab, with the cursor in its box: where the next conversation begins. */
export function newTalk(page: Page): void {
  page.host.openPlugin?.(CODING_PLUGIN_ID);
  page.refs.composer.focus();
}

/**
 * The box on the front page writes to a conversation nobody has begun; where there is none, one is made for it. It is listed once it has
 * begun. The same one serves every front page of the project, so what was written and not sent is there again.
 */
export async function settleHome(page: Page): Promise<void> {
  const { lifetime, s } = page;
  if (s.aside || s.sessionOnShow || !s.stateLoaded || s.creating || !lifetime.visible) return;
  if (s.state.sessions.some(item => item.session_id === s.current && item.unstarted)) return;
  try {
    let next = s.state.sessions.find(item => item.unstarted);
    if (!next) {
      s.creating = true;
      // No title: the first round names it, so nothing localized is ever stored.
      try { next = { ...(await api<{ session: SessionRecord }>(page, "/sessions", "POST")).session, unstarted: "empty" }; } finally { s.creating = false; }
      noteCreatedSession(page, next);
      s.state = { ...s.state, sessions: [next, ...s.state.sessions] };
    }
    // Another conversation was opened meanwhile.
    if (s.sessionOnShow || s.aside) return;
    await load(page, next.session_id);
  } catch (error) {
    if (lifetime.alive && !s.sessionOnShow) homeStatus(page, error);
  } finally { controls(page); }
}

/** Says something on the front page, where the conversation's own line is out of view. */
export function homeStatus(page: Page, said?: unknown): void {
  const line = page.q("[data-coding-home-status]");
  if (typeof said === "string") line.textContent = said; else if (said) showFailure(line, said); else line.textContent = "";
}

const shown = new WeakMap<HTMLElement, string>();
/** Draws a list only when it says something else, and keeps the rows that do not: a press or the focus on one survives the next read. */
function paint(place: HTMLElement, html: string): void {
  if (shown.get(place) === html) return;
  const next = document.createElement("template");
  next.innerHTML = html;
  // The directory already drew buttons before the first state read. Keep an unchanged
  // button even when that read adds facts (such as the step counts) beside it.
  if (!shown.has(place) && place.innerHTML === next.innerHTML) { shown.set(place, html); return; }
  const sessions = new Map<string, HTMLElement>();
  for (const button of place.querySelectorAll<HTMLElement>("[data-coding-session]")) sessions.set(button.dataset.codingSession!, button);
  const focused = place.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.codingSession : undefined;
  for (const button of next.content.querySelectorAll<HTMLElement>("[data-coding-session]")) {
    const same = sessions.get(button.dataset.codingSession!);
    if (!same) continue;
    const row = button.closest(".mw-item"), previous = same.closest(".mw-item");
    if (row && previous && previous.outerHTML === row.outerHTML) row.replaceWith(previous);
    else if (same.outerHTML === button.outerHTML) button.replaceWith(same);
  }
  place.replaceChildren(next.content);
  shown.set(place, html);
  if (focused && document.activeElement === document.body) place.querySelector<HTMLElement>(`[data-coding-session="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** Where the next round would work, for what the page says it does without asking. */
export function workPlace(page: Page): WelcomePlace | null {
  const { s } = page, { workspaces } = s.state;
  const folder = s.workspaceId ? workspaces.find(item => item.workspace_id === s.workspaceId)
    : s.state.workspace ?? (workspaces.length === 1 ? workspaces[0] : null);
  if (!folder) return null;
  const worktree = s.sessionOnShow && s.worktree?.canonical_path;
  const path = worktree || folder.canonical_path;
  const name = String((!worktree && folder.display_name) || path.split("/").filter(Boolean).at(-1) || path);
  return { name, writes: folder.access !== "read", way: wayNow(page), ...(worktree ? { worktree } : {}) };
}

/** The words of a conversation with no round yet, as things stand: the folder can be known only after the conversation is drawn. */
export function drawWelcome(page: Page): void {
  const { turns } = page, html = welcomeHtml(workPlace(page), Boolean(page.s.workspaceId)), drawn = turns.querySelector<HTMLElement>(":scope > [data-coding-welcome]");
  if (drawn?.outerHTML.replaceAll(' disabled=""', "") !== html) { drawn?.remove(); turns.insertAdjacentHTML("afterbegin", html); }
  holdExamples(page);
}

/** A state read can finish between down and up on a row already shown by the directory. */
export function bindHomeList(page: Page): void {
  const list = page.q("[data-coding-sessions]");
  const settled = afterPress(target => list.contains(target), page.lifetime.signal);
  const draw = () => drawHome(page);
  page.refs.drawHome = () => settled(draw);
}

export function renderHome(page: Page): void {
  page.refs.drawHome();
}

/** The conversations of the project: those somebody began, and what was written elsewhere and never sent. */
function drawHome(page: Page): void {
  const { q, s } = page, list = q("[data-coding-sessions]");
  const mine = s.state.sessions.find(item => item.unstarted)?.session_id;
  const known = s.state.sessions.filter(item => !item.unstarted || item.unstarted === "words" && item.session_id !== mine);
  const needle = q<HTMLInputElement>("[data-coding-search]").value.trim().toLocaleLowerCase(), found = known.filter(item => sessionTitle(item).toLocaleLowerCase().includes(needle));
  q("[data-coding-home-count]").textContent = known.length ? String(known.length) : "";
  paint(list, found.length ? homeListHtml(found)
    : needle ? `<p class="coding-home__none">${uiText("coding.home.no-match")} <button type="button" class="mw-btn mw-btn--link" data-coding-search-clear>${uiText("coding.home.clear")}</button></p>`
    : s.stateLoaded ? welcomeHtml(workPlace(page), Boolean(s.workspaceId)) : "");
  q("[data-coding-home-kept]").hidden = !known.length && !s.homeFold;
  renderFold(page);
  holdExamples(page);
}

/** An example goes into an empty box alone: while the box holds words none can be pressed. */
export function holdExamples({ input, root }: Page): void {
  const held = Boolean(input.value.trim());
  root.toggleAttribute("data-coding-drafting", held);
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-coding-prompt]")) button.disabled = held;
}

/** What is kept but not worked on, under the list: archived conversations or saved results, one at a time. */
function renderFold(page: Page): void {
  const { q, root, s } = page, body = q("[data-coding-home-fold-body]"), more = q<HTMLButtonElement>("[data-coding-archived-more]"), { homeFold: open, archived } = s;
  for (const row of root.querySelectorAll<HTMLElement>("[data-coding-home-fold]")) row.setAttribute("aria-expanded", String(row.dataset.codingHomeFold === open));
  body.hidden = !open;
  body.toggleAttribute("aria-busy", Boolean(archived?.loading));
  paint(body, open === "archived" ? archived?.read ? archivedListHtml(archived.rows) : "" : open === "saved" ? s.artifactRows ? savedListHtml(s.artifactRows) : "" : "");
  more.hidden = open !== "archived" || !archived?.next_cursor;
  more.disabled = archived?.loading === true;
}

export async function toggleFold(page: Page, which: "archived" | "saved"): Promise<void> {
  const { s } = page;
  s.homeFold = s.homeFold === which ? null : which;
  homeStatus(page);
  renderFold(page);
  if (s.homeFold === "archived") await loadArchived(page, s.archived ? "again" : "first");
  else if (s.homeFold === "saved") await loadSaved(page);
}

/** Reads the fold that is open again: another conversation was archived, or a result saved. */
export const refreshFold = (page: Page): Promise<void> | undefined => page.s.sessionOnShow || !page.s.homeFold ? undefined : page.s.homeFold === "archived" ? loadArchived(page, "again") : loadSaved(page);

async function loadSaved(page: Page): Promise<void> {
  const ticket = ++page.s.artifactTicket;
  try {
    const { artifacts } = await api<{ artifacts: ArtifactRow[] }>(page, "/artifacts");
    if (ticket === page.s.artifactTicket) page.s.artifactRows = artifacts;
  } catch (error) { if (ticket === page.s.artifactTicket && page.lifetime.alive) homeStatus(page, error); }
  renderFold(page);
}

/** Reads the archived conversations: the first page, the next one (`more`), or `again` the rows already shown, in one read so a refresh keeps what the person paged in. */
export async function loadArchived(page: Page, mode: "first" | "more" | "again" = "first"): Promise<void> {
  const { s } = page, state = s.archived ??= { rows: [], next_cursor: null, loading: false, read: false };
  if (state.loading || mode === "more" && !state.next_cursor) return;
  state.loading = true;
  renderFold(page);
  try {
    const result = await api<ListPage<SessionRecord>>(page, "/sessions?archived=true&page_size=" + Math.max(ARCHIVED_PAGE, mode === "again" ? state.rows.length : 0)
      + (mode === "more" ? "&cursor=" + encodeURIComponent(state.next_cursor!) : ""));
    state.rows = mode === "more" ? [...state.rows, ...result.items] : [...result.items];
    state.next_cursor = result.next_cursor;
    state.read = true;
  } catch (error) { if (page.lifetime.alive) homeStatus(page, error); }
  finally { state.loading = false; renderFold(page); }
}
