import { stepOf, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerCommand, ComposerControl, ComposerDelivery, ComposerOutcome, ComposerPause, ComposerRequirement, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { sessionTitle } from "../dom.js";
import { codingComposerLabels, codingWayName } from "../../words.js";
import { mac } from "../dom.js";
import { codingCommands } from "./mount-submit.js";
import { chooseIntent, configurationChanged, refreshState, rememberConfiguration } from "./configuration.js";
import { codingImages } from "./goals.js";
import { roundActive, sessionSending, unread, wayNow } from "./helpers.js";
import { showTalk, workPlace } from "./home.js";
import { controls, counts } from "./helpers.js";
import type { CodingPickedMaterial } from "../../materials.js";
import { askBeside } from "./aside.js";
import { currentSelection, failedMaterialWhy, failedMaterialsOf, selectionMaterialKey } from "./configuration.js";
import type { Page } from "./page.js";
import { readCurrent, showWaitingReview } from "./read.js";
import { goForModel } from "./configuration.js";
import { api, listedWorkspace, openRoundSettings, sessionPath, status } from "./helpers.js";
import { select, surfaceChanged } from "./select.js";
import { startFromComposer } from "./mount-submit.js";
import type { RoundSelection } from "./shapes.js";

/** How many other sessions 「发给」 lists: the latest; the rest are in the page's own list beside it. */
const OTHERS = 5;
/** One picture store per session for the page's life so retained attachments survive switching sessions and back. */
const sessionImages = new WeakMap<Page, Map<string, ReturnType<typeof codingImages>>>();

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
    busy: sessionSending(page) || phase === "pausing",
    run: async () => {
      const run = s.lastRun;
      if (!run) return;
      try {
        await api(page, sessionPath(s.current) + "/control", "POST", { run_id: run.ref.run_id, kind });
        status(page, kind === "pause" ? readText("coding.run.pause-received") : readText("coding.run.resumed"));
        await readCurrent(page);
      } catch (error) {
        status(page, { error });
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
    status(page, { error });
  }
}

/** Whether the next round only looks: one switch, pressed off to have it do the work. A plan only looks too, and says so on it; a review runs commands, so it goes by its own name. Before a conversation has begun, where it will work stands beside it. */
function sceneControls(page: Page): ComposerControl[] {
  const { q, readText, s } = page, way = wayNow(page), looks = way !== "execute", held = roundActive(page) || sessionSending(page) || unread(page);
  if (s.writes === null) return [];
  const folder = s.sessionOnShow ? [] : [{ kind: "button" as const, id: "folder", icon: "folder" as const, label: workPlace(page)?.name ?? readText("coding.context.choose-folder"),
    title: readText("coding.workspace.title"), disabled: held, run: () => q<HTMLDialogElement>("[data-coding-workspace-dialog]").showModal() }];
  return [...folder, { kind: "toggle", id: "look-only", icon: "eye", on: looks, disabled: held || !s.writes,
    label: way === "review" ? codingWayName(way) : way === "plan" ? readText("coding.intent.look-only-as", { way: codingWayName(way) }) : readText("coding.intent.discuss"),
    change: on => chooseIntent(page, on ? "discuss" : "execute") }];
}

/**
 * What the next round is given (materials, methods, a Character, MCP materials), as small tags over the box once chosen; each
 * opens its choice again. They were controls in the bar's bottom row until that row was kept to four (POLISH-28; the person
 * chose this place over the bottom row on 2026-11-22). Drawn with the composer (`refs.nextRound`), from the same commands ＋ lists.
 */
function drawNextRound(page: Page): void {
  const { q, readText, s } = page, row = q("[data-coding-next-round]"), held = counts(page), id = s.current;
  const chosen: Record<string, number> = { materials: held.materials, character: held.character ? 1 : 0, methods: held.methods, mcp: held.mcp };
  const tags = s.current ? codingCommands(page).filter(command => (chosen[command.slash] ?? 0) > 0) : [];
  // What was asked beside it and brought here goes once, with the next words, a round under way or not.
  const brought = (s.brought.get(id) ?? []).map(one => {
    const tag = document.createElement("span"), name = document.createElement("span"), off = document.createElement("button");
    tag.className = "coding-brought";
    tag.title = name.textContent = one.title;
    tag.innerHTML = svgIcon("message");
    off.type = "button";
    off.innerHTML = svgIcon("x");
    off.title = readText("coding.aside.leave-out");
    off.setAttribute("aria-label", readText("coding.aside.leave-out") + " · " + one.title);
    off.addEventListener("click", () => { spend(page, id, [one]); page.refs.composer.focus(); });
    tag.append(name, off);
    return tag;
  });
  row.hidden = !tags.length && !brought.length;
  row.replaceChildren(...brought, ...tags.map(command => {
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

/** These go no more with the next words: they went, or the person took them off. */
function spend(page: Page, id: string, gone: readonly { readonly ref: unknown }[]): void {
  const { refs, s } = page, keys = new Set(gone.map(selectionMaterialKey));
  if (!keys.size) return;
  s.brought.set(id, (s.brought.get(id) ?? []).filter(one => !keys.has(selectionMaterialKey(one))));
  controls(page);
  void refs.draft.saveChoices(id).catch(error => status(page, { error }));
}

/** The page's commands under `/`; those that set what the next round is given are in ＋ too, with their glyph. */
function composerCommands(page: Page): ComposerCommand[] {
  return codingCommands(page).filter(command => command.enabled !== false).map(command => ({
    slash: command.slash, label: command.label, ...(command.hint ? { hint: command.hint } : {}), ...(command.keywords ? { keywords: command.keywords } : {}),
    ...(command.adds ? { icon: command.adds } : { add: false as const }), ...(command.group ? { group: command.group } : {}), ...(command.warning ? { warning: command.warning } : {}),
    run: () => void page.refs.commandsUi.run(command),
  }));
}

/** What stops words from going to the session on show, whichever field they are written in. */
function missing(page: Page): string | ComposerRequirement | null {
  const { readText, refs, s } = page;
  if (s.recovery) return readText("coding.composer.recovering");
  if (s.checkpointBusy) return { text: readText("coding.checkpoints.busy"), label: readText("coding.checkpoints.look"), run: () => void showWaitingReview(page) };
  // Before the project's models and folders are first read there is nothing to say about them: a send waits for them (`newRound`).
  if (roundActive(page) || !s.stateLoaded) return null;
  if (!s.state.models.some(model => JSON.stringify([model.provider_id, model.model_id]) === refs.composerModels.value())) {
    // There is one to pick: it is picked in this round's settings. Only with none is it set up first.
    return { text: readText("coding.model.choose-first"), ...(s.state.models.length
      ? { label: readText("coding.round-settings.title"), run: () => openRoundSettings(page, "model") }
      : { label: readText("coding.model.open-settings"), run: () => void goForModel(page) }) };
  }
  if (!listedWorkspace(page)) return readText("coding.workspace.choose-first");
  return null;
}

/** What stops a send found only once the project's models and folders are read: the composer says it, as it says `required`. */
class Unready extends Error {
  constructor(readonly reason: string | ComposerRequirement) { super(typeof reason === "string" ? reason : reason.text); }
}

/** Starts a round for the composer's words, with these materials and pictures and the page's other choices as they stand; false when it was called off. */
async function newRound(page: Page, id: string, task: string, materials: RoundSelection["materials"], images: RoundSelection["images"], commandPrompt: true | undefined, check?: (approvedWorktree?: string) => void): Promise<boolean> {
  const { refs, s } = page;
  if (!s.stateLoaded) {
    await refreshState(page);
    check?.();
    const reason = missing(page);
    if (reason) throw new Unready(reason);
  }
  const selection: RoundSelection = { ...currentSelection(page, id), materials, ...(images?.length ? { images } : {}) };
  const intent = s.intent, model = refs.composerModels.value();
  rememberConfiguration(page);
  // The start reads the session's saved choices, so they are saved first.
  await refs.draft.flush();
  check?.();
  return page.lifetime.alive && s.current === id && startFromComposer(page, id, task, selection, intent, model, commandPrompt, check);
}

/** Whether what the page has chosen for the next round is what the one under way has: its way of working and its model, and nothing given beside the words. */
function asUnderWay(page: Page): boolean {
  const { composerModels } = page.refs, { provider_id, model_id, reasoning_effort } = page.s.lastRun!.frozen;
  return !Object.values(counts(page)).some(Boolean) && wayNow(page) === page.s.intent
    && composerModels.value() === JSON.stringify([provider_id, model_id]) && composerModels.effort().reasoning_effort === reasoning_effort;
}

/**
 * The composer's words: to the round under way as a supplement in the delivery chosen, or as the task of a new round once the
 * person said who goes first when other work names the same files. Only a send that went clears the box (the composer's rule);
 * one whose answer was lost is checked first, and goes again under the same identity (input-receipts.ts).
 */
async function submit(page: Page, id: string, input: ComposerSubmission, acknowledge: () => void): Promise<ComposerOutcome> {
  const { readText, refs, s } = page;
  if (s.current !== id || sessionSending(page, id)) return { state: "failed", message: readText("coding.composer.busy") };
  // Written out in full, the command takes what follows it as the question: that is asked beside the conversation, and nothing is sent to it.
  const aside = /^\/btw\s+(?=\S)/u.exec(input.text);
  if (aside) {
    if (input.materials.length) return { state: "failed", message: readText("coding.aside.words-only") };
    if (!s.runtimeSessionId) return { state: "failed", message: readText("coding.aside.not-begun") };
    // Once this box has let go of the words: the other half then has the box, and the next ones go there.
    page.lifetime.timeout(() => askBeside(page, input.text.slice(aside[0].length)), 0);
    return { state: "sent" };
  }
  // A chosen prompt command (A2) makes the task: its text with what was typed as the argument.
  const required = refs.prompts?.required();
  if (required) return typeof required === "string" ? { state: "failed", message: required } : { state: "failed", message: required.text, feedback: "page" };
  const first = !s.sessionOnShow, command = refs.prompts?.take(input.text) ?? null, commandPrompt = command ? true : undefined;
  const run = roundActive(page) ? s.lastRun! : null, task = command?.task ?? input.text;
  const runId = run?.ref.run_id;
  const current = command?.current;
  const check = current ? (approvedWorktree?: string) => {
    if (!current(approvedWorktree)) throw new Unready(s.current === id && refs.prompts?.required() || readText("coding.composer.cancelled"));
  } : undefined;
  // Pictures go with the task of a new round; words sent into a round under way carry none (the round's own were fixed when it began).
  const images = refs.images?.take(input.materials) ?? [];
  if (run && images.length) return { state: "failed", message: readText("coding.images.next-round") };
  // A `+` pick is the revision picked (C13); an `@` names the file as it is when the person sends, so the round takes its latest revision.
  const picks = input.materials.flatMap(item => item.kind === "material" ? [{ ref: item.ref, title: item.title }]
    : item.kind === "mention" ? [{ ref: item.ref, title: item.title, changed: "read-latest" as const }] : []);
  const seenPicks = new Set<string>();
  const uniquePicks = picks.filter(pick => {
    const key = selectionMaterialKey(pick);
    if (seenPicks.has(key)) return false;
    seenPicks.add(key);
    return true;
  });
  // A new round takes the session's own materials too, each once.
  const given: CodingPickedMaterial[] = run ? uniquePicks : [...s.materialSelections.get(id) ?? []], known = new Set(given.map(selectionMaterialKey));
  const brought = (s.brought.get(id) ?? []).filter(one => !known.has(selectionMaterialKey(one)));
  for (const one of brought) { known.add(selectionMaterialKey(one)); given.push({ ref: one.ref, title: one.title }); }
  if (!run) for (const pick of uniquePicks) if (!known.has(selectionMaterialKey(pick))) { known.add(selectionMaterialKey(pick)); given.push(pick); }
  // Taken: the command chosen for them goes, and so does a draft of them kept since the person turned elsewhere and the box was let go.
  const box = refs.composer, taken = () => {
    command?.sent();
    spend(page, id, brought);
    if (refs.composer !== box) void refs.draft.took(id, input.text).catch(error => status(page, { error }));
  };
  const arrived = () => { acknowledge(); taken(); };
  (s.sendingSessions ??= new Set()).add(id);
  (s.composerSendingSessions ??= new Set()).add(id);
  refs.draft.sending(id, input.request_id);
  // Written on the front page, the words begin their conversation, and it is there to be watched at once; its tab opens once they went.
  if (first) showTalk(page, true);
  controls(page);
  try {
    if (command?.verify) {
      await command.verify();
      check?.();
      if (runId !== (roundActive(page) ? s.lastRun!.ref.run_id : undefined)) throw new Unready(readText("coding.composer.cancelled"));
    }
    if (run) {
      status(page, await refs.inputReceipts.steer(id, run.ref.run_id, task, input.delivery ?? "next-boundary", uniquePicks, arrived, commandPrompt));
      if (s.current === id) s.freshSentText?.add(task);
    } else {
      // What the person just sent is what they want to see, wherever they were reading.
      s.follow.resume();
      const went = await refs.inputReceipts.open(id, task, arrived, () => newRound(page, id, task, structuredClone(given), images, commandPrompt, check)).catch(async (error: { code?: unknown }) => {
        // The conversation went on by itself as they were being sent: they go into the round that just began. What was chosen with them, pictures too, waits for a round of its own.
        if (error.code !== "agent.session_busy" || await readCurrent(page) !== "read" || s.current !== id || !roundActive(page)) throw error;
        check?.();
        if (images.length) throw new Unready(readText("coding.images.next-round"));
        if (!asUnderWay(page)) throw error;
        // Nothing else was chosen (`asUnderWay`), so what they were given is what the box held with them, a passage brought to it included.
        status(page, await refs.inputReceipts.steer(id, s.lastRun!.ref.run_id, task, input.delivery ?? "next-boundary", given, arrived, commandPrompt));
        return true;
      });
      if (!went) return { state: "failed", message: readText("coding.composer.cancelled") };
    }
    taken();
    // Someone who went back to the front page while it was on its way stays there.
    if (first && s.current === id && s.sessionOnShow) page.host.openItem(CODING_PLUGIN_ID, id, sessionTitle(s.state.sessions.find(item => item.session_id === id)));
    surfaceChanged(page, id);
    void refreshState(page).then(() => readCurrent(page)).catch(error => status(page, { error }));
    return { state: "sent" };
  } catch (error) {
    if (first && s.current === id && !refs.inputReceipts.inDoubt(id, "new-round")) showTalk(page, false);
    if (error instanceof Unready) return { state: "failed", message: error.message, ...(typeof error.reason === "string" ? {} : { feedback: "page" }) };
    // Words whose arrival is not known are checked, never sent blind: reading the session shows whether they landed, and if they did
    // not, sending them again goes under the same key.
    if (refs.inputReceipts.inDoubt(id, run ? "round" : "new-round")) return { state: "unknown", check: async () => {
      if (refs.inputReceipts.consumeNotSent?.(id)) return "not-sent";
      // Only this conversation's own read says what became of it: another may be on show by the time it is back.
      const read = s.current === id && await readCurrent(page) === "read" && s.current === id;
      return read ? refs.inputReceipts.settled(id, Boolean(s.lastData?.session.submitting)) : "unknown";
    } };
    const recovery = stepOf(error);
    const failures = failedMaterialsOf(error);
    const unreadable = input.materials.flatMap((item, index) => {
      if (item.kind === "attachment") return [];
      const key = selectionMaterialKey(item), failed = failures?.find(one => (one.key ?? selectionMaterialKey(given[one.index ?? -1])) === key);
      return failed ? [{ index, reason: failedMaterialWhy(failed) }] : [];
    });
    // The page explains the failure only on the session it shows; one the person left behind is said by the composer itself.
    if (s.current !== id) return { state: "failed", message: molisWorkRequest.text(error, readText("coding.error.request")), ...(recovery ? { recovery } : {}), ...(unreadable.length ? { unreadable } : {}) };
    status(page, { error });
    return { state: "failed", message: readText("coding.error.request"), feedback: "page", ...(unreadable.length ? { unreadable } : {}) };
  } finally {
    s.sendingSessions?.delete(id);
    s.composerSendingSessions?.delete(id);
    controls(page);
  }
}

/**
 * Words written elsewhere on the page (a remark under a changed line) go where the box's would: into the round under way, else as a
 * new round with the choices the box shows. What the box holds is not touched. A send whose answer was lost goes again under the same
 * identity when the same words are sent once more; `landed` is told when a read shows they had arrived.
 */
export async function sendBeside(page: Page, id: string, text: string, landed: () => void): Promise<void> {
  const { readText, refs, s } = page, reason = missing(page);
  if (s.current !== id || sessionSending(page, id)) throw new Error(readText("coding.composer.busy"));
  if (reason) throw new Unready(reason);
  const run = roundActive(page) ? s.lastRun! : null;
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    if (run) {
      await refs.inputReceipts.steer(id, run.ref.run_id, text, "next-boundary", [], landed);
    } else {
      s.follow.resume();
      if (!await refs.inputReceipts.open(id, text, landed, () => newRound(page, id, text, structuredClone(s.materialSelections.get(id) ?? []), undefined, undefined))) throw new Error(readText("coding.composer.cancelled"));
    }
    if (s.current === id) s.freshSentText?.add(text);
    void refreshState(page).then(() => readCurrent(page)).catch(error => status(page, { error }));
  } finally {
    s.sendingSessions?.delete(id);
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
  let keptImages = sessionImages.get(page);
  if (!keptImages) sessionImages.set(page, keptImages = new Map());
  let images = id ? keptImages.get(id) ?? null : null;
  if (id && !images) {
    images = codingImages(page, () => id, () => models.current(), () => {
      const value = models.sighted(), one = s.state.models.find(model => JSON.stringify([model.provider_id, model.model_id]) === value);
      return one ? { label: one.label, choose: () => { models.choose(value); configurationChanged(page); refs.composer.refresh(); } } : null;
    });
    keptImages.set(id, images);
  }
  refs.images = images;
  refs.nextRound = () => drawNextRound(page);
  const side = document.documentElement.hasAttribute("data-page-side");
  refs.composer = window.molisComposer(q("[data-coding-input]"), {
    kind: "ai", entry: "session", labels: refs.composerLabels, sources: true,
    ...(side ? { placement: "local" } : {}),
    ...(id ? { draft: { adapter: refs.draft.adapter(id) } } : {}),
    // The words go on screen the moment they are sent (input-receipts.ts), so the box starts afresh: words that did not arrive come back.
    newDraftOnSend: { checking: readText("coding.sent.checking"), restore: readText("coding.sent.restore"), returnToDraft: readText("coding.sent.return-to-draft") },
    receiver: () => {
      // Until the front page has a conversation to begin, the bar is the Assistant's (one input, O3).
      if (side || !s.current) return null;
      const session = s.sessionOnShow ? s.state.sessions.find(item => item.session_id === s.current) : undefined;
      // 「发给」 lists the latest few other sessions too; picking one opens it as its row in the list would (§10.4).
      const others = s.state.sessions.filter(item => item.session_id !== s.current && !item.unstarted).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, OTHERS)
        .map(item => ({ id: item.session_id, label: sessionTitle(item) || readText("coding.session.untitled"), detail: readText("coding.receiver.detail") }));
      return { label: sessionTitle(session) || readText(s.sessionOnShow ? "coding.session.untitled" : "coding.session.new-title"), icon: "code", detail: readText("coding.receiver.detail"), others,
        choose: (other: string) => { const item = s.state.sessions.find(one => one.session_id === other); if (!item) return; page.host.openItem(CODING_PLUGIN_ID, other, sessionTitle(item)); void select(page, other); } };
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
    // A passage let go over the box from another page is kept as a material of this session, never as the person's own words.
    ...(id ? { excerpts: { keep: (excerpt, signal) => api<ComposerPickItem>(page, sessionPath(id) + "/excerpts", "POST", { ...excerpt }, signal) } } : {}),
    // Said in the composer's status line rather than by a send that does nothing.
    required: () => refs.images?.waiting(refs.composer) || refs.prompts?.required() || missing(page),
    notice: () => refs.images && refs.composer ? refs.images.notice(refs.composer) : null,
    submit: (input, _signal, acknowledge) => submit(page, id, input, acknowledge),
  });
}
