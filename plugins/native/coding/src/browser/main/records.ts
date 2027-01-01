import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderRecordPath, renderRecordTabs, renderStepWork, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindReadingChanges, putRecord } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { sessionTitle } from "../dom.js";
import { childIdOf } from "../task-lines.js";
import { subtaskRecord, type Child } from "../subagents.js";
import { boardVerified, drawBoardTab, planOf, tasksOf, tellColumn } from "./board.js";
import { api, controls, focusWhenHere, following, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";
import { closeReport, uncoverConversation } from "./report.js";
import { keepSaying, mountVerdict, verdictHtml, type ReadStep } from "./step-verdict.js";
import { hasRecord } from "../../active-steps.js";
import { planStepOf } from "../../page/recovery-parts.js";

/** What a record shows: a subtask's own conversation, a round of this one, the plan a round carries out, or the task board itself. */
export type RecordTarget =
  | { readonly kind: "child"; readonly run: string; readonly child: string }
  | { readonly kind: "round" | "plan"; readonly run: string }
  | { readonly kind: "board" };

/** One tab beside the conversation's own: what it shows, the task (and its verified binding / plan step) it was opened for, what in the conversation it was opened from, and where the reader was in it. */
export interface RecordTab { readonly key: string; readonly title: string; readonly target: RecordTarget; readonly task?: string; readonly binding?: string; readonly step?: string; readonly from?: HTMLElement; top?: number }

const taskBinding = (task: AgentBoardTask) => JSON.stringify([
  task.generation,
  task.holder?.kind === "session" ? [task.holder.session_id, task.holder.relation === "subtask" ? task.holder.subagent_id : undefined] : task.holder,
  task.attempt?.session_id,
  task.attempt?.run_id,
]);

// Tasks done in one round, or steps of one plan, each have a tab: what they share is only where they are read.
const keyOf = (target: RecordTarget, task?: string) => JSON.stringify([target, target.kind === "child" ? undefined : task]);
const tabOf = (page: Page) => page.s.records.find(tab => tab.key === page.s.record);

/** Keeps where the reader is in what is on show, and puts it back for what comes on show. */
function leavePlace(page: Page) {
  const { s, turns } = page, tab = tabOf(page);
  if (!tab) s.talkPlace = following(page) ? null : turns.scrollTop;
  else if (tab.target.kind === "round") tab.top = turns.scrollTop;
}
function takePlace(page: Page) {
  const { s, turns } = page, tab = tabOf(page);
  if (tab) { if (tab.target.kind === "round") { s.follow.release(); turns.scrollTop = tab.top ?? 0; } }
  else if (s.talkPlace === null) { s.follow.resume(); s.follow.pin(); }
  else s.follow.restore(s.talkPlace);
}

/** A record's tab: the conversation first, then what was opened from it, each with its way out. No tab, no row. */
function drawTabs(page: Page) {
  const { q, root, s } = page, place = q("[data-coding-records]");
  const tabs = s.records.length ? [{ id: "", label: sessionTitle(s.state.sessions.find(item => item.session_id === s.current)) || uiText.text("coding.session.untitled") },
    ...s.records.map(tab => ({ id: tab.key, label: tab.title, close: { label: uiText.text("coding.records.close", { title: tab.title }), attrs: { "data-coding-record-close": tab.key } } }))] : [];
  const html = tabs.length ? renderRecordTabs({ label: uiText.text("coding.records.label"), tabs: tabs.map(tab => ({ ...tab, current: tab.id === s.record, attrs: { tabindex: tab.id === s.record ? 0 : -1 } })) }) : "";
  if (place.dataset.drawn === html) return;
  const held = place.contains(document.activeElement);
  place.dataset.drawn = html;
  place.innerHTML = html;
  place.hidden = !html;
  root.toggleAttribute("data-coding-tabs", Boolean(html));
  if (held) focusTab(page);
}
const focusTab = (page: Page) => focusWhenHere(page, () => page.q("[data-coding-records]").querySelector<HTMLElement>("[role=tab][aria-selected=true]"));

/** From the conversation down to the task whose record is open; a task above it with a record of its own can be gone back to, and so can the plan it is a step of. */
function drawPath(page: Page, tab: RecordTab | undefined) {
  const { q } = page, place = q("[data-coding-record-path]"), tasks = tasksOf(page), above: AgentBoardTask[] = [];
  for (let at = tasks.find(task => task.id === tab?.task)?.parent; at !== undefined;) {
    const task = tasks.find(one => one.id === at);
    if (!task || above.includes(task)) break;
    above.unshift(task);
    at = task.parent;
  }
  const plan = tab?.task && tab.target.kind !== "plan" ? planOf(page, tab.task) : undefined, name = plan?.entry.plan?.content.title;
  const html = tab && tab.target.kind !== "board" ? renderRecordPath({ label: uiText.text("coding.records.path"), steps: [{ label: uiText.text("coding.records.talk"), attrs: { "data-record-tab": "" } }, ...(plan && name ? [{ label: name, attrs: { "data-coding-plan-record": plan.run, "data-title": name } }] : []),
    ...above.map(task => ({ label: task.title, ...(hasRecord(task) ? { attrs: { "data-coding-record-task": task.id } } : {}) })), { label: tab.title }] }) : "";
  if (place.dataset.drawn !== html) { place.dataset.drawn = html; place.innerHTML = html; }
  place.hidden = !html;
}

const childOf = ({ s }: Page, { holder }: AgentBoardTask) => holder?.kind === "session" && holder.relation === "subtask"
  ? s.subagentGroups.flatMap(group => group.children).find(child => child.subagent_id === holder.subagent_id) : undefined;

/** Opens the conversation of a part another plugin does, on that plugin's own page. */
export function openThere({ host }: Page, { session: { kind, id } }: NonNullable<Child["works_in"]>, title: string) {
  const surface = host.surfaceFor?.(kind);
  if (surface) host.openItem(surface, id, title);
}

/** Who does a task, or did it: the person, a subtask by its role or the plugin it is done in, another conversation, or this one's AI by the name its round had. */
function whoOf(page: Page, task: AgentBoardTask): string {
  const { s } = page, { holder } = task, child = childOf(page, task), run = s.allRuns.find(item => item.ref.run_id === task.attempt?.run_id);
  if (holder?.kind === "person") return uiText.text("coding.board.you");
  if (holder?.kind === "session" && holder.relation === "subtask") return child ? child.works_in?.title ?? (s.ROLE_NAMES[child.role_id] || child.role_name) : uiText.text("coding.board.subtask");
  if (holder?.kind === "session" && holder.relation === "conversation") return sessionTitle(s.state.sessions.find(item => item.runtime_session_id === holder.session_id)) || uiText.text("coding.session.untitled");
  return run?.frozen.character?.title || run && s.ROLE_NAMES[run.frozen.role_id] || "AI";
}

/** What was done at the step whose record is on show: read as it opens, and again as the step or, while it is under way, its board moves on. */
function drawWork(page: Page, task: AgentBoardTask | undefined) {
  const { q, s } = page, place = q("[data-coding-record-work]"), state = s.board?.state, session = s.current;
  if (!task || state?.kind !== "board") { place.hidden = true; return; }
  const key = JSON.stringify([session, task.id, task.generation, task.state, task.state === "running" ? state.view.version : 0]);
  if (s.stepWork?.key !== key) {
    // What was read of the step before stays on show until it is read anew.
    const before = s.stepWork && JSON.parse(s.stepWork.key)[1] === task.id ? s.stepWork : undefined, next: NonNullable<typeof s.stepWork> = { ...before, key };
    s.stepWork = next;
    void api<ReadStep>(page, sessionPath(session) + "/steps?step=" + encodeURIComponent(task.id)).then(work => { next.work = work; delete next.failure; },
      // A page that went out of sight broke the reading off: it is read when the page is drawn again.
      error => { if (!isAbort(error)) next.failure = uiText.text("common.board.work.failed"); else if (s.stepWork === next) s.stepWork = before ?? null; }).finally(() => { if (s.stepWork === next && page.lifetime.alive) drawRecords(page); });
  }
  const run = s.allRuns.find(item => item.ref.run_id === task.attempt?.run_id), settled = run && isTerminalOrReconcilingAgentPhase(run.phase);
  const there = childOf(page, task)?.works_in, plan = planOf(page, task.id), acceptance = plan && planStepOf(plan.entry.plan, plan.node).acceptance;
  const { work, failure } = s.stepWork!, verdict = work ? verdictHtml(page, task, work) : "";
  const html = work || failure ? renderStepWork({ title: task.title, who: whoOf(page, task), ...(acceptance ? { acceptance } : {}), ...(verdict ? { verdict } : {}), ...(there ? { there: { plugin: there.title,
    open: { label: uiText.text("coding.sub.open-there", { plugin: there.title }), attrs: { "data-step-work-there": "" } } } } : {}), ...(work ? { work } : {}), ...(failure ? { failure } : {}),
    // The comparison of a round's changes can be read once the round is over.
    ...(settled ? { file: (path: string) => ({ "data-coding-change-open": run.ref.run_id, "data-coding-change-path": path }) } : {}) }) : "";
  if (place.dataset.drawn !== html) {
    const held = place.contains(document.activeElement);
    place.dataset.drawn = html;
    putRecord(place, html, task.id);
    keepSaying(page, place, held);
    place.querySelector("[data-step-work-again]")?.addEventListener("click", () => { s.stepWork = null; drawRecords(page); });
    place.querySelector("[data-step-work-there]")?.addEventListener("click", () => { if (there) openThere(page, there, task.title); });
  }
  place.hidden = !html;
}

/** Draws what is on show: the conversation, or the record whose tab is chosen. Called again whenever the rounds or the board change. */
export function drawRecords(page: Page) {
  const { refs, root, s, turns } = page, tab = tabOf(page), target = tab?.target;
  drawTabs(page);
  drawPath(page, tab);
  const verified = boardVerified(page);
  const task = tab?.task ? tasksOf(page).find(one => one.id === tab.task) : undefined;
  // What a round did at a step that is over is all in its record; while it is under way it is followed below.
  // With no board to read it from there is no record, and the round is all there is to show.
  root.dataset.codingShowing = target?.kind === "round" && task?.ended_at_ms !== undefined && s.board?.state.kind === "board" ? "step" : target?.kind ?? "";
  drawWork(page, target?.kind === "board" ? undefined : task);
  const blocked = Boolean(tab?.task && !verified);
  const missing = Boolean(tab?.task && verified && !task);
  const sameChild = target?.kind === "child" && task ? childIdOf(task) === target.child : false;
  const stale = Boolean(tab?.task && verified && task && (target?.kind === "child" ? !sameChild : tab.binding !== undefined && taskBinding(task) !== tab.binding));
  const disabled = blocked || missing || stale;
  root.toggleAttribute("data-record-blocked", disabled);
  const childBox = page.q("[data-coding-record-child]");
  const recordBox = page.q("[data-coding-record]");
  childBox.inert = target?.kind === "child" && disabled;
  recordBox.inert = target?.kind === "plan" && disabled;
  turns.inert = target?.kind === "round" && disabled;
  for (const block of turns.querySelectorAll<HTMLElement>(":scope > [data-run]")) block.toggleAttribute("data-record-item", target?.kind === "round" && block.dataset.run === target.run);
  const child = target?.kind === "child" && !missing && !stale ? target : undefined;
  refs.subtaskRecord.show(child ? { session: s.current, run: child.run, child: child.child } : null);
  const place = recordBox, step = target?.kind === "plan" ? tab?.step : undefined, run = target?.kind === "plan" ? s.allRuns.find(item => item.ref.run_id === target.run) : undefined;
  if (run && target?.kind === "plan") {
    const entry = s.planEntries.find(item => item.run_id === target.run), last = run === s.allRuns.at(-1);
    const later = s.allRuns.slice(s.allRuns.indexOf(run) + 1), latest = later.every(item => isTerminalOrReconcilingAgentPhase(item.phase) && !s.planEntries.some(plan => plan.run_id === item.ref.run_id));
    // A card that left the place for another tab keeps what was being written in it.
    const card = refs.planProgress.render(run, entry, last && !isTerminalOrReconcilingAgentPhase(run.phase), latest)
      ?? Object.assign(document.createElement("p"), { textContent: entry?.error || entry?.board_error || uiText.text("coding.records.plan-unreadable") });
    const fresh = place.dataset.shown !== tab!.key;
    place.dataset.shown = tab!.key;
    for (const other of [...place.children] as HTMLElement[]) if (other !== card) { if (other.dataset.codingPlanProgress) other.hidden = true; else other.remove(); }
    card.hidden = false;
    if (card.parentElement !== place) place.append(card);
    if (fresh && step) card.querySelector(`[data-step="${CSS.escape(step)}"]`)?.scrollIntoView({ block: "center" });
  } else delete place.dataset.shown;
  if (target?.kind === "board") drawBoardTab(page);
  tellColumn(page);
}

/** Puts the conversation (`""`) or one of its records on show; the keyboard goes to its tab, or to `to` where that still stands. */
export function showRecord(page: Page, key: string, to?: HTMLElement) {
  const { refs, s } = page;
  if (s.record === key || key && !s.records.some(tab => tab.key === key)) return;
  // A report stands over the conversation, where a record is read too.
  if (key && s.reportRun) closeReport(page);
  // The words in the bar are the conversation's until a subtask's box takes it: saved now, not when they next change.
  if (!s.record) void refs.draft.flush().catch(error => status(page, { error }));
  leavePlace(page);
  s.record = key;
  drawRecords(page);
  takePlace(page);
  controls(page);
  if (to?.isConnected) to.focus({ preventScroll: true }); else focusTab(page);
}

/** Back to the conversation, on what the record was opened from. */
export const backToTalk = (page: Page) => showRecord(page, "", tabOf(page)?.from);

export function closeRecord(page: Page, key: string) {
  const { s } = page, at = s.records.findIndex(tab => tab.key === key);
  if (at < 0) return;
  const { from } = s.records[at]!, next = key === s.record ? s.records[at - 1]?.key ?? "" : s.record;
  if (key === s.record) showRecord(page, next, next ? undefined : from);
  s.records = s.records.filter(tab => tab.key !== key);
  drawRecords(page);
  if (!s.records.length && !page.turns.contains(document.activeElement)) page.turns.focus({ preventScroll: true });
}

/** Opens a record in its own tab of the conversation, or brings back the tab it already has. `of` names the task, and the plan's step, it is of. */
export async function openRecord(page: Page, target: RecordTarget, title: string, of: { readonly task?: string; readonly step?: string } = {}) {
  const { s, turns } = page, key = keyOf(target, of.task), from = document.activeElement;
  const bound = of.task ? tasksOf(page).find(one => one.id === of.task) : undefined;
  const binding = bound ? taskBinding(bound) : undefined;
  if (s.records.some(tab => tab.key === key)) {
    s.records = s.records.map(tab => tab.key === key ? { ...tab, title, ...(binding !== undefined ? { binding } : {}) } : tab);
  } else {
    s.records = [...s.records, { key, title, target, ...of, ...(binding !== undefined ? { binding } : {}), ...(from instanceof HTMLElement && turns.contains(from) ? { from } : {}) }];
  }
  uncoverConversation(page);
  // Pressed again, the keyboard comes to it all the same.
  if (s.record === key) focusTab(page); else showRecord(page, key);
}

/** Where the conversation itself was left, whatever record stands over it: its offset, or null when it was being followed. */
export const talkPlace = (page: Page): number | null => page.s.record ? page.s.talkPlace : following(page) ? null : page.turns.scrollTop;

/** The conversation another one takes the place of keeps none of its records open. */
export function forgetRecords(page: Page) {
  const { s } = page;
  page.q("[data-coding-record]").replaceChildren();
  s.records = [];
  s.record = "";
  s.stepSaying = "";
  s.talkPlace = null;
  drawRecords(page);
}

/** The tabs, the path and the keyboard of the records. */
export function mountRecords(page: Page) {
  const { host, lifetime, q, refs, root, s } = page;
  const place = q("[data-coding-record-work]"), shown = () => { const task = tasksOf(page).find(one => one.id === tabOf(page)?.task), work = s.stepWork?.work; return task && work && boardVerified(page) ? { task, work } : undefined; };
  mountVerdict(page, place, shown, () => drawRecords(page));
  const outputs = bindReadingChanges(place);
  lifetime.own(() => outputs.dispose());
  refs.subtaskRecord = subtaskRecord(host, lifetime, q("[data-coding-record-child]"), () => closeRecord(page, s.record));
  lifetime.listen(q("[data-coding-records]"), "keydown", event => {
    const { key } = event as KeyboardEvent, keys = ["", ...s.records.map(tab => tab.key)], at = keys.indexOf(s.record);
    const to = key === "ArrowRight" ? (at + 1) % keys.length : key === "ArrowLeft" ? (at + keys.length - 1) % keys.length : key === "Home" ? 0 : key === "End" ? keys.length - 1 : undefined;
    if (to !== undefined) { event.preventDefault(); showRecord(page, keys[to]!); }
    else if (key === "Delete" && s.record) { event.preventDefault(); closeRecord(page, s.record); }
  });
  lifetime.listen(root, "keydown", event => {
    const key = event as KeyboardEvent;
    if (s.record && key.key === "Escape" && !key.defaultPrevented && !composing(key) && !document.querySelector("dialog[open]")) { key.preventDefault(); closeRecord(page, s.record); }
  });
}
