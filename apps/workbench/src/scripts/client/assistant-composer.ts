import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "../../assistant-composer-labels.js";
import { ASSISTANT_ATTACHMENTS_FACTORY_SCRIPT } from "./assistant-attachments.js";

/**
 * The input (unified-input-voice K3): the platform's composer (`window.molisComposer`) mounted in the Dock, one mount per receiver,
 * so a late outcome, upload or draft read of the last one is dropped. The island gives it who the next Send goes to, the scene
 * controls, the `/` commands and the upload; keys, menus, the attachment strip and the send lifecycle are the composer's. A part of
 * ASSISTANT_ISLAND_FACTORY_SCRIPT, joined in place.
 *
 * - Drafts stay the Assistant's (K3 补答 1, 6): a work's on the Host (`/works/:id/draft`), a new work's in this viewer's own
 *   storage, read and written through `draft.adapter`; the composer keeps no second copy. Switching receivers writes the words
 *   to the one they were for, then mounts the next with its own.
 * - The ways a supplement reaches a running turn are the Host's (K0b `delivery`): while a turn runs they are offered per the Host's
 *   word; with no turn running, 下一轮再做 is a real queue for a work that has run before (2026-11-09 audit fix), while a new work or
 *   one that never ran says why it cannot queue. What the next Send does about a waiting question is the receipt chip (ai-input-receipts
 *   §4.1), above the input, as before K3.
 * - After a new work's first Send the receiver becomes that work: the mount waits until the composer has settled the Send.
 */
export const ASSISTANT_COMPOSER_PART = String.raw`  /* Starting points for what is open (specs/archive/contextual-interaction §6.4.2): what the action directory offers for it,
     through the context row's controller — the row's own plan while something is in hand. Choosing one of those runs
     it as a click on the row would. With nothing offered, three plain questions that only fill the input. Pages do not
     list their own. */
  const plainStarters = () => [
    { label: readText("workbench.assistant-composer.summarize-page"), prompt: readText("workbench.assistant-composer.summarize-key-points-page") },
    { label: readText("workbench.assistant-composer.list-page-s-key-points"), prompt: readText("workbench.assistant-composer.list-key-points-page-one-one") },
    { label: readText("workbench.assistant-composer.what-could-come-next"), prompt: readText("workbench.assistant-composer.based-page-what-could-i-do-next") },
  ];
  const json = JSON.stringify, uuid = () => crypto.randomUUID(), emit = (ev) => document.dispatchEvent(ev), attr = (node, k, v) => node?.setAttribute(k, v);
  const offered = {
    signature: "", request: "", answer: null, timer: 0,
    // Nothing (undefined) while the answer is on its way (briefly: rules only), then the items, possibly none.
    read(ctx) {
      const inHand = Boolean(sel && !removed.has("selection"));
      const signature = json([ctx.plugin_id, ctx.object || null, inHand]);
      // What is in hand changes with every selection: ask each time (the row answers from the plan it shows).
      // Kept while the same thing stays open, but asked again after a while: a plugin switched off drops out.
      const fresh = this.answer && Date.now() - this.answer.at < 15000;
      if (signature === this.signature && !inHand && (fresh || !this.answer)) return this.answer ? this.answer.items : undefined;
      if (signature !== this.signature) { this.signature = signature; this.answer = null; }
      const req = this.request = uuid();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => { if (this.request === req && !this.answer) this.settle(req, "", []); }, 2000);
      emit(new CustomEvent("molis:assistant-starters-request", { detail: { context: ctx, request_id: req } }));
      return this.answer ? this.answer.items : undefined;
    },
    settle(req, objectKey, items) {
      if (req !== this.request) return;
      const changed = !this.answer || json([this.answer.object_key, this.answer.items]) !== json([objectKey, items]);
      this.answer = { object_key: objectKey, items, at: Date.now() };
      if (!changed) return;
      // Answered while being read (the row's plan is at hand): the reader shows it; otherwise repaint the empty work.
      queueMicrotask(paintEmpty);
    },
  };
  document.addEventListener("molis:assistant-starters", (event) => {
    const detail = event.detail || {};
    const items = Array.isArray(detail.items) ? detail.items.filter((item) => item && typeof item.key === "string" && typeof item.label === "string") : [];
    offered.settle(detail.request_id, typeof detail.object_key === "string" ? detail.object_key : "", items);
  });
  const startersFor = () => {
    const ctx = pageCtx();
    if (!ctx) return [];
    const items = offered.read(ctx);
    if (items === undefined) return [];
    if (!items.length) return plainStarters();
    const objectKey = offered.answer.object_key;
    return items.map((item) => ({ label: item.label, hint: item.hint, kind: item.kind, key: item.key, object_key: objectKey }));
  };
  /** Puts words in the box as if they were typed, so the composer keeps them as the draft (a starter, a page's words, a retry). */
  const setWords = (text) => { input.value = text; window.molisFit?.(input); input.dispatchEvent(new Event("input", { bubbles: true })); };
  // A plain question fills the input; an offered action runs through the row, and nothing is typed for it.
  const useStarter = (starter) => {
    if (starter.key) {
      emit(new CustomEvent("molis:assistant-starter-choose", { detail: { object_key: starter.object_key, key: starter.key } }));
      return false;
    }
    setWords(starter.prompt);
    return true;
  };

  /* ─── The input: the platform's composer ──────────────────────────────── */
  const composerWords = () => (${assistantComposerLabels.toString()})(readText, /Mac|iPhone|iPad/.test(navigator.platform));
  const words = composerWords();
  const upload = (${ASSISTANT_ATTACHMENTS_FACTORY_SCRIPT})({ readText, api });
  /* “/”: what this work may use now and the methods it may follow, read again each time the person comes to the input (a plugin
     turned off or a method taken away meanwhile is gone from it); the last list stays until the new one is in, so the menu does not
     flicker. A method (how to do it) or a capability (what to use) chosen there goes with the next Send only, on the strip above the input. */
  let catalog = null, catalogSeq = 0, catalogFor = null, rows = { capabilities: [], methods: [] }, rowsIn = false;
  const isInput = (event) => event.target.matches?.(".mw-composer__input");
  const catalogReady = () => rowsIn && catalogFor === selectedPartition();
  const readCatalog = () => {
    const partition = selectedPartition();
    if (catalogFor === partition && catalog) return catalog;
    if (catalogFor !== partition) { rowsIn = false; rows = { capabilities: [], methods: [] }; }
    catalogFor = partition;
    const seq = ++catalogSeq;
    return catalog = Promise.all([partitionApi(partition, "capabilities").then((res) => (res.capabilities || []).filter((row) => row.enabled), () => []),
      partitionApi(partition, "methods").then((res) => res.methods || [], () => [])]).then(([capabilities, methods]) => {
        if (seq !== catalogSeq || partition !== selectedPartition()) return;
        const next = { capabilities, methods }, changed = json(next) !== json(rows);
        rows = next; rowsIn = true;
        const before = input.value.slice(0, input.selectionStart ?? input.value.length);
        if (changed && document.activeElement === input && /^[/、][^\n]{0,80}$/u.test(before))
          input.dispatchEvent(new InputEvent("input", { bubbles: true, data: before.length === 1 ? before : null, inputType: "insertText" }));
      }).finally(() => { if (seq === catalogSeq) catalog = null; });
  };
  compose.addEventListener("focusin", (event) => { if (isInput(event) || !catalogReady()) void readCatalog(); void ensureExecutors(); });
  compose.addEventListener("pointerenter", () => { if (!catalogReady()) void readCatalog(); void ensureExecutors(); });
  compose.addEventListener("input", (event) => { if (!catalogReady() && (event.data === "/" || event.data === "、") && isInput(event)) void readCatalog(); });
  const choose = (material, same) => () => {
    if (!files.some((file) => file.kind === material.kind && same(file))) files.push({ material_id: material.kind + "-" + uuid(), explicit: true, ...material });
    paintMats(); input.focus();
  };
  // Every method and capability is listed (the menu scrolls); the composer's "/" narrows them by the words typed after it.
  const commands = () => [
    // 手边 (specs/work-line §4.2): the side pages plugins keep things on, one press from the input; what is picked there goes with the next send.
    ...(project ? Array.from(document.querySelectorAll("[data-side-tabs] :is([data-side-tab='files'],[data-side-tab][data-side-plugin]:not([data-side-context-owner]):not([data-side-keys]))")).map((tab) => ({ slash: readText("workbench.work-line.at-hand"), icon: "sidebar",
      label: tab.getAttribute("aria-label") || "", hint: readText("workbench.work-line.at-hand-hint"), run: () => document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: tab.dataset.sideTab } })) })) : []),
    // Each kind keeps the glyph Coding gives the same kind (its ＋), so a method or a capability looks the same wherever it is added.
    ...startersFor().map((starter) => ({ slash: readText("workbench.context-onboarding.begin"), icon: "sparkles", label: starter.label + (starter.kind ? " · " + starter.kind : ""), ...(starter.hint ? { hint: starter.hint } : {}),
      run: () => { if (useStarter(starter)) input.focus(); } })),
    /* A Skill is chosen by its exact reference from the shared catalog; a role by its Plugin id and role id. */
    ...(catalogReady() ? rows.methods : []).filter((row) => row.kind !== "skill" || row.skill.user_invocable).map((row) => {
      if (row.kind === "skill") {
        const skill = row.skill, same = (ref) => ref && ref.install_id === skill.ref.install_id && ref.skill_id === skill.ref.skill_id;
        return { slash: readText("workbench.assistant-composer.method"), icon: "list", label: skill.name + " · " + skill.pack.title, hint: skill.description || skill.name, run: choose({ kind: "method", title: readText("workbench.assistant-composer.method-title", { name: skill.name }),
          method: { kind: "skill", ref: skill.ref } }, (file) => same(file.method.ref)) };
      }
      return { slash: readText("workbench.assistant-composer.role-material"), icon: "user", label: row.name + " · " + row.plugin_title, hint: row.summary || row.name, run: choose({ kind: "method", title: readText("workbench.assistant-composer.role-material-title", { name: row.name }),
        method: { kind: "role", plugin_id: row.plugin_id, role_id: row.role_id } },
        (file) => file.method.plugin_id === row.plugin_id && file.method.role_id === row.role_id) };
    }),
    ...(catalogReady() ? rows.capabilities : []).map((row) => {
      const title = row.provider + " · " + row.title;
      return { slash: readText("workbench.assistant-composer.use"), icon: "workflow", label: title, hint: row.description || title, run: choose({ kind: "capability", title: readText("workbench.assistant-composer.use-title", { title }),
        capability: { capability_id: row.capability_id, provider_id: row.provider_id, title } }, (file) => file.capability.capability_id === row.capability_id && file.capability.provider_id === row.provider_id) };
    }),
    ...(project && document.documentElement.dataset.knowledgePicker === "1" ? [{ slash: readText("workbench.settings-agent-diagnostics.materials"), icon: "paperclip", label: readText("workbench.assistant-composer.choose-project-knowledge"), hint: readText("workbench.assistant-composer.several-once-their-text-goes-assistant"),
      run: () => emit(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "assistant:" + uuid(), max: 10 } })) }] : []),
  ];
  function enterDiscussion(threadId = "") {
    const page = globalThis.molisBarReceivers?.front() || null;
    if (page) declined = page;
    discussionMode = true;
    discussionThreadId = threadId || "";
    setPanel(true);
    drawHead();
    paintAim(true);
    void globalThis.molisWorkDiscussion?.openInBottom?.(discussionThreadId);
  }
  function leaveDiscussion() {
    if (!discussionMode) return;
    discussionMode = false;
    globalThis.molisWorkDiscussion?.leaveBottom?.();
    drawHead();
    paintAim(true);
  }
  document.addEventListener("molis:discussion-return-bottom", (event) => {
    enterDiscussion(event.detail?.threadId || "");
    input.focus();
  });
  document.addEventListener("molis:discussion-state", (event) => {
    const detail = event.detail || {};
    if (discussionMode) {
      discussionThreadId = detail.target?.threadId || "";
      drawHead();
      syncComposer();
    }
    if (detail.showUnreadDot) host.lineConversation?.({ unread: true });
    if (sendToOpen()) paintSendTo();
  });
  /** Who the next Send goes to: the work in front, a discussion topic, or a new work — 助理 by default (POLISH-11: this page's own place is never said); a place is named first only when it is not this page's (#1919), so words typed here are not filed elsewhere unseen. */
  const receiverNow = () => {
    const work = getWork();
    // With a project or a page in front that takes words, the tag opens 「发给」 (O4 + BLIND-25), so the person can switch between Assistant and Discussion.
    const open = globalThis.molisBarReceivers?.front() || project ? openSendTo : openConversation;
    if (discussionMode) {
      return {
        open,
        icon: "message",
        label: globalThis.molisWorkDiscussion?.activeTitle?.() || readText("workbench.discussion.main-title"),
        reset: () => { leaveDiscussion(); input.focus(); },
        resetLabel: readText("workbench.assistant-dock.ask-assistant-instead"),
      };
    }
    // A new work that will not be put in this page's place (a personal one typed on a project page) names where it goes first.
    const place = project && nextScope !== "project" ? readText("workbench.assistant-island.personal") + " · " : "";
    // An event's tab in front: the words are about that event (WLN-03); the cross goes back to now.
    const about = eventOf();
    if (about && !work?.reply_target) return { open, icon: "sparkles", label: about.title, reset: () => { void switchTo(null); input.focus(); }, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") };
    if (!work) return { open, icon: "sparkles", label: place + (nextExec !== "assistant" && executorOffer(nextExec) ? executorOffer(nextExec).title : nextChar ? nextChar.title : readText("workbench.common.assistant")),
    };
    const where = work.scope?.project_id !== project?.id ? scopeLabel(work.scope, work.scope_title) : "";
    // With a page in front that takes words, say plainly that this Send goes to the Assistant, not to that page.
    const to = globalThis.molisBarReceivers?.front() ? readText("workbench.common.assistant") + " · " : "";
    return { open, icon: "sparkles", label: to + (work.reply_target ? readText("workbench.assistant-composer.original-comment-title", { title: work.reply_target.title }) : (where ? where + " · " : "") + work.title),
      // Words carried from this work into a new one are no longer this work's draft: they would come back on returning to it.
      // The cross starts a separate new work (its label says so).
      reset: () => { const from = curId, carried = String(input.value || ""); void Promise.resolve(startNew()).then(() => {
        if (from && carried.trim() && String(input.value || "") === carried) void draftFor(from).write("").catch(() => undefined); }); input.focus(); }, resetLabel: readText("workbench.assistant-dock.start-new-work-instead") };
  };
  /* The choices that are the next Send's, in the bar only once they differ from the default and while the side pane, where they
     are chosen, is not shown: who carries a new work, the plugin session's mode, the Character. What the next Send does while the
     turn waits on its question is the receipt chip above the input (ai-input-receipts §4.1), not a control here. */
  const controlsNow = () => {
    if (discussionMode) return [];
    const work = getWork(), list = [];
    // With the side pane shown, its summary (「谁来做」「方式」, the Character) is where these are chosen, as before K3: one place for
    // each choice, so the composer does not repeat them (implementation-plan §3.2's 「更多」 is the narrow composer's fold, not this).
    if (island.hasAttribute("data-side-shown")) return list;
    if (!work && executorsHere() && nextExec !== "assistant") list.push({ kind: "select", id: "executor", label: readText("workbench.assistant-dock.who-does"),
      options: executorChoices().map((one) => ({ value: one.id, label: one.label + (one.id === nextExec && executorSession(one.id) ? " · " + readText("workbench.assistant-island.session") : "") })), value: nextExec,
      change: (value) => { nextExec = value; nextMode = ""; if (value !== "assistant") nextChar = undefined; paintAim(); paintSum(); } });
    // A new work that continues a session open on the page runs in that session's own mode, shown once it is the work's.
    const offer = modeOffer();
    if (offer && offer.modes.length && (work || !executorSession(nextExec))) list.push({ kind: "select", id: "mode", label: readText(work ? "workbench.assistant-dock.mode-next-turn" : "workbench.assistant-island.mode-first-turn"),
      options: modeRows(offer).map((mode) => ({ value: mode.id, label: mode.label })), value: work ? work.executor.mode || offer.default_mode : nextMode || offer.default_mode,
      change: (value) => void applyMode(value) });
    if (allowsCharacter()) list.push({ kind: "button", id: "character", label: roleButtonLabel(),
      title: readText("workbench.assistant-dock.which-character-carries"), run: openRolePicker });
    return list;
  };
  const deliveryNow = () => {
    const work = getWork();
    // An answer goes to the question, and words for the questionnaire into its draft: neither reaches the turn as a supplement.
    const answering = receipts.target() === "answer" || receipts.into();
    const why = { available: false, reason: readText("workbench.assistant-composer.this-send-answers-the-question-above-switch-to") };
    // 2026-11-09 audit fix (user decision): without a running turn, 下一轮再做 is a queue the next turn the person begins carries
    // (K0b's receipt says queued). A work that never ran has no round to wait behind; a new work is no work at all: say why.
    const session = work ? (work.executor.kind === "plugin" ? work.executor.session_id : work.session_id) : null;
    const queue = session ? { available: true } : { available: false, reason: work ? readText("workbench.assistant-composer.this-work-has-not-run-a-turn-yet") : readText("workbench.assistant-composer.there-is-no-work-to-queue-for-yet") };
    return { "next-boundary": { available: true },
      interrupt: answering ? why : { available: true },
      "after-run": answering ? why : queue };
  };
  let composer = null, mountedFor = null, draftHere = null, painted = "", sending = 0, handedOver = false, inFlight = null;
  /* One input (unified-input-voice §10.3, O2): a framed page in front that takes words (Coding's session) is the receiver; the
     bar mounts the composer on its options, and the Assistant's own parts around the box step aside while it is. */
  let boundPage = null, declined = null;
  // Staged in its own tab the Assistant is what the person is looking at: the bar stays the Assistant's. So it does on a page the
  // person chose the Assistant over (「发给」, 改成问助理, an event or a conversation opened here), until they pick the page again or
  // another page comes to the front. With the page as the receiver the conversation column does not repeat the page's conversation.
  const pageInFront = () => {
    const page = globalThis.molisBarReceivers?.front() || null;
    if (declined && page !== declined) declined = null;
    return !page || page === declined ? null : page;
  };
  function askAssistant() { const page = globalThis.molisBarReceivers?.front() || null; if (page && declined !== page) { declined = page; syncComposer(); drawHead(); } }
  // Closing the Assistant hands the bar back to the page in front, even one the person had chosen the Assistant over.
  if (panel) new MutationObserver(() => { if (panel.hidden) declined = null; syncComposer(); }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  let worksArrived; const worksIn = new Promise((resolve) => { worksArrived = resolve; });
  /* A work's Send (going), edits made meanwhile (later), and each pending draft's text + save promise (writing).
     Edits persist immediately; the Host settles only the draft generation captured before the Send (B10-R3). */
  const going = new Map(), later = new Map(), writing = new Map();
  const draftAdapters = new Map();
  const draftFor = (id) => {
    const key = id || newDraftKey();
    if (!draftAdapters.has(key)) draftAdapters.set(key, makeDraft(id));
    return draftAdapters.get(key);
  };
  const makeDraft = (id) => {
    if (!id) {
      const key = newDraftKey();
      if (!host.teamComposerDrafts) return { read: async () => store.get(key) || "", write: async (text) => store.set(key, text || null) };
      const route = host.route("/api/assistant/composer-draft");
      const change = (draft) => api("", "POST", { key, ...draft }, route);
      let pending, queued, current, typed;
      // Keep the latest edit while a save is in flight. Intermediate snapshots need no separate requests.
      const queue = (draft) => {
        if (queued) { queued.draft = draft; return pending; }
        const next = queued = { draft };
        const saved = (pending ?? Promise.resolve()).catch(() => undefined).then(() => {
          queued = undefined;
          return change(next.draft);
        });
        pending = saved;
        void saved.catch(() => { if (pending === saved) pending = undefined; });
        return saved;
      };
      const write = (text) => {
        const value = text || null, typedBase = value !== null && typed?.value === value ? typed.base : undefined;
        if (current?.value === value && current.typedBase === typedBase && pending) return pending;
        return queue(current = { value, ...(typedBase === undefined ? {} : { typedBase }) });
      };
      return { write,
        capture(text, before) {
          if (before !== undefined) typed = { value: text, base: typed?.value === before ? typed.base : before };
          else if (typed?.value !== text) typed = undefined;
          return write(text);
        },
        async read() {
          const loading = current;
          await pending?.catch(() => undefined);
          const { value } = await change({});
          if (current === loading && value !== current?.value) {
            current = { value };
            typed = undefined;
            pending = undefined;
          }
          return value ?? "";
        },
        async sent() {
          const snapshot = current;
          if (!snapshot?.value) return;
          await pending?.catch(() => undefined);
          if (current !== snapshot) return;
          current = { value: null };
          typed = undefined;
          const clearing = queue({ expected: snapshot.value, value: null });
          const { swapped } = await clearing;
          if (!swapped && pending === clearing) pending = undefined;
        },
      };
    }
    const route = host.route("/api/assistant/works/" + encodeURIComponent(id) + "/draft");
    let unsaved = false;
    return {
      sent: async () => {}, // The Host settles the persistent draft together with the accepted input.
      // A work's draft comes with the list of works. While a Send is on its way the box holds only what was written after it: the
      // Host's draft is the Send's own words, or older ones, and is cleared when the Send lands.
      read: () => later.has(id) ? Promise.resolve(later.get(id)) : going.has(id) ? Promise.resolve("")
        : worksIn.then(() => writing.get(id)?.text ?? (works.find((work) => work.work_id === id) || {}).draft ?? ""),
      // Sending reuses the saved generation; every real edit below creates a new one, including retyping the same words.
      async settle(revision) {
        const { work: saved } = await api("", "POST", { draft: "", expected_draft_revision: revision }, route);
        const cached = works.find(row => row.work_id === id);
        if (cached && !writing.has(id) && cached.draft_revision <= saved.draft_revision) {
          cached.draft = saved.draft;
          cached.draft_revision = saved.draft_revision;
          cached.revision = Math.max(cached.revision, saved.revision);
        }
      },
      prepare(text) {
        const pending = writing.get(id), work = works.find(row => row.work_id === id);
        return pending?.text === text ? pending.promise : !pending && work?.draft === text && !unsaved
          ? Promise.resolve(work.draft_revision) : this.write(text);
      },
      write: (text) => {
        const editing = going.has(id), pending = writing.get(id), work = works.find((row) => row.work_id === id);
        if (editing) later.set(id, text);
        unsaved = true;
        if (work) work.draft = text;
        const run = (pending?.promise || Promise.resolve()).catch(() => undefined).then(() => api("", "POST", { draft: text }, route)).then(({ work: saved }) => {
          const cached = works.find(row => row.work_id === id);
          if (writing.get(id)?.promise === run) { unsaved = false; if (cached && cached.draft_revision <= saved.draft_revision) { cached.draft = saved.draft; cached.draft_revision = saved.draft_revision; cached.revision = Math.max(cached.revision, saved.revision); } }
          return saved.draft_revision;
        }), done = () => { if (writing.get(id)?.promise === run) writing.delete(id); };
        writing.set(id, { text, promise: run }); run.then(done, done);
        return run;
      },
    };
  };
  // Capture the person's edit before the view can close. A programmatic fill alone carries no recovery evidence.
  let beforeEdit;
  input.addEventListener("beforeinput", event => {
    beforeEdit = event.isTrusted && draftHere?.capture ? { draft: draftHere, value: input.value } : undefined;
  });
  input.addEventListener("input", event => {
    const base = event.isTrusted && beforeEdit?.draft === draftHere ? beforeEdit?.value : undefined;
    beforeEdit = undefined;
    if (draftHere?.capture) void draftHere.capture(input.value, base).catch(() => undefined);
  });
  /** One Send from the composer: the work it is for is the one in front now, whatever the person opens while it is on its way. */
  const sendNow = async (sent) => {
    if (discussionMode) {
      sending += 1;
      try {
        return await globalThis.molisWorkDiscussion.send(sent.text);
      } catch (error) {
        return { state: "failed", message: error?.message || readText("workbench.discussion.request-failed") };
      } finally {
        sending -= 1;
        setTimeout(syncComposer, 0);
      }
    }
    const id = curId, projectOnce = itemScopeDismissed && currentWorkItem, mine = { text: sent.text, mount: mountedFor };
    const before = id ? draftFor(id).prepare(sent.text) : undefined;
    sending += 1; inFlight = mine; if (id) going.set(id, mine);
    try {
      const outcome = await submit(sent, before, projectOnce);
      const settleProjectSend = async () => {
        if (!projectOnce) return;
        if (currentWorkItem?.id === projectOnce.id) {
          itemScopeDismissed = false;
          paintItemPill();
        }
        if (id && before) {
          try { await draftFor(id).settle(await before); }
          catch { /* Send already landed; draft cleanup failure must not convert outcome to failed. */ }
        }
      };
      if (outcome.state === "sent") await settleProjectSend();
      if (projectOnce && outcome.state === "unknown") return { ...outcome, check: async () => {
        const state = await outcome.check();
        if (state === "sent") await settleProjectSend();
        return state;
      } };
      return outcome;
    } finally {
      sending -= 1; if (inFlight === mine) inFlight = null;
      if (id && going.get(id) === mine) {
        going.delete(id);
        later.delete(id);
      }
      setTimeout(syncComposer, 0);
    }
  };
  const shown = () => json([discussionMode, discussionThreadId, receiverNow().label, Boolean(getWork()), deliveryNow(), controlsNow().map((one) => [one.id, one.label, one.value, one.options])]);
  const assistantInputName = () => attr(input, "aria-label", words.input);
  let refreshComposerWords = assistantInputName;
  // A framed composer can remount in the same object tab. Keep the tab identity only for restoring its editor.
  let mountedEditor = null, draftRestoredMount = null;
  const mountPage = (target) => {
    const tab = target.itemTabId();
    mountedEditor = tab ? "tab:" + tab : null;
    draftRestoredMount = null;
    mountedFor = target.key; boundPage = target; draftHere = null; painted = "";
    island.dataset.receiver = "page"; drawHead(); input.readOnly = false; input.placeholder = target.placeholder;
    // The page's own words, with the bar's where it gave none; its options are read live (getters kept), only the words are filled.
    const options = Object.defineProperties({}, Object.getOwnPropertyDescriptors(target.options));
    const labels = options.labels = {};
    refreshComposerWords = () => {
      const own = target.options.labels;
      Object.assign(labels, words, own, { adding: own.adding ?? words.adding, modes: { ...words.modes, ...own.modes } });
      attr(input, "aria-label", labels.input);
    };
    refreshComposerWords();
    // Its tag opens 「发给」; the page's own name and glyph, nothing else of what it said.
    options.receiver = () => { const named = target.options.receiver?.(); return named ? { label: named.label, ...(named.icon ? { icon: named.icon } : {}), open: openSendTo } : null; };
    composer = window.molisComposer(compose, options);
    target.bind(composer, input, refreshComposerWords, () => pageInFront() === target);
  };
  /* 「在：事项名 ×」 pill in the composer's bottom row (MLN-16, BL-dialog-info-column-prototype-gaps #4):
     shows the active work item; pressing × clears it so the next Send goes to the whole project instead. */
  var currentWorkItem = null, itemScopeDismissed = false;
  function activeWorkItem() { return currentWorkItem || null; }
  const pillXSvg = ${JSON.stringify(icon("x"))};
  const pill = document.createElement("span");
  pill.className = "work-item-pill";
  pill.dataset.workItemPill = "";
  pill.hidden = true;
  const pillLabel = document.createElement("span");
  pillLabel.className = "work-item-pill-label";
  const pillClear = document.createElement("button");
  pillClear.type = "button";
  pillClear.dataset.workItemPillClear = "";
  pillClear.innerHTML = pillXSvg;
  pill.append(pillLabel, pillClear);
  pillClear.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    itemScopeDismissed = true;
    paintItemPill();
    input.focus();
  });
  function paintItemPill() {
    const wi = !boundPage && !discussionMode && project && !itemScopeDismissed ? activeWorkItem() : null;
    const clearText = readText("workbench.assistant-composer.clear-work-item");
    pillClear.setAttribute("aria-label", clearText);
    pillClear.title = clearText;
    if (!wi) { pill.hidden = true; return; }
    const labelText = readText("workbench.assistant-composer.in-work-item", { name: wi.name });
    if (pillLabel.textContent !== labelText) { pillLabel.textContent = labelText; pillLabel.title = labelText; }
    pill.hidden = false;
    const to = compose.querySelector(".mw-composer__to");
    const start = compose.querySelector(".mw-composer__start");
    const foot = compose.querySelector(".mw-composer__foot");
    if (to && pill.previousElementSibling !== to) to.after(pill);
    else if (!to && start && pill.parentElement !== start) start.append(pill);
    else if (!to && !start && foot && pill.parentElement !== foot) foot.prepend(pill);
  }
  const pillObserver = new MutationObserver(() => {
    if (!pill.hidden && !pill.isConnected) paintItemPill();
  });
  pillObserver.observe(compose, { childList: true, subtree: true });
  // The draft text already belongs to its receiver. Keep only the local editor position and an unsent choice of recipient.
  function savedItemEditor() {
    try { return currentWorkItem ? JSON.parse(store.get(scoped("item-editor"))) : null; } catch { return null; }
  }
  function restoreItemEditor() {
    if (!mountedEditor && boundPage) {
      const tab = boundPage.itemTabId();
      if (tab) mountedEditor = "tab:" + tab;
    }
    const editor = savedItemEditor();
    if (editor && editor.mount === mountedEditor) {
      input.setSelectionRange(editor.start, editor.end, editor.direction);
      input.scrollTop = editor.top;
    }
  }
  function onComposerDraftRestored() {
    if (!mountedEditor && boundPage) {
      const tab = boundPage.itemTabId();
      if (tab) mountedEditor = "tab:" + tab;
    }
    draftRestoredMount = mountedEditor;
    restoreItemEditor();
  }
  function clearDraftRestoredMount() { draftRestoredMount = null; }
  input.addEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
  input.addEventListener("input", clearDraftRestoredMount);
  function rememberItemEditor() {
    if (!currentWorkItem || !mountedEditor) return;
    store.set(scoped("item-editor"), JSON.stringify({ mount: mountedEditor, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, top: input.scrollTop, recipient: !boundPage && !curId && talkDraft ? nextChar : undefined }));
  }
  // A window can close without pagehide. Keep the person's last selection while this input owns it.
  const rememberFocusedEditor = () => { if (document.activeElement === input) rememberItemEditor(); };
  input.addEventListener("select", rememberFocusedEditor);
  input.addEventListener("scroll", rememberFocusedEditor);
  window.addEventListener("pagehide", rememberItemEditor);
  function onWorkItemChanged(event) {
    const detail = event?.detail || {};
    const next = detail.item_id ? { id: detail.item_id, name: detail.item_name || detail.item_id } : null;
    const changed = (next?.id || null) !== (currentWorkItem?.id || null);
    if (changed) rememberItemEditor();
    currentWorkItem = next;
    if (changed) {
      nextChar = savedItemEditor()?.recipient;
      talkDraft = roleKey(nextChar?.ref);
      itemScopeDismissed = false;
      // The conversation last in front for this item comes back; with none, a new conversation (no main one to fall back to).
      const remembered = store.get(scoped("current"));
      const target = remembered && works.some((work) => work.work_id === remembered) ? remembered : null;
      void showWork(target);
      // On reload, a framed receiver can restore its draft before mainline announces the active work item.
      if (currentWorkItem && draftRestoredMount && draftRestoredMount === mountedEditor) restoreItemEditor();
    }
    paintItemPill();
    drawHead();
  }
  document.addEventListener("molis-work:work-item-changed", onWorkItemChanged);
  function disposeWorkItemPill() {
    document.removeEventListener("molis-work:work-item-changed", onWorkItemChanged);
    input.removeEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
    input.removeEventListener("input", clearDraftRestoredMount);
    input.removeEventListener("select", rememberFocusedEditor);
    input.removeEventListener("scroll", rememberFocusedEditor);
    window.removeEventListener("pagehide", rememberItemEditor);
    pillObserver.disconnect();
  }
  const composerKey = () => discussionMode && globalThis.molisWorkDiscussion ? globalThis.molisWorkDiscussion.draftKey(discussionThreadId) : (curId || newDraftKey());
  const mountComposer = () => {
    if (discussionMode) island.dataset.receiver = "discussion"; else island.removeAttribute("data-receiver");
    drawHead(); paintAim(false);
    refreshComposerWords = assistantInputName; refreshComposerWords();
    mountedEditor = mountedFor = composerKey();
    draftRestoredMount = null;
    if (discussionMode && globalThis.molisWorkDiscussion) {
      // Re-entering this topic while Send is pending must rejoin the same composer revision.
      if (!draftAdapters.has(mountedFor)) draftAdapters.set(mountedFor, globalThis.molisWorkDiscussion.draftAdapter(discussionThreadId));
      draftHere = draftAdapters.get(mountedFor);
    } else draftHere = draftFor(curId);
    painted = shown();
    composer = window.molisComposer(compose, { kind: "ai", entry: "assistant", labels: words, draft: { adapter: draftHere },
      receiver: receiverNow, delivery: deliveryNow, get controls() { return controlsNow(); }, get commands() { return discussionMode ? [] : commands(); },
      attachments: { accept: upload.accept, upload: (file) => upload.upload(file, composer ? composer.materials() : []) }, onMaterials: () => paintMats(),
      near: () => { const page = pageObject(); return page ? { kind: page.object.kind, id: page.object.id, plugin_id: page.context.plugin_id } : null; },
      required: () => !discussionMode && getWork()?.reply_target ? readText("workbench.assistant-island.return-original-comment-continue") : !String(input.value || "").trim() ? readText("workbench.assistant-composer.write-something-first") : null,
      stop: () => control("stop"),
      submit: sendNow });
    const work = getWork(); composer.setRunning(!discussionMode && Boolean(work && isLive(work.state)));
    paintItemPill();
    if (discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.();
    const mounted = composer;
    void mounted.ready?.().then(() => { if (mounted === composer) { paintItemPill(); if (discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.(); } }, () => {});
  };
  /** Keeps the composer on the receiver in front; redrawn only when what it shows changed, so a poll never closes its menu. */
  function syncComposer() {
    if (!window.molisComposer) return;
    const page = discussionMode ? null : pageInFront();
    const desiredMount = composerKey();
    // The person opened another receiver: the composer moves now, even with a Send on its way (its outcome is the Host's and the
    // thread's). A new work's first Send moving it to that work waits until the composer has settled the Send.
    if ((page ? boundPage !== page : mountedFor !== desiredMount) && !(sending && handedOver && !page)) {
      // Destroy flushes captured edits, including typing before the shared script arrived.
      composer?.destroy(); boundPage?.bind(null); boundPage = null;
      handedOver = false; closeSendTo(false);
      return page ? mountPage(page) : mountComposer();
    }
    // The page says itself when what it shows changed (composer-parent.ts).
    if (page || sending) return;
    const work = getWork(); composer.setRunning(!discussionMode && Boolean(work && isLive(work.state)));
    const now = shown();
    if (now !== painted) { painted = now; composer.refresh(); }
    paintItemPill();
    if (discussionMode) globalThis.molisWorkDiscussion?.syncPrimaryYield?.();
  }
  const asOutcome = (res, id) => res.consumed === false ? { state: "failed", message: readText("workbench.assistant-composer.the-original-send-is-confirmed-the-draft-here") } : ({ state: "sent", ...(res.elsewhere ? { elsewhere: true } : {}),...(res.outcome === "repeated" || res.outcome === "queued" ? { receipt: { input_id: "send." + id, replayed: res.outcome === "repeated", delivered: res.outcome === "queued" ? "queued" : "run" } } : {}) });
  async function submit(sent, before, projectOnce) {
    const text = sent.text.trim(), into = !projectOnce && curId && receipts.into(), fill = into && fills.get(into.pending_id);
    if (fill && sent.materials.length) return { state: "failed", message: readText("workbench.assistant-composer.this-questionnaire-field-accepts-text-only-remove-the") };
    if (fill) return Promise.resolve(before).then(revision => fill(into.draft_from_composer, text, revision)).then(() => { host.showToast?.(readText("workbench.assistant-send.written-into-form-goes-back-only-when-press")); return { state: "sent" }; }, (error) => ({ state: "failed", message: error.message }));
    const { materials, over, positions } = upload.take(sent.materials);
    if (over.length) return { state: "failed", message: over[0].reason, unreadable: over };
    const asked = { projectOnce, request_id: sent.request_id, delivery: sent.delivery, materials, ...(before ? { before } : {}) };
    const outcome = (error) => ["ui_host.outcome_unknown", "assistant.pending_request"].includes(error.code) ? { state: "unknown", check: () => { sending += 1;
      return error.checkSend().finally(() => { sending -= 1; setTimeout(syncComposer, 0); }); } }
      : { state: "failed", message: error.message, unreadable: (error.body?.details?.unreadable || []).flatMap(one => positions.has(one.material_id) ? [{ index: positions.get(one.material_id), reason: one.reason }] : []) };
    return post(text, asked).then((res) => asOutcome(res, sent.request_id), outcome);
  }
  /** Words sent for the person by a page or by search, not typed in the box: what the person is writing stays where it is. */
  const say = (text, extra) => { sending += 1; return post(text, extra).catch((error) => { if (!String(input.value || "").trim()) setWords(text); showError(error); })
    .finally(() => { sending -= 1; syncComposer(); }); };
  // Files the side pane takes go where every file goes: onto the composer's strip, whose upload reads them; 待发送 names what
  // the strip carries (a read file as a picture or a file, a pick as the object it is), told again by the composer's onMaterials.
  // A page in front takes no files; say so instead of dropping them (the words are the side pane's existing line).
  function addFiles(chosen) {
    if (boundPage) { host.showToast?.(readText("workbench.side-panel-browser.files-were-not-given-page"), true); return; }
    composer?.attach(chosen);
  }
  globalThis.molisBarReceiverChanged = () => syncComposer();
  stripPending = () => (composer && !boundPage ? composer.materials() : []).map((one) => ({ kind: one.kind === "attachment" ? (upload.material(one.ref) || {}).kind || "file" : "object", title: one.title }));
  externalMentions = () => (composer && !boundPage ? composer.materials() : []).filter((one) => one.kind === "material" && one.ref?.subject?.kind === "external_session").map((one) => ({ id: one.ref.subject.id, title: one.title }));
  function pickFile() { compose.querySelector("[data-composer-add]")?.click(); }
  /* 「发给」 (one input, unified-input-voice §10.4, O4): with a page in front that takes words, the tag beside ＋ lists who the next
     Send can go to — this page's receiver, the Assistant (a new work or a recent one) and the page's other receivers — in the
     platform's menu, risen from the tag. What is in the box stays with the receiver it was written for (each keeps its own draft). */
  const sendToGlyphs = ${JSON.stringify({ sparkles: icon("sparkles"), check: icon("check"), message: icon("message") })};
  const glyphOf = (html) => { const shell = document.createElement("template"); shell.innerHTML = html; return shell.content.firstElementChild; };
  /* A page's glyph in 「发给」 comes from the same rendered sprite the side pane draws from (data-assistant-glyphs, the platform
     icons rendered once by SDK icon()): the page's icon name is checked by the frame bridge, so nothing the page wrote is drawn
     and the composer's own DOM is not read. A name the sprite does not hold gets no mark; the row still names the page. */
  const glyphSprite = island.querySelector("[data-assistant-glyphs]");
  const pageGlyph = (name) => {
    if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name) || !glyphSprite || !glyphSprite.content) return null;
    const found = glyphSprite.content.querySelector('[data-glyph="' + name + '"]'), holder = el("span", "assistant-glyph-icon");
    attr(holder, "aria-hidden", "true");
    if (found && found.firstElementChild) holder.append(found.firstElementChild.cloneNode(true));
    return holder.childElementCount ? holder : null;
  };
  const sendTo = el("div", "mw-menu assistant-send-to"); sendTo.dataset.assistantSendTo = ""; attr(sendTo, "role", "menu"); attr(sendTo, "aria-label", readText("workbench.assistant-composer.send-to"));
  if (typeof sendTo.showPopover === "function") sendTo.popover = "manual";
  island.append(sendTo);
  const sendToOpen = () => sendTo.matches(":popover-open");
  const sendToTag = () => compose.querySelector("[data-composer-receiver]");
  const ago = (iso) => {
    const at = Date.parse(iso || ""), minutes = Math.round((at - Date.now()) / 60000);
    if (!Number.isFinite(at)) return "";
    const format = new Intl.RelativeTimeFormat(document.documentElement.lang || undefined, { numeric: "auto" });
    return Math.abs(minutes) < 60 ? format.format(minutes, "minute") : Math.abs(minutes) < 1440 ? format.format(Math.round(minutes / 60), "hour") : format.format(Math.round(minutes / 1440), "day");
  };
  const sendToItem = (mark, label, detail, on, pick, unreadCount = 0) => {
    const item = el("button", "mw-menu__item mw-menu__item--described"); item.type = "button";
    attr(item, "role", "menuitemradio"); attr(item, "aria-checked", String(on));
    const named = el("span"); named.dataset.slot = "menu-item-label"; named.append(el("span", "", label), ...(detail ? [el("small", "mw-menu__desc", detail)] : []));
    item.append(...(mark ? [mark.cloneNode(true)] : []), named);
    if (unreadCount > 0) {
      const badge = el("span", "mw-disc-unread-badge", String(unreadCount));
      badge.dataset.discussionUnreadCount = String(unreadCount);
      item.append(badge);
    }
    if (on) { const tick = el("span", "mw-menu__shortcut"); attr(tick, "aria-hidden", "true"); tick.append(glyphOf(sendToGlyphs.check)); item.append(tick); }
    item.addEventListener("click", () => { closeSendTo(false); pick(); setTimeout(() => input.focus(), 0); });
    return item;
  };
  const sendToGroup = (label, items) => {
    const group = el("div", "mw-menu__group"), head = el("div", "mw-menu__label", label);
    attr(group, "role", "group"); attr(group, "aria-label", label); attr(head, "aria-hidden", "true");
    group.append(head, ...items);
    return group;
  };
  const whoMark = (name) => { const mark = el("span", "work-reply-who", Array.from(name)[0] || ""); mark.setAttribute("aria-hidden", "true"); return mark; };
  const discussionSendToGroup = () => {
    if (!project) return [];
    const disc = globalThis.molisWorkDiscussion;
    const topics = disc?.topics?.() || [];
    const unread = disc?.unread?.() || {};
    const msgMark = glyphOf(sendToGlyphs.message);
    const items = [
      sendToItem(msgMark, readText("workbench.discussion.main-title"), "", discussionMode && !discussionThreadId, () => enterDiscussion(""), unread[""] ? (typeof unread[""] === "number" ? unread[""] : 1) : 0),
      ...topics.map((topic) => sendToItem(msgMark, topic.title, ago(topic.updated_at), discussionMode && discussionThreadId === topic.id, () => enterDiscussion(topic.id), unread[topic.id] ? (typeof unread[topic.id] === "number" ? unread[topic.id] : 1) : 0)),
    ];
    return [sendToGroup(readText("workbench.discussion.group-label"), items)];
  };
  const paintSendTo = () => {
    const page = globalThis.molisBarReceivers?.front() || null, named = page?.options.receiver?.() || null;
    // On a project the line's events, project discussion, and who can be spoken to are listed too (specs/work-line §4.4, WLN-40, BLIND-25).
    const line = project && host.lineEvents ? host.lineEvents() : null;
    const discGroup = discussionSendToGroup();
    if (!named && !line && !discGroup.length) return false;
    const onPage = Boolean(named) && !discussionMode && boundPage === page, mark = named ? pageGlyph(named.icon) : null, spark = glyphOf(sendToGlyphs.sparkles);
    if (line) {
      const leave = () => { leaveDiscussion(); if (page) declined = page; };
      // Who carries the conversation in front from its next round, or the new one the next Send starts (WLN-40).
      const now = !onPage && !discussionMode && !curEvent, to = now ? chosenCharacter() : null;
      const offered = (characterChoices() || []).filter((one) => one.available).map(asChosen);
      const talk = (ref) => () => { leave(); void talkTo(ref).then(syncComposer); };
      sendTo.replaceChildren(
        ...(named ? [sendToGroup(readText("workbench.assistant-composer.this-page"), [sendToItem(mark, named.label, named.detail || "", onPage, () => { leaveDiscussion(); declined = null; syncComposer(); })])] : []),
        sendToGroup(readText("workbench.work-line.now"), [sendToItem(spark, readText("workbench.common.assistant"), "", now && !to, talk(null)),
          ...offered.map((one) => sendToItem(whoMark(one.title), one.title, "", Boolean(now && to && roleKey(to.ref) === roleKey(one.ref)), talk(one)))]),
        ...discGroup,
        ...(line.length ? [sendToGroup(readText("workbench.work-line.events-on-line"), line.map((event) => sendToItem(glyphOf(event.mark), event.title, "",
          !onPage && !discussionMode && (curEvent ? curEvent === eventKey(event.subject) : event.subject.kind === WORK_KIND && event.subject.id === curId), () => { leave(); void openEvent(event); syncComposer(); })))] : []),
        ...(named?.others?.length ? [sendToGroup(readText("workbench.assistant-composer.other-sessions"), named.others.map((one) => sendToItem(mark, one.label, one.detail || "", false, () => { leaveDiscussion(); named.choose?.(one.id); })))] : []));
      return true;
    }
    const recent = works.filter((work) => !work.reply_target).sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 3);
    const assistant = (id) => () => { leaveDiscussion(); declined = page; if (id && id === curId) openConversation(); else { void switchTo(id); if (id) setPanel(true); } syncComposer(); };
    sendTo.replaceChildren(
      ...(named ? [sendToGroup(readText("workbench.assistant-composer.this-page"), [sendToItem(mark, named.label, named.detail || "", onPage, () => { leaveDiscussion(); declined = null; syncComposer(); })])] : []),
      sendToGroup(readText("workbench.common.assistant"), [sendToItem(spark, readText("workbench.assistant-composer.new-conversation"), readText("workbench.assistant-composer.ask-outside-session"), !onPage && !discussionMode && !curId, assistant(null)),
        ...recent.map((work) => sendToItem(spark, work.title, ago(work.updated_at), !onPage && !discussionMode && curId === work.work_id, assistant(work.work_id)))]),
      ...discGroup,
      ...(named?.others?.length ? [sendToGroup(readText("workbench.assistant-composer.other-sessions"), named.others.map((one) => sendToItem(mark, one.label, one.detail || "", false, () => { leaveDiscussion(); named.choose?.(one.id); })))] : []));
    return true;
  };
  function closeSendTo(back) {
    if (!sendToOpen()) return;
    sendTo.hidePopover(); attr(sendToTag(), "aria-expanded", "false");
    if (back) (visible(sendToTag()) ? sendToTag() : input)?.focus();
  }
  function openSendTo() {
    if (sendToOpen()) { closeSendTo(true); return; }
    const tag = sendToTag();
    if (!tag || typeof sendTo.showPopover !== "function") return;
    if (!paintSendTo()) return;
    // Rises from the tag: its left edge under the tag's, as wide as the mockup's 300px, inside the window's 16px gutter.
    const box = tag.getBoundingClientRect(), width = Math.min(300, window.innerWidth - 32);
    sendTo.style.width = width + "px";
    sendTo.style.left = Math.round(Math.max(16, Math.min(box.left - 6, window.innerWidth - 16 - width))) + "px";
    sendTo.style.bottom = Math.round(window.innerHeight - box.top + 8) + "px";
    sendTo.showPopover(); attr(tag, "aria-expanded", "true");
    (sendTo.querySelector("[aria-checked=true]") || sendTo.querySelector("button"))?.focus();
  }
  sendTo.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSendTo(true); return; }
    if (event.key === "Tab") { closeSendTo(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...sendTo.querySelectorAll("button")], at = items.indexOf(document.activeElement);
    event.preventDefault();
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (sendToOpen() && event.target?.nodeType === 1 && !sendTo.contains(event.target) && !sendToTag()?.contains(event.target)) closeSendTo(false);
  }, true);
  window.addEventListener("resize", () => closeSendTo(false));
  /* The conversation behind the receiver: its tag beside ＋ opens it, and so does ⌘↵ on an empty box (the work in front,
     or the list of works when a new one is next and there are others). */
  const openConversation = () => {
    if (getWork()) { setPanel(true); reload().then(poll); return true; }
    if (works.length) { setPanel(true); setWorks(true); return true; }
    return false;
  };
  compose.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    if (boundPage || !event.target.matches?.(".mw-composer__input") || String(event.target.value || "").trim() || compose.querySelector(".mw-composer__files")) return;
    if (openConversation()) event.preventDefault();
  }, true);
  // What opens from the island besides the composer's own menus, and the button focus returns to.
  const popovers = () => [[workNav, setWorks, worksToggle], [noticePop, setNotices, noticeTrigger || noticeBtn, noticeBtn, barNotices]];
  document.addEventListener("pointerdown", (event) => {
    const t = event.target;
    if (!island.isConnected || t?.nodeType !== 1) return;
    for (const [pop, close, ...btns] of popovers()) if (pop && !pop.hidden && !pop.contains(t) && !btns.some((b) => b?.contains(t))) close(false);
  });
  document.addEventListener("keydown", (event) => {
    if (!island.isConnected || event.key !== "Escape" || event.defaultPrevented || event.target?.closest?.("dialog[data-position-dialog][open], .mw-presentation__more[open]")) return;
    const stop = () => { event.preventDefault(); event.stopPropagation(); }, put = ([pop, close, btnEl]) => pop && !pop.hidden && (stop(), close(false), (visible(btnEl) ? btnEl : visible(noticeBtn) ? noticeBtn : input)?.focus(), true);
    const [worksOpen, notices] = popovers();
    if (put(worksOpen)) return;
    if (island.contains(event.target) && panel && !panel.hidden && !spacious() && drawerOpen) { stop(); drawerOpen = false; paintLayout(); sideToggle?.focus(); return; }
    if (put(notices)) return;
    // Then the conversation itself (innermost first: a menu, a list, the float — each takes its own Esc before this — maximise, the conversation).
    if (!panel || panel.hidden || !island.contains(event.target)) return;
    stop();
    if (presentation?.on) { presentation.set(false); island.querySelector("[data-assistant-expand]")?.focus(); }
    else { setPanel(false); input.focus(); }
  });`;
