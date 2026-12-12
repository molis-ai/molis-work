import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { commandsClient } from "../commands.js";
import { errorMessage } from "../dom.js";
import { codingCommands } from "./commands.js";
import { refreshState } from "./configuration.js";
import { loadArchivedDirectory } from "./directory.js";
import { startRound } from "./composer.js";
import { askOverlap } from "./overlap.js";
import type { Page } from "./page.js";
import { renderPriority } from "./queued.js";
import { readCurrent } from "./read.js";
import { mountReturns } from "./returns.js";
import { api, sessionPath, status } from "./request.js";
import { select } from "./select.js";
import type { Overlap, RoundSelection } from "./shapes.js";

/** The palette and the page's shortcuts; the suggestions on the welcome wait while the composer holds words. */
function mountCommands(page: Page) {
  const { readText, host, input, lifetime, refs, s, turns } = page;
  refs.commandsUi = commandsClient({
    lifetime, translate: readText, q: page.q, input: () => input, status: s.ports.status, commands: () => codingCommands(page), current: () => s.current,
    sessions: () => s.state.sessions.map(session => ({ ...session, state_label: s.SESSION_STATE[session.state] || "" })),
    openSession: (id, title) => { host.openItem(CODING_PLUGIN_ID, id, title || ""); return select(page, id); },
  });
  lifetime.listen(input, "input", () => turns.querySelectorAll<HTMLButtonElement>("[data-coding-prompt]").forEach(button => { button.disabled = Boolean(input.value.trim()); }));
}

/** Marks the session as one other sessions working on the same files should wait for, or clears the mark. */
async function togglePriority(page: Page, button: HTMLButtonElement) {
  const id = button.dataset.session;
  if (!id) return;
  const on = button.getAttribute("aria-checked") !== "true";
  button.disabled = true;
  try {
    const result = await api<{ priority: boolean; notified: string[]; paths: string[] }>(page, sessionPath(id) + "/priority", "POST", { on });
    renderPriority(page, id, result.priority);
    status(page, !on ? uiText.text("coding.priority.cleared") : result.notified.length
      ? uiText.text("coding.priority.notified", { sessions: result.notified.map(title => uiText.text("coding.quote", { title })).join(uiText.text("coding.list.joiner")), paths: result.paths.join(uiText.text("coding.list.joiner")) }) : uiText.text("coding.priority.no-one"));
    await refreshState(page);
  } catch (error) {
    status(page, errorMessage(error), true);
  } finally {
    button.disabled = false;
  }
}

/** Starts a round for the words in the composer, once the person has said who goes first when other work names the same files. */
export async function startFromComposer(page: Page, id: string, task: string, selection: RoundSelection, intent: string, modelValue: string, command_prompt?: true) {
  // Another session already working on the same files in this directory: the person decides who goes first.
  const { overlaps } = await api<{ overlaps: Overlap[] }>(page, sessionPath(id) + "/scope-check", "POST", { task, workspace_id: selection.workspace_id });
  const choice = overlaps.length && await askOverlap(page, overlaps);
  if (choice === "cancel") { status(page, uiText.text("coding.overlap.not-sent")); return false; }
  const wait = choice === "wait" ? overlaps[0] : undefined;
  await startRound(page, id, task, intent, modelValue, selection, { command_prompt, wait_for: wait?.runtime_session_id });
  if (wait) status(page, uiText.text("coding.overlap.will-wait", { title: wait.title }));
  return true;
}

/**
 * The button that puts the session first, and the way back from the model settings: its send is the composer's own (the same
 * button a person presses), so it asks and checks what every send does.
 */
function mountSend(page: Page) {
  const { lifetime, q, s } = page;
  s.queuedKey = "";
  const priority = q<HTMLButtonElement>("[data-coding-priority]");
  // The header's ⋯ menu holds it: choosing closes the menu. A press outside and Escape close it as they close every floating
  // menu (the frame's floating-details).
  lifetime.listen(priority, "click", () => { q<HTMLDetailsElement>("[data-coding-head-more]").open = false; void togglePriority(page, priority); });
  mountReturns(page, async () => { q<HTMLButtonElement>("[data-coding-input] [data-composer-send]").click(); });
}

/**
 * Reads the session each time the page is shown; while shown, a running round is drawn from its live read (live.ts). Everything else
 * is read again when the Host says Coding's data changed: a session written by a command or a background job, a writer directory, a
 * review that ended, or a refresh the views declare (focus, which brings back models and directories changed in settings).
 */
export function mountRefresh(page: Page) {
  const { host, lifetime, refs, s } = page;
  lifetime.whenVisible(signal => {
    s.viewSignal = signal;
    void refreshState(page).then(() => { lifetime.assertCurrent(signal); return readCurrent(page); }).catch(error => { if (!signal.aborted) status(page, errorMessage(error), true); });
    return () => { s.liveTicket++; s.liveRun = ""; };
  });
  const off = host.onRefresh?.(async ({ target, signal }) => {
    if (!lifetime.visible) return;
    const subjects = target?.subjects;
    try {
      await Promise.all([refreshState(page), loadArchivedDirectory(page, "again"), refs.writerDirectories.refresh(), refs.integrations.refreshReviews()]);
      lifetime.assertCurrent(signal);
      // A notice naming only other sessions leaves the open one as it is.
      if (s.current && (!subjects || subjects.some(subject => subject.kind !== "coding_session" || subject.id === s.current))) await readCurrent(page);
    } catch (error) { if (!signal.aborted) status(page, errorMessage(error), true); }
  });
  if (off) lifetime.own(off);
}

/** The composer's side: the commands and shortcuts, the priority button and the way back from the model settings. */
export function mountComposer(page: Page) {
  mountCommands(page);
  mountSend(page);
}
