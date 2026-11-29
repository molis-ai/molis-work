import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ComposerCommand, ComposerControl, ComposerDelivery, ComposerNotice, ComposerOutcome, ComposerPause, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { sessionTitle } from "../session-title.js";
import { codingComposerLabels } from "../../composer-labels.js";
import { errorMessage } from "../dom.js";
import { mac } from "../matching.js";
import { codingCommands } from "./commands.js";
import { chooseIntent, configurationChanged, drawIntents, refreshState, rememberConfiguration } from "./configuration.js";
import { codingImages } from "./images.js";
import { unread } from "./composer-state.js";
import { controls, counts } from "./controls.js";
import { currentSelection, failedMaterialsOf, selectionMaterialKey } from "./composer.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { retitleMethodControls } from "./methods.js";
import { api, sessionPath, status } from "./request.js";
import { drawRules } from "./rules.js";
import { select, surfaceChanged } from "./select.js";
import { startFromComposer } from "./mount-submit.js";
import type { RoundSelection } from "./shapes.js";

/** How many other sessions 「发给」 lists: the latest; the rest are in the page's own list beside it. */
const OTHERS = 5;

/** A round of the session on show is under way (paused included): words go to it, and stop and pause are offered. */
export const roundActive = (page: Page) => Boolean(page.s.lastRun && !isTerminalOrReconcilingAgentPhase(page.s.lastRun.phase));

/** Every delivery while a round runs; idle, the plain send starts a round and the others say why they wait. */
function deliveries(page: Page): ComposerDelivery {
  if (roundActive(page)) return { "next-boundary": { available: true }, interrupt: { available: true }, "after-run": { available: true } };
  const idle = { available: false as const, reason: page.readText("coding.send-mode.idle") };
  return { "next-boundary": { available: true }, interrupt: idle, "after-run": idle };
}

/** Pausing lets the current step finish; a paused round resumes with its context intact. */
function pauseOf(page: Page): ComposerPause | null {
  const { readText, s } = page, phase = s.lastRun?.phase ?? "";
  const paused = phase === "paused" || phase === "pausing", pausable = ["starting", "running", "compacting"].includes(phase);
  if (!paused && !pausable) return null;
  const kind = paused ? "resume" : "pause";
  return {
    label: phase === "pausing" ? readText("coding.run.pausing") : paused ? readText("coding.run.resume") : readText("coding.run.pause"), title: paused ? readText("coding.run.resume") : readText("coding.run.pause-title"),
    busy: s.sending || phase === "pausing",
    run: async () => {
      const run = s.lastRun;
      if (!run) return;
      try {
        await api(page, sessionPath(s.current) + "/control", "POST", { run_id: run.ref.run_id, kind });
        status(page, kind === "pause" ? readText("coding.run.pause-received") : readText("coding.run.resumed"));
        await readCurrent(page);
      } catch (error) {
        status(page, errorMessage(error), true);
      }
    },
  };
}

/** Stops the round on show; the Host then checks what it carried out. */
export async function stopRound(page: Page) {
  const { readText, s } = page, run = s.lastRun;
  if (!run || isTerminalOrReconcilingAgentPhase(run.phase)) return;
  try {
    await api(page, sessionPath(s.current) + "/control", "POST", { run_id: run.ref.run_id, kind: "stop" });
    status(page, readText("coding.run.stop-received"));
    await readCurrent(page);
  } catch (error) {
    status(page, errorMessage(error), true);
  }
}

/**
 * The bar's own control: the way of working (fixed while a round runs). Its name carries the model chosen, so the tooltip says
 * which model the next round uses; the model, its effort and the rules are 「本轮设置」 in ＋ (screen-polish §6.7, POLISH-28: the
 * bottom row is ＋, who it goes to, this, and send). What the next round is given is said over the box (`drawNextRound`).
 */
function sceneControls(page: Page): ComposerControl[] {
  const { readText, s } = page, model = page.refs.composerModels.summary();
  return [
    { kind: "select", id: "intent", label: model ? readText("coding.intent.label-model", { model }) : readText("coding.intent.label"), value: s.intent, options: s.intents,
      disabled: roundActive(page) || s.sending || unread(page), change: value => chooseIntent(page, value) },
  ];
}

/**
 * What the next round is given (materials, methods, a Character, actions, MCP), as small tags over the box once chosen; each
 * opens its choice again. They were controls in the bar's bottom row until that row was kept to four (POLISH-28; the person
 * chose this place over the bottom row on 2026-11-22). Drawn with the composer (`refs.nextRound`), from the same commands ＋ lists.
 */
function drawNextRound(page: Page): void {
  const { q, s } = page, row = q("[data-coding-next-round]"), held = counts(page);
  const chosen: Record<string, number> = { materials: held.materials, character: held.character ? 1 : 0, methods: held.methods, actions: held.actions, mcp: held.mcp };
  const tags = s.current && s.sessionOnShow ? codingCommands(page).filter(command => (chosen[command.slash] ?? 0) > 0) : [];
  row.hidden = !tags.length;
  row.replaceChildren(...tags.map(command => {
    const tag = document.createElement("button");
    tag.type = "button";
    tag.className = "mw-btn mw-btn--ghost mw-btn--sm";
    tag.textContent = command.label;
    tag.disabled = command.enabled === false;
    if (command.hint) tag.title = command.hint;
    tag.addEventListener("click", () => void command.run());
    return tag;
  }));
}

/** The page's commands under `/`; those that set what the next round is given are in ＋ too, with their glyph. */
function composerCommands(page: Page): ComposerCommand[] {
  return codingCommands(page).filter(command => command.enabled !== false).map(command => ({
    slash: command.slash, label: command.label, ...(command.hint ? { hint: command.hint } : {}), ...(command.keywords ? { keywords: command.keywords } : {}),
    ...(command.adds ? { icon: command.adds } : { add: false as const }), ...(command.group ? { group: command.group } : {}), ...(command.warning ? { warning: command.warning } : {}),
    run: () => void page.refs.commandsUi.run(command),
  }));
}

/** The ways of working whose round changes nothing (R3 定样 A): said above the box, never inferred from the words sent. */
const READ_ONLY_INTENTS = ["discuss", "plan", "review"];

/** The line above the box in a read-only way of working, with 换成修改 when this runtime offers editing and the way may change now. */
function readOnlyNotice(page: Page): ComposerNotice | null {
  const { readText, s } = page;
  if (!s.current || !s.sessionOnShow || !READ_ONLY_INTENTS.includes(s.intent)) return null;
  const mode = s.intents.find(option => option.value === s.intent)?.label || s.intent;
  const editable = s.intents.some(option => option.value === "edit" && !option.disabled) && !(roundActive(page) || s.sending || unread(page));
  return { tone: "readonly", icon: "lock", text: readText("coding.composer.readonly-notice", { mode }),
    ...(editable ? { action: { label: readText("coding.composer.switch-to-edit"), run: () => chooseIntent(page, "edit") } } : {}) };
}

/** What stops a send before it goes, said in the composer's status line rather than by a send that does nothing. */
function missing(page: Page): string | null {
  const { readText, refs, s } = page;
  if (s.recovery) return readText("coding.composer.recovering");
  const pictures = refs.images?.waiting(refs.composer);
  if (pictures) return pictures;
  if (s.checkpointBusy) return readText("coding.checkpoints.busy");
  if (roundActive(page)) return null;
  if (!s.state.models.some(model => JSON.stringify([model.provider_id, model.model_id]) === page.refs.composerModels.value())) return readText("coding.model.choose-first");
  if (!s.state.workspaces?.some(workspace => workspace.workspace_id === s.workspaceId)) return readText("coding.workspace.choose-first");
  return null;
}

/**
 * The composer's words: to the round under way as a supplement in the delivery chosen, or as the task of a new round once the
 * person said who goes first when other work names the same files. Only a send that went clears the box (the composer's rule);
 * one whose answer was lost fails, and its retry goes under the same key (input-receipts.ts).
 */
async function submit(page: Page, id: string, input: ComposerSubmission, acknowledge: () => void): Promise<ComposerOutcome> {
  const { readText, refs, s } = page;
  if (s.current !== id || s.sending) return { state: "failed", message: readText("coding.composer.busy") };
  // A chosen prompt command (A2) makes the task: its text with what was typed as the argument.
  const expanded = refs.prompts?.task(input.text), commandPrompt = expanded == null ? undefined : true;
  const run = s.lastRun, task = expanded ?? input.text, intent = s.intent, model = refs.composerModels.value();
  // Pictures go with the task of a new round; words sent into a round under way carry none (the round's own were fixed when it began).
  const images = refs.images?.take(input.materials) ?? [];
  if (run && !isTerminalOrReconcilingAgentPhase(run.phase) && images.length) return { state: "failed", message: readText("coding.images.next-round") };
  const picks = input.materials.flatMap(item => item.kind === "material" ? [{ ref: item.ref, title: item.title }] : []);
  const saved = currentSelection(page, id), materials = [...saved.materials];
  const selected = new Set(materials.map(selectionMaterialKey));
  for (const pick of picks) if (!selected.has(selectionMaterialKey(pick))) { selected.add(selectionMaterialKey(pick)); materials.push(pick); }
  const selection: RoundSelection = { ...saved, materials, action_tools: structuredClone(s.actionSelections.get(id) || []), writer_assignments: structuredClone(s.configurations.get(id)?.writer_assignments || []), ...(images.length ? { images } : {}) };
  s.sending = true;
  s.composerSending = true;
  controls(page);
  try {
    rememberConfiguration(page);
    await refs.draft.flush();
    if (!page.lifetime.alive || s.current !== id) return { state: "failed", message: readText("coding.composer.cancelled") };
    if (run && !isTerminalOrReconcilingAgentPhase(run.phase)) status(page, await refs.inputReceipts.steer(id, run.ref.run_id, task, input.delivery ?? "next-boundary", picks, acknowledge, commandPrompt));
    else if (!await startFromComposer(page, id, task, selection, intent, model, commandPrompt)) return { state: "failed", message: readText("coding.composer.cancelled") };
    if (s.current === id) refs.prompts?.sent();
    surfaceChanged(page, id);
    void refreshState(page).then(() => readCurrent(page)).catch(error => status(page, errorMessage(error), true));
    return { state: "sent" };
  } catch (error) {
    const sentMaterials = run && !isTerminalOrReconcilingAgentPhase(run.phase) ? picks : materials;
    const failures = failedMaterialsOf(error);
    const unreadable = input.materials.flatMap((item, index) => {
      if (item.kind !== "material") return [];
      const key = selectionMaterialKey(item), failed = failures?.find(one => (one.key ?? selectionMaterialKey(sentMaterials[one.index ?? -1])) === key);
      return failed ? [{ index, reason: failed.reason }] : [];
    });
    const savedKeys = new Set((s.materialSelections.get(id) || []).map(selectionMaterialKey));
    const stripKeys = new Set(unreadable.map(item => selectionMaterialKey(input.materials[item.index])));
    const failedKeys = failures?.map(item => item.key ?? selectionMaterialKey(sentMaterials[item.index ?? -1]));
    // startRound has drawn the saved selections' recovery. Each remaining failed choice is marked in the input's own strip.
    const pageFeedback = s.current === id && !(run && !isTerminalOrReconcilingAgentPhase(run.phase)) && failedKeys?.some(key => savedKeys.has(key))
      && failedKeys.every(key => savedKeys.has(key) || stripKeys.has(key));
    return { state: "failed", message: errorMessage(error), ...(pageFeedback ? { feedback: "page" } : {}), ...(unreadable.length ? { unreadable } : {}) };
  } finally {
    s.sending = false;
    s.composerSending = false;
    controls(page);
  }
}

/**
 * Mounts the platform's composer (unified-input-voice K4) for the session on show, or for none: each session gets its own mount
 * with its own draft (draft.ts's adapter), so what a send or a draft read brings back late lands only on the session it was for.
 * The bar's controls, commands, stop and pause are read on every draw; `controls()` asks for one when they changed.
 */
export function mountCodingComposer(page: Page, id: string) {
  const { readText, q, refs, s } = page;
  if (!window.molisComposer) throw new Error("The page has no composer");
  s.composerDrawn = "";
  refs.composerLabels = codingComposerLabels(readText, mac());
  const models = refs.composerModels;
  refs.images = id ? codingImages(page, () => id, () => models.current(), () => {
    const value = models.sighted(), one = s.state.models.find(model => JSON.stringify([model.provider_id, model.model_id]) === value);
    return one ? { label: one.label, choose: () => { models.choose(value); configurationChanged(page); refs.composer.refresh(); } } : null;
  }) : null;
  const images = refs.images;
  refs.nextRound = () => drawNextRound(page);
  refs.composer = window.molisComposer(q("[data-coding-input]"), {
    kind: "ai", entry: "session", labels: refs.composerLabels, sources: true,
    ...(id ? { draft: { adapter: refs.draft.adapter(id) } } : {}),
    receiver: () => {
      const session = s.current ? s.state.sessions.find(item => item.session_id === s.current) : undefined;
      // Only a session on show takes words: on the directory or the start page the bar is the Assistant's (one input, O3).
      if (!s.current || !s.sessionOnShow) return null;
      // 「发给」 lists the latest few other sessions too; picking one opens it as its row in the list would (§10.4).
      const others = s.state.sessions.filter(item => item.session_id !== s.current).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, OTHERS)
        .map(item => ({ id: item.session_id, label: sessionTitle(item.title) || readText("coding.session.untitled"), detail: readText("coding.receiver.detail") }));
      return { label: sessionTitle(session?.title) || readText("coding.session.untitled"), icon: "code", detail: readText("coding.receiver.detail"), others,
        choose: (other: string) => { const item = s.state.sessions.find(one => one.session_id === other); if (!item) return; page.host.openItem("coding", other, sessionTitle(item.title)); void select(page, other); } };
    },
    delivery: () => deliveries(page),
    stop: () => stopRound(page),
    pause: () => pauseOf(page),
    get controls() { return sceneControls(page); },
    get commands() { return composerCommands(page); },
    // Prompt commands (A2): grouped by where they are from; a chosen one sits at the start of the box as a chip.
    get commandMenu() { return refs.prompts?.menu(); },
    chip: () => refs.prompts?.chip() ?? null,
    mentions: (query, signal) => refs.mentions(query, signal),
    // Pictures pasted, dropped or picked (A3): the platform keeps each; the strip shows them as thumbnails that open larger.
    ...(images ? { attachments: { accept: images.accept, upload: (file: File, signal: AbortSignal) => images.upload(file, signal),
      pictures: { get label() { return readText("coding.images.strip"); }, get open() { return readText("coding.images.open"); }, get close() { return readText("coding.images.close"); } } } } : {}),
    required: () => missing(page),
    notice: () => (images && refs.composer ? images.notice(refs.composer) : null) ?? readOnlyNotice(page),
    submit: (input, _signal, acknowledge) => submit(page, id, input, acknowledge),
  });
}

/** Keep the mounted input and its draft while the same composer starts using the selected words. */
export function retitleCodingComposer(page: Page): void {
  const { readText, refs, s } = page;
  if (!refs.composerLabels) return;
  Object.assign(refs.composerLabels, codingComposerLabels(readText, mac()));
  drawIntents(page, s.state);
  retitleMethodControls(page);
  s.composerDrawn = "";
  controls(page);
  if (page.q<HTMLDialogElement>("[data-coding-rules-dialog]").open) drawRules(page);
}
