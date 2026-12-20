import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle } from "../session-title.js";
import { renderArtifacts } from "./artifacts.js";
import { noteCreatedSession, refreshState } from "./configuration.js";
import { controls } from "./controls.js";
import { renderDirectory } from "./directory.js";
import { renderGoalFace } from "./goals.js";
import { resetWindow, showReviews } from "./helpers.js";
import { stopBoard } from "./board.js";
import { stopLive } from "./live.js";
import { forgetRecords, talkPlace } from "./records.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { closeReport, showReport } from "./report.js";
import { api, sessionPath, status } from "./request.js";
import type { ArtifactRow, SessionData, SessionRecord } from "./shapes.js";

/** Forgets what the last session on show was holding, so the next one is read from nothing. */
export function leaveSession(page: Page, flush = true) {
  const { q, s, turns } = page, { cooperationUi, draft } = page.refs;
  // A choice open in a dialog belongs to the session it was opened on: switching closes it unsaved.
  s.materialTicket++;
  s.goalTicket++;
  s.goalReading++;
  // Materials are picked in the page's one knowledge picker, not a dialog here: the ticket above drops its answer.
  for (const name of s.choiceDialogs) q<HTMLDialogElement>("[data-coding-" + name + "-dialog]").close();
  closeReport(page);
  page.refs.citations.leave();
  page.refs.historyFolds.reset();
  s.freshRuns.clear();
  s.freshSentText.clear();
  // Only a session that was drawn has a place of its own to keep: chosen and left again before its first read drew, the
  // conversation still stands where the one before it was, and the place this session was left at last time is kept.
  if (s.current && s.drawn === s.current) {
    // Left while it followed its newest line, it follows again; else it comes back to what was being read, a record over it or not.
    const at = talkPlace(page);
    if (at === null) s.offsets.delete(s.current); else s.offsets.set(s.current, at);
  }
  if (s.current && flush) void draft.flush().catch(error => status(page, { error }));
  s.drawn = "";
  void showReviews(page, q("[data-coding-host-reviews]"), []);
  s.recoveryLoading = false;
  s.recoveryBusy = false;
  s.recoveryKey = "";
  q("[data-coding-recovery-list]").replaceChildren();
  q("[data-coding-recovery]").hidden = true;
  // Tear down the outgoing session's interactive question cards immediately so switching sessions never leaves the previous
  // session's card visible or clickable while the next session's first read is still in flight (AC-05).
  for (const form of turns.querySelectorAll<HTMLElement & { ix?: { destroy(): void } }>("[data-coding-question]")) {
    form.ix?.destroy();
    form.remove();
  }
  stopLive(page);
  stopBoard(page);
  forgetRecords(page);
  resetWindow(page);
  cooperationUi.reset();
}

/** Puts the page on a session: everything shown belongs to the one before until the first read of this one draws. */
export async function select(page: Page, id: string) {
  const { host, q, root, s } = page, { changeReview, draft } = page.refs;
  host.revealTask?.();
  root.dataset.codingResults = "false";
  root.dataset.codingDetail = "true";
  s.sessionOnShow = true;
  // The same session back on show (its tab reopened): the directory's faces read from what is already held.
  if (id === s.current) {
    renderGoalFace(page);
    return s.selectionTask;
  }
  if (changeReview.active()) changeReview.close();
  q("[data-coding-outcome-list]").replaceChildren();
  q("[data-coding-outcomes]").hidden = true;
  leaveSession(page);
  s.current = id;
  draft.release();
  s.generation++;
  s.loading = false;
  s.lastRun = null;
  s.recovery = false;
  s.checkpointBusy = false;
  s.checkpointLoading = false;
  s.checkpointKey = "";
  s.statusKey = "";
  q("[data-coding-checkpoints-list]").replaceChildren();
  q("[data-coding-checkpoints-status]").textContent = uiText.text("coding.checkpoints.loading");
  q("[data-coding-commands]").querySelectorAll(":scope > .coding-command").forEach(node => node.remove());
  q("[data-coding-commands]").hidden = true;
  renderDirectory(page);
  controls(page);
  s.selectionTask = readCurrent(page, true);
  await s.selectionTask;
}

/** Opens an item of this plugin: a session, or a fixed report or change review of one of its rounds. */
export async function openCodingItem(page: Page, itemId: string) {
  const { s } = page, { changeReview } = page.refs, ticket = ++s.itemTicket;
  s.reportItem = "";
  s.changeItem = "";
  const prefix = "/artifacts/versions/";
  if (!itemId.startsWith(prefix)) {
    await select(page, itemId);
    if (ticket === s.itemTicket) {
      closeReport(page);
      changeReview.close();
      renderArtifacts(page);
    }
    return;
  }
  const uuid = itemId.slice(prefix.length);
  const item = s.artifactRows.find(row => row.reference.version_uuid === uuid)
    ?? (await api<{ artifacts: ArtifactRow[] }>(page, "/artifacts?version_uuid=" + encodeURIComponent(uuid))).artifacts.find(row => row.reference.version_uuid === uuid);
  if (ticket !== s.itemTicket) return;
  if (!item) throw new Error(uiText.text("coding.error.artifact-reference"));
  const { session_id: id, run_id: runId } = item;
  await select(page, id);
  if (ticket !== s.itemTicket || s.current !== id) return;
  if (item.kind === "changeset") {
    s.changeItem = uuid;
    await changeReview.openFixed(runId, uuid);
  } else {
    s.reportItem = uuid;
    await showReport(page, runId);
  }
  if (ticket === s.itemTicket) renderArtifacts(page);
}

/**
 * A new session is only worth keeping once something is written in it: an untouched empty one is reused instead of piling up.
 * Anything with a draft, a Goal or a past run is left alone.
 */
async function untouched(page: Page): Promise<SessionRecord | null> {
  const { s } = page, { draft } = page.refs;
  for (const session of s.state.sessions.filter(item => item.state === "idle" && item.untitled && !item.goal_id)) {
    if (draft.local(session.session_id)) continue;
    try {
      const data = await api<SessionData>(page, sessionPath(session.session_id) + "?window=1");
      if (data.session.untitled && !data.saved_history?.total && !data.runs.length && !(String(data.draft || "")).trim() && !data.character && !(data.materials || []).length) return session;
    } catch {
      // A session that cannot be read is not reused; the next one is looked at.
    }
  }
  return null;
}

/** Starts a session, or reuses an untouched one, and puts the page on it. */
export async function create(page: Page) {
  const { host, s } = page, reuse = await untouched(page);
  // No title: the session stores `untitled: true` with an empty title (the first round replaces it),
  // so nothing localized is ever stored and the title renders in whichever language is active.
  const session = reuse || (await api<{ session: SessionRecord }>(page, "/sessions", "POST")).session;
  if (!reuse) {
    noteCreatedSession(page, session);
    if (s.stateLoaded && !s.state.sessions.some(item => item.session_id === session.session_id)) {
      s.state = { ...s.state, sessions: [session, ...s.state.sessions] };
    }
  }
  host.openItem(CODING_PLUGIN_ID, session.session_id, sessionTitle(session));
  await Promise.all([reuse ? Promise.resolve() : refreshState(page), select(page, session.session_id)]);
}

/** Tells the bottom Assistant this session changed here (its mode, a new round), so a work it shows reads it again. */
export function surfaceChanged(page: Page, id: string) {
  if (page.lifetime.alive && id) window.dispatchEvent(new CustomEvent("molis:assistant-surface-changed", { detail: { plugin_id: CODING_PLUGIN_ID, object: { kind: "coding-session", id } } }));
}
