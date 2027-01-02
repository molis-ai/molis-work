import { isTerminalOrReconcilingAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { format, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountTurnIndex } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import type { CodingSavedRound } from "../../active-steps.js";
import { drawPlan } from "./plan.js";
import { liveSteps } from "../../plan-content.js";
import { sessionTitle, showFailure, el } from "../dom.js";
import { isRoundDirectory, materialLabels, SESSION_WINDOW, SESSION_PAGE } from "../../words.js";
import { isAbortError, jsonComparisonText, setContentHtml, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { controls, defaultWay, followMemory, showReviews, api, sessionPath, status, holdPlace, roundActive } from "./helpers.js";
import { renderHome } from "./home.js";
import { drawGoal } from "./goals.js";
import { drawOrigin, foldsEarlier } from "./forks.js";
import type { Page } from "./page.js";
import { readCheckpoints, readRecovery } from "./goals.js";
import type { SessionData, RunView, QueuedRound } from "./shapes.js";
import { liveRound } from "../live-round.js";
import { turnHtml } from "../rich-text.js";
import { enrichCode } from "./results-index.js";
import { openingOf, roundEntries } from "./run-entries.js";
import { shows } from "../input-receipts.js";
import { lookOf } from "./round-view.js";

/** Reads the open session: the newest rounds in full, unchanged ones by their fingerprint. Null when the page moved on meanwhile. */
async function readSession(page: Page, id: string, ticket: number, fresh: boolean): Promise<SessionData | null> {
  const { s } = page, stale = () => s.current !== id || ticket !== s.generation;
  // What came before its own rounds is not sent again either, while it stands on the page.
  const before = fresh ? undefined : page.turns.querySelector<HTMLElement>("[data-coding-saved-history]")?.dataset.historyState;
  const read = (known: string[]) => api<SessionData>(page, sessionPath(id) + "?window=" + SESSION_WINDOW + (before ? "&history=" + before : "") + (s.earlierFingerprint ? "&earlier=" + s.earlierFingerprint : "") + (known.length ? "&known=" + known.join(",") : ""));
  let data = await read(fresh ? [] : s.windowRuns.flatMap(run => run.fingerprint ? [run.fingerprint] : []));
  if (stale()) return null;
  // An unchanged round keeps the very view already drawn, so nothing about it is redrawn either.
  data = { ...data, runs: data.runs.map(run => run.unchanged ? s.windowRuns.find(held => held.fingerprint === run.fingerprint) || run : run) };
  if (!data.runs.some(run => run.unchanged)) return data;
  data = await read([]);
  return stale() ? null : data;
}

type PageOfRuns = Pick<SessionData, "runs" | "round_plans" | "subagents">;
export const readPage = (page: Page, id: string, before: number, limit: number) =>
  api<PageOfRuns>(page, sessionPath(id) + "/runs?before=" + before + "&limit=" + limit);

/** An earlier reply can be over while one of its helpers is still changing. Read only those loaded rounds. */
function changingRounds(page: Page) {
  const { s } = page, target = s.records.find(tab => tab.key === s.record)?.target;
  return s.subagentGroups.filter(group => page.refs.subagents.needsRead(group) || target?.kind === "child" && target.run === group.run_id);
}

/** Reads started before a review was saved can arrive after it, including a page of older turns. */
export function keepDecision(run: RunView, previous: RunView | undefined): RunView {
  const saved = previous?.ref.run_id === run.ref.run_id && previous.file_review;
  return saved && saved.revision > (run.file_review?.revision ?? 0) ? { ...run, file_review: saved } : run;
}

/** Takes the read's rounds as the ones shown, and what the session needs from them (recovery, the results panel's label). */
function adoptRuns(page: Page, id: string, data: SessionData, changed: PageOfRuns[]) {
  const { q, s } = page;
  if (data.earlier) {
    s.earlierRuns = data.earlier.map((run, index) => keepDecision(run, s.allRuns[index]));
    s.earlierFingerprint = data.earlier_fingerprint || "";
  }
  // A round that leaves the window keeps its full view: it is already drawn and settled.
  for (const run of s.windowRuns) if (!data.runs.some(next => next.ref.run_id === run.ref.run_id)) s.olderViews.set(run.ref.run_id, run);
  for (const read of changed) for (const run of read.runs) s.olderViews.set(run.ref.run_id, run);
  s.windowRuns = data.runs;
  s.allRuns = [...s.earlierRuns.map(summary => s.olderViews.get(summary.ref.run_id) || summary), ...data.runs];
  // Keep a single group per loaded parent, including one that just moved out of the latest window.
  const groups = new Map(s.subagentGroups.filter(group => s.olderViews.has(group.run_id)).map(group => [group.run_id, group]));
  for (const read of [...changed, data]) for (const group of read.subagents ?? []) groups.set(group.run_id, group);
  s.subagentGroups = [...groups.values()];
  s.recovery = Boolean(data.recovery_required);
  s.checkpointBusy = Boolean(data.checkpoint_busy);
  // Said just now: the round that was the latest then is where the way on stands, until another begins.
  if (s.unsettledWrite && !data.unsettled_write) s.answeredAfter = data.runs.at(-1)?.ref.run_id ?? "";
  s.unsettledWrite = Boolean(data.unsettled_write);
  q("[data-coding-recovery]").hidden = !s.recovery;
  const label = s.recovery || s.checkpointBusy || s.unsettledWrite || data.runs.some(run => run.phase === "awaiting-review") ? uiText.text("coding.results.pending") : uiText.text("coding.results.title");
  q("[data-coding-results-label]").textContent = label;
  const open = q<HTMLButtonElement>("[data-coding-results-open]");
  open.setAttribute("aria-label", label);
  open.title = label;
  if (s.recovery && s.recoveryKey !== id) {
    s.recoveryKey = id;
    void readRecovery(page);
  }
}

/** What the person is on, for the Assistant: the conversation on show, at its round count, or none on the front page. Data about the screen only. */
export function tellAssistant(page: Page) {
  const { host, root, s } = page;
  if (!s.sessionOnShow || s.read?.id !== s.current) { root.removeAttribute("data-assistant-context"); return; }
  root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: "Coding", ...(s.read.conversation ? { conversation_id: s.read.conversation } : {}), object: { kind: "coding_session", id: s.current, title: s.read.title || uiText.text("coding.session.untitled"), version: s.read.version } }));
}

/** The title, what the Assistant is told about the screen, and the goal the next round is for. */
function adoptHeader(page: Page, id: string, data: SessionData) {
  const { q, s } = page;
  q("[data-coding-title]").textContent = sessionTitle(data.session);
  s.read = { id, title: sessionTitle(data.session), version: String(data.run_count ?? data.runs.length), ...(data.session.runtime_session_id ? { conversation: data.session.runtime_session_id } : {}) };
  tellAssistant(page);
  drawGoal(page, data.session.goal_id, data.session.goal_title);
  const beforeRecord = s.state.sessions.find(record => record.session_id === id);
  page.refs.hooks.retitle(page, id, beforeRecord ? sessionTitle(beforeRecord) : undefined, sessionTitle(data.session));
  // The same current state response owns SDK lifecycle; a detail's business record cannot replace that field.
  s.state.sessions = s.state.sessions.map(record => record.session_id === id ? { ...data.session, execution_state: record.execution_state, ...(record.unstarted && !data.runs.length && !data.session.goal_id ? { unstarted: record.unstarted } : {}) } : record);
}

/**
 * What the session has saved for its next round (settings, tools, methods, materials, character) is taken over but for this page's own
 * unsaved changes (browser/draft.ts, `nextRoundChoices`); the first read puts the settings on the composer.
 */
function adoptChoices(page: Page, id: string, data: SessionData, fresh: boolean, asOf: number) {
  const { s } = page, before = s.configurations.get(id);
  const taken = page.refs.draft.adoptChoices(id, {
    character: data.character ?? null, character_skill_ids: data.character_skill_ids, configuration: data.configuration ?? undefined,
    materials: data.materials || [], brought: data.brought || [], mcp_sources: data.mcp_sources || [], skills: data.skills || [],
  }, asOf);
  // Older than a save of this page's: read once more, so nothing changed elsewhere meanwhile is missed.
  if (!taken) s.readAgain = true;
  if (jsonComparisonText(s.characterSelections.get(id) ?? null) === jsonComparisonText(data.character ?? null)) s.characterTitles.set(id, data.character_title || "");
  page.refs.inputEditor.observe(id, data);
  if (!fresh) {
    if (s.configurations.get(id) !== before) {
      page.refs.hooks.applyConfiguration(page);
      controls(page);
    }
    return;
  }
  if (!s.configurations.get(id)) {
    const first = s.state.starting_model;
    s.intent = defaultWay(page);
    page.refs.composerModels.choose(first ? JSON.stringify([first.provider_id, first.model_id]) : "");
    s.workspaceId = s.state.workspace?.workspace_id || (s.state.workspaces?.length === 1 ? s.state.workspaces[0]!.workspace_id : "");
  }
  page.refs.hooks.applyConfiguration(page);
  if (s.workspaceId && s.stateLoaded && s.state.environment_readiness?.workspace_id !== s.workspaceId) {
    void page.refs.hooks.refreshState(page);
  }
}

/** The composer's draft belongs to the session on show; a fresh read of another session starts its conversation over. */
function claimDraft(page: Page, id: string, data: SessionData, fresh: boolean) {
  const { s, turns } = page, { draft } = page.refs;
  if (!fresh && draft.owns(id)) return;
  draft.claim(id, data.draft, data.held_drafts, input => shows(input, data.runs, data.session.queued_inputs));
  // The composer is this session's from here (until then it held the words of the one before, closed): what the last one's
  // send or draft read brings back later lands only on that one.
  page.refs.hooks.mountComposer(page, id);
  turns.replaceChildren();
  // The old page can stay in sight until this read arrives. Only the selected session owns a live index.
  s.removeTurnIndex?.();
  s.removeTurnIndex = mountTurnIndex(turns, {
    label: uiText.text("common.conversation.index"),
    name: (_, round) => uiText.text("common.conversation.index-turn", { n: Number(round.dataset.runIndex) + 1 }),
    round: ":scope > [data-run]", prompt: ":scope > .coding-turn[data-kind=user] > p", reply: ":scope > .coding-turn[data-kind=assistant]",
    go: top => s.follow.restore(top),
  });
  if (!s.offsets.has(id)) s.follow.resume();
}

/** The results panel lists a session's reviews by session, not by naming every round: open items always, and the latest settled history with the rest one click away. */
function listReviews(page: Page, data: SessionData) {
  const children = (data.subagents || []).flatMap(group => (group.children || []).flatMap(child => child.child_run ? [child.child_run] : [])), session = data.session.runtime_session_id;
  return showReviews(page, page.q("[data-coding-host-reviews]"), children, session, undefined, session ? { runSession: session, limit: 30 } : undefined);
}

/** Brings what waits for the person's yes in front of them, with the panel it is in: a rewind's before and after, which holds the conversation until it is settled. */
export async function showWaitingReview(page: Page) {
  const { q, root, s } = page, id = s.current, box = q("[data-coding-host-reviews]");
  root.dataset.codingResults = "true";
  if (!s.lastData) return;
  await listReviews(page, s.lastData);
  if (s.current !== id || !page.lifetime.alive) return;
  box.tabIndex = -1;
  box.scrollIntoView({ block: "start" });
  box.focus({ preventScroll: true });
}

/** Draws the session: its rounds, the meters, the queue, the reviews and the checkpoints. */
function drawSession(page: Page, id: string, data: SessionData, fresh: boolean, changed: PageOfRuns[]) {
  const { q, root, s } = page, { mail, subagents, usageMeter } = page.refs;
  s.runtimeSessionId = data.session.runtime_session_id;
  const { runtime_id, runtime_session_id } = data.session;
  s.runtimeId = runtime_id ?? null;
  page.host.showNetwork(q("[data-coding-network]"), runtime_id && runtime_session_id ? { runtime_id, session_id: runtime_session_id } : null);
  s.lastData = data;
  s.queuedInputs = data.session.queued_inputs;
  page.refs.inputReceipts.observe(id, (s.queuedInputs ?? []).map(input => input.key));
  s.planEntries = [...s.olderPlanEntries, ...(data.round_plans || [])];
  const loadHistory = async (before: number) => {
    const found = await api<{ saved_history: SavedHistory }>(page, sessionPath(id) + "/runs?history_before=" + before + "&limit=20");
    if (id === s.current) showSavedHistory(page, found.saved_history, loadHistory, true);
  };
  showSavedHistory(page, data.saved_history, loadHistory);
  drawOrigin(page, data);
  // A branch stands where it goes on from; a copy from another device is read from its start.
  if (data.saved_history?.total && !data.forked_from && !s.allRuns.length) s.follow.release();
  s.reviewsOf = "";
  page.refs.hooks.renderRuns(page, [...changed.flatMap(read => read.runs), ...data.runs], s.allRuns);
  renderEarlier(page);
  usageMeter.render(data, s.lastRun);
  followMemory(page);
  void mail.refresh();
  // A look the person asked for goes on once the round is over.
  if (s.lastRun && (!isTerminalOrReconcilingAgentPhase(s.lastRun.phase) || looking(s.lastRun))) followLive(page, data.session, s.lastRun);
  followLook(page, data.session);
  renderQueued(page, id, data.session.queued);
  renderPriority(page, id, data.session.priority === true);
  drawPlan(page);
  subagents.update(id, s.subagentGroups);
  page.refs.hooks.followBoard(page, data.session);
  if (s.checkpointBusy) {
    s.statusKey = "checkpoint";
    status(page, uiText.text("coding.checkpoints.busy"));
  }
  // Only read while the panel is open.
  if (root.dataset.codingResults === "true") void listReviews(page, data);
  const last = data.runs.at(-1), checkpointKey = JSON.stringify([id, last?.ref.run_id, last?.ended_at, s.checkpointBusy]);
  if (fresh || s.checkpointKey !== checkpointKey) {
    s.checkpointKey = checkpointKey;
    void readCheckpoints(page);
    // A round that ended may have made files: `@` finds them at once.
    page.refs.mentions.forget();
  }
  if (data.error) status(page, data.error, true);
  const top = s.offsets.get(id);
  if (fresh && top !== undefined) s.follow.restore(top);
  s.drawn = id;
  renderHome(page);
  controls(page);
}

/** How a read of the open session came out: `gone` when asking again would be refused again, or the page has moved on. */
export type ReadEnd = "read" | "failed" | "gone";

/** A read that failed: the Host's refusal reaches the person, and an item that can no longer be read is announced to the workbench. */
function failRead(page: Page, id: string, error: unknown): ReadEnd {
  const { root } = page;
  if (isAbortError(error)) return "gone";
  const refused = error as { code?: string; status?: number };
  const gone = refused.code === "coding.session_unknown" || refused.status === 403;
  if (gone && page.s.sessionOnShow) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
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
  const id = s.current, ticket = s.generation, asOf = page.refs.draft.choicesAsOf(id);
  s.loading = true; s.readAgain = false;
  let end: ReadEnd = "gone";
  try {
    const changing = changingRounds(page);
    const read = await readSession(page, id, ticket, fresh);
    if (!read) return end;
    const earlier = read.unreadable ? [] : await Promise.all(changing.flatMap(group => {
      if (read.runs.some(run => run.ref.run_id === group.run_id)) return [];
      const index = s.allRuns.findIndex(run => run.ref.run_id === group.run_id);
      return index < 0 ? [] : [readPage(page, id, index + 1, 1)];
    }));
    if (s.current !== id || ticket !== s.generation) return end;
    const keepLoaded = (run: RunView) => {
      const id = run.ref.run_id;
      return keepDecision(run, s.olderViews.get(id) ?? s.windowRuns.find(last => last.ref.run_id === id));
    };
    const changed = earlier.map(part => ({ ...part, runs: part.runs.map(keepLoaded) }));
    const data = { ...read, runs: withLive(page, read.runs).map(keepLoaded) };
    adoptRuns(page, id, data, changed);
    adoptHeader(page, id, data);
    adoptChoices(page, id, data, fresh, asOf);
    claimDraft(page, id, data, fresh);
    drawSession(page, id, data, fresh, changed);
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

// Merged from browser/saved-history.ts
export interface SavedHistory {
  readonly total: number;
  readonly state?: string;
  readonly offset: number;
  readonly runs: readonly CodingSavedRound[];
}
/**
 * One round of a saved copy, read as one of this device is: the words, how it went in one line, the answer, and what is known of what came of
 * it. Nothing in it can be pressed but the folded parts: it is another device's record, and an approval in it is never live again.
 */
function savedRound(page: Page, saved: CodingSavedRound, last: boolean): HTMLElement {
  const block = el("section", "", "coding-saved-round"), entries = roundEntries(saved), opening = openingOf(saved), materials = saved.materials.filter(item => !isRoundDirectory(item));
  block.dataset.savedRun = saved.ref.run_id;
  const nodes = entries.flatMap(entry => {
    const html = entry.kind === "turn" ? turnHtml(entry.value, text => renderRichText(text)) : "";
    if (entry.kind !== "turn" || !html) return [];
    const node = el("article", "", "coding-turn");
    node.dataset.kind = entry.value.kind;
    setContentHtml(node, html);
    return [node];
  });
  const { process, after } = page.refs.roundView.drawSaved(block, saved, nodes, last);
  const first = nodes[0]?.dataset.kind === "user" && opening?.text ? 1 : 0, given = materials.length ? el("ul", "", "coding-given") : null;
  if (given) {
    const names = materialLabels(materials);
    given.setAttribute("aria-label", uiText.text("coding.turn.given"));
    given.append(...names.map(name => {
      const item = el("li"), chip = el("span", "", "coding-given__item");
      chip.innerHTML = svgIcon("file");
      chip.append(el("span", name ?? uiText.text("coding.turn.material")));
      item.append(chip);
      return item;
    }));
  }
  block.replaceChildren(...(first ? nodes.slice(0, 1) : [el("p", uiText.text("coding.saved-history.no-words"), "coding-round-line")]), ...(given ? [given] : []), process, ...nodes.slice(first), after);
  const plan = saved.original_plan;
  if (plan) {
    if ("error" in plan) block.append(el("p", plan.error));
    else {
      const details = el("details");
      const list = el("ol");
      for (const step of liveSteps(plan.content)) { const item = el("li", step.title); if (step.acceptance) item.append(el("p", step.acceptance)); list.append(item); }
      details.append(el("summary", uiText.text("coding.board.plan") + uiText.text("common.punctuation.label-separator") + plan.content.title), list);
      block.append(details);
    }
  }
  for (const node of nodes) enrichCode(page, node);
  return block;
}

/** A conversation another device had, as far as it was synced: only read, an earlier page of it at a time. */
export function showSavedHistory(page: Page, history: SavedHistory | undefined, load: (before: number) => Promise<void>, force = false) {
  const { turns } = page;
  let section = turns.querySelector<HTMLElement>("[data-coding-saved-history]");
  if (!history?.total) {
    section?.remove();
    return;
  }
  turns.querySelector("[data-coding-welcome]")?.remove();
  if (section && history.state && section.dataset.historyState === history.state && !force) return;
  if (!section) {
    section = document.createElement("section");
    section.dataset.codingSavedHistory = "";
    turns.prepend(section);
  }
  section.dataset.historyState = history.state || "";
  section.dataset.historyTotal = String(history.total);
  section.replaceChildren();
  const from = page.s.lastData?.forked_from, folded = Boolean(from) && foldsEarlier(page, page.s.current);
  const title = document.createElement(from ? "button" : "p");
  title.dataset.codingSavedHistoryTitle = "";
  section.toggleAttribute("data-coding-fork-earlier", Boolean(from));
  section.toggleAttribute("data-folded", folded);
  if (title instanceof HTMLButtonElement) {
    title.type = "button";
    title.dataset.codingForkFold = "";
    title.setAttribute("aria-expanded", String(!folded));
    title.innerHTML = icon("chevron-right");
    title.append(el("span", uiText.text("coding.fork.earlier", { count: history.total })));
  } else title.textContent = uiText.text("coding.saved-history.title", { count: history.total });
  section.append(title);
  if (history.offset) {
    const earlier = document.createElement("button");
    earlier.type = "button";
    earlier.className = "mw-btn mw-btn--ghost";
    earlier.dataset.codingSavedHistoryEarlier = "";
    earlier.textContent = uiText.text("coding.saved-history.earlier");
    earlier.onclick = async () => {
      earlier.disabled = true;
      section?.querySelector(":scope > [role=status]")?.remove();
      try {
        await load(history.offset);
      } catch (error) {
        const note = document.createElement("p");
        note.role = "status";
        showFailure(note, error, uiText.text("coding.saved-history.load-failed"));
        section?.append(note);
      } finally {
        earlier.disabled = false;
      }
    };
    section.append(earlier);
  }
  // A fork goes on from its earlier rounds: the newest is among its own.
  section.append(...history.runs.map(run => savedRound(page, run, !from && run === history.runs.at(-1))));
}

// Merged from browser/main/live.ts
/** The round being followed: the stream's latest view of it, how it is drawn, and what ends the following. */
export interface LiveRound {
  readonly run_id: string;
  view?: AgentRunView;
  readonly draw: ReturnType<typeof liveRound>;
  stop: () => void;
}

/** Stops following; the conversation stays as it was last drawn. */
export function stopLive(page: Page) {
  const { s } = page;
  s.live?.stop();
  s.live = null;
}
/** The same for the look at an earlier round's work. */
export function stopFollowing(page: Page) {
  stopLive(page);
  page.s.lookFollowed?.stop();
  page.s.lookFollowed = null;
}

/** The rounds just read, the followed one as the stream last had it: a read that set out earlier never takes the conversation back. */
export function withLive(page: Page, runs: RunView[]): RunView[] {
  const { live } = page.s, view = live?.view;
  return view ? runs.map(run => run.ref.run_id === live!.run_id ? live!.draw(view, run) : run) : runs;
}

/** Draws the followed round as it is now. */
function drawLive(page: Page, live: LiveRound, view: AgentRunView) {
  const { s } = page, { usageMeter } = page.refs, at = s.windowRuns.findIndex(held => held.ref.run_id === live.run_id);
  if (s.live !== live || at < 0) return;
  const run = live.draw(view, s.windowRuns[at]!);
  s.windowRuns[at] = run;
  s.allRuns = s.allRuns.map(held => held.ref.run_id === live.run_id ? run : held);
  page.refs.hooks.renderRuns(page, [run], s.allRuns);
  if (s.lastData) usageMeter.render(s.lastData, s.lastRun);
}

/**
 * Follows the session's running round over the Host's stream (`host.runs`), which checks the page's access before every frame, and draws it
 * at most once a frame. The round is read again when it ends; a stream that is cut reads it too, and that read follows it again while it
 * still runs, sooner at first and then less often. So does a read that fails: the round goes on whether the page hears of it or not.
 */
export function followLive(page: Page, { session_id: id, runtime_id, runtime_session_id: session_id }: SessionData["session"], run: RunView) {
  const { host, lifetime, s } = page;
  if (!lifetime.visible || !runtime_id || s.live?.run_id === run.ref.run_id) return;
  stopLive(page);
  const live: LiveRound = { run_id: run.ref.run_id, draw: liveRound(), stop: () => undefined }, signal = s.viewSignal;
  let frame = 0;
  s.live = live;
  const unfollow = host.runs.follow({ runtime_id, session_id }, { session_id, run_id: live.run_id }, view => {
    live.view = view;
    s.liveCuts = 0;
    frame ||= lifetime.frame(() => { frame = 0; drawLive(page, live, live.view!); });
  }, ended => {
    if (s.live !== live) return;
    stopLive(page);
    const later = () => void lifetime.delay(Math.min(30_000, 1_000 * 2 ** s.liveCuts++), signal).then(again, () => { /* The page moved on: what it shows next reads for itself. */ });
    const again = async () => { if (s.current === id && !s.live && await readCurrent(page) === "failed" && s.current === id && !s.live) later(); };
    if (ended) void again(); else later();
  });
  live.stop = () => { unfollow(); lifetime.cancelFrame(frame); };
}

const looking = ({ second_look: look }: RunView) => look?.state === "looking" || look?.deeper?.state === "looking";
/** What a look at a round's work has come to, put where the page has that round, whichever it is. */
export function putLook(page: Page, run_id: string, second_look: RunView["second_look"]) {
  const { s } = page, put = (run: RunView) => run.ref.run_id === run_id ? { ...run, second_look } as RunView : run, older = s.olderViews.get(run_id);
  if (older) s.olderViews.set(run_id, put(older));
  s.windowRuns = s.windowRuns.map(put);
  s.allRuns = s.allRuns.map(put);
  // The rounds that went on from it stand on the same look.
  page.refs.hooks.drawRounds(page, s.allRuns.filter(run => !run.light && lookOf(page, run) === second_look));
}
/** The person goes on while an earlier round's work is looked over as they asked: what that comes to is followed beside the newest round. */
function followLook(page: Page, { session_id: id, runtime_id, runtime_session_id: session_id }: SessionData["session"]) {
  const { host, lifetime, s } = page, of = s.allRuns.slice(0, -1).filter(run => !run.light && looking(run)).at(-1)?.ref.run_id;
  if (s.lookFollowed?.run_id === of) return;
  s.lookFollowed?.stop();
  s.lookFollowed = null;
  if (of === undefined || !lifetime.visible || !runtime_id) return;
  const followed: NonNullable<Page["s"]["lookFollowed"]> = { run_id: of, stop: () => undefined };
  s.lookFollowed = followed;
  const over = () => { if (s.lookFollowed === followed) { followed.stop(); s.lookFollowed = null; } };
  followed.stop = host.runs.follow({ runtime_id, session_id }, { session_id, run_id: of }, view => {
    if (s.lookFollowed !== followed) return;
    putLook(page, of, view.second_look);
    if (!looking(view as RunView)) over();
  }, ended => {
    if (s.lookFollowed !== followed) return;
    over();
    // A stream that is cut is followed again by the next read, a while later.
    void lifetime.delay(ended ? 1_000 : 10_000, s.viewSignal).then(() => s.current === id ? readCurrent(page) : undefined, () => { /* The page moved on: what it shows next reads for itself. */ });
  });
}

/** The bar above the first loaded round: it names how many earlier rounds there are and loads them. */
export function renderEarlier(page: Page) {
  const { lifetime, s, turns } = page, hidden = s.allRuns.findIndex(run => !run.light);
  let bar = turns.querySelector<HTMLButtonElement>(":scope > [data-coding-earlier]");
  if (hidden <= 0) {
    if (bar) {
      const gone = bar;
      s.earlierWatch.unobserve(gone);
      holdPlace(page, () => gone.remove());
    }
    return;
  }
  if (!bar) {
    bar = document.createElement("button");
    bar.type = "button";
    bar.className = "coding-earlier";
    bar.dataset.codingEarlier = "";
    lifetime.listen(bar, "click", () => void loadEarlier(page));
    s.earlierWatch.observe(bar);
  }
  if (turns.firstElementChild !== bar) turns.prepend(bar);
  bar.disabled = s.pageLoading;
  bar.textContent = s.pageLoading ? uiText.text("coding.turns.loading-earlier") : uiText.text("coding.turns.show-earlier", { count: hidden });
}

/** Earlier rounds come back a page at a time as the reader scrolls up; what they were reading stays where it was. */
export async function loadEarlier(page: Page) {
  const { lifetime, s } = page, { subagents } = page.refs, start = s.allRuns.findIndex(run => !run.light);
  if (s.pageLoading || !s.current || start <= 0) return;
  const id = s.current, ticket = s.generation;
  s.pageLoading = true;
  renderEarlier(page);
  try {
    const older = await readPage(page, id, start, SESSION_PAGE);
    if (s.current !== id || ticket !== s.generation) return;
    older.runs.forEach((run, index) => {
      const held = s.allRuns[start - older.runs.length + index];
      s.olderViews.set(run.ref.run_id, keepDecision(run, held));
    });
    s.olderPlanEntries.push(...(older.round_plans || []));
    s.allRuns = s.allRuns.map(run => run.light && s.olderViews.get(run.ref.run_id) || run);
    s.planEntries = [...s.olderPlanEntries, ...s.planEntries.filter(entry => !s.olderPlanEntries.includes(entry))];
    s.subagentGroups.unshift(...(older.subagents ?? []));
    // The results panel lists every loaded round's subtasks, so an earlier round's "评价并整合成果" finds its row.
    subagents.update(id, s.subagentGroups);
    // Drawn two rounds a frame, nearest first, so scrolling never waits on a whole page; renderRuns keeps the part being read put.
    const pending = older.runs.map(run => run.ref.run_id).reverse();
    while (pending.length) {
      if (s.current !== id || ticket !== s.generation) return;
      page.refs.hooks.renderRuns(page, pending.splice(0, 2).reverse().map(runId => s.olderViews.get(runId)!), s.allRuns);
      if (pending.length) await lifetime.nextFrame();
    }
  } catch (error) {
    if (s.current === id) status(page, { error });
  } finally {
    if (ticket === s.generation) {
      s.pageLoading = false;
      if (s.current === id) renderEarlier(page);
    }
  }
}

// Merged from browser/main/queued.ts
/** Marked the priority: others whose work overlaps it are asked to make way; nothing is paused. */
export function renderPriority(page: Page, id: string, on: boolean) {
  const button = page.q<HTMLButtonElement>("[data-coding-priority]");
  button.dataset.session = id;
  button.disabled = !id || Boolean(page.s.prioritySaving?.has(id));
  // The item keeps its words; the tick in its leading slot says whether the session is marked.
  button.setAttribute("aria-checked", String(on));
  const tick = button.querySelector(".mw-menu__check");
  if (tick) tick.innerHTML = on ? icon("check") : "";
}

/** The sub-tasks on show that still run or wait for a slot. */
const goingSubtasks = (page: Page): number => page.s.subagentGroups.flatMap(group => group.children)
  .filter(child => child.state === "running" || child.queue_unconfirmed).length;

/** What a queued round waits for, in words; `going` counts the sub-tasks that go on without a reply under way. */
function waitingNote(queued: QueuedRound | null, going: number): string {
  if (!queued) return uiText.text("coding.queued.subtasks-next", { count: going });
  if (queued.note) return queued.note;
  if (queued.waiting_for === "subtasks") return going ? uiText.text("coding.queued.subtasks", { count: going }) : uiText.text("coding.queued.subtasks-result");
  if (queued.waiting_for === "tool") return uiText.text("coding.queued.tool", { title: queued.after_title, time: format.date(queued.looked_at!, "time") });
  return queued.waiting_for === "reply" ? uiText.text("coding.queued.reply", { title: queued.after_title }) : queued.waiting_for === "command" ? uiText.text("coding.queued.command", { title: queued.after_title }) : uiText.text("coding.queued.run", { title: queued.after_title });
}

type QueuedAction = "start" | "cancel" | "stop-subtasks";

/** What was said after the person started the round now, gave the wait up or stopped the sub-tasks. */
function doneNote(queued: QueuedRound | null, action: QueuedAction): string {
  if (action === "start") return uiText.text("coding.queued.started");
  if (action === "stop-subtasks") return uiText.text("coding.queued.subtasks-stopped");
  return queued?.waiting_for === "reply" ? uiText.text("coding.queued.reply-cancelled") : queued?.waiting_for === "command" ? uiText.text("coding.queued.command-cancelled") : uiText.text("coding.queued.cancelled");
}

/** One button of the line: it starts the queued round now, gives up the wait, or stops the sub-tasks. */
function queuedAction(page: Page, id: string, queued: QueuedRound | null, label: string, action: QueuedAction, look = ""): HTMLButtonElement {
  const { lifetime, s } = page, button = el("button", label, "mw-btn" + look);
  button.type = "button";
  lifetime.listen(button, "click", async () => {
    button.disabled = true;
    try {
      await api(page, sessionPath(id) + "/queued", "POST", { action, ...(queued ? { wait_id: queued.wait_id } : {}) });
      status(page, doneNote(queued, action));
      s.queuedKey = "";
      await page.refs.hooks.refreshState(page);
      await readCurrent(page);
    } catch (error) {
      status(page, { error });
      // Some may have stopped: what is left is read again, and each keeps its own stop button.
      if (action === "stop-subtasks") await readCurrent(page);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

/**
 * A round waiting for another session, a command or its own sub-tasks: what it waits for, and starting it now or giving the wait up.
 * Sub-tasks go on after the person stops the reply: while any does, this says so, waited for or not, and stops them. Beside a round
 * under way they have their own line, and nothing here would start.
 */
export function renderQueued(page: Page, id: string, waiting: QueuedRound | null | undefined) {
  const { q, s } = page, box = q("[data-coding-queued]"), active = roundActive(page);
  const queued = waiting && !(active && waiting.waiting_for === "subtasks") ? waiting : null;
  const going = active || queued && queued.waiting_for !== "subtasks" ? 0 : goingSubtasks(page), next = JSON.stringify([id, queued, going]);
  if (next === s.queuedKey) return;
  s.queuedKey = next;
  box.hidden = !queued && !going;
  box.replaceChildren();
  if (box.hidden) return;
  const actions = el("div", "", "coding-queued-actions");
  if (queued && !going) actions.append(queuedAction(page, id, queued, uiText.text("coding.queued.cancel"), "cancel", " mw-btn--ghost"), queuedAction(page, id, queued, uiText.text("coding.queued.start"), "start", " mw-btn--primary"));
  else actions.append(...(queued ? [queuedAction(page, id, queued, uiText.text("coding.queued.go-on"), "start", " mw-btn--ghost")] : []), queuedAction(page, id, queued, uiText.text("coding.queued.stop-subtasks"), "stop-subtasks"));
  if (queued?.waiting_for === "tool" && queued.session) {
    const { surface, id: session } = queued.session, open = el("button", uiText.text("coding.queued.tool-open"), "mw-btn mw-btn--ghost");
    open.type = "button";
    page.lifetime.listen(open, "click", () => { page.host.openItem(surface, session); });
    actions.prepend(open);
  }
  box.append(el("p", waitingNote(queued, going)), actions);
}
