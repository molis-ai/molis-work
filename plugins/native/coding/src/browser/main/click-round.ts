import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { roundRequest } from "../../rounds.js";
import { sessionTitle } from "../dom.js";
import { commitRound } from "./workspace.js";
import { showHome } from "./home.js";
import { wayOfRole } from "../../words.js";
import type { ClickRule } from "./helpers.js";
import { continueRound, currentSelection, recoverAndContinue, startRound } from "./configuration.js";
import { refreshState } from "./configuration.js";
import { shut } from "./helpers.js";
import { controls, followMemory, sessionSending } from "./helpers.js";
import { renderMcp } from "./helpers.js";
import type { Page } from "./page.js";
import type { RoundSelection } from "./shapes.js";
import { goOnAnswered, showRound } from "./board.js";
import { readCurrent } from "./read.js";
import { api, sessionPath, status } from "./helpers.js";
import { leaveSession } from "./select.js";
import { sendBeside } from "./composer-mount.js";


async function rerunChecks(page: Page, target: HTMLButtonElement) {
  const { s } = page;
  if (sessionSending(page)) return;
  const run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingRerunChecks);
  if (!run || run.light) return;
  const call = target.dataset.codingCheckCall;
  if (!call) { status(page, uiText.text("coding.turn.redo-unavailable"), true); return; }
  const id = s.current, modelValue = page.refs.composerModels.value();
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    await startRound(page, id, undefined, "execute", modelValue, currentSelection(page, id), { continued_from: run.ref, rerun_check: call, continuation_line: uiText.text("coding.round.card.rerun-check") });
    s.follow.resume();
    await refreshState(page);
    await readCurrent(page);
  } catch (error) {
    status(page, { error });
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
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
    const task = roundRequest(run), id = s.current;
    if (!task) { status(page, uiText.text("coding.turn.request-unavailable"), true); return; }
    (s.sendingSessions ??= new Set()).add(id); controls(page);
    void startRound(page, id, undefined, wayOfRole(run.frozen.role_id) ?? s.intent, page.refs.composerModels.value(),
      { ...currentSelection(page, id), skills: (detail.named ?? []).map(skill => skill.ref) }, { auto_skills: false, repeat_run_id: run.ref.run_id })
      .then(async () => { s.follow.resume(); await refreshState(page); await readCurrent(page); })
      .catch(error => status(page, { error }))
      .finally(() => { s.sendingSessions?.delete(id); controls(page); });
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
    document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "browser", focus: true } }));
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

/** A check run after the round had ended told the AI nothing: what it found goes with the person's word to put it right. */
function fixCheck(page: Page, target: HTMLButtonElement) {
  const { codingFixRun, codingFixCheck } = target.dataset, run = page.s.allRuns.find(one => one.ref.run_id === codingFixRun);
  const found = run?.checks?.runs.filter(one => one.check_id === codingFixCheck && one.state === "failed" && !one.gone) ?? [];
  if (!found.length) return;
  const name = found[0]!.display_name, said = found.flatMap(one => one.output?.trim() ? [one.output.trim()] : []).join("\n\n");
  void sendBeside(page, page.s.current, said ? uiText.text("coding.checks.fix-prompt", { name, said }) : uiText.text("coding.checks.fix-prompt-bare", { name }), () => undefined).catch(error => status(page, { error }));
}

export const ROUND_CLICKS: readonly ClickRule[] = [
  ["[data-coding-env-action]", handleEnvAction],
  ["[data-skill-pick]", openSkillPick],
  ["[data-coding-mcp-settings-link],[data-coding-mcp-close]", page => page.q<HTMLDialogElement>("[data-coding-mcp-dialog]").close()],
  ["[data-coding-rerun-checks]", rerunChecks],
  // Asked for in words the person sees in the conversation: which checks a project has is the AI's to find.
  ["[data-coding-run-check]", page => sendBeside(page, page.s.current, uiText.text("coding.round.run-check-prompt"), () => undefined).catch(error => status(page, { error }))],
  ["[data-coding-fix-check]", fixCheck],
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
