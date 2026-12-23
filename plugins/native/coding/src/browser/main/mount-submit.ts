import { CODING_PLUGIN_ID } from "../../contract.js";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { commandsClient, type Command as CommandItem } from "../draft.js";
import { refreshState, startRound, mountReturns, chooseIntent } from "./configuration.js";
import { loadArchivedDirectory } from "./workspace.js";
import { askOverlap } from "./results-index.js";
import { stopLive, renderPriority, readCurrent } from "./read.js";
import { stopBoard } from "./board.js";
import type { Page } from "./page.js";
import { api, sessionPath, status, roundActive, sessionSending, shut, counts, openMaterials, openMethods, openRoundSettings, roundSettingsHint } from "./helpers.js";
import { select } from "./select.js";
import { promptCommands } from "./prompt-commands.js";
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
      ? uiText.text("coding.priority.notified", { sessions: listArg(result.notified.map(title => uiText.text("coding.quote", { title }))), paths: listArg(result.paths) }) : uiText.text("coding.priority.no-one"));
    await refreshState(page);
  } catch (error) {
    status(page, { error });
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
  mountReturns(page);
}

/**
 * Reads the session each time the page is shown; while shown, a running round is drawn from the stream that follows it (live.ts). Everything else
 * is read again when the Host says Coding's data changed: a session written by a command or a background job, a writer directory, a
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
      await Promise.all([open ? readCurrent(page) : undefined, refreshState(page), loadArchivedDirectory(page, "again"), refs.writerDirectories.refresh(), refs.integrations.refreshReviews()]);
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
/** One command for each way of working the composer offers. */
function intentCommands(page: Page): CommandItem[] {
  const { readText, refs, s } = page;
  return s.intents.map(option => ({
    slash: option.value, label: readText("coding.palette.intent", { intent: option.label.replace(/\s*[（(].*[）)]/, "") }), hint: readText("coding.palette.intent-hint"), keywords: ["方式", "intent"],
    enabled: !option.disabled && !shut(page) && !roundActive(page),
    run: () => {
      chooseIntent(page, option.value);
      status(page, readText("coding.intent.next", { intent: option.label }));
      refs.composer.focus();
    },
  }));
}

/** A count after a name, as ＋ lists what the next round is given. */
const counted = (label: string, count: number) => count ? label + " · " + count : label;

/** What sets the next round, offered in the composer's ＋ (with its glyph) as well as under `/` and in the palette. */
function choiceCommands(page: Page): CommandItem[] {
  const { readText, q, refs, s } = page, open = !shut(page), held = counts(page), context = q("[data-coding-context]");
  return [
    // The model and the rules of the round (screen-polish §6.7): one row here, in place of two controls in the bar's bottom row. First, so it is seen without scrolling ＋.
    { slash: "settings", label: readText("coding.round-settings.title"), hint: roundSettingsHint(page), keywords: ["模型", "规则", "model", "rules", "设置"], adds: "settings", enabled: open,
      run: () => openRoundSettings(page) },
    { slash: "materials", label: counted(readText("coding.attach.material"), held.materials), hint: readText("coding.palette.materials-hint"), keywords: ["引用", "材料", "资料", "reference"], adds: "paperclip", enabled: open, run: () => openMaterials(page) },
    { slash: "character", label: held.character ? readText("coding.attach.character") + " · " + (s.characterTitles.get(s.current) || "") : readText("coding.attach.character"),
      hint: held.character ? readText("coding.character.next", { title: s.characterTitles.get(s.current) || "" }) : readText("coding.character.none-next"),
      keywords: ["character", "角色"], adds: "user", enabled: open, run: () => refs.openCharacter() },
    { slash: "methods", label: counted(readText("coding.attach.method"), held.methods), hint: readText("coding.palette.methods-hint"), keywords: ["skill", "技能"], adds: "list", enabled: open, run: () => openMethods(page) },
    { slash: "actions", label: counted(readText("coding.attach.actions"), held.actions), hint: readText("coding.actions.label"), keywords: ["action", "动作", "能力"], adds: "workflow", enabled: open, run: () => refs.openActions() },
    { slash: "mcp", label: counted("MCP", held.mcp), hint: readText("coding.mcp.title"), keywords: ["tool", "工具"], adds: "network", enabled: open, run: () => page.refs.hooks.openMcp(page) },
    { slash: "delegate", label: readText("coding.delegate.title"), hint: readText("coding.palette.delegate-hint"), keywords: ["委派", "delegate"], adds: "share", enabled: open, run: () => refs.cooperationUi.openDialog() },
    // This session's memory: what it has learned and can clear, one press away rather than under 工作区与目标.
    { slash: "memory", label: readText("coding.memory.session"), hint: readText("coding.palette.memory-hint"), keywords: ["记忆", "memory", "清除"], adds: "sparkles", enabled: Boolean(s.current),
      run: () => q<HTMLAnchorElement>("[data-coding-memory-open]").click() },
    { slash: "context", label: readText("coding.attach.context"), hint: context.hidden ? readText("coding.context.show") : readText("coding.context.hide"), keywords: ["workspace", "goal", "目录", "目标"], adds: "tune",
      run: () => { context.hidden = !context.hidden; } },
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
    { slash: "compact", label: uiText.text("coding.palette.compact"), hint: uiText.text("coding.palette.compact-hint"), keywords: ["摘要", "整理", "context"], enabled: Boolean(open && s.runtimeSessionId),
      run: async () => {
        const id = s.current;
        await api(page, sessionPath(id) + "/compact", "POST", { on: true });
        status(page, uiText.text("coding.palette.compact-done"));
        if (id === s.current) await readCurrent(page);
      } },
    { slash: "usage", label: readText("coding.meter.title"), hint: readText("coding.palette.usage-hint"), keywords: ["cost", "费用", "预算", "context"], enabled: q("[data-coding-meter]").dataset.available === "true", run: () => q("[data-coding-meter-toggle]").click() },
    { slash: "model", label: readText("coding.palette.model"), hint: readText("coding.palette.model-hint"), keywords: ["model"], enabled: open, run: () => openRoundSettings(page, "model") },
    { slash: "workspace", label: readText("coding.workspace.title"), hint: readText("coding.palette.workspace-hint"), keywords: ["目录", "folder"], enabled: open, run: () => q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal() },
    { slash: "new", label: readText("coding.palette.new"), keys: "Mod+Alt+N", keywords: ["new", "会话"], run: () => q("[data-coding-new]").click() },
    { slash: "stop", label: readText("coding.run.stop-title"), hint: readText("coding.palette.stop-hint"), keywords: ["stop", "停止"], enabled: roundActive(page) && !sessionSending(page), run: () => page.refs.hooks.stopRound(page) },
    { slash: "results", label: readText("coding.results.title"), keys: "Mod+Alt+R", keywords: ["review", "审查", "结果"], run: () => q("[data-coding-results-open]").click() },
    { slash: "palette", label: readText("coding.palette.label"), keys: "Mod+Shift+P", keywords: ["command", "命令"], run: () => commandsUi.openPalette() },
  ];
}
