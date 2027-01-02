import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { roundFixWords } from "../../page/round-reading.js";
import { roundRequest } from "../../rounds.js";
import { sessionTitle } from "../dom.js";
import { commitRound } from "./workspace.js";
import { showHome } from "./home.js";
import { wayOfRole } from "../../words.js";
import type { ClickRule } from "./helpers.js";
import { continueRound, currentSelection, followStarted, recoverAndContinue, refreshState, startRound } from "./configuration.js";
import { shut } from "./helpers.js";
import { controls, followMemory, sessionSending } from "./helpers.js";
import { renderMcp } from "./helpers.js";
import type { Page } from "./page.js";
import type { RoundSelection, RunView } from "./shapes.js";
import { goOnAnswered, showRound } from "./board.js";
import { checksOf, lookOf, PICKED_FIRST } from "./round-view.js";
import { AGENT_LOOK_ANGLES, type AgentLookAngle } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { api, openBrowserPanel, sessionPath, status } from "./helpers.js";
import { leaveSession } from "./select.js";
import { putLook } from "./read.js";
import { sendBeside } from "./composer-mount.js";


/** Use the session's selections without sending the words waiting in its composer. */
async function startFromRound(page: Page, intent: string, extra: Record<string, unknown>, skills?: RoundSelection["skills"]) {
  const { s } = page, id = s.current;
  if (!id || sessionSending(page)) return;
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    const selection = currentSelection(page, id);
    await startRound(page, id, undefined, intent, page.refs.composerModels.value(), skills ? { ...selection, skills } : selection, extra);
    if (s.current !== id || !page.lifetime.alive) return;
    await followStarted(page);
  } catch (error) {
    if (s.current === id) status(page, { error });
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
}

function readOnlyCheck(page: Page, target: HTMLButtonElement) {
  const { s } = page, { codingReadCheck, codingCheckCall: call } = target.dataset;
  const run = s.allRuns.find(item => item.ref.run_id === codingReadCheck);
  const checks = run && !run.light ? checksOf(page, run) : undefined;
  if (!run || !checks || (call ? checks.rerun !== call : !checks.none || run.ref.run_id !== s.lastRun?.ref.run_id)) {
    status(page, uiText.text("coding.round.card.check-changed"), true);
    return;
  }
  return startFromRound(page, "discuss", { continued_from: run.ref, read_check: call ? { call_id: call } : "project" });
}

/** The choice of MCP material sources opens on the session's own choices, read fresh from the Host's list. */
export async function openMcp(page: Page) {
  const { q, s } = page, id = s.current;
  await refreshState(page);
  if (s.current !== id || shut(page)) return;
  s.mcpSourceChoices = [...structuredClone(s.mcpSourceSelections.get(s.current) || [])];
  renderMcp(page);
  q("[data-coding-mcp-error]").textContent = "";
  q<HTMLDialogElement>("[data-coding-mcp-dialog]").showModal();
}

/** Brings an archived session back into the active list. */
async function restore(page: Page, id: string) {
  const { s } = page;
  await api(page, sessionPath(id), "PATCH", { archive: false });
  if (s.archived) s.archived.rows = s.archived.rows.filter(row => row.session_id !== id);
  await refreshState(page);
  status(page, uiText.text("coding.session.restored"));
}

/** Archives the session right away; the page goes back to the list and the toast offers it back (BP coding archive without confirm). */
async function archive(page: Page, target: HTMLButtonElement) {
  const { host, lifetime, s } = page, { changeReview, draft } = page.refs;
  const id = s.current;
  if (!id) return;
  target.disabled = true;
  try {
    await api(page, sessionPath(id), "PATCH", { archive: true });
    if (s.current === id) {
      if (changeReview.active()) changeReview.close();
      leaveSession(page, false);
      draft.release();
      s.generation++;
      s.current = "";
      s.lastRun = null;
      followMemory(page);
      host.openPlugin?.(CODING_PLUGIN_ID);
      showHome(page);
    }
    await refreshState(page);
    if (lifetime.alive) host.showToast(uiText.text("coding.session.archived"), { undo: () => { if (lifetime.alive) void restore(page, id).catch(error => status(page, { error })); } });
  } finally {
    target.disabled = false;
  }
}

/** The title becomes a field: Enter, or going on elsewhere, keeps what was written; Escape puts the old name back. */
function rename(page: Page, button: HTMLButtonElement) {
  const { host, lifetime, q, s } = page, id = s.current, session = s.state.sessions.find(item => item.session_id === id);
  if (!id) return;
  const field = document.createElement("input"), before = session?.untitled ? "" : session?.title ?? q("[data-coding-title]").textContent ?? "";
  field.className = "mw-input coding-title-field";
  field.value = before;
  field.setAttribute("aria-label", uiText.text("coding.session.name"));
  let open = true;
  // What the name goes by, where an AI gave it by a habit of the person's: the platform says so there.
  const habit = document.createElement("div");
  habit.className = "coding-title-habit";
  const close = () => { open = false; host.showKept(habit, null); habit.remove(); field.remove(); button.hidden = false; };
  const save = async () => {
    const title = field.value.trim();
    if (!open) return;
    close();
    if (!title || title === before) return;
    const show = (text: string) => { if (s.current === id) q("[data-coding-title]").textContent = text; };
    show(title);
    try {
      const named = sessionTitle((await api<{ session: { title: string } }>(page, sessionPath(id), "PATCH", { title })).session);
      show(named);
      if (s.current === id && s.sessionOnShow) host.openItem(CODING_PLUGIN_ID, id, named);
      await refreshState(page);
    } catch (error) {
      show(session ? sessionTitle(session) : before);
      if (lifetime.alive && s.current === id) status(page, { error, context: uiText.text("coding.session.name-unsaved", { title }) });
    }
  };
  const ime = createImeGuard();
  ime.bind(field, lifetime.signal);
  lifetime.listen(field, "keydown", event => {
    const pressed = event as KeyboardEvent;
    if (ime.isActive(pressed) || pressed.key !== "Enter" && pressed.key !== "Escape") return;
    event.preventDefault();
    if (pressed.key === "Enter") void save(); else close();
    button.focus();
  });
  lifetime.listen(field, "blur", () => void save());
  button.hidden = true;
  button.after(field, habit);
  if (before) host.showKept(habit, { kind: "coding_session", id, name: before });
  field.focus();
  field.select();
}

/** A press on a Skill of a round's line asks the shell's 「依据」 panel, which answers with `molis:skill-redo` (mount: `bindSkillRedo`). */
function openSkillPick(_page: Page, target: HTMLButtonElement) {
  const line = target.closest<HTMLElement>("[data-skill-round]"), box = target.getBoundingClientRect(), index = target.dataset.skillPick;
  if (!line) return;
  let picks: unknown = [];
  try { picks = JSON.parse(line.dataset.skillPicks || "[]"); } catch { picks = []; }
  document.dispatchEvent(new CustomEvent("molis:skill-pick-open", { cancelable: true, detail: { reply: "coding:" + line.dataset.skillRound, consumer: "coding",
    picks: Array.isArray(picks) ? picks : [], index: index === "" ? null : Number(index), box: { x: box.left, y: box.top, width: box.width, height: box.height } } }));
}

/**
 * 「换一个重做」 and 「这次不用技能」: the round's own task again as a new round, with exactly the Skills the person chose in the
 * panel and no automatic ones. The session's other choices (model, tools, materials) are the ones it holds now.
 */
export function bindSkillRedo(page: Page) {
  page.lifetime.listen(document, "molis:skill-redo", event => {
    const { s } = page, detail = (event as CustomEvent<{ reply?: string; named?: Array<{ ref: RoundSelection["skills"][number] }> }>).detail;
    const run = s.allRuns.find(item => "coding:" + item.ref.run_id === detail?.reply);
    if (!run || run.light || sessionSending(page)) return;
    if (!roundRequest(run)) { status(page, uiText.text("coding.turn.request-unavailable"), true); return; }
    void startFromRound(page, wayOfRole(run.frozen.role_id) ?? s.intent,
      { auto_skills: false, repeat_run_id: run.ref.run_id }, (detail.named ?? []).map(skill => skill.ref));
  });
}

async function handleEnvAction(page: Page, target: HTMLButtonElement) {
  const kind = target.dataset.codingEnvAction;
  if (kind === "retry") {
    target.disabled = true;
    try { await refreshState(page); } finally { target.disabled = false; }
    return;
  }
  if (kind === "open-browser") {
    openBrowserPanel();
    return;
  }
  if (kind === "open-files") {
    document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "files", focus: true } }));
    return;
  }
  if (kind === "open-workspace") {
    page.q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal();
  }
}

/** Opens the results panel at the points the session can go back to, on the first of the round's own. */
function openCheckpoints(page: Page, target: HTMLButtonElement) {
  const run = page.s.allRuns.find(one => one.ref.run_id === target.dataset.codingRoundRewind), section = page.q("[data-coding-checkpoints]"), fold = section.querySelector("details");
  if (page.root.dataset.codingResults !== "true") page.q("[data-coding-results-open]").click();
  if (fold) fold.open = true;
  section.scrollIntoView({ block: "start" });
  const ids = new Set((run?.turn_changes ?? []).flatMap(change => change.files.map(file => file.checkpoint_id)));
  const row = [...section.querySelectorAll<HTMLElement>("[data-coding-rewind]")].find(button => ids.has(button.dataset.codingRewind!));
  (row ?? section.querySelector<HTMLElement>("summary"))?.focus({ preventScroll: Boolean(!row) });
}

/** What a round's checks say, for the newest alone: of an earlier one later rounds have changed the files. */
const checksNow = (page: Page, run: RunView) => run === page.s.allRuns.at(-1) ? checksOf(page, run) : undefined;
/** What is left of the round goes back to the AI with the person's word to put it right, and what a check found that ran after the round had ended. */
function fixLeft(page: Page, target: HTMLButtonElement) {
  const run = page.s.allRuns.find(one => one.ref.run_id === target.dataset.codingFixRun), said = run && !run.light ? roundFixWords(checksNow(page, run), lookOf(page, run)) : undefined;
  if (said) void sendBeside(page, page.s.current, said, () => undefined, true).catch(error => status(page, { error }));
}

/** The round whose work was looked over, and the finding pressed in it. */
const lookedAt = (page: Page, target: HTMLElement) => ({ run: page.s.allRuns.find(one => one.ref.run_id === target.dataset.codingLookRun), finding: target.dataset.codingFinding ?? "" });
/** What the platform does about the look at a round's work, as the person's own act; what came of it is read with the round. */
async function onLook(page: Page, target: HTMLButtonElement, action: "look-over" | "look-stop" | "finding.settle", more: object = {}): Promise<void> {
  const { run } = lookedAt(page, target), { s } = page, id = s.current, look = run && lookOf(page, run), at = look ? s.allRuns.find(one => one.second_look === look) : action === "look-over" ? run : undefined;
  if (!run || !at || !s.runtimeId || !s.runtimeSessionId) return;
  target.disabled = true;
  let done = true;
  try { await page.host.invokeAction({ capability_id: `agent.conversation.${action}` }, { session: { runtime_id: s.runtimeId, session_id: s.runtimeSessionId }, run: action === "look-over" ? run.ref : at.ref, ...more }); }
  catch (error) { done = false; status(page, { error }); }
  finally { target.disabled = false; }
  if (!page.lifetime.alive || s.current !== id) return;
  await page.s.ports.refresh();
  // A round that has left the newest ones keeps the view it was drawn with: what was just settled in it is drawn from that.
  const settled = s.olderViews.get(at.ref.run_id)?.second_look, word = more as { readonly finding?: string; readonly waived?: boolean };
  if (done && settled && word.finding !== undefined) putLook(page, at.ref.run_id, { ...settled, findings: settled.findings.map(one => one.id === word.finding ? { ...one, stands: word.waived ? "waived" : "left" } : one) });
}
/** Opens what there is to pick, in the place of what was found. */
function pickAngles(page: Page, target: HTMLButtonElement) {
  const { run } = lookedAt(page, target);
  if (!run) return;
  page.s.picking = { run_id: run.ref.run_id, picked: new Set(PICKED_FIRST) };
  page.refs.hooks.drawRounds(page, [run]);
  page.turns.querySelector<HTMLElement>("[data-coding-angle]")?.focus();
}
function pickAngle(page: Page, target: HTMLElement) {
  const { picking } = page.s, angle = target.dataset.codingAngle as AgentLookAngle, run = page.s.allRuns.find(one => one.ref.run_id === picking?.run_id);
  if (!picking || !run) return;
  if (!picking.picked.delete(angle)) picking.picked.add(angle);
  page.refs.hooks.drawRounds(page, [run]);
}
function pickNone(page: Page) {
  const { picking } = page.s, run = page.s.allRuns.find(one => one.ref.run_id === picking?.run_id);
  page.s.picking = undefined;
  if (!run) return;
  page.refs.hooks.drawRounds(page, [run]);
  page.turns.querySelector<HTMLElement>("[data-coding-deeper]")?.focus();
}
async function lookDeeper(page: Page, target: HTMLButtonElement) {
  const { picking } = page.s;
  if (!picking?.picked.size) return;
  await onLook(page, target, "look-over", { angles: AGENT_LOOK_ANGLES.filter(angle => picking.picked.has(angle)) });
  if (page.s.picking !== picking) return;
  page.s.picking = undefined;
  page.refs.hooks.drawRounds(page, page.s.allRuns.filter(one => one.ref.run_id === picking.run_id));
}
/** One thing that was found goes back to the AI by itself. */
function fixFinding(page: Page, target: HTMLButtonElement) {
  const { run, finding } = lookedAt(page, target), said = run && !run.light ? roundFixWords(checksNow(page, run), lookOf(page, run), finding) : undefined;
  if (said) void sendBeside(page, page.s.current, said, () => undefined, true).catch(error => status(page, { error }));
}
/** The switch beside what was found is the one in the settings. */
async function setLooks(page: Page, target: HTMLElement) {
  const { s } = page, on = (target as HTMLInputElement).checked;
  s.looksWanted = on;
  try { await api(page, "/look-setting", "POST", { on }); }
  catch (error) { s.looksWanted = !on; (target as HTMLInputElement).checked = !on; status(page, { error }); }
}

export const ROUND_CLICKS: readonly ClickRule[] = [
  ["[data-coding-env-action]", handleEnvAction],
  ["[data-skill-pick]", openSkillPick],
  ["[data-coding-mcp-settings-link],[data-coding-mcp-close]", page => page.q<HTMLDialogElement>("[data-coding-mcp-dialog]").close()],
  ["[data-coding-read-check]", readOnlyCheck],
  ["[data-coding-fix-run]", fixLeft],
  ["[data-coding-finding-fix]", fixFinding],
  ["[data-coding-finding-leave]", (page, target) => onLook(page, target, "finding.settle", { finding: target.dataset.codingFinding, waived: target.dataset.codingFindingLeave === "true" })],
  ["[data-coding-look-over]", (page, target) => onLook(page, target, "look-over", target.dataset.codingLookOver ? { only: "changed" } : {})],
  ["[data-coding-look-stop]", (page, target) => onLook(page, target, "look-stop")],
  ["[data-coding-look-setting]", setLooks],
  ["[data-coding-deeper]", pickAngles],
  ["[data-coding-angle]", pickAngle],
  ["[data-coding-deeper-cancel]", pickNone],
  ["[data-coding-deeper-start]", lookDeeper],
  ["[data-coding-commit-round]", commitRound],
  ["[data-coding-method-close]", page => {
    page.q<HTMLDialogElement>("[data-coding-method-dialog]").close();
    page.refs.composer.focus();
  }],
  ["[data-coding-continue]", async (page, target) => {
    target.disabled = true;
    await continueRound(page, target.dataset.codingContinue || "");
    target.disabled = false;
  }],
  ["[data-coding-answered-go-on]", async (page, target) => {
    target.disabled = true;
    await goOnAnswered(page);
    target.disabled = false;
  }],
  ["[data-coding-recover-continue]", async (page, target) => {
    target.disabled = true;
    await recoverAndContinue(page, target.dataset.codingRecoverContinue || "");
    target.disabled = false;
  }],
  // The files as they were before the round wrote them: the points to go back to are in the results panel, each previewed first.
  ["[data-coding-round-rewind]", openCheckpoints],
  ["[data-coding-outcome-round]", (page, target) => showRound(page, target.dataset.codingOutcomeRound || "")],
  ["[data-coding-restore]", async (page, target, event) => {
    event.preventDefault(); target.disabled = true;
    try { await restore(page, target.dataset.codingRestore!); }
    finally { target.disabled = false; }
  }],
  ["[data-coding-archive]", archive],
  ["[data-coding-rename]", rename],
];
