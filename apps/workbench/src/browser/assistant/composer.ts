import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantNameable, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { createImeGuard, stepOf, type ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ComposerControl, ComposerDelivery, ComposerDraftAdapter, ComposerHandle, ComposerOptions, ComposerOutcome, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { assistantComposerLabels } from "../../assistant-composer-labels.js";
import { sameFile } from "../browser-utils.js";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import { createAttachments } from "./attachments.js";
import type { createAttentionObjects } from "./attention-objects.js";
import type { createCatalog, createStarters } from "./catalog.js";
import type { createChoosers } from "./choosers.js";
import type { createDrafts, Draft } from "./drafts.js";
import type { createHead, createInfo } from "./head.js";
import type { createMaterials } from "./materials.js";
import type { createPermissions } from "./permissions.js";
import { folderPicker, namePicker } from "./question-editors.js";
import type { createSend, Extra, ProjectOnce, SendError } from "./send.js";
import { attr, isMacPlatform } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { Api, Display, Editor, Host, ReadText, Selection, Session, Store } from "./types.js";

interface Options {
  api: Api; permissions: ReturnType<typeof createPermissions>;
  switchTo: (id: string | null) => Promise<void>; scopeLabel: (scope: AssistantWork["scope"], title?: string) => string;
  info: ReturnType<typeof createInfo>; targeting: Selection; choices: ReturnType<typeof createChoosers>;
  openSendTo: () => void; newDraftKey: () => string; heading: ReturnType<typeof createHead>;
  paintAim: (sync?: boolean) => void; drafts: ReturnType<typeof createDrafts>;
  catalog: ReturnType<typeof createCatalog>; control: (kind: string, extra?: object) => Promise<void>;
  closeSendTo: (back: boolean) => void; isLive: (state: string) => boolean; paintItemPill: () => void;
  sender: ReturnType<typeof createSend>; starters: ReturnType<typeof createStarters>;
  showError: (error: unknown) => void; host: Host; readText: ReadText; getWork: () => AssistantWork | null;
  reload: () => Promise<void>; poll: () => void; session: Session; store: Store; editorState: Editor;
  compose: HTMLElement; workNav: HTMLElement | null; setWorks: (open: boolean, source?: "add") => void;
  worksToggle: HTMLElement | null; materials: ReturnType<typeof createMaterials>;
  attention: ReturnType<typeof createAttentionObjects>; layout: ReturnType<typeof createLayout>;
  sideToggle: HTMLElement | null; panel: HTMLElement; display: Display; island: HTMLElement;
  setPanel: (open: boolean, options?: { resume: boolean }) => void; input: HTMLTextAreaElement;
}

type Popover = [HTMLElement | null, (open: boolean) => void, ...(HTMLElement | null)[]];

function buildReceiverAndControls(opts: Options, startNew: () => void, openConversation: () => boolean) {
  const { session, targeting, heading, switchTo, input, readText, getWork, scopeLabel, choices, openSendTo, materials, setPanel, setWorks, island, paintAim, info } = opts;
  /** On the project list, once something is written for a new conversation: the space it is about. */
  const spaceNow = () => !input.value.trim() && !opts.editorState.sending ? null : opts.host.spaces?.().find(one => one.current) ?? null;
  const receiverNow = () => {
    const work = getWork();
    const open = globalThis.molisBarReceivers?.front() || session.project || opts.host.spaces ? openSendTo : openConversation;
    const expanded = opts.panel?.hasAttribute("data-max");
    const project = expanded && session.project && choices.selectedPartition() === session.project.id
      ? session.project.title || readText("workbench.assistant-island.project") : "";
    const place = session.project && targeting.nextScope !== "project" ? readText("workbench.assistant-island.personal") + " · " : "";
    const about = heading.eventOf();
    if (about && !work?.reply_target) return { open, icon: "sparkles" as const, label: about.title, reset: () => { void switchTo(null); input.focus(); }, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") };
    const space = work ? null : project ? { label: project } : spaceNow();
    if (!work && !place && !globalThis.molisBarReceivers?.front() && targeting.nextExec === "assistant" && !targeting.nextChar) return space && { open: openSendTo, icon: "folder" as const, label: space.label };
    if (!work) return { open, icon: "sparkles" as const, label: (space ? space.label + " · " : "") + place + (targeting.nextExec !== "assistant" ? choices.executorOffer(targeting.nextExec)?.title || choices.executorIssue() : targeting.nextChar ? targeting.nextChar.title : readText("workbench.common.assistant")) };
    const where = expanded || work.scope?.project_id !== session.project?.id ? scopeLabel(work.scope, work.scope_title) : "";
    const to = work.executor.kind === "plugin" ? work.executor.title : choices.chosenCharacter()?.title || (globalThis.molisBarReceivers?.front() ? readText("workbench.common.assistant") : "");
    const destination = work.reply_target ? readText("workbench.assistant-composer.original-comment-title", { title: work.reply_target.title }) : where;
    const label = [to, destination].filter(Boolean).join(" · ");
    return label ? { open, icon: "sparkles" as const, label, reset: startNew, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") } : null;
  };
  const controlsNow = (): ComposerControl[] => {
    const work = getWork(), list: ComposerControl[] = [], needsTo = (Boolean(session.project) || Boolean(opts.host.spaces)) && !receiverNow();
    const page = materials.pageToAdd();
    if (page) list.push({ kind: "button", id: "page:" + page.key, icon: "file", label: readText("workbench.assistant-composer.quote-page"), title: page.title, disabled: page.disabled, run: () => { page.add(); input.focus(); } });
    list.push({ kind: "button", id: "conversations", icon: "message", label: readText("workbench.assistant-composer.switch-conversation"), run: () => { setPanel(true); setWorks(true, "add"); } });
    if (needsTo) list.push({ kind: "button", id: "to", icon: "send", label: readText("workbench.assistant-composer.send-to") + " " + readText("workbench.common.assistant"), run: openSendTo });
    if (work || session.curEvent) list.push({ kind: "button", id: "new", icon: "plus", label: readText("workbench.assistant-composer.new-conversation"), run: startNew });
    if (island.hasAttribute("data-side-shown")) return list;
    if (!work && targeting.nextExec !== "assistant") list.push({ kind: "select", id: "executor", label: readText("workbench.assistant-dock.who-does"),
      options: choices.executorChoices().map((one) => ({ value: one.id, disabled: one.disabled, label: one.label + (one.id === targeting.nextExec && materials.executorSession(one.id) ? " · " + readText("workbench.assistant-island.session") : "") })), value: targeting.nextExec,
      change: (value) => { targeting.nextExec = value; targeting.nextMode = ""; if (value !== "assistant") targeting.nextChar = undefined; paintAim(); info.paintSum(); } });
    const offer = choices.modeOffer();
    if (offer && offer.modes.length && (work || !materials.executorSession(targeting.nextExec))) list.push({ kind: "select", id: "mode", label: readText(work ? "workbench.assistant-dock.mode-next-turn" : "workbench.assistant-island.mode-first-turn"),
      options: choices.modeRows(offer).map((mode) => ({ value: mode.id, label: mode.label })), value: work?.executor.kind === "plugin" ? work.executor.mode || offer.default_mode : targeting.nextMode || offer.default_mode,
      change: (value) => void choices.applyMode(value) });
    if ((!needsTo || work) && choices.allowsCharacter()) list.push({ kind: "button", id: "character", icon: "user", label: choices.roleButtonLabel(), title: readText("workbench.assistant-dock.which-character-carries"), run: choices.openRolePicker });
    return list;
  };
  const deliveryNow = (): ComposerDelivery => {
    const work = getWork(), sessionId = work ? (work.executor.kind === "plugin" ? work.executor.session_id : work.session_id) : null;
    const queue: ComposerDelivery["after-run"] = sessionId ? { available: true } : { available: false, reason: work ? readText("workbench.assistant-composer.this-work-has-not-run-a-turn-yet") : readText("workbench.assistant-composer.there-is-no-work-to-queue-for-yet") };
    return { "next-boundary": { available: true }, interrupt: { available: true }, "after-run": queue };
  };
  return { receiverNow, controlsNow, deliveryNow };
}

function bindComposerEvents(
  opts: Options, imeTail: Pick<ImeGuard, "bind" | "isActive">,
  openConversation: () => boolean,
) {
  const { compose, editorState, island, session, workNav, setWorks, worksToggle, attention, input, materials, display, panel, layout, sideToggle, setPanel } = opts;
  imeTail.bind(island, session.signal);
  compose.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || imeTail.isActive(event)) return;
    if (editorState.boundPage || !(event.target as HTMLTextAreaElement).matches?.(".mw-composer__input") || String((event.target as HTMLTextAreaElement).value || "").trim() || compose.querySelector<HTMLElement>(".mw-composer__files")) return;
    if (openConversation()) event.preventDefault();
  }, true);
  const popovers = (): Popover[] => [[workNav, setWorks, island.querySelector<HTMLElement>("[data-assistant-more]"), worksToggle, island.querySelector<HTMLElement>("[data-assistant-panel-close]")], [attention.pop, attention.close, attention.trigger]];
  document.addEventListener("pointerdown", (event) => {
    const t = event.target as Node;
    if (!island.isConnected || t?.nodeType !== 1) return;
    for (const [pop, close, ...btns] of popovers()) if (pop && !pop.hidden && !pop.contains(t) && !btns.some((b) => b?.contains(t))) close(false);
  }, { signal: session.signal });
  document.addEventListener("keydown", (event) => {
    if (!island.isConnected || event.key !== "Escape" || event.defaultPrevented || imeTail.isActive(event) || (event.target as Element)?.closest?.("dialog[open], [popover]:popover-open, .mw-presentation__more[open]") || island.querySelector("dialog[open]")) return;
    const stop = () => { event.preventDefault(); event.stopPropagation(); }, put = ([pop, close, btnEl]: Popover) => pop && !pop.hidden && (stop(), close(false), (materials.visible(btnEl) ? btnEl : input)?.focus(), true);
    const [worksOpen, objects] = popovers();
    if (put(worksOpen)) return;
    if (display.presentation?.on && island.closest("[data-assistant-directory=over]")) { stop(); display.presentation.closeDrawer(); document.querySelector<HTMLElement>("[data-directory-toggle], .arrival-titlebar [data-assistant-chrome]")?.focus(); return; }
    if (island.contains(event.target as Node) && panel && !panel.hidden && !layout.spacious() && display.drawerOpen) { stop(); layout.setSide(false); (island.closest("[data-workspace]")?.querySelector<HTMLElement>("[data-assistant-info-toggle]") ?? sideToggle)?.focus(); return; }
    if (put(objects)) return;
    if (!panel || panel.hidden || !island.contains(event.target as Node)) return;
    stop();
    if (display.presentation?.on) display.presentation.restore(); else { setPanel(false); input.focus(); }
  }, { signal: session.signal });
}

export function createComposer(options: Options) {
  const { api, permissions, switchTo, targeting, choices, openSendTo, newDraftKey, heading, paintAim, drafts, catalog, control, closeSendTo, isLive, paintItemPill, sender, starters, showError, host, readText, getWork, reload, poll, session, editorState, compose, materials, panel, island, setPanel, input } = options;
  const mac = isMacPlatform(), words = assistantComposerLabels(readText, mac), assistantWords = assistantComposerLabels(readText, mac, "conversations");
  const folders = folderPicker(api, readText, () => {
    const work = getWork();
    if (editorState.boundPage || !session.project || choices.selectedPartition() !== session.project.id || (work ? work.executor.kind !== "assistant" || work.reply_target || work.delegated_by || isLive(work.state) : targeting.nextExec !== "assistant")) return null;
    return JSON.stringify([session.project.id, session.curId, session.curEvent]);
  });
  /** Only the Assistant's own conversations hand on: there, @ names whom. */
  const handsOn = () => { const work = getWork(); return !editorState.boundPage && (work ? work.executor.kind === "assistant" && !work.reply_target && !work.delegated_by && !work.arrangement : targeting.nextExec === "assistant"); };
  const names = namePicker(options.store, readText, () => "molis.assistant.names:" + choices.selectedPartition(), () => handsOn() ? choices.partitionApi<AssistantNameable[]>(choices.selectedPartition(), "names" + (session.curId ? "?work=" + encodeURIComponent(session.curId) : "")) : null);
  const namedIn = (words: string) => handsOn() ? names.named(words) : [];
  const withFiles = new WeakSet<Draft>(), attachments = new WeakMap<Draft, ReturnType<typeof createAttachments>>();
  const startNew = () => { void heading.startNew(); input.focus(); };
  const openConversation = () => { if (getWork()) { setPanel(true); reload().then(poll); return true; } if (session.works.length) { setPanel(true); options.setWorks(true); return true; } return false; };
  const { receiverNow, controlsNow, deliveryNow } = buildReceiverAndControls(options, startNew, openConversation);
  let composer: ComposerHandle | null = null, mountedFor: string | null = null, draftHere: Draft | null = null, painted = "";
  // Set by the first edit since this box was mounted: from then on what it shows is what there is, an emptied one too.
  let edited = false;
  input.addEventListener("input", () => { edited = true; }, { signal: session.signal });
  const pageInFront = () => { const page = globalThis.molisBarReceivers?.front() || null; if (editorState.declined && page !== editorState.declined) editorState.declined = null; return !page || page === editorState.declined ? null : page; };
  const askAssistant = () => { const page = globalThis.molisBarReceivers?.front() || null; if (page && editorState.declined !== page) { editorState.declined = page; syncComposer(); heading.drawHead(); } };
  if (panel) { const observer = new MutationObserver(() => { if (panel.hidden) editorState.declined = null; syncComposer(); }); observer.observe(panel, { attributes: true, attributeFilter: ["hidden", "data-max"] }); session.signal.addEventListener("abort", () => observer.disconnect(), { once: true }); }
  const asOutcome = (res: Awaited<ReturnType<typeof sender.post>>, id: string): ComposerOutcome => res.consumed === false ? { state: "failed", message: readText("workbench.assistant-composer.the-original-send-is-confirmed-the-draft-here") } : ({ state: "sent", ...(res.outcome === "repeated" || res.outcome === "queued" ? { receipt: { input_id: "send." + id, replayed: res.outcome === "repeated", delivered: res.outcome === "queued" ? "queued" : "run" } } : {}) });
  const submit = async (sent: ComposerSubmission, before: Promise<number> | undefined, projectOnce: ProjectOnce, cleared?: (revision: number) => void): Promise<ComposerOutcome> => {
    const { materials: list, over, positions } = attachments.get(draftHere!)!.take(sent.materials);
    if (over.length) return { state: "failed", message: over[0].reason, unreadable: over };
    const folder = folders.current(), asked = { workspace_id: folder?.workspace_id, hand_to: namedIn(sent.text), projectOnce, edit: draftHere?.savedEdit, request_id: sent.request_id, delivery: sent.delivery, materials: list, ...(before ? { before } : {}) };
    return sender.post(sent.text.trim(), asked).then(res => {
      if (res.consumed) {
        folders.take(folder);
        // The list may already be showing the next edit. Only the Send receipt owns this revision.
        if (res.cleared_draft_revision !== undefined) cleared?.(res.cleared_draft_revision);
      }
      return asOutcome(res, sent.request_id);
    }, (error: SendError) => {
      if (error.checkSend) return { state: "unknown", check: () => { editorState.sending += 1; return error.checkSend!(cleared).then(state => { if (state === "sent") folders.take(folder); return state; }).finally(() => { editorState.sending -= 1; setTimeout(syncComposer, 0); }); } };
      return { state: "failed", message: error.message, recovery: stepOf(error) ?? undefined, feedback: error.feedback, unreadable: (error.body?.details?.unreadable || []).flatMap(one => positions.has(one.material_id) ? [{ index: positions.get(one.material_id)!, reason: one.reason }] : []) };
    });
  };
  const sendNow = async (sent: ComposerSubmission): Promise<ComposerOutcome> => {
    const id = session.curId, projectOnce = editorState.itemScopeDismissed && session.currentWorkItem;
    const owner = id ? drafts.draftFor(id) : undefined;
    const mine = { text: sent.text, mount: mountedFor }, before = owner?.prepare!(sent.text);
    const answered = id ? undefined : drafts.sending(draftHere!); let unknown = false;
    editorState.sending += 1; if (id) drafts.going.set(id, mine);
    try {
      const outcome = await submit(sent, before, projectOnce, projectOnce ? undefined : owner?.cleared);
      const settleProjectSend = async () => { if (!projectOnce) return; if (session.currentWorkItem?.id === projectOnce.id) { editorState.itemScopeDismissed = false; paintItemPill(); } if (owner && before) { try { await owner.settle!(await before); } catch { /* Send already landed. */ } } };
      if (outcome.state === "sent") await settleProjectSend();
      if (outcome.state === "unknown") { unknown = true; return { ...outcome, check: async () => { const state = await outcome.check(); if (state !== "unknown") answered?.(); if (state === "sent") await settleProjectSend(); return state; } }; }
      return outcome;
    } finally {
      if (!unknown) answered?.();
      editorState.sending -= 1;
      if (id && drafts.going.get(id) === mine) { drafts.going.delete(id); drafts.later.delete(id); }
      setTimeout(syncComposer, 0);
    }
  };
  const shown = () => JSON.stringify([folders.current()?.workspace_id, permissions.needsPermission(), receiverNow()?.label, Boolean(getWork()), deliveryNow(), controlsNow().map((one) => [one.id, one.label, "value" in one ? one.value : undefined, "options" in one ? one.options : undefined])]);
  const assistantInputName = () => attr(input, "aria-label", words.input);
  let refreshComposerWords = assistantInputName;
  const mountPage = (target: BarReceiver) => {
    compose.removeAttribute("data-composer-tools-in-add"); const tab = target.itemTabId();
    editorState.mountedEditor = tab ? "tab:" + tab : null; editorState.draftRestoredMount = null; mountedFor = target.key; editorState.boundPage = target; draftHere = null; painted = "";
    island.dataset.receiver = "page"; heading.drawHead(); input.readOnly = false; input.placeholder = target.placeholder;
    const page = target.options as Extract<ComposerOptions, { kind: "ai" }>, optsCopy = Object.defineProperties({} as typeof page, Object.getOwnPropertyDescriptors(page)), labels = optsCopy.labels = {} as typeof page.labels;
    refreshComposerWords = () => { const own = page.labels; Object.assign(labels, words, own, { adding: own.adding ?? words.adding, modes: { ...words.modes, ...own.modes } }); attr(input, "aria-label", labels.input); };
    refreshComposerWords();
    optsCopy.receiver = () => { const named = page.receiver?.(); return named ? { label: named.label, ...(named.icon ? { icon: named.icon } : {}), open: openSendTo } : null; };
    composer = window.molisComposer!(compose, optsCopy); target.bind(composer, input, refreshComposerWords, () => pageInFront() === target);
  };
  const composerKey = () => session.curId || newDraftKey();
  const mountComposer = () => {
    compose.toggleAttribute("data-composer-tools-in-add", true);
    island.removeAttribute("data-receiver");
    heading.drawHead(); paintAim(false); refreshComposerWords = assistantInputName; refreshComposerWords();
    const mountedKey = composerKey(); editorState.mountedEditor = mountedFor = mountedKey; editorState.draftRestoredMount = null;
    draftHere = drafts.draftFor(session.curId); edited = false;
    let upload = attachments.get(draftHere); if (!upload) attachments.set(draftHere, upload = createAttachments({ readText, api }));
    materials.bindDraft(draftHere); painted = shown();
    composer = window.molisComposer!(compose, { kind: "ai", entry: "assistant", labels: assistantWords, draft: { adapter: draftHere as ComposerDraftAdapter },
      notice: sender.previousReceipt(() => composer?.refresh("lines"), (edit, id) => { composer?.landed?.(edit); if (session.signal.aborted || editorState.boundPage || draftHere?.savedEdit !== edit || hasMaterials()) return; void draftHere.sent?.(); void switchTo(id); }, id => composer?.landed?.(id)),
      sendContext: () => JSON.stringify([sender.sendContext(), folders.current()?.workspace_id, namedIn(input.value)]),
      newDraftOnSend: { checking: readText("workbench.assistant-send.checking"), restore: readText("workbench.assistant-send.recover"), returnToDraft: readText("workbench.assistant-send.return-to-draft") },
      async mentionChoices(query, signal) {
        const work = getWork();
        const assistant = !editorState.boundPage && (work ? work.executor.kind === "assistant" && !work.reply_target && !work.delegated_by && !isLive(work.state) : targeting.nextExec === "assistant");
        const [people, skills, directories] = await Promise.all([names.choices(query, signal), assistant ? catalog.mentions(query, signal) : [], folders.choices(query, signal)]);
        return [...people, ...skills, ...directories];
      }, sources: true, chip: folders.chip, receiver: receiverNow, delivery: deliveryNow, get controls() { return controlsNow(); }, get commands() { return catalog.commands(); },
      attachments: upload, onMaterials: () => materials.paintMats(), near: () => { const page = materials.pageObject(); return page ? { kind: page.object.kind, id: page.object.id, plugin_id: page.context.plugin_id } : null; },
      required: () => { if (getWork()?.reply_target) return readText("workbench.assistant-island.return-original-comment-continue"); if (permissions.needsPermission()) return permissions.requirement(); return !String(input.value || "").trim() ? readText("workbench.assistant-composer.write-something-first") : null; },
      stop: () => {
        const work = getWork(), view = session.view;
        if (work?.executor.kind === "assistant" && !work.delegated_by) {
          const reply = view?.work.work_id === work.work_id && view.rounds.at(-1);
          if (!reply) { poll(); return Promise.resolve(); }
          // With a reply under way only that reply stops. Once it is over, what still runs or waits is the work itself.
          if (!isTerminalAgentPhase(reply.phase)) return control("stop", { reply_run_id: reply.run_id });
        }
        return control("stop");
      },
      submit: sendNow });
    const work = getWork(); composer!.setRunning(Boolean(work && isLive(work.state))); paintItemPill();
    const mounted = composer; void mounted.ready?.().then(() => { if (mounted === composer) paintItemPill(); }, () => {});
  };
  function syncComposer() {
    if (session.signal.aborted || !window.molisComposer) return;
    const page = pageInFront(), desiredMount = composerKey();
    if (!page && draftHere && mountedFor !== desiredMount && draftHere === drafts.draftAdapters.get(desiredMount)) { editorState.mountedEditor = mountedFor = desiredMount; painted = ""; }
    if (page ? editorState.boundPage !== page : mountedFor !== desiredMount) {
      if (composer && draftHere) { if (composer.files().length || composer.materials().length) withFiles.add(draftHere); else withFiles.delete(draftHere); drafts.noteLeft(); }
      folders.clear(); composer?.destroy(); editorState.boundPage?.bind(null); editorState.boundPage = null; closeSendTo(false);
      return page ? mountPage(page) : mountComposer();
    }
    if (page || editorState.sending) return;
    const work = getWork(); composer!.setRunning(Boolean(work && isLive(work.state)));
    const now = shown(); if (now !== painted) { painted = now; composer!.refresh(); } paintItemPill();
  }
  /** What the person wrote here and has not sent. A box just mounted gets it back a little later; words put in before that take its place, so they are joined to these. */
  const unsent = async (): Promise<string | null> => {
    if (input.value || edited) return input.value;
    // Null when it could not be read: that is not the same as nothing written.
    const kept = draftHere ? await draftHere.read(session.signal).catch(() => null) : "";
    return edited || input.value ? input.value : kept;
  };
  const hasMaterials = () => Boolean(composer?.files().length || composer?.materials().length || materials.includedSelection() || materials.sendMaterials().length);
  const say = (text: string, extra: Extra) => {
    let mount = editorState.mountedEditor;
    const here = () => !session.signal.aborted && mount === editorState.mountedEditor;
    editorState.sending += 1;
    return sender.post(text, extra).catch((error: SendError) => {
      // Refused after its conversation was founded: that one has the box now.
      const founded = error.body?.details?.work?.work_id;
      if (founded && founded === editorState.mountedEditor) mount = founded;
      if (!here()) return;
      if (!extra.written_by && !extra.work_item_id && !input.value.trim()) starters.setWords(text);
      showError(error);
    }).finally(() => { editorState.sending -= 1; syncComposer(); if (here()) composer?.refresh("lines"); });
  };
  /** False when nothing took them. */
  const addFiles = (chosen: File[]): boolean => { if (editorState.boundPage) { host.showToast?.(readText("workbench.side-panel-browser.files-were-not-given-page"), true); return false; } composer?.attach(chosen); return !!composer; };
  globalThis.molisBarReceiverChanged = syncComposer; session.signal.addEventListener("abort", () => { if (globalThis.molisBarReceiverChanged === syncComposer) globalThis.molisBarReceiverChanged = undefined; }, { once: true });
  // The tag that names the space comes with the first words, and goes with the last.
  if (host.spaces) input.addEventListener("input", () => syncComposer(), { signal: session.signal });
  bindComposerEvents(options, createImeGuard(), openConversation);
  return { syncComposer, askAssistant, handsOn, stripPending: () => (composer && !editorState.boundPage ? composer.materials() : []).map((one) => ({ kind: one.kind === "attachment" ? attachments.get(draftHere!)?.material(one.ref)?.kind || "file" : "object", title: one.title })),
    hasPending: (id: string) => { const draft = drafts.draftAdapters.get(id); return !!draft && (materials.hasPicks(draft) || (draft === draftHere ? Boolean(composer?.files().length || composer?.materials().length) : withFiles.has(draft))); },
    hasMaterials, externalMentions: () => (composer && !editorState.boundPage ? composer.materials() : []).flatMap(one => one.kind === "material" && one.ref?.subject?.kind === "external_session" ? [{ id: one.ref.subject.id, title: one.title }] : []),
    addFiles,
    /** Files off the Shelf: one that waits in this message already is not put there twice. Null when nothing took them. */
    bringFiles: (chosen: File[]): { added: number; undo(): void } | null => {
      const held = composer && !editorState.boundPage ? composer.files() : [], fresh = chosen.filter(file => !held.some(one => sameFile(one, file)));
      if (!fresh.length) return { added: 0, undo: () => {} };
      const into = addFiles(fresh) ? composer : null, draft = draftHere;
      return into && { added: fresh.length, undo: () => {
        into.attach([], fresh);
        if (draft && draft !== draftHere && !into.files().length && !into.materials().length) withFiles.delete(draft);
      } };
    },
    pickFile: () => compose.querySelector<HTMLElement>("[data-composer-add]")?.click(),
    getDraft: () => draftHere, unsent, openConversation, say, checkingReceipt: sender.checkingReceipt, destroyComposer: () => composer?.destroy() };
}
