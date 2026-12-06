import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { requestText } from "../../continuation.js";
import { sessionTitle } from "../session-title.js";
import { showRoundDetails } from "../../timeline.js";
import { directoryStatus, loadArchivedDirectory, renderDirectory } from "./directory.js";
import { errorMessage } from "../dom.js";
import { commitRound } from "./click-commit.js";
import type { ClickRule } from "./click-types.js";
import { continueRound, currentSelection, recoverAndContinue, startRound } from "./composer.js";
import { chooseIntent, refreshState } from "./configuration.js";
import { shut } from "./composer-state.js";
import { controls } from "./controls.js";
import { renderGoalFace } from "./goals.js";
import { renderMcp } from "./methods.js";
import type { Page } from "./page.js";
import type { RoundSelection } from "./shapes.js";
import { readCurrent } from "./read.js";
import { api, sessionPath, status } from "./request.js";
import { leaveSession } from "./select.js";

const INTENT_BY_ROLE: Readonly<Record<string, string>> = { builder: "execute", writer: "edit", reader: "discuss", reviewer: "review", planner: "plan", coordinator: "collaborate" };

/** A round that only announced its next step goes on when the person asks, with the same way of working. */
async function nudge(page: Page, target: HTMLButtonElement) {
  const { s } = page;
  if (s.sending) return;
  const run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingNudge);
  if (!run || run.light) return;
  const said = [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text.trim() || "", asked = requestText(run.turns.find(turn => turn.kind === "user")?.text || "");
  const intent = INTENT_BY_ROLE[run.frozen.role_id] || s.intent, id = s.current, modelValue = page.refs.composerModels.value();
  s.sending = true;
  controls(page);
  try {
    await startRound(page, id, uiText.text("coding.round.nudge-prompt", { said, task: asked }), intent, modelValue, currentSelection(page, id), { continued_from: run.ref });
    status(page, uiText.text("coding.run.nudged"));
    s.follow.resume();
    await refreshState(page);
    await readCurrent(page);
  } catch (error) {
    status(page, errorMessage(error), true);
  } finally {
    s.sending = false;
    controls(page);
  }
}

async function rerunChecks(page: Page, target: HTMLButtonElement) {
  const { s } = page;
  if (s.sending) return;
  const run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingRerunChecks);
  if (!run || run.light) return;
  const lastCmd = [...run.activity].reverse().find(item => (item.name === "run-command" || item.name === "start-command") && item.target);
  const command = lastCmd?.target || "npm test";
  const intent = INTENT_BY_ROLE[run.frozen.role_id] || s.intent;
  const id = s.current, modelValue = page.refs.composerModels.value();
  s.sending = true;
  controls(page);
  try {
    await startRound(page, id, uiText.text("coding.round.rerun-prompt", { command }), intent === "discuss" ? "execute" : intent, modelValue, currentSelection(page, id), { continued_from: run.ref });
    s.follow.resume();
    await refreshState(page);
    await readCurrent(page);
  } catch (error) {
    status(page, errorMessage(error), true);
  } finally {
    s.sending = false;
    controls(page);
  }
}

/** The tool choice dialog opens on the session's own choices, read fresh from the Host's list. */
export async function openMcp(page: Page) {
  const { q, s } = page, id = s.current;
  await refreshState(page);
  if (s.current !== id || shut(page)) return;
  s.mcpChoices = [...structuredClone(s.mcpSelections.get(s.current) || [])];
  s.mcpSourceChoices = [...structuredClone(s.mcpSourceSelections.get(s.current) || [])];
  renderMcp(page);
  q("[data-coding-mcp-error]").textContent = "";
  q<HTMLDialogElement>("[data-coding-mcp-dialog]").showModal();
}

/** Brings an archived session back into the active list. */
async function restore(page: Page, id: string) {
  directoryStatus(page, "");
  try {
    await api(page, sessionPath(id), "PATCH", { archive: false });
    if (page.s.archivedDirectory) page.s.archivedDirectory.rows = page.s.archivedDirectory.rows.filter(row => row.session_id !== id);
    await refreshState(page); directoryStatus(page, uiText.text("coding.session.restored")); status(page, uiText.text("coding.session.restored"));
  } catch (error) { directoryStatus(page, errorMessage(error)); throw error; }
}

/** Archives the session right away; the page goes back to the list and the toast offers it back (BP coding archive without confirm). */
async function archive(page: Page, target: HTMLButtonElement) {
  const { host, lifetime, root, s } = page, { changeReview, draft, taskboard } = page.refs;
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
      root.dataset.codingDetail = "false";
      s.sessionOnShow = false;
      taskboard.loading("");
      renderGoalFace(page);
    }
    await refreshState(page);
    if (lifetime.alive) host.showToast(uiText.text("coding.session.archived"), { undo: () => { if (lifetime.alive) void restore(page, id).catch(() => undefined); } });
  } finally {
    target.disabled = false;
  }
}

/** The title becomes a field: Enter saves the name, Escape puts the old one back. */
function rename(page: Page) {
  const { host, lifetime, q, s } = page, title = q("[data-coding-title]");
  if (!s.current || title.querySelector("input")) return;
  const field = document.createElement("input");
  field.className = "mw-input";
  field.value = title.textContent || "";
  field.setAttribute("aria-label", uiText.text("coding.session.name"));
  title.replaceChildren(field);
  field.focus();
  field.select();
  const save = async () => {
    const id = s.current, result = await api<{ session: { title: string } }>(page, sessionPath(id), "PATCH", { title: field.value });
    title.textContent = sessionTitle(result.session.title);
    await refreshState(page);
    host.openItem("coding", id, sessionTitle(result.session.title));
    status(page, uiText.text("coding.session.name-saved"));
  };
  lifetime.listen(field, "keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter") {
      event.preventDefault();
      void save().catch(error => status(page, errorMessage(error), true));
    }
    if (key === "Escape") title.textContent = sessionTitle(s.state.sessions.find(item => item.session_id === s.current)?.title) || "";
  });
  status(page, uiText.text("coding.session.rename-hint"));
}

/** A press on a Skill of a round's line asks the shell's 「依据」 panel, which answers with `molis:skill-redo` (mount: `bindSkillRedo`). */
function openSkillPick(_page: Page, target: HTMLButtonElement) {
  const line = target.closest<HTMLElement>("[data-skill-round]"), box = target.getBoundingClientRect(), index = target.dataset.skillPick;
  if (!line) return;
  document.dispatchEvent(new CustomEvent("molis:skill-pick-open", { cancelable: true, detail: { reply: "coding:" + line.dataset.skillRound, consumer: "coding",
    picks: JSON.parse(line.dataset.skillPicks || "[]"), index: index === "" ? null : Number(index), box: { x: box.left, y: box.top, width: box.width, height: box.height } } }));
}

/**
 * 「换一个重做」 and 「这次不用技能」: the round's own task again as a new round, with exactly the Skills the person chose in the
 * panel and no automatic ones. The session's other choices (model, tools, materials) are the ones it holds now.
 */
export function bindSkillRedo(page: Page) {
  page.lifetime.listen(document, "molis:skill-redo", event => {
    const { s } = page, detail = (event as CustomEvent<{ reply?: string; named?: Array<{ ref: RoundSelection["skills"][number] }> }>).detail;
    const run = s.allRuns.find(item => "coding:" + item.ref.run_id === detail?.reply);
    if (!run || run.light || s.sending) return;
    const task = requestText(run.turns.find(turn => turn.kind === "user")?.text || ""), id = s.current;
    if (!task) return;
    s.sending = true; controls(page);
    void startRound(page, id, task, INTENT_BY_ROLE[run.frozen.role_id] || s.intent, page.refs.composerModels.value(),
      { ...currentSelection(page, id), skills: (detail.named ?? []).map(skill => skill.ref) }, { auto_skills: false })
      .then(async () => { s.follow.resume(); await refreshState(page); await readCurrent(page); })
      .catch(error => status(page, errorMessage(error), true))
      .finally(() => { s.sending = false; controls(page); });
  });
}

async function handleEnvAction(page: Page, target: HTMLButtonElement) {
  const kind = target.dataset.codingEnvAction;
  if (kind === "retry") {
    target.disabled = true;
    try { await refreshState(page); } finally { target.disabled = false; }
    return;
  }
  if (kind === "open-files") {
    const files = page.q<HTMLButtonElement>("[data-coding-face=files]");
    if (!files.checkVisibility()) page.root.dataset.codingDetail = "false";
    files.click();
    files.focus({ preventScroll: true });
    return;
  }
  if (kind === "open-workspace") {
    page.q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal();
    return;
  }
  if (shut(page)) return;
  const wanted = page.s.intents.find(option => option.value === "execute" && !option.disabled);
  if (wanted) chooseIntent(page, wanted.value);
  const prompt = kind === "install-deps"
    ? uiText.text("coding.env.action.install-deps-prompt", { manifest: target.dataset.manifest || "npm" })
    : uiText.text("coding.env.action.run-baseline-prompt", { command: target.dataset.command || "npm test" });
  const existing = page.input.value.trim();
  page.input.value = existing ? existing + "\n" + prompt : prompt;
  window.molisFit?.(page.input);
  page.input.dispatchEvent(new Event("input", { bubbles: true }));
  page.input.focus();
  page.input.setSelectionRange(page.input.value.length, page.input.value.length);
}

export const ROUND_CLICKS: readonly ClickRule[] = [
  ["[data-coding-env-action]", handleEnvAction],
  ["[data-skill-pick]", openSkillPick],
  ["[data-coding-mcp-settings-link],[data-coding-mcp-close]", page => page.q<HTMLDialogElement>("[data-coding-mcp-dialog]").close()],
  ["[data-coding-nudge]", nudge],
  ["[data-coding-rerun-checks]", rerunChecks],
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
  ["[data-coding-recover-continue]", async (page, target) => {
    target.disabled = true;
    await recoverAndContinue(page, target.dataset.codingRecoverContinue || "");
    target.disabled = false;
  }],
  // A round's own details open under its line; its footer remembers it, so the next draw of the round leaves them open.
  ["[data-coding-run-more]", (_page, target) => {
    const footer = target.closest<HTMLElement>(".coding-run-footer");
    if (footer) showRoundDetails(footer, footer.dataset.more !== "open");
  }],
  ["[data-coding-archived]", async (page, target) => {
    target.disabled = true;
    try {
      if (page.s.archivedDirectory) { page.s.archivedDirectory = undefined; renderDirectory(page); }
      else await loadArchivedDirectory(page);
    } finally { target.disabled = false; }
  }],
  ["[data-coding-archived-more]", page => loadArchivedDirectory(page, "more")],
  ["[data-coding-restore]", async (page, target, event) => {
    event.preventDefault(); target.disabled = true;
    try { await restore(page, target.dataset.codingRestore!); }
    finally { target.disabled = false; }
  }],
  ["[data-coding-archive]", archive],
  ["[data-coding-rename]", rename],
];
