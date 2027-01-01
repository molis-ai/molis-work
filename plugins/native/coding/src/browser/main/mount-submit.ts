import { CODING_PLUGIN_ID } from "../../contract.js";
import { listArg, t as uiText, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { commandsClient, type Command as CommandItem } from "../draft.js";
import { refreshState, startRound, mountReturns, chooseIntent } from "./configuration.js";
import { holdExamples, newTalk, refreshFold } from "./home.js";
import { codingWayName } from "../../words.js";
import { askBeside } from "./aside.js";
import { openExport } from "./export-talk.js";
import { askOverlap, canExport, canFork, fork } from "./forks.js";
import { stopLive, renderPriority, readCurrent } from "./read.js";
import { stopBoard } from "./board.js";
import type { Page } from "./page.js";
import { api, sessionPath, status, roundActive, sessionSending, shut, counts, openMaterials, openMethods, openRoundSettings, roundSettingsHint } from "./helpers.js";
import { select } from "./select.js";
import { promptCommands } from "./prompt-commands.js";
import type { Overlap, RoundSelection } from "./shapes.js";

/** The palette and the page's shortcuts; the suggestions on the welcome wait while the composer holds words. */
function mountCommands(page: Page) {
  const { readText, host, input, lifetime, refs, s } = page;
  refs.commandsUi = commandsClient({
    lifetime, translate: readText, q: page.q, input: () => input, status: s.ports.status, commands: () => codingCommands(page), current: () => s.current,
    sessions: () => s.state.sessions.map(session => ({ ...session, state_label: runStateText(session.state) })),
    openSession: (id, title) => { host.openItem(CODING_PLUGIN_ID, id, title || ""); return select(page, id); },
  });
  lifetime.listen(input, "input", () => holdExamples(page));
}

/** Marks the session as one other sessions working on the same files should wait for, or clears the mark. */
async function togglePriority(page: Page, button: HTMLButtonElement) {
  const { s, lifetime } = page, id = button.dataset.session;
  if (!id || s.current !== id || button.disabled) return;
  const here = () => lifetime.alive && s.current === id && button.dataset.session === id;
  (s.prioritySaving ??= new Set()).add(id);
  let saved: string | undefined;
  const on = button.getAttribute("aria-checked") !== "true";
  button.disabled = true;
  try {
    const result = await api<{ priority: boolean; notified: string[]; paths: string[] }>(page, sessionPath(id) + "/priority", "POST", { on });
    if (!lifetime.alive) return;
    // A read started before the save may still be drawing the old mark.
    const refreshed = s.current === id && s.loading && await readCurrent(page) === "read";
    if (here()) {
      if (!refreshed) renderPriority(page, id, result.priority);
      saved = !on ? uiText.text("coding.priority.cleared") : result.notified.length
        ? uiText.text("coding.priority.notified", { sessions: listArg(result.notified.map(title => uiText.text("coding.quote", { title }))), paths: listArg(result.paths) }) : uiText.text("coding.priority.no-one");
      if (s.sessionOnShow) status(page, saved);
    }
    await refreshState(page);
  } catch (error) {
    if (here() && s.sessionOnShow) status(page, { error, context: saved });
    // The mark is stored before other sessions are notified. Check it without sending another notification.
    if (!saved && lifetime.alive && s.current === id) {
      const ticket = s.generation;
      if (s.loading) await s.reading;
      if (!lifetime.alive || ticket !== s.generation) return;
      renderPriority(page, "", false);
      await readCurrent(page);
    }
  } finally {
    s.prioritySaving.delete(id);
    if (here()) button.disabled = false;
  }
}

/** Starts a round for the words in the composer, once the person has said who goes first when other work names the same files. */
export async function startFromComposer(page: Page, id: string, task: string, selection: RoundSelection, intent: string, modelValue: string, command_prompt?: true, check?: (approvedWorktree?: string) => void) {
  // Another session already working on the same files in this directory: the person decides who goes first.
  const { overlaps, separable = false } = await api<{ overlaps: Overlap[]; separable?: boolean }>(page, sessionPath(id) + "/scope-check", "POST", { task, workspace_id: selection.workspace_id, worktree_id: selection.worktree_id });
  check?.();
  const choice = overlaps.length ? await askOverlap(page, overlaps, separable) : null;
  check?.(choice?.kind === "folder" ? choice.worktree_id : undefined);
  if (choice?.kind === "cancel") {
    status(page, uiText.text("coding.overlap.not-sent"));
    // No round will refresh the branch after cancellation. Git may have changed while the person was choosing.
    if (page.lifetime.visible && page.s.current === id && page.s.lastData?.forked_from) {
      void refreshState(page).catch(error => status(page, { error }));
    }
    return false;
  }
  if (choice?.kind === "folder") selection = { ...selection, worktree_id: choice.worktree_id };
  const wait = choice?.kind === "wait" ? choice.target : undefined;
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
  lifetime.listen(priority, "click", () => void togglePriority(page, priority));
  mountReturns(page);
}

/**
 * Reads the session each time the page is shown; while shown, a running round is drawn from the stream that follows it (live.ts). Everything else
 * is read again when the Host says Coding's data changed: a session written by a command or a background job, a worktree, a
 * review that ended, or a refresh the views declare (focus, which brings back models and directories changed in settings).
 */
export function mountRefresh(page: Page) {
  const { host, lifetime, refs, s } = page;
  lifetime.whenVisible(signal => {
    s.viewSignal = signal;
    void Promise.all([refreshState(page), readCurrent(page)]).catch(error => { if (!signal.aborted) status(page, { error }); });
    return () => { stopLive(page); stopBoard(page); };
  });
  const off = host.onRefresh?.(async ({ target, signal }) => {
    if (!lifetime.visible) return;
    const subjects = target?.subjects;
    try {
      // The open session does not wait for the directory, whose read asks the Host about every session. A notice naming only other
      // sessions leaves it as it is.
      const open = !subjects || subjects.some(subject => subject.kind !== "coding_session" || subject.id === s.current);
      await Promise.all([open ? readCurrent(page) : undefined, refreshState(page), refreshFold(page), refs.worktrees.refresh(), refs.integrations.refreshReviews()]);
    } catch (error) { if (!signal.aborted) status(page, { error }); }
  });
  if (off) lifetime.own(off);
}

/** The composer's side: the commands and shortcuts, the priority button and the way back from the model settings. */
export function mountComposer(page: Page) {
  mountCommands(page);
  mountSend(page);
}

// Merged from browser/main/commands.ts
/** A plan first, or a review: the next rounds only look, as the switch in the bar then says, until it is pressed off (a plan carried out ends it too). */
function intentCommands(page: Page): CommandItem[] {
  const { readText, refs } = page;
  return (["plan", "review"] as const).map(way => ({
    slash: way, label: codingWayName(way), hint: readText(way === "plan" ? "coding.palette.plan-hint" : "coding.palette.review-hint"), keywords: ["只看", "read only"],
    enabled: !shut(page) && !roundActive(page),
    run: () => { chooseIntent(page, way); refs.composer.focus(); },
  }));
}

/** A count after a name, as ＋ lists what the next round is given. */
const counted = (label: string, count: number) => count ? label + " · " + count : label;

/** What sets the next round, offered in the composer's ＋ (with its glyph) as well as under `/` and in the palette. */
function choiceCommands(page: Page): CommandItem[] {
  const { readText, refs, s } = page, open = !shut(page), held = counts(page);
  return [
    // The model and the rules of the round (screen-polish §6.7): one row here, in place of two controls in the bar's bottom row. First, so it is seen without scrolling ＋.
    { slash: "settings", label: readText("coding.round-settings.title"), hint: roundSettingsHint(page), keywords: ["模型", "规则", "model", "rules", "设置"], adds: "settings", enabled: open,
      run: () => openRoundSettings(page) },
    { slash: "materials", label: counted(readText("coding.attach.material"), held.materials), hint: readText("coding.palette.materials-hint"), keywords: ["引用", "材料", "资料", "reference"], adds: "paperclip", enabled: open, run: () => openMaterials(page) },
    { slash: "character", label: held.character ? readText("coding.attach.character") + " · " + (s.characterTitles.get(s.current) || "") : readText("coding.attach.character"),
      hint: held.character ? readText("coding.character.next", { title: s.characterTitles.get(s.current) || "" }) : readText("coding.character.none-next"),
      keywords: ["character", "角色"], adds: "user", enabled: open, run: () => refs.openCharacter() },
    { slash: "methods", label: counted(readText("coding.attach.method"), held.methods), hint: readText("coding.palette.methods-hint"), keywords: ["skill", "技能"], adds: "list", enabled: open, run: () => openMethods(page) },
    { slash: "mcp", label: counted(readText("coding.attach.mcp"), held.mcp), hint: readText("coding.mcp.title"), keywords: ["resource", "资料"], adds: "network", enabled: open, run: () => page.refs.hooks.openMcp(page) },
  ];
}

/** The same commands in the composer's `/` (and ＋), the palette and the shortcuts; each says when it is not available. */
export function codingCommands(page: Page): CommandItem[] {
  // Built-in first, then the prompt commands the project and the person wrote (A2), whose slashes never take a built-in's.
  const own = (page.refs.prompts ??= promptCommands(page)), builtIn = builtInCommands(page, own.init()), group = page.readText("coding.commands.builtin");
  const prompts = own.commands(new Set(builtIn.map(command => command.slash)));
  return [...builtIn.map(command => ({ ...command, group })), ...prompts];
}

/** `init` (A1) comes after what ＋ offers, at the head of the commands without a glyph. */
function builtInCommands(page: Page, init: CommandItem): CommandItem[] {
  const { readText, q, s } = page, { commandsUi } = page.refs, open = !shut(page);
  return [
    ...choiceCommands(page),
    init,
    ...intentCommands(page),
    { slash: "btw", label: readText("coding.aside.title"), hint: readText("coding.aside.hint"), keywords: ["旁问", "aside", "question"], enabled: Boolean(s.runtimeSessionId), run: () => askBeside(page) },
    { slash: "fork", label: readText("coding.fork.command"), hint: readText("coding.fork.hint"), keywords: ["分叉", "branch"], enabled: canFork(page), run: () => fork(page).catch(error => status(page, { error })) },
    { slash: "export", label: readText("coding.export.title"), hint: readText("coding.export.hint"), keywords: ["导出", "markdown", "html"], enabled: canExport(page), run: () => openExport(page) },
    { slash: "compact", label: uiText.text("coding.palette.compact"), hint: uiText.text("coding.palette.compact-hint"), keywords: ["摘要", "整理", "context"], enabled: Boolean(open && s.runtimeSessionId),
      run: () => page.refs.usageMeter.compact() },
    { slash: "usage", label: readText("coding.meter.title"), hint: readText("coding.palette.usage-hint"), keywords: ["cost", "费用", "预算", "context"], enabled: q("[data-coding-meter]").dataset.available === "true", run: () => q("[data-coding-meter-toggle]").click() },
    // This conversation's memory stands in its own menu; here it is found by typing.
    { slash: "memory", label: readText("coding.memory.session"), hint: readText("coding.palette.memory-hint"), keywords: ["记忆", "memory", "清除"], enabled: Boolean(s.current),
      run: () => q<HTMLButtonElement>("[data-coding-memory-open]").click() },
    { slash: "model", label: readText("coding.palette.model"), hint: readText("coding.palette.model-hint"), keywords: ["model"], enabled: open, run: () => openRoundSettings(page, "model") },
    { slash: "workspace", label: readText("coding.workspace.title"), hint: readText("coding.palette.workspace-hint"), keywords: ["目录", "folder"], enabled: open, run: () => q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal() },
    { slash: "new", label: readText("coding.palette.new"), keys: "Mod+Alt+N", keywords: ["new", "会话", "对话"], run: () => newTalk(page) },
    { slash: "stop", label: readText("coding.run.stop-title"), hint: readText("coding.palette.stop-hint"), keywords: ["stop", "停止"], enabled: roundActive(page) && !sessionSending(page), run: () => page.refs.hooks.stopRound(page) },
    { slash: "results", label: readText("coding.results.title"), keys: "Mod+Alt+R", keywords: ["review", "审查", "结果"], run: () => q("[data-coding-results-open]").click() },
    { slash: "palette", label: readText("coding.palette.label"), keys: "Mod+Shift+P", keywords: ["command", "命令"], run: () => commandsUi.openPalette() },
  ];
}
