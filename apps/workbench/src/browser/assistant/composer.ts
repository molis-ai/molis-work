import type {
  ComposerDelivery, ComposerOptions, ComposerControl, ComposerDraftAdapter, ComposerHandle, ComposerSubmission,
  ComposerOutcome,
} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { compositionTail } from "@molis-ai/molis-work-design-system/browser";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { assistantComposerLabels } from "../../assistant-composer-labels.js";
import { folderPicker } from "./folders.js";
import { createAttachments } from "./attachments.js";
import type { createCatalog } from "./catalog.js";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import type { createDrafts, Draft } from "./drafts.js";
import type { createHead } from "./head.js";
import type { createInfo } from "./info.js";
import type { createLayout } from "./layout.js";
import type { createMaterials } from "./materials.js";
import type { createNotices } from "./notices.js";
import type { createPermissions } from "./permissions.js";
import type { createReceipts } from "./receipts.js";
import type { createSend, Extra, ProjectOnce, SendError } from "./send.js";
import { attr } from "./shared.js";
import type { createStarters } from "./starters.js";
import type { ReadText, Host, Session, Selection, Display, Editor, Api } from "./types.js";

interface Options {
  api: Api;
  permissions: ReturnType<typeof createPermissions>;
  refreshDiscussion: () => void;
  switchTo: (id: string | null) => Promise<void>;
  scopeLabel: (scope: AssistantWork["scope"], title?: string) => string;
  info: ReturnType<typeof createInfo>;
  targeting: Selection;
  choices: ReturnType<typeof createChoosers>;
  openSendTo: () => void;
  newDraftKey: () => string;
  heading: ReturnType<typeof createHead>;
  paintAim: (sync?: boolean) => void;
  drafts: ReturnType<typeof createDrafts>;
  catalog: ReturnType<typeof createCatalog>;
  control: (kind: string, extra?: object) => Promise<void>;
  closeSendTo: (back: boolean) => void;
  isLive: (state: string) => boolean;
  paintItemPill: () => void;
  receipts: ReturnType<typeof createReceipts>;
  conversation: ReturnType<typeof createConversation>;
  sender: ReturnType<typeof createSend>;
  starters: ReturnType<typeof createStarters>;
  showError: (error: unknown) => void;
  host: Host;
  readText: ReadText;
  getWork: () => AssistantWork | null;
  reload: () => Promise<void>;
  poll: () => void;
  session: Session;
  editorState: Editor;
  compose: HTMLElement;
  workNav: HTMLElement | null;
  setWorks: (open: boolean, source?: "add") => void;
  worksToggle: HTMLElement | null;
  materials: ReturnType<typeof createMaterials>;
  notifications: ReturnType<typeof createNotices>;
  layout: ReturnType<typeof createLayout>;
  sideToggle: HTMLElement | null;
  panel: HTMLElement;
  display: Display;
  island: HTMLElement;
  setPanel: (open: boolean) => void;
  input: HTMLTextAreaElement;
}

export function createComposer({
  api, permissions, refreshDiscussion, switchTo, scopeLabel, info, targeting, choices, openSendTo, newDraftKey, heading,
  paintAim, drafts, catalog, control, closeSendTo, isLive, paintItemPill, receipts, conversation, sender,
  starters, showError, host, readText, getWork, reload, poll, session, editorState, compose, workNav, setWorks,
  worksToggle, materials, notifications, layout, sideToggle, panel, display, island, setPanel, input,
}: Options) {

  /* ─── The input: the platform's composer ──────────────────────────────── */
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const words = assistantComposerLabels(readText, mac);
  const assistantWords = assistantComposerLabels(readText, mac, "conversations");
  const folders = folderPicker(api, readText, () => {
    const work = getWork();
    if (display.discussionMode || editorState.boundPage || !session.project || choices.selectedPartition() !== session.project.id
      || (work ? work.executor.kind !== "assistant" || work.reply_target || work.delegated_by || isLive(work.state) : targeting.nextExec !== "assistant")) return null;
    return JSON.stringify([session.project.id, session.curId, session.curEvent]);
  });
  // Each adapter owns its own attachment references. Dropping a conversation
  // releases the files even if it was not mounted when access ended.
  const withFiles = new WeakSet<Draft>();
  const attachments = new WeakMap<Draft, ReturnType<typeof createAttachments>>();

  function enterDiscussion(threadId = "") {
    const page = globalThis.molisBarReceivers?.front() || null;
    if (page) editorState.declined = page;
    display.discussionMode = true;
    display.discussionThreadId = threadId || "";
    setPanel(true);
    heading.drawHead();
    paintAim(true);
    void globalThis.molisWorkDiscussion?.openInBottom?.(display.discussionThreadId);
  }
  function leaveDiscussion() {
    if (!display.discussionMode) return;
    display.discussionMode = false;
    globalThis.molisWorkDiscussion?.leaveBottom?.();
    heading.drawHead();
    paintAim(true);
  }
  document.addEventListener("molis:discussion-return-bottom", (event) => {
    enterDiscussion((event as CustomEvent<{threadId?: string}>).detail?.threadId || "");
    input.focus();
  }, { signal: session.signal });
  document.addEventListener("molis:discussion-state", (event) => {
    const detail = (event as CustomEvent<{target?: {threadId: string}; showUnreadDot?: boolean}>).detail || {};
    if (display.discussionMode) {
      display.discussionThreadId = detail.target?.threadId || "";
      heading.drawHead();
      syncComposer();
    }
    if (detail.showUnreadDot) host.lineConversation?.({ unread: true });
    refreshDiscussion();
  }, { signal: session.signal });
  // Switching editors flushes and restores each draft by its own key, even when their words match.
  function startNew() {
    void heading.startNew();
    input.focus();
  }
  /** Only name a destination the person cannot infer from this page. Conversation titles live in the panel header. */
  const receiverNow = () => {
    const work = getWork();
    // With a project or a page in front that takes words, the tag opens 「发给」 (O4 + BLIND-25), so the person can switch between Assistant and Discussion.
    const open = globalThis.molisBarReceivers?.front() || session.project ? openSendTo : openConversation;
    if (display.discussionMode) {
      return {
        open,
        icon: "message" as const,
        label: globalThis.molisWorkDiscussion?.activeTitle?.() || readText("workbench.discussion.main-title"),
        reset: () => { leaveDiscussion(); input.focus(); },
        resetLabel: readText("workbench.assistant-dock.ask-assistant-instead"),
      };
    }
    // A new work that will not be put in this page's place (a personal one typed on a project page) names where it goes first.
    const place = session.project && targeting.nextScope !== "project" ? readText("workbench.assistant-island.personal") + " · " : "";
    // An event's tab in front: the words are about that event (WLN-03); the cross goes back to now.
    const about = heading.eventOf();
    if (about && !work?.reply_target) return { open, icon: "sparkles" as const, label: about.title, reset: () => { void switchTo(null); input.focus(); }, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") };
    // A new work of the Assistant's, on a page that takes no words of its own, is what the input is for: it needs no name.
    if (!work && !place && !globalThis.molisBarReceivers?.front() && targeting.nextExec === "assistant" && !targeting.nextChar) return null;
    if (!work) return { open, icon: "sparkles" as const, label: place + (targeting.nextExec !== "assistant" ? choices.executorOffer(targeting.nextExec)?.title || choices.executorIssue() : targeting.nextChar ? targeting.nextChar.title : readText("workbench.common.assistant")),
    };
    const where = work.scope?.project_id !== session.project?.id ? scopeLabel(work.scope, work.scope_title) : "";
    // The next round may have a different Character from the previous round.
    const to = work.executor.kind === "plugin" ? work.executor.title : choices.chosenCharacter()?.title
      || (globalThis.molisBarReceivers?.front() ? readText("workbench.common.assistant") : "");
    const destination = work.reply_target ? readText("workbench.assistant-composer.original-comment-title", { title: work.reply_target.title }) : where;
    const label = [to, destination].filter(Boolean).join(" · ");
    return label ? { open, icon: "sparkles" as const, label, reset: startNew, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") } : null;
  };
  /* The choices that are the next Send's, in the bar only once they differ from the default and while the side pane, where they
     are chosen, is not shown: who carries a new work, the plugin session's mode, the Character. What the next Send does while the
     turn waits on its question is the receipt chip above the input (ai-input-receipts §4.1), not a control here. */
  const controlsNow = () => {
    if (display.discussionMode) return [];
    const work = getWork(), list: ComposerControl[] = [], needsTo = Boolean(session.project) && !receiverNow();
    const page = materials.pageToAdd();
    if (page) list.push({ kind: "button", id: "page:" + page.key, icon: "file", label: readText("workbench.assistant-composer.quote-page"),
      title: page.title, disabled: page.disabled, run: () => { page.add(); input.focus(); } });
    list.push({ kind: "button", id: "conversations", icon: "message", label: readText("workbench.assistant-composer.switch-conversation"), run: () => { setPanel(true); setWorks(true, "add"); } });
    if (needsTo) list.push({ kind: "button", id: "to", icon: "send", label: readText("workbench.assistant-composer.send-to") + " " + readText("workbench.common.assistant"), run: openSendTo });
    if (work || session.curEvent) list.push({ kind: "button", id: "new", icon: "plus", label: readText("workbench.assistant-composer.new-conversation"), run: startNew });
    // With the side pane shown, its summary (「谁来做」「方式」, the Character) is where these are chosen, as before K3: one place for
    // each choice, so the composer does not repeat them (implementation-plan §3.2's 「更多」 is the narrow composer's fold, not this).
    if (island.hasAttribute("data-side-shown")) return list;
    if (!work && targeting.nextExec !== "assistant") list.push({ kind: "select", id: "executor", label: readText("workbench.assistant-dock.who-does"),
      options: choices.executorChoices().map((one) => ({ value: one.id, disabled: one.disabled, label: one.label + (one.id === targeting.nextExec && materials.executorSession(one.id) ? " · " + readText("workbench.assistant-island.session") : "") })), value: targeting.nextExec,
      change: (value) => { targeting.nextExec = value; targeting.nextMode = ""; if (value !== "assistant") targeting.nextChar = undefined; paintAim(); info.paintSum(); } });
    // A new work that continues a session open on the page runs in that session's own mode, shown once it is the work's.
    const offer = choices.modeOffer();
    if (offer && offer.modes.length && (work || !materials.executorSession(targeting.nextExec))) list.push({ kind: "select", id: "mode", label: readText(work ? "workbench.assistant-dock.mode-next-turn" : "workbench.assistant-island.mode-first-turn"),
      options: choices.modeRows(offer).map((mode) => ({ value: mode.id, label: mode.label })), value: work?.executor.kind === "plugin" ? work.executor.mode || offer.default_mode : targeting.nextMode || offer.default_mode,
      change: (value) => void choices.applyMode(value) });
    if ((!needsTo || work) && choices.allowsCharacter()) list.push({ kind: "button", id: "character", icon: "user", label: choices.roleButtonLabel(),
      title: readText("workbench.assistant-dock.which-character-carries"), run: choices.openRolePicker });
    return list;
  };
  const deliveryNow = (): ComposerDelivery => {
    const work = getWork();
    // An answer goes to the question, and words for the questionnaire into its draft: neither reaches the turn as a supplement.
    const answering = receipts.target() === "answer" || receipts.into();
    const why = { available: false, reason: readText("workbench.assistant-composer.this-send-answers-the-question-above-switch-to") };
    // 2026-11-09 audit fix (user decision): without a running turn, 下一轮再做 is a queue the next turn the person begins carries
    // (K0b's receipt says queued). A work that never ran has no round to wait behind; a new work is no work at all: say why.
    const sessionId = work ? (work.executor.kind === "plugin" ? work.executor.session_id : work.session_id) : null;
    const queue: ComposerDelivery["after-run"] = sessionId ? { available: true } : { available: false, reason: work ? readText("workbench.assistant-composer.this-work-has-not-run-a-turn-yet") : readText("workbench.assistant-composer.there-is-no-work-to-queue-for-yet") };
    return { "next-boundary": { available: true },
      interrupt: answering ? why : { available: true },
      "after-run": answering ? why : queue };
  };
  let composer: ComposerHandle | null = null, mountedFor: string | null = null, draftHere: Draft | null = null;
  let painted = "";
  /* One input (unified-input-voice §10.3, O2): a framed page in front that takes words (Coding's session) is the receiver; the
     bar mounts the composer on its options, and the Assistant's own parts around the box step aside while it is. */

  // Staged in its own tab the Assistant is what the person is looking at: the bar stays the Assistant's. So it does on a page the
  // person chose the Assistant over (「发给」, 改成问助理, an event or a conversation opened here), until they pick the page again or
  // another page comes to the front. With the page as the receiver the conversation column does not repeat the page's conversation.
  const pageInFront = () => {
    const page = globalThis.molisBarReceivers?.front() || null;
    if (editorState.declined && page !== editorState.declined) editorState.declined = null;
    return !page || page === editorState.declined ? null : page;
  };
  function askAssistant() { const page = globalThis.molisBarReceivers?.front() || null; if (page && editorState.declined !== page) { editorState.declined = page; syncComposer(); heading.drawHead(); } }
  // Closing the Assistant hands the bar back to the page in front, even one the person had chosen the Assistant over.
  if (panel) {
    const observer = new MutationObserver(() => { if (panel.hidden) editorState.declined = null; syncComposer(); });
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    session.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  /** One Send from the composer: the work it is for is the one in front now, whatever the person opens while it is on its way. */
  const sendNow = async (sent: ComposerSubmission): Promise<ComposerOutcome> => {
    if (display.discussionMode) {
      editorState.sending += 1;
      try {
        return await globalThis.molisWorkDiscussion!.send(sent.text);
      } catch (error) {
        const coded = error as { text_key?: string; text_args?: Record<string, string | number> } | null;
        return {
          state: "failed",
          message: coded?.text_key ? readText(coded.text_key, coded.text_args) : readText("workbench.discussion.request-failed"),
        };
      } finally {
        editorState.sending -= 1;
        setTimeout(syncComposer, 0);
      }
    }
    const id = session.curId, projectOnce = editorState.itemScopeDismissed && session.currentWorkItem, mine = { text: sent.text, mount: mountedFor };
    const before = id ? drafts.draftFor(id).prepare!(sent.text) : undefined;
    const owner = draftHere!;
    editorState.sending += 1; if (id) drafts.going.set(id, mine);
    try {
      // submit captures the visible destination before the composer starts the next edit.
      const pending = submit(sent, before, projectOnce);
      receipts.submitted(owner);
      const outcome = await pending;
      const settleProjectSend = async () => {
        if (!projectOnce) return;
        if (session.currentWorkItem?.id === projectOnce.id) {
          editorState.itemScopeDismissed = false;
          paintItemPill();
        }
        if (id && before) {
          try { await drafts.draftFor(id).settle!(await before); }
          catch { /* Send already landed; draft cleanup failure must not convert outcome to failed. */ }
        }
      };
      if (outcome.state === "sent") await settleProjectSend();
      if (outcome.state === "unknown") return { ...outcome, check: async () => {
        const state = await outcome.check();
        if (state === "sent") await settleProjectSend();
        return state;
      } };
      return outcome;
    } finally {
      editorState.sending -= 1;
      if (id && drafts.going.get(id) === mine) {
        drafts.going.delete(id);
        drafts.later.delete(id);
      }
      setTimeout(syncComposer, 0);
    }
  };
  const shown = () => JSON.stringify([folders.current()?.workspace_id, permissions.needsPermission(), display.discussionMode, display.discussionThreadId, receiverNow()?.label, Boolean(getWork()), deliveryNow(), controlsNow().map((one) => [one.id, one.label, "value" in one ? one.value : undefined, "options" in one ? one.options : undefined])]);
  const assistantInputName = () => attr(input, "aria-label", words.input);
  let refreshComposerWords = assistantInputName;
  // A framed composer can remount in the same object tab. Keep the tab identity only for restoring its editor.

  const mountPage = (target: BarReceiver) => {
    compose.removeAttribute("data-composer-tools-in-add");
    const tab = target.itemTabId();
    editorState.mountedEditor = tab ? "tab:" + tab : null;
    editorState.draftRestoredMount = null;
    mountedFor = target.key; editorState.boundPage = target; draftHere = null; painted = "";
    island.dataset.receiver = "page"; heading.drawHead(); input.readOnly = false; input.placeholder = target.placeholder;
    // The page's own words, with the bar's where it gave none; its options are read live (getters kept), only the words are filled.
    const page = target.options as Extract<ComposerOptions, { kind: "ai" }>;
    const options = Object.defineProperties({} as typeof page, Object.getOwnPropertyDescriptors(page));
    const labels = options.labels = {} as typeof page.labels;
    refreshComposerWords = () => {
      const own = page.labels;
      Object.assign(labels, words, own, { adding: own.adding ?? words.adding, modes: { ...words.modes, ...own.modes } });
      attr(input, "aria-label", labels.input);
    };
    refreshComposerWords();
    // Its tag opens 「发给」; the page's own name and glyph, nothing else of what it said.
    options.receiver = () => { const named = page.receiver?.(); return named ? { label: named.label, ...(named.icon ? { icon: named.icon } : {}), open: openSendTo } : null; };
    composer = window.molisComposer!(compose, options);
    target.bind(composer, input, refreshComposerWords, () => pageInFront() === target);
  };

  const composerKey = () => display.discussionMode && globalThis.molisWorkDiscussion ? globalThis.molisWorkDiscussion.draftKey(display.discussionThreadId) : (session.curId || newDraftKey());
  const mountComposer = () => {
    compose.toggleAttribute("data-composer-tools-in-add", !display.discussionMode);
    if (display.discussionMode) island.dataset.receiver = "discussion"; else island.removeAttribute("data-receiver");
    heading.drawHead(); paintAim(false);
    refreshComposerWords = assistantInputName; refreshComposerWords();
    const mountedKey = composerKey();
    editorState.mountedEditor = mountedFor = mountedKey;
    editorState.draftRestoredMount = null;
    if (display.discussionMode && globalThis.molisWorkDiscussion) {
      // Re-entering this topic while Send is pending must rejoin the same composer revision.
      if (!drafts.draftAdapters.has(mountedKey)) drafts.draftAdapters.set(mountedKey, globalThis.molisWorkDiscussion.draftAdapter(display.discussionThreadId));
      draftHere = drafts.draftAdapters.get(mountedKey)!;
    } else draftHere = drafts.draftFor(session.curId);
    let upload = attachments.get(draftHere);
    if (!upload) attachments.set(draftHere, upload = createAttachments({ readText, api }));
    materials.bindDraft(draftHere);
    receipts.bind(display.discussionMode ? null : draftHere);
    painted = shown();
    // The SDK keys retained attachments and unconfirmed sends by adapter identity.
    // It awaits write() for persistence. Only prepare() consumes the work's revision.
    composer = window.molisComposer!(compose, { kind: "ai", entry: "assistant", labels: display.discussionMode ? words : assistantWords, draft: { adapter: draftHere as ComposerDraftAdapter },
      notice: display.discussionMode ? undefined : sender.previousReceipt(() => composer?.refresh("lines"), (edit, id) => {
        // Only the original, unedited opening can be put away after reload.
        // Even retyping the same words or adding a single file keeps the new draft.
        if (session.signal.aborted || editorState.boundPage || display.discussionMode || draftHere?.savedEdit !== edit || hasMaterials()) return;
        void draftHere.sent?.();
        void switchTo(id);
      }),
      captureTarget: receipts.captureTarget,
      sendContext: display.discussionMode ? undefined : () => JSON.stringify([sender.sendContext(), folders.current()?.workspace_id]),
      newDraftOnSend: display.discussionMode ? undefined : { checking: readText("workbench.assistant-send.checking"), restore: readText("workbench.assistant-send.recover"), returnToDraft: readText("workbench.assistant-send.return-to-draft") },
      mentionChoices: folders.choices, chip: folders.chip,
      receiver: receiverNow, delivery: deliveryNow, get controls() { return controlsNow(); }, get commands() { return display.discussionMode ? [] : catalog.commands(); },
      attachments: upload, onMaterials: () => materials.paintMats(),
      near: () => { const page = materials.pageObject(); return page ? { kind: page.object.kind, id: page.object.id, plugin_id: page.context.plugin_id } : null; },
      required: () => {
        if (!display.discussionMode) {
          if (receipts.expired()) return readText("workbench.assistant-send.review-target");
          if (getWork()?.reply_target) return readText("workbench.assistant-island.return-original-comment-continue");
          if (permissions.needsPermission()) return permissions.requirement();
        }
        return !String(input.value || "").trim() ? readText("workbench.assistant-composer.write-something-first") : null;
      },
      stop: () => control("stop"),
      submit: sendNow });
    const work = getWork(); composer!.setRunning(!display.discussionMode && Boolean(work && isLive(work.state)));
    paintItemPill();
    if (display.discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.();
    const mounted = composer;
    void mounted.ready?.().then(() => { if (mounted === composer) { paintItemPill(); if (display.discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.(); } }, () => {});
  };
  /** Keeps the composer on the receiver in front; redrawn only when what it shows changed, so a poll never closes its menu. */
  function syncComposer() {
    if (session.signal.aborted || !window.molisComposer) return;
    const page = display.discussionMode ? null : pageInFront();
    const desiredMount = composerKey();
    // Once the first message has a work, its editor is still the very same draft.
    if (!page && !display.discussionMode && draftHere && mountedFor !== desiredMount && draftHere === drafts.draftAdapters.get(desiredMount)) {
      editorState.mountedEditor = mountedFor = desiredMount;
      editorState.handedOver = false;
      painted = "";
    }
    // The person opened another receiver: the composer moves now, even with a Send on its way (its outcome is the Host's and the
    // thread's). A new work's first Send moving it to that work waits until the composer has settled the Send.
    if ((page ? editorState.boundPage !== page : mountedFor !== desiredMount) && !(editorState.sending && editorState.handedOver && !page)) {
      // Destroy flushes captured edits, including typing before the shared script arrived.
      if (composer && draftHere) {
        if (composer.files().length || composer.materials().length) withFiles.add(draftHere);
        else withFiles.delete(draftHere);
      }
      folders.clear(); composer?.destroy(); editorState.boundPage?.bind(null); editorState.boundPage = null;
      editorState.handedOver = false; closeSendTo(false);
      return page ? mountPage(page) : mountComposer();
    }
    // The page says itself when what it shows changed (composer-parent.ts).
    if (page || editorState.sending) return;
    const work = getWork(); composer!.setRunning(!display.discussionMode && Boolean(work && isLive(work.state)));
    const now = shown();
    if (now !== painted) { painted = now; composer!.refresh(); }
    paintItemPill();
    if (display.discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.();
  }
  const asOutcome = (res: Awaited<ReturnType<typeof sender.post>>, id: string): ComposerOutcome => res.consumed === false ? { state: "failed", message: readText("workbench.assistant-composer.the-original-send-is-confirmed-the-draft-here") } : ({ state: "sent", ...(res.elsewhere ? { elsewhere: true } : {}),...(res.outcome === "repeated" || res.outcome === "queued" ? { receipt: { input_id: "send." + id, replayed: res.outcome === "repeated", delivered: res.outcome === "queued" ? "queued" : "run" } } : {}) });
  async function submit(sent: ComposerSubmission, before: Promise<number> | undefined, projectOnce: ProjectOnce): Promise<ComposerOutcome> {
    const text = sent.text.trim(), into = !projectOnce && session.curId && receipts.into(), fill = into && conversation.fillFor(into);
    if (into && !fill) return { state: "failed", feedback: "page", message: readText("workbench.assistant-send.review-target") };
    if (fill && sent.materials.length) return { state: "failed", message: readText("workbench.assistant-composer.this-questionnaire-field-accepts-text-only-remove-the") };
    if (fill) return Promise.resolve(before).then(revision => fill(into.draft_from_composer!, text, revision)).then(saved => {
      if (saved) host.showToast?.(readText("workbench.assistant-send.written-into-form-goes-back-only-when-press"));
      return { state: "sent" };
    }, error => ({
      state: "failed", message: error.message,
      // A closed question cannot be retried. The target chip offers an explicit change of recipient.
      ...(error.code === "assistant.stale" ? { feedback: "page" as const } : {}),
    }));
    const { materials, over, positions } = attachments.get(draftHere!)!.take(sent.materials);
    if (over.length) return { state: "failed", message: over[0].reason, unreadable: over };
    const folder = folders.current();
    const asked = { workspace_id: folder?.workspace_id, projectOnce, edit: draftHere?.savedEdit, request_id: sent.request_id, delivery: sent.delivery, materials, ...(before ? { before } : {}) };
    const outcome = (error: SendError): ComposerOutcome => {
      const { checkSend } = error;
      if (checkSend) return { state: "unknown", check: () => {
        editorState.sending += 1;
        return checkSend().then(state => { if (state === "sent") folders.take(folder); return state; }).finally(() => { editorState.sending -= 1; setTimeout(syncComposer, 0); });
      } };
      return { state: "failed", message: error.message, recovery: stepOf(error) ?? undefined,
        feedback: error.feedback,
        unreadable: (error.body?.details?.unreadable || []).flatMap(one => positions.has(one.material_id) ? [{ index: positions.get(one.material_id)!, reason: one.reason }] : []) };
    };
    return sender.post(text, asked).then(res => {
      if (res.consumed) folders.take(folder);
      return asOutcome(res, sent.request_id);
    }, outcome);
  }
  /** Words sent for the person by a page or by search, not typed in the box: what the person is writing stays where it is. */
  const say = (text: string, extra: Extra) => {
    const mount = editorState.mountedEditor;
    editorState.sending += 1;
    return sender.post(text, extra).catch(error => {
      if (mount !== editorState.mountedEditor || session.signal.aborted) return;
      if (!extra.written_by && !input.value.trim()) starters.setWords(text);
      showError(error);
    }).finally(() => {
      editorState.sending -= 1;
      syncComposer();
      if (!session.signal.aborted && mount === editorState.mountedEditor) composer?.refresh("lines");
    });
  };
  // Files the side pane takes go where every file goes: onto the composer's strip, whose upload reads them; 待发送 names what
  // the strip carries (a read file as a picture or a file, a pick as the object it is), told again by the composer's onMaterials.
  // A page in front takes no files; say so instead of dropping them (the words are the side pane's existing line).
  function addFiles(chosen: File[]) {
    if (editorState.boundPage) { host.showToast?.(readText("workbench.side-panel-browser.files-were-not-given-page"), true); return; }
    composer?.attach(chosen);
  }
  globalThis.molisBarReceiverChanged = syncComposer;
  session.signal.addEventListener("abort", () => {
    if (globalThis.molisBarReceiverChanged === syncComposer) globalThis.molisBarReceiverChanged = undefined;
  }, { once: true });
  const hasMaterials = () => Boolean(composer?.files().length || composer?.materials().length || materials.includedSelection() || materials.sendMaterials().length);
  const stripPending = () => (composer && !editorState.boundPage ? composer.materials() : []).map((one) => ({ kind: one.kind === "attachment" ? attachments.get(draftHere!)?.material(one.ref)?.kind || "file" : "object", title: one.title }));
  const externalMentions = () => (composer && !editorState.boundPage ? composer.materials() : []).flatMap(one => one.kind === "material" && one.ref?.subject?.kind === "external_session" ? [{ id: one.ref.subject.id, title: one.title }] : []);
  function pickFile() { compose.querySelector<HTMLElement>("[data-composer-add]")?.click(); }

  /* The conversation behind the receiver: its tag beside ＋ opens it, and so does ⌘↵ on an empty box (the work in front,
     or the list of works when a new one is next and there are others). */
  const openConversation = () => {
    if (getWork()) { setPanel(true); reload().then(poll); return true; }
    if (session.works.length) { setPanel(true); setWorks(true); return true; }
    return false;
  };
  const imeTail = compositionTail();
  imeTail.bind(island, session.signal);
  compose.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || imeTail.isComposing(event)) return;
    if (editorState.boundPage || !(event.target as HTMLTextAreaElement).matches?.(".mw-composer__input") || String((event.target as HTMLTextAreaElement).value || "").trim() || compose.querySelector<HTMLElement>(".mw-composer__files")) return;
    if (openConversation()) event.preventDefault();
  }, true);
  // What opens from the island besides the composer's own menus, and the button focus returns to.
  type Popover = [HTMLElement | null, (open: boolean) => void, ...(HTMLElement | null)[]];
  const popovers = (): Popover[] => [[workNav, setWorks, island.querySelector<HTMLElement>("[data-assistant-more]"), worksToggle, island.querySelector<HTMLElement>("[data-assistant-panel-close]")], [notifications.noticePop, notifications.setNotices, notifications.noticeTrigger, notifications.you]];
  document.addEventListener("pointerdown", (event) => {
    const t = event.target as Node;
    if (!island.isConnected || t?.nodeType !== 1) return;
    for (const [pop, close, ...btns] of popovers()) if (pop && !pop.hidden && !pop.contains(t) && !btns.some((b) => b?.contains(t))) close(false);
  }, { signal: session.signal });
  document.addEventListener("keydown", (event) => {
    if (!island.isConnected || event.key !== "Escape" || event.defaultPrevented || imeTail.isComposing(event) || (event.target as Element)?.closest?.("dialog[open], [popover]:popover-open, .mw-presentation__more[open]") || island.querySelector("dialog[open]")) return;
    const stop = () => { event.preventDefault(); event.stopPropagation(); }, put = ([pop, close, btnEl]: Popover) => pop && !pop.hidden && (stop(), close(false), (materials.visible(btnEl) ? btnEl : input)?.focus(), true);
    const [worksOpen, notices] = popovers();
    if (put(worksOpen)) return;
    if (display.presentation?.on && island.closest("[data-assistant-directory=over]")) {
      stop(); display.presentation.closeDrawer(); document.querySelector<HTMLElement>("[data-directory-toggle], .arrival-titlebar [data-assistant-chrome]")?.focus(); return;
    }
    if (island.contains(event.target as Node) && panel && !panel.hidden && !layout.spacious() && display.drawerOpen) { stop(); layout.setSide(false); (island.closest("[data-workspace]")?.querySelector<HTMLElement>("[data-assistant-info-toggle]") ?? sideToggle)?.focus(); return; }
    if (put(notices)) return;
    // Then the conversation itself (innermost first: a menu, a list, the float — each takes its own Esc before this — maximise, the conversation).
    if (!panel || panel.hidden || !island.contains(event.target as Node)) return;
    stop();
    if (display.presentation?.on) display.presentation.restore();
    else { setPanel(false); input.focus(); }
  }, { signal: session.signal });
  const rememberChoice = (event: Event) => {
    if (!editorState.boundPage && !display.discussionMode) receipts.edit(Boolean(input.value), event.type === "molis-work:composer-draft-restored");
  };
  input.addEventListener("input", rememberChoice, { signal: session.signal });
  input.addEventListener("molis-work:composer-draft-restored", rememberChoice, { signal: session.signal });
  const destroyComposer = () => composer?.destroy();
  const getDraft = () => draftHere;

  const hasPending = (id: string) => {
    const draft = drafts.draftAdapters.get(id);
    return !!draft && (materials.hasPicks(draft) || (draft === draftHere
      ? Boolean(composer?.files().length || composer?.materials().length) : withFiles.has(draft)));
  };
  return { syncComposer, askAssistant, stripPending, hasPending, hasMaterials, leaveDiscussion, externalMentions, addFiles, pickFile, getDraft, enterDiscussion, openConversation, say, checkingReceipt: sender.checkingReceipt, destroyComposer };
}
