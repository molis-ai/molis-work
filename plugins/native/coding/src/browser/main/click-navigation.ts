import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle } from "../session-title.js";
import { loadArtifacts } from "./artifacts.js";
import { openChild, openTask, showBoard } from "./board.js";
import type { ClickRule } from "./click-types.js";
import { shut } from "./composer-state.js";
import { chooseIntent } from "./configuration.js";
import { controls } from "./controls.js";
import { renderDirectory } from "./directory.js";
import { renderGoalFace } from "./goals.js";
import type { Page } from "./page.js";
import { backToTalk, closeRecord, openRecord, showRecord } from "./records.js";
import { readCurrent } from "./read.js";
import { confirmRules } from "./rules.js";
import { select, create } from "./select.js";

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
