import { ROUND_CLICKS } from "./click-round.js";
import { controls, status, api, shut, confirmRules, memoryOf, sessionPath, type ClickRule } from "./helpers.js";
import type { Page } from "./page.js";
import { showFailure, sessionTitle } from "../dom.js";
import { loadGoals, openGoals, renderGoalPreview, loadArtifacts, renderGoalFace, readCheckpoints, readRecovery, renderArtifacts, closeProgress, openProgress } from "./goals.js";
import type { GoalChoice } from "./shapes.js";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openChild, openTask, showBoard } from "./board.js";
import { readCurrent } from "./read.js";
import { chooseIntent } from "./configuration.js";
import { renderDirectory } from "./workspace.js";
import { backToTalk, closeRecord, openRecord, showRecord } from "./records.js";
import { select, create } from "./select.js";
import { closeReport, loadReportOutput, showReport } from "./report.js";
import type { CardNode } from "../actions.js";

// Merged from browser/main/click-goals.ts
/** Marks the goal row that is chosen (none: no row). */
function markChosen(root: ParentNode, goalId: string | null) {
  root.querySelectorAll<HTMLElement>("[data-coding-goal-id]").forEach(node => {
    const on = node.dataset.codingGoalId === goalId;
    node.classList.toggle("is-selected", on);
    node.setAttribute("aria-pressed", String(on));
  });
}

export const GOAL_CLICKS: readonly ClickRule[] = [
  ["[data-coding-goal-open],[data-coding-goal-face-open]", page => openGoals(page)],
  ["[data-coding-goal-close]", page => {
    const { q, s } = page;
    if (s.goalSaving) return;
    s.goalTicket++;
    s.goalReading++;
    q<HTMLDialogElement>("[data-coding-goal-dialog]").close();
  }],
  ["[data-coding-goal-none]", page => {
    const { q, s } = page;
    if (s.goalSaving) return;
    s.goalReading++;
    s.goalChoice = null;
    renderGoalPreview(page);
    markChosen(q("[data-coding-goal-list]"), null);
    q<HTMLButtonElement>("[data-coding-goal-save]").disabled = false;
    q("[data-coding-goal-error]").textContent = "";
  }],
  ["[data-coding-goal-more]", async (page, target) => {
    target.disabled = true;
    try {
      await loadGoals(page, page.s.goalTicket);
    } finally {
      target.disabled = false;
    }
  }],
  ["[data-coding-goal-id]", async (page, target) => {
    const { lifetime, q, s } = page;
    if (s.goalSaving) return;
    const ticket = s.goalTicket, reading = ++s.goalReading, id = target.dataset.codingGoalId || "";
    q<HTMLButtonElement>("[data-coding-goal-save]").disabled = true;
    q("[data-coding-goal-error]").textContent = "";
    try {
      const value = await api<GoalChoice>(page, "/goals/" + encodeURIComponent(id));
      if (ticket !== s.goalTicket || reading !== s.goalReading) return;
      s.goalChoice = value;
      renderGoalPreview(page);
      markChosen(q("[data-coding-goal-list]"), id);
      q<HTMLButtonElement>("[data-coding-goal-save]").disabled = false;
    } catch (error) {
      if (!lifetime.alive) return;
      if (ticket === s.goalTicket && reading === s.goalReading) showFailure(q("[data-coding-goal-error]"), error);
    }
  }],
];

// Merged from browser/main/click-navigation.ts
/** Brings a face to the directory column: each face shows its own panel; under the files face the embedded Git shows its changes too. */
async function openFace(page: Page, target: HTMLButtonElement) {
  const { directory, host } = page, face = target.dataset.codingFace || "";
  host.onDirectoryFace?.(face);
  directory.dataset.codingCurrentFace = face;
  directory.querySelector<HTMLElement>("[data-coding-artifact-directory]")!.hidden = face !== "artifacts";
  directory.querySelector<HTMLElement>("[data-coding-goal-face]")!.hidden = face !== "goals";
  page.refs.filesFace.show(face === "files");
  directory.querySelectorAll("[data-coding-face]").forEach(button => button.setAttribute("aria-pressed", String(button === target)));
  directory.querySelector(".mw-dir__label")!.textContent = face === "goals" ? uiText.text("coding.face.goals") : face === "artifacts" ? uiText.text("coding.face.artifacts") : face === "files" ? uiText.text("coding.face.files") : uiText.text("coding.face.sessions");
  if (face === "goals") renderGoalFace(page);
  if (face === "artifacts") await loadArtifacts(page);
}

/** A suggestion on the welcome fills the composer, in the way of working it names. */
function usePrompt(page: Page, target: HTMLButtonElement) {
  const { input, s } = page;
  if (input.value.trim() || shut(page)) return;
  const wanted = s.intents.find(option => option.value === target.dataset.codingPromptIntent && !option.disabled);
  if (wanted) chooseIntent(page, wanted.value);
  input.value = target.dataset.codingPrompt || "";
  window.molisFit?.(input);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/**
 * The projected rows work before the full directory read arrives. ⌘/Ctrl- and middle-click never get here: the shell opens the session in a
 * tab behind (the manifest's `record_row`); beside this pane one is opened from 工作区与目标, or from its tab's own menu.
 */
async function openSession(page: Page, target: HTMLButtonElement, event: MouseEvent) {
  const { host, s } = page;
  event.preventDefault();
  const id = target.dataset.codingSession || "", session = s.state.sessions.find(item => item.session_id === id);
  const title = session ? sessionTitle(session) : (target.querySelector(".coding-session-title,strong,.mw-dir-row__title")?.textContent || "").trim();
  host.openItem(CODING_PLUGIN_ID, id, title);
  await select(page, id);
}

/** Starts a session (or reuses an untouched one) and puts the cursor in the composer. */
async function startSession(page: Page, target: HTMLButtonElement, event: MouseEvent) {
  const { input, s } = page;
  event.preventDefault();
  target.disabled = s.creating = true;
  controls(page);
  try {
    await create(page);
  } finally {
    target.disabled = s.creating = false;
    controls(page);
  }
  input.focus();
}

export const NAVIGATION_CLICKS: readonly ClickRule[] = [
  ["[data-coding-search-toggle]", (page, target) => {
    const query = page.directory.querySelector<HTMLElement>("[data-coding-query]")!;
    query.hidden = !query.hidden;
    target.setAttribute("aria-expanded", String(!query.hidden));
    if (!query.hidden) page.directory.querySelector<HTMLElement>("[data-coding-search]")?.focus();
  }],
  ["[data-coding-workspace-open]", page => page.q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal()],
  ["[data-coding-workspace-close]", page => page.q<HTMLDialogElement>("[data-coding-workspace-dialog]").close()],
  ["[data-coding-rules-close]", page => page.q<HTMLDialogElement>("[data-coding-rules-dialog]").close()],
  ["[data-coding-rules-confirm]", (page, target) => void confirmRules(page, target)],
  // Going to project settings leaves the menu: it closes as the link is followed, so the person does not come back to it still open.
  ["[data-coding-rules-settings-link]", page => page.q<HTMLDialogElement>("[data-coding-rules-dialog]").close()],
  ["[data-coding-results-open]", page => {
    const { q, root } = page;
    root.dataset.codingResults = root.dataset.codingResults === "true" ? "false" : "true";
    if (root.dataset.codingResults === "true") {
      q("[data-coding-results-close]").focus({ preventScroll: true });
      void readCurrent(page);
    }
  }],
  ["[data-coding-results-close]", page => {
    page.root.dataset.codingResults = "false";
    page.q("[data-coding-results-open]").focus({ preventScroll: true });
  }],
  ["[data-coding-directory-back]", page => {
    page.root.dataset.codingDetail = "false";
    (page.directory.querySelector<HTMLElement>("[aria-current=true]") || page.directory.querySelector<HTMLElement>("[data-coding-new]"))?.focus({ preventScroll: true });
  }],
  ["[data-coding-prompt]", usePrompt],
  ["[data-coding-new]", startSession],
  ["[data-coding-session]", openSession],
  ["[data-coding-open-beside]", page => page.host.openBeside?.(CODING_PLUGIN_ID)],
  ["[data-coding-filter]", (page, target) => {
    page.directory.querySelectorAll("[data-coding-filter]").forEach(item => item.setAttribute("aria-pressed", String(item === target)));
    renderDirectory(page);
  }],
  // What this session was given and noted is the platform's block beside it.
  ["[data-coding-memory-open]", ({ host, s }) => { if (s.current) host.messages.send({ type: "molis:side-open", tab: "memory", focus: true,
    target: memoryOf(host, s.current) }); }],
  ["[data-coding-face]", openFace],
  ["[data-tasks-glance]", showBoard],
  ["[data-coding-record-path] [data-record-tab]", page => backToTalk(page)],
  ["[data-coding-records] [data-record-tab]", (page, target) => showRecord(page, target.dataset.recordTab!)],
  ["[data-coding-record-close]", (page, target) => closeRecord(page, target.dataset.codingRecordClose!)],
  ["[data-coding-record-task]", (page, target) => openTask(page, target.dataset.codingRecordTask!)],
  ["[data-run] [data-coding-child-conversation]", (page, target) => openChild(page, target.closest<HTMLElement>("[data-run]")!.dataset.run!, target.dataset.codingChildConversation!)],
  ["[data-coding-plan-record]", (page, target) => openRecord(page, { kind: "plan", run: target.dataset.codingPlanRecord! }, target.dataset.title!)],
  ["[data-coding-goal-face-visit]", (page, target) => {
    const surface = page.host.surfaceFor?.("goal");
    if (target.dataset.goalId && surface) page.host.openItem(surface, target.dataset.goalId, target.dataset.goalTitle || "");
  }],
  ["[data-coding-latest]", (page, target) => {
    page.s.follow.toLatest();
    target.hidden = true;
  }],
];

// Merged from browser/main/click-recovery.ts
/** Ends an interrupted round the Host listed (it checks the version the person saw). */
async function recover(page: Page, target: HTMLButtonElement) {
  const { q, s } = page;
  if (s.recoveryBusy || target.disabled) return;
  const id = s.current, ticket = s.generation;
  s.recoveryBusy = true;
  q("[data-coding-recovery]").querySelectorAll("button").forEach(button => { button.disabled = true; });
  try {
    await api(page, sessionPath(id, target.dataset.codingRecover) + "/recover", "POST", { expected_version: Number(target.dataset.version) });
    if (s.current === id && s.generation === ticket) {
      status(page, uiText.text("coding.recovery.ended"));
      await readCurrent(page);
    }
  } catch (error) {
    if (s.current === id && s.generation === ticket) status(page, { error, context: uiText.text("coding.recovery.end-failed") });
  } finally {
    if (s.current === id && s.generation === ticket) {
      s.recoveryBusy = false;
      if (s.recovery) await readRecovery(page);
      controls(page);
    }
  }
}

/** Previews rewinding to a checkpoint: a rewind is the person's own reviewed file change, not a round. */
async function rewind(page: Page, target: HTMLButtonElement) {
  const { lifetime, s } = page, id = s.current, ticket = s.generation;
  s.checkpointBusy = true;
  controls(page);
  try {
    const intent = ["edit", "execute"].includes(s.intent) ? s.intent : "edit";
    await api(page, sessionPath(id) + "/checkpoints/" + encodeURIComponent(target.dataset.codingRewind || "") + "/rewind", "POST", { intent });
    if (s.current === id && s.generation === ticket) {
      status(page, uiText.text("coding.checkpoints.preview-ready"));
      await readCurrent(page);
    }
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.current === id && s.generation === ticket) {
      s.checkpointBusy = false;
      throw error;
    }
  } finally {
    controls(page);
  }
}

export const RECOVERY_CLICKS: readonly ClickRule[] = [
  ["[data-coding-recovery-refresh]", page => readRecovery(page)],
  ["[data-coding-recover]", recover],
  ["[data-coding-checkpoints-refresh]", page => readCheckpoints(page)],
  ["[data-coding-rewind]", rewind],
];

// Merged from browser/main/click-report.ts
/** Makes the saved report the session's output; reads the state again when it cannot. */
async function setReportOutput(page: Page, target: HTMLButtonElement) {
  const { lifetime, q, s } = page;
  if (!s.reportRun || target.disabled) return;
  const id = s.current, runId = s.reportRun, ticket = s.reportTicket;
  if (!s.reportOutput) {
    await loadReportOutput(page, id, runId, ticket);
    return;
  }
  target.disabled = true;
  try {
    await api(page, sessionPath(id, runId) + "/report/output", "POST");
    await loadReportOutput(page, id, runId, ticket);
  } catch (error) {
    if (!lifetime.alive) return;
    if (ticket === s.reportTicket && id === s.current) {
      await loadReportOutput(page, id, runId, ticket);
      if (ticket === s.reportTicket) showFailure(q("[data-coding-report-output-status]"), error, uiText.text("coding.report.output-reread"));
    }
  }
}

export const REPORT_CLICKS: readonly ClickRule[] = [
  ["[data-coding-artifact-refresh]", page => loadArtifacts(page)],
  ["[data-coding-artifact]", (page, target, event) => {
    event.preventDefault();
    page.host.openItem(CODING_PLUGIN_ID, "/artifacts/versions/" + target.dataset.codingArtifact, target.querySelector("strong")?.textContent || "");
  }],
  ["[data-coding-report-open]", async (page, target) => {
    const { s } = page, runId = target.dataset.codingReportOpen || "";
    s.reportItem = "";
    s.changeItem = "";
    renderArtifacts(page);
    const menu = target.closest<HTMLElement>("#coding-round-menu");
    s.reportTrigger = menu
      ? page.root.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(menu.id)}"]`)
        ?? (runId ? page.turns.querySelector<HTMLElement>(`[data-coding-round-more="${CSS.escape(runId)}"]`) : null)
        ?? target
      : target;
    await showReport(page, runId);
  }],
  ["[data-coding-report-close]", page => {
    const { host, s } = page, fromArtifact = s.reportItem;
    s.reportItem = "";
    closeReport(page, true);
    if (fromArtifact) host.openItem(CODING_PLUGIN_ID, s.current, sessionTitle(s.state.sessions.find(item => item.session_id === s.current)));
  }],
  ["[data-coding-report-progress],[data-coding-progress-refresh]", page => openProgress(page)],
  ["[data-coding-progress-close]", page => closeProgress(page)],
  ["[data-coding-progress-goal]", page => {
    const { host, s } = page, goal = s.progressView?.preview?.report_goal;
    if (!goal || s.progressSaving) return;
    const surface = host.surfaceFor?.("goal");
    if (!surface) return;
    closeProgress(page);
    host.openItem(surface, goal.goal_id, goal.title);
  }],
  ["[data-coding-report-output]", setReportOutput],
  ["[data-coding-report-save]", page => {
    const { s } = page;
    if (s.reportRun && !s.reportSaving) return showReport(page, s.reportRun, true);
  }],
];

// Merged from browser/main/click-steps.ts
/** The id of the question a form was drawn for (its key is `[run, question, revision]`). */
const questionOf = (form: HTMLElement): string => String(JSON.parse(form.dataset.questionKey || "[]")[1]);

/** The control a next step names: an option and its question's submit, a round card's run button, or a control by selector. */
function stepControl(page: Page, id: string) {
  const { turns } = page;
  const form = [...turns.querySelectorAll<HTMLElement>("[data-coding-question]")].find(node => (id + ":").startsWith("question:" + questionOf(node) + ":"));
  const rest = form ? id.slice(10 + questionOf(form).length) : "", cut = rest.indexOf(":");
  const option = cut > 0 && form ? form.querySelector<HTMLButtonElement>('[data-ix-field="' + rest.slice(0, cut) + '"] [data-ix-option="' + CSS.escape(rest.slice(cut + 1)) + '"]') : null;
  const card = id.startsWith("card:") ? turns.querySelector<CardNode>('[data-card="' + CSS.escape(id.split(":")[1] || "") + '"]') : null;
  let control: HTMLButtonElement | null = null;
  if (form) control = option && !option.disabled ? form.querySelector<HTMLButtonElement>("[type=submit]") : null;
  else if (card) control = id.endsWith(":run") && card.ixBase === JSON.stringify(card.ix?.read()) ? card.querySelector<HTMLButtonElement>('[data-ix-action="run"]') : null;
  else if (id.startsWith("[")) control = turns.querySelector<HTMLButtonElement>(id);
  return { form, card, option, control, first: form?.querySelector<HTMLElement>("[data-ix-focus]") };
}

/** A next step presses the control it names on screen (FLOW-01); when it cannot, it takes the person to it. */
export function pressNextStep(page: Page, id: string) {
  const { form, card, option, control, first } = stepControl(page, id);
  (form || card)?.scrollIntoView({ block: "nearest" });
  if (!control) (card || first?.querySelector<HTMLElement>("[aria-checked=true]") || first?.querySelector<HTMLElement>("button:not(:disabled)") || first)?.focus();
  if (control && !control.disabled) {
    option?.click();
    control.click();
  }
}

/** Every control the page's markup marks by an attribute; one control matches at most one rule. */
const RULES: readonly ClickRule[] = [...REPORT_CLICKS, ...GOAL_CLICKS, ...RECOVERY_CLICKS, ...ROUND_CLICKS, ...NAVIGATION_CLICKS];

/** One click anywhere on the page: a next step presses the control it names, otherwise the control's rule runs. */
export async function onClick(page: Page, event: MouseEvent) {
  const target = (event.target as Element | null)?.closest<HTMLButtonElement>("button,a");
  if (!target) return;
  try {
    if (target.dataset.ixStepId) {
      pressNextStep(page, target.dataset.ixStepId);
      return;
    }
    const rule = RULES.find(([selector]) => target.matches(selector));
    if (rule) await rule[1](page, target, event);
  } catch (error) {
    status(page, { error });
    controls(page);
  }
}
