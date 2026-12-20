import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle } from "../session-title.js";
import { mountCodingComposer } from "./composer-mount.js";
import { showSavedHistory, type SavedHistory } from "../saved-history.js";
import { SESSION_WINDOW } from "../../session-window-sizes.js";
import { followBoard } from "./board.js";
import { jsonComparisonText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { applyConfiguration, refreshState, retitle } from "./configuration.js";
import { controls } from "./controls.js";
import { renderDirectory } from "./directory.js";
import { showReviews } from "./helpers.js";
import { followLive, renderEarlier, withLive } from "./live.js";
import type { Page } from "./page.js";
import { renderPriority, renderQueued } from "./queued.js";
import { readCheckpoints, readRecovery } from "./recovery.js";
import { api, sessionPath, status } from "./request.js";
import { renderRuns } from "./runs.js";
import type { SessionData } from "./shapes.js";
import { followWorkspace } from "./workspace.js";

/** Reads the open session: the newest rounds in full, unchanged ones by their fingerprint. Null when the page moved on meanwhile. */
async function readSession(page: Page, id: string, ticket: number, fresh: boolean): Promise<SessionData | null> {
  const { s } = page, stale = () => s.current !== id || ticket !== s.generation;
  const read = (known: string[]) => api<SessionData>(page, sessionPath(id) + "?window=" + SESSION_WINDOW + (s.earlierFingerprint ? "&earlier=" + s.earlierFingerprint : "") + (known.length ? "&known=" + known.join(",") : ""));
  let data = await read(fresh ? [] : s.windowRuns.flatMap(run => run.fingerprint ? [run.fingerprint] : []));
  if (stale()) return null;
  // An unchanged round keeps the very view already drawn, so nothing about it is redrawn either.
  data = { ...data, runs: data.runs.map(run => run.unchanged ? s.windowRuns.find(held => held.fingerprint === run.fingerprint) || run : run) };
  if (!data.runs.some(run => run.unchanged)) return data;
  data = await read([]);
  return stale() ? null : data;
}

/** Takes the read's rounds as the ones shown, and what the session needs from them (recovery, the results panel's label). */
function adoptRuns(page: Page, id: string, data: SessionData) {
  const { q, s } = page;
  if (data.earlier) {
    s.earlierRuns = data.earlier;
    s.earlierFingerprint = data.earlier_fingerprint || "";
  }
  // A round that leaves the window keeps its full view: it is already drawn and settled.
  for (const run of s.windowRuns) if (!data.runs.some(next => next.ref.run_id === run.ref.run_id)) s.olderViews.set(run.ref.run_id, run);
  s.windowRuns = data.runs;
  s.allRuns = [...s.earlierRuns.map(summary => s.olderViews.get(summary.ref.run_id) || summary), ...data.runs];
  s.recovery = Boolean(data.recovery_required);
  s.checkpointBusy = Boolean(data.checkpoint_busy);
  q("[data-coding-recovery]").hidden = !s.recovery;
  const label = s.recovery || s.checkpointBusy || data.runs.some(run => run.phase === "awaiting-review") ? uiText.text("coding.results.pending") : uiText.text("coding.results.title");
  q("[data-coding-results-label]").textContent = label;
  q("[data-coding-results-open]").setAttribute("aria-label", label);
  if (s.recovery && s.recoveryKey !== id) {
    s.recoveryKey = id;
    void readRecovery(page);
  }
}

/** The title, what the Assistant is told about the screen, and the goal the next round is for. */
function adoptHeader(page: Page, id: string, data: SessionData) {
  const { host, q, root, s } = page;
  if (!root.querySelector("[data-coding-title] input")) q("[data-coding-title]").textContent = sessionTitle(data.session);
  // What the person is on, for the bottom Assistant: this session, at its round count. Data about the screen only.
  root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: "Coding", object: { kind: "coding_session", id, title: sessionTitle(data.session) || uiText.text("coding.session.untitled"), version: String(data.run_count ?? data.runs.length) } }));
  q("[data-coding-goal-label]").textContent = data.session.goal_id ? uiText.text("coding.goal.next", { title: data.session.goal_title || data.session.goal_id }) : uiText.text("coding.goal.none-next-label");
  const beforeRecord = s.state.sessions.find(record => record.session_id === id);
  retitle(page, id, beforeRecord ? sessionTitle(beforeRecord) : undefined, sessionTitle(data.session));
  // The same current state response owns SDK lifecycle; a detail's business record cannot replace that field.
  s.state.sessions = s.state.sessions.map(record => record.session_id === id ? { ...data.session, execution_state: record.execution_state } : record);
}

/**
 * Settings saved elsewhere (the bottom Assistant, another window) are taken over unless this page holds a change of its own
 * not saved yet; otherwise its next save would quietly put the old choice back.
 */
function adoptConfiguration(page: Page, id: string, data: SessionData, fresh: boolean) {
  const { s } = page, saved = jsonComparisonText(data.configuration ?? null), adopted = s.adoptedConfigurations.get(id);
  if (!s.configurations.has(id)) {
    s.configurations.set(id, data.configuration ?? undefined);
  } else if (adopted !== undefined && saved !== adopted && jsonComparisonText(s.configurations.get(id) ?? null) === adopted) {
    s.configurations.set(id, data.configuration ?? undefined);
    if (!fresh) {
      applyConfiguration(page);
      controls(page);
    }
  }
  // In step with what is saved: from here a difference is someone else's change. Out of step: this page's own change is still on its way.
  if (adopted === undefined || jsonComparisonText(s.configurations.get(id) ?? null) === saved) s.adoptedConfigurations.set(id, saved);
  if (!fresh) return;
  if (!s.configurations.get(id)) {
    const first = s.state.models[0];
    s.intent = "discuss";
    page.refs.composerModels.choose(first ? JSON.stringify([first.provider_id, first.model_id]) : "");
    s.workspaceId = s.state.workspace?.workspace_id || (s.state.workspaces?.length === 1 ? s.state.workspaces[0]!.workspace_id : "");
  }
  applyConfiguration(page);
  void followWorkspace(page);
  if (s.workspaceId && s.stateLoaded && s.state.environment_readiness?.workspace_id !== s.workspaceId) {
    void refreshState(page);
  }
}

/** The session's own choices (tools, methods, materials, character) are taken from the first read and kept by the page after. */
function adoptSelections(page: Page, id: string, data: SessionData) {
  const { s } = page;
  if (!s.mcpSourceSelections.has(id)) s.mcpSourceSelections.set(id, data.mcp_sources || []);
  if (!s.mcpSelections.has(id)) s.mcpSelections.set(id, data.mcp_tools || []);
  if (!s.actionSelections.has(id)) s.actionSelections.set(id, data.action_tools || []);
  if (!s.materialSelections.has(id)) s.materialSelections.set(id, data.materials || []);
  if (!s.characterSelections.has(id)) {
    s.characterSelections.set(id, data.character ?? null);
    s.characterTitles.set(id, data.character_title || "");
    if (data.character_skill_ids !== undefined) s.characterSkills.set(id, data.character_skill_ids);
  }
  if (!s.methodSelections.has(id)) s.methodSelections.set(id, data.skills || []);
  page.refs.inputEditor.observe(id, data);
}

/** The composer's draft belongs to the session on show; a fresh read of another session starts its conversation over. */
function claimDraft(page: Page, id: string, data: SessionData, fresh: boolean) {
  const { s, turns } = page, { draft } = page.refs;
  if (!fresh && draft.owns(id)) return;
  draft.claim(id, data.draft);
  // The composer is this session's from here (until then it held the words of the one before, closed): what the last one's
  // send or draft read brings back later lands only on that one.
  mountCodingComposer(page, id);
  turns.replaceChildren();
  if (!s.offsets.has(id)) s.follow.resume();
}

/** Draws the session: its rounds, the meters, the queue, the reviews and the checkpoints. */
function drawSession(page: Page, id: string, data: SessionData, fresh: boolean) {
  const { q, root, s } = page, { cooperationUi, plans, stepReports, subagents, usageMeter } = page.refs;
  s.runtimeSessionId = data.session.runtime_session_id;
  s.queuedInputs = data.session.queued_inputs;
  page.refs.inputReceipts.observe(id, (s.queuedInputs ?? []).map(input => input.key));
  s.planEntries = [...s.olderPlanEntries, ...(data.round_plans || [])];
  s.subagentGroups = [...s.olderSubagents, ...(data.subagents || [])];
  const loadHistory = async (before: number) => {
    const found = await api<{ saved_history: SavedHistory }>(page, sessionPath(id) + "/runs?history_before=" + before + "&limit=20");
    if (id === s.current) showSavedHistory(page.turns, found.saved_history, loadHistory, true);
  };
  showSavedHistory(page.turns, data.saved_history, loadHistory);
  if (data.saved_history?.total && !s.allRuns.length) s.follow.release();
  s.reviewsOf = "";
  s.lastData = data;
  renderRuns(page, data.runs, s.allRuns);
  renderEarlier(page);
  usageMeter.render(data, s.lastRun);
  void cooperationUi.refresh();
  if (s.lastRun && !isTerminalOrReconcilingAgentPhase(s.lastRun.phase)) followLive(page, data.session, s.lastRun);
  renderQueued(page, id, data.session.queued);
  renderPriority(page, id, data.session.priority === true);
  plans.update(id, data.plan ?? null, s.allRuns, data.plan_revision);
  subagents.update(id, s.subagentGroups);
  followBoard(page, data.session);
  stepReports.sync(id);
  if (s.checkpointBusy) {
    s.statusKey = "checkpoint";
    status(page, uiText.text("coding.checkpoints.busy-right"));
  }
  // The results panel lists this session's reviews by session, not by naming every round: open items always, and the
  // latest settled history with the rest one click away. It is only read while the panel is open.
  if (root.dataset.codingResults === "true") {
    const children = (data.subagents || []).flatMap(group => (group.children || []).flatMap(child => child.child_run ? [child.child_run] : []));
    void showReviews(page, q("[data-coding-host-reviews]"), children, data.session.runtime_session_id, undefined, data.session.runtime_session_id ? { runSession: data.session.runtime_session_id, limit: 30 } : undefined);
  }
  const last = data.runs.at(-1), checkpointKey = JSON.stringify([id, last?.ref.run_id, last?.ended_at, s.checkpointBusy]);
  if (fresh || s.checkpointKey !== checkpointKey) {
    s.checkpointKey = checkpointKey;
    void readCheckpoints(page);
  }
  if (data.error) status(page, data.error, true);
  const top = s.offsets.get(id);
  if (fresh && top !== undefined) s.follow.restore(top);
  s.drawn = id;
  renderDirectory(page);
  controls(page);
}

/** How a read of the open session came out: `gone` when asking again would be refused again, or the page has moved on. */
export type ReadEnd = "read" | "failed" | "gone";

/** A read that failed: the Host's refusal reaches the person, and an item that can no longer be read is announced to the workbench. */
function failRead(page: Page, id: string, error: unknown): ReadEnd {
  const { root } = page;
  const refused = error as { name?: string; code?: string; status?: number };
  if (refused.name === "AbortError") return "gone";
  const gone = refused.code === "coding.session_unknown" || refused.status === 403;
  if (gone) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
  status(page, { error, steps: { retry: () => { if (page.s.current === id) void readCurrent(page); } } });
  return gone ? "gone" : "failed";
}

/**
 * Reads the open session again and draws it; `fresh` is the first read after the session was chosen. Asked while a read is under way,
 * it reads once more after that one, so a change told during it is not lost; whoever asked waits for that last read.
 */
export async function readCurrent(page: Page, fresh = false): Promise<ReadEnd> {
  const { s } = page;
  if (!s.current) return "gone";
  if (s.loading && !fresh) s.readAgain = true;
  else s.reading = readOpen(page, fresh);
  return s.reading;
}

async function readOpen(page: Page, fresh: boolean): Promise<ReadEnd> {
  const { lifetime, s } = page;
  const id = s.current, ticket = s.generation;
  s.loading = true; s.readAgain = false;
  let end: ReadEnd = "gone";
  try {
    const read = await readSession(page, id, ticket, fresh);
    if (!read) return end;
    const data = { ...read, runs: withLive(page, read.runs) };
    adoptRuns(page, id, data);
    adoptHeader(page, id, data);
    adoptConfiguration(page, id, data, fresh);
    adoptSelections(page, id, data);
    claimDraft(page, id, data, fresh);
    drawSession(page, id, data, fresh);
    // The session came, its rounds could not be read: that is a read to try again, never a session without them.
    end = data.unreadable ? "failed" : "read";
    // Back on a conversation left with words in doubt: this read is the check.
    if (fresh && end === "read" && page.refs.inputReceipts.reconcile(id, Boolean(data.session.submitting)) === "not-sent") {
      // Hand "not-sent" back to the composer so it restores unsent words and attachments instead of stranding "查一下".
      const box = page.q("[data-coding-input]");
      if (box.hasAttribute("data-composer-remote")) box.dispatchEvent(new CustomEvent("molis-work:composer-check"));
      else void page.refs.composer.ready().then(() => { if (page.s.current === id) box.dispatchEvent(new CustomEvent("molis-work:composer-check")); }, () => undefined);
    }
  } catch (error) {
    if (!lifetime.alive) return end;
    if (s.current === id && ticket === s.generation) end = failRead(page, id, error);
  } finally {
    if (ticket === s.generation) s.loading = false;
  }
  return s.readAgain && lifetime.alive && s.current === id && ticket === s.generation ? readCurrent(page) : end;
}
