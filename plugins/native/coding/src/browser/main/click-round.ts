import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fixWords } from "../../round-checks.js";
import { roundRequest } from "../../rounds.js";
import { sessionTitle } from "../dom.js";
import { commitRound } from "./workspace.js";
import { renderHome, showHome } from "./home.js";
import { wayOfRole } from "../../words.js";
import type { ClickRule } from "./helpers.js";
import { continueRound, currentSelection, recoverAndContinue, startRound } from "./configuration.js";
import { noteSessionChange, refreshState } from "./configuration.js";
import { shut } from "./helpers.js";
import { controls, followMemory, sessionSending } from "./helpers.js";
import { renderMcp } from "./helpers.js";
import type { Page } from "./page.js";
import type { RoundSelection, SessionRecord } from "./shapes.js";
import { goOnAnswered, showRound } from "./board.js";
import { readCurrent, tellAssistant } from "./read.js";
import { api, sessionPath, status } from "./helpers.js";
import { leaveSession } from "./select.js";
import { roundChecks } from "../../round-checks.js";


async function readOnlyCheck(page: Page, target: HTMLButtonElement) {
  const { s } = page;
  if (sessionSending(page)) return;
  const run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingRerunChecks);
  const call = target.dataset.codingCheckCall;
  const current = run && !run.light ? roundChecks(run) : undefined;
  if (!run || !current || (call === undefined ? !current.none || run.ref.run_id !== s.lastRun?.ref.run_id : current.rerun !== call)) {
    status(page, uiText.text("coding.round.card.check-changed"), true);
    return;
  }
  const id = s.current, modelValue = page.refs.composerModels.value();
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    await startRound(page, id, undefined, "discuss", modelValue, currentSelection(page, id), {
      continued_from: run.ref, ...(call ? { rerun_check: call } : { project_check: true }),
    });
    if (s.current !== id || !page.lifetime.alive) return;
    s.follow.resume();
    await refreshState(page);
    if (s.current === id) await readCurrent(page);
  } catch (error) {
    if (s.current === id) status(page, { error });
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

/** The write already returned the session. The lists can follow it even if their next read fails. */
async function moveSession(page: Page, id: string, archive: boolean) {
  const { s } = page;
  const { session } = await api<{ session: SessionRecord }>(page, sessionPath(id), "PATCH", { archive });
  noteSessionChange(page, session);
  if (s.archived) {
    const others = s.archived.rows.filter(row => row.session_id !== id);
    // A read already under way holds the previous object and cannot put a restored row back.
    s.archived = { ...s.archived, loading: false, rows: archive ? [session, ...others] : others };
  }
  renderHome(page);
}

async function refreshList(page: Page, id: string, archived: boolean) {
  const { s, lifetime } = page;
  const stillApplies = () => lifetime.alive && (!s.sessionOnShow || s.current === id)
    && s.state.sessions.some(row => row.session_id === id) !== archived;
  try {
    await refreshState(page);
    if (!archived && stillApplies()) status(page, uiText.text("coding.session.restored"));
  } catch (error) {
    if (stillApplies()) status(page, { error, context: archived ? uiText.text("coding.session.archive-refresh-failed") : uiText.text("coding.session.restore-refresh-failed") });
  }
}

/** Brings an archived session back into the active list. */
async function restore(page: Page, id: string) {
  await moveSession(page, id, false);
  await refreshList(page, id, false);
}

/** Archives the session right away; the page goes back to the list and the toast offers it back (BP coding archive without confirm). */
async function archive(page: Page, target: HTMLButtonElement) {
  const { host, lifetime, s } = page, { changeReview, draft } = page.refs;
  const id = s.current;
  if (!id) return;
  target.disabled = true;
  try {
    await moveSession(page, id, true);
    if (s.current === id) {
      if (changeReview.active()) changeReview.close();
      leaveSession(page, false);
      draft.release();
      s.generation++;
      s.current = "";
      followMemory(page);
      host.openPlugin?.(CODING_PLUGIN_ID);
      showHome(page);
    }
    let undone = false;
    if (lifetime.alive) host.showToast(uiText.text("coding.session.archived"), { undo: () => {
      if (!lifetime.alive || undone || s.state.sessions.some(row => row.session_id === id)) return;
      undone = true;
      void restore(page, id).catch(error => status(page, { error }));
    } });
    await refreshList(page, id, true);
  } finally {
    target.disabled = false;
  }
}

/** The title becomes a field: Enter, or going on elsewhere, keeps what was written; Escape puts the old name back. */
function rename(page: Page, button: HTMLButtonElement) {
  const { host, lifetime, q, s } = page, id = s.current, session = s.state.sessions.find(item => item.session_id === id);
  if (!id) return;
  const field = document.createElement("input"), before = session?.untitled ? "" : session?.title ?? (s.read?.id === id ? s.read.title : "");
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
    const shown = q("[data-coding-title]");
    if (s.current === id) shown.textContent = title;
    let saved = false;
    try {
      const { session: written } = await api<{ session: SessionRecord }>(page, sessionPath(id), "PATCH", { title });
      if (!lifetime.alive) return;
      saved = true;
      const known = s.state.sessions.find(item => item.session_id === id);
      if (known && known.updated_at > written.updated_at) return;
      const named = sessionTitle(written);
      s.state.sessions = s.state.sessions.map(item => item.session_id === id
        ? { ...item, title: written.title, untitled: written.untitled, updated_at: written.updated_at } : item);
      if (s.current === id) {
        shown.textContent = named;
        if (s.read?.id === id) { s.read = { ...s.read, title: named }; tellAssistant(page); }
        if (s.sessionOnShow) host.openItem(CODING_PLUGIN_ID, id, named);
      }
      renderHome(page);
      await refreshState(page);
    } catch (error) {
      if (!lifetime.alive || s.current !== id) return;
      if (!saved && shown.textContent === title) shown.textContent = sessionTitle(s.state.sessions.find(item => item.session_id === id)) || before;
      status(page, { error, context: saved ? uiText.text("coding.session.name-refresh-failed") : uiText.text("coding.session.name-unsaved", { title }) });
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
  const { codingFixRun, codingFixCheck = "" } = target.dataset, said = fixWords(page.s.allRuns.find(one => one.ref.run_id === codingFixRun)?.checks?.runs ?? [], codingFixCheck);
  if (said) void sendBeside(page, page.s.current, said, () => undefined).catch(error => status(page, { error }));
}

export const ROUND_CLICKS: readonly ClickRule[] = [
  ["[data-coding-env-action]", handleEnvAction],
  ["[data-skill-pick]", openSkillPick],
  ["[data-coding-mcp-settings-link],[data-coding-mcp-close]", page => page.q<HTMLDialogElement>("[data-coding-mcp-dialog]").close()],
  ["[data-coding-rerun-checks]", readOnlyCheck],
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
