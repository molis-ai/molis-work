import { ASSISTANT_MAX_FACTORY, ASSISTANT_ELEMENT_SCRIPT, ASSISTANT_PLACER_SCRIPT } from "./assistant-stage.js";
import { codeLanguage, codeTokens, growCodeTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import { say as uiSay } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantCodeColours, createAssistantCodeGrow } from "./assistant-code-grow.js";
import { ASSISTANT_SEND_CLIENT_SCRIPT, ASSISTANT_RECEIPTS_FACTORY_SCRIPT } from "./assistant-send.js";
import { ASSISTANT_FOLLOW_FACTORY_SCRIPT } from "./assistant-follow.js";
import { ASSISTANT_STEP_ROW_FACTORY_SCRIPT } from "./assistant-step-row.js";
import { ASSISTANT_WORK_STATE_TRAITS, DIRECTORY_NOTICE_KEYS, type AssistantPendingReview, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { renderAssistantTextHtml, renderAssistantNoticeText, renderAssistantSavedText } from "../../assistant-text-html.js";
import type { AssistantReviewDisplay } from "@molis-ai/molis-work-ui-host";
import { renderAssistantReviewHtml } from "../../assistant-review-html.js";
import type { AssistantTextPorts } from "../../assistant-text-parts.js";
import { ASSISTANT_CHOOSERS_PART } from "./assistant-choosers.js";
import { ASSISTANT_BROWSER_HANDBACK_PART } from "./assistant-browser-handback.js";
import { ASSISTANT_LAYOUT_PART } from "./assistant-layout.js";
import { ASSISTANT_CONVERSATION_PART } from "./assistant-conversation.js";
import { ASSISTANT_CONNECTION_PART } from "./assistant-connection.js";
import { ASSISTANT_SIDE_KIT_PART } from "./assistant-side-kit.js";
import { ASSISTANT_SIDE_PATH_PART } from "./assistant-side-path.js";
import { ASSISTANT_STRIP_PART } from "./assistant-strip.js";
import { ASSISTANT_HEAD_PART } from "./assistant-head.js";
import { ASSISTANT_NOTICES_PART } from "./assistant-notices.js";
import { ASSISTANT_MATERIALS_PART } from "./assistant-materials.js";
import { ASSISTANT_COMPOSER_PART } from "./assistant-composer.js";
import { ASSISTANT_PAGE_MESSAGES_PART } from "./assistant-page-messages.js";
import { ASSISTANT_PERMISSIONS_PART } from "./assistant-permissions.js";
// The SDK's tokenizer is consumed here on the Host, never serialized into the Assistant's browser script.
const assistantGrownTokens = assistantCodeColours(growCodeTokens, codeTokens);
export const assistantTextHtml = (text: string, objects: AssistantWorkView["objects"], say: AssistantTextPorts["say"]): string =>
  renderAssistantTextHtml(text, { objects, say, language: codeLanguage, tokens: assistantGrownTokens });
export const assistantReviewHtml = (review: AssistantPendingReview, say: AssistantTextPorts["say"], display?: AssistantReviewDisplay): string =>
  renderAssistantReviewHtml(review, { objects: [], say, language: codeLanguage, tokens: codeTokens }, uiSay.text, display);

/**
 * The resident Assistant in the bottom bar: one assistant, many works.
 *
 * Every fact shown here comes from the Host (`/api/assistant`): a work's state is its real run's state, a question is
 * the run's own pending question, a confirmation is the Host's review of the exact effect. The page only decides where
 * the next Send goes, and never sends anything the person did not send.
 *
 * Notes kept out of the served script (a comment in it is bytes the browser downloads and never runs). `namedObject`: A name in 「…」 that this work knows (one of its objects) opens where it lives: the answer points at the thing itself. `list items`: A model sometimes drops the space after a list's dash on one line (“-30 分钟” among “- 60 分钟”): beside a real item, it is one too. `ownStop`: A round the runtime stopped on its own (a guard, a breaker) says why in its own words; one the person stopped says so. `notices`: What needs the person first; news about a work (done, a result, new material) folds below — it also shows on the work. `reminder open`: A reminder opens its item where it lives: here when it is this page's project, otherwise on its own project's page. `pane switcher`: Split into panes, the switcher names each one: the page being worked on is the focused pane, not all of them run together. `delegated Send`: A delegated Send reuses its message id, so the same message twice starts one work. Its words are the page's: pageText marks them. `retried Send`: A Send whose outcome is unknown (the connection dropped) is retried with the same id, so the Host starts nothing twice. `project`: The project the next new work belongs to. The project list changes it as the person looks from one project to another. `searchKey`: Search opens with ⌘K (Ctrl K elsewhere); a touch screen or a phone's width has no key to name (there the bar's input rests as one row), and the placeholder follows when the window crosses it. `answer busy`: While a question's answer is on its way its button shows the shared loading mark, and ⌘↵ (or a closed card with no button) sends nothing.
 */
export const ASSISTANT_ISLAND_FACTORY_SCRIPT = String.raw`(host) => {
  const readText = host.translate, savedAssistantText = (${renderAssistantSavedText.toString()});
  const noticeText = (notice) => (${renderAssistantNoticeText.toString()})(notice, globalThis.say.text, savedAssistantText, ${JSON.stringify(DIRECTORY_NOTICE_KEYS)});
  const island = document.querySelector("[data-assistant-island]");
  if (!island) return null;
  const panel = island.querySelector("[data-assistant-panel]"), compose = island.querySelector("[data-assistant-composer]");
  const input = compose?.querySelector(".mw-composer__input"), thread = island.querySelector("[data-assistant-thread]");
  const empty = island.querySelector("[data-assistant-empty]"), eventHint = island.querySelector("[data-assistant-event-hint]");
  const workNav = island.querySelector("[data-assistant-works]"), worksToggle = island.querySelector("[data-assistant-works-toggle]");
  const titleEl = island.querySelector("[data-assistant-work-title]"), stateEl = island.querySelector("[data-assistant-work-state]");
  const nowEl = island.querySelector("[data-assistant-now]"), metaEl = island.querySelector("[data-assistant-meta]");
  const side = island.querySelector("[data-assistant-side]"), sideToggle = island.querySelector("[data-assistant-side-toggle]"), sideDot = island.querySelector("[data-assistant-side-dot]");
  const blocks = Object.fromEntries([...island.querySelectorAll("[data-assistant-block]")].map((node) => [node.dataset.assistantBlock, node]));
  const newButton = island.querySelector("[data-assistant-new]");
  if (!compose || !input || !thread) return null;
  let project = host.project && host.project.id ? host.project : null;
  const keyless = window.matchMedia ? window.matchMedia("(hover: none), (max-width: 600px)") : null;
  const searchKey = () => !document.querySelector("[data-global-search-open], [data-global-search-dialog]") || keyless?.matches ? ""
    : /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
  const STATE_LABELS = { idle: "workbench.assistant-island.not-started", running: "workbench.assistant-island.progress", "waiting-input": "workbench.assistant-island.needs-answer", "waiting-review": "workbench.assistant-island.needs-approval", paused: "workbench.assistant-island.paused",
    completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", stopped: "workbench.assistant-island.stopped", "needs-check": "workbench.assistant-island.needs-checking",
    unreadable: "workbench.assistant-island.unreadable" };
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* per-viewer convenience only */ } },
  };
  // What this viewer has in front of them is remembered per project (proactive-assistant §12.1) and per work item (MLN-16).
  const scoped = (name) => "molis.assistant." + name + (project ? ":" + project.id : "") + (activeWorkItem() ? ":item:" + activeWorkItem().id : "");
  let works = [], curId = store.get(scoped("current")), view = null, problem = null;
  let nextScope = project ? "project" : "personal", nextExec = "assistant", nextMode = "";
${ASSISTANT_CHOOSERS_PART}
${ASSISTANT_BROWSER_HANDBACK_PART}

  const api=(path,method,body,route=host.route("/api/assistant"+path))=>molisWorkRequest(route,{method:method||"GET",
    ...(path==="/attachments" && body instanceof File ? { file:body, headers:{"x-molis-work-filename":encodeURIComponent(body.name)} } : { body }),
    fallback:readText("workbench.assistant-island.assistant-could-not-finish-right-now")});
  const el = ${ASSISTANT_ELEMENT_SCRIPT}, receipts = (${ASSISTANT_RECEIPTS_FACTORY_SCRIPT})({ readText, shared: host.receipts, chip: compose.querySelector("[data-assistant-answer]"), api, work: () => curId, reload: () => reload() });
  const confirmMemoryRemoval = (title, body, confirmLabel) => globalThis.molisWorkPageConfirm({ title, body, confirmLabel, tone: "danger" });
  const stateLabel = (state) => STATE_LABELS[state] ? readText(STATE_LABELS[state]) : state || ""; const ringState = state => ({ "waiting-input": "answer", "waiting-review": "approval", "needs-check": "verify", unreadable: "unavailable", completed: "round-ended" })[state] || state;
  const SUB_RING = { completed: "round-ended", "reconcile-required": "verify", cancelled: "stopped", "awaiting-input": "answer", "awaiting-review": "approval", compacting: "running", pausing: "paused" }; // a sub-agent's states the ring has no name for, as the ring's (one that waits for the person, in amber)
  const scopeLabel = (scope, title) => !scope ? "" : scope.project_id === personalSpaceId ? readText("workbench.assistant-island.personal")
    : title || (project && scope.project_id === project.id ? (project.title || readText("workbench.assistant-island.project")) : readText("workbench.assistant-island.another-project"));
  const getWork = () => works.find((work) => work.work_id === curId) || (view && view.work.work_id === curId ? view.work : null);
${ASSISTANT_PERMISSIONS_PART}
  const isLive = (state) => state === "running" || state === "waiting-input" || state === "waiting-review" || state === "paused";
  let presentation, stepRow, seeOpenWork, seeWorksAgain;
  let discussionMode = false, discussionThreadId = "";
  const setPanel = (open) => { if (!open) { closeSubtask(); presentation?.set(false); if (discussionMode) globalThis.molisWorkDiscussion?.leaveBottom?.(); } if (panel && panel.hidden === open) { panel.hidden = !open; if (open) { if (discussionMode) void globalThis.molisWorkDiscussion?.openInBottom?.(discussionThreadId); else { seeOpenWork?.(); seeWorksAgain?.(); } } } };
  /* ─── Where the next Send goes: the composer's receiver tag, its controls and the placeholder ─── */
  const paintAim = (sync = true) => {
    if (discussionMode) { input.readOnly = false; input.placeholder = readText("workbench.discussion.write-placeholder"); if (sync) syncComposer(); return; }
    const work = getWork();
    if (island.dataset.receiver === "page") { if (sync) syncComposer(); return; }
    input.readOnly = !!work?.reply_target;
    if (!executorsHere() && nextExec !== "assistant") nextExec = "assistant";
    const hint = !work && nextExec === "assistant" && host.placeholder ? host.placeholder(project) : "";
    input.placeholder = work?.reply_target ? readText("workbench.assistant-island.return-original-comment-continue") : curEvent ? eventPlaceholder() : work ? readText("workbench.assistant-island.add-answer-correct") : nextExec !== "assistant" && executorOffer(nextExec) ? readText("workbench.assistant-island.ask-name-do-something", { name: executorOffer(nextExec).title })
      : hint ? hint : readText("workbench.assistant-island.say-to-place", { name: project ? project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal") });
    if (sync) syncComposer();
  };
  keyless?.addEventListener?.("change", () => paintAim());
  const remember = () => store.set(scoped("current"), curId);

  // Events opened here, and the one the conversation is about (specs/work-line §4.4; the rest is in assistant-head.ts).
  const WORK_KIND = "assistant_work", MAX_EVENTS = 6;
  let eventTabs = [], curEvent = null;
  // Words not yet sent with no work in front are kept per place: the event, or a new work (WLN-13).
  const newDraftKey = () => scoped(curEvent ? "event-draft:" + curEvent : talkDraft ? "talk-draft:" + talkDraft : "new-draft");
${ASSISTANT_LAYOUT_PART}

  // No work in front is a new conversation: the next Send starts one (there is no main conversation to fall back to).
  const switchTo = async (id) => { const to = id || null; if (to !== curId || curEvent) await showWork(to); else if (!id) drawHead(); };
  // \`about\`: the event the conversation is about. A work that is the conversation about an opened event is shown as that event's.
  const showWork = async (id, about = null) => {
    if (id && !about) about = eventTabs.find((one) => aboutEvent(one.subject)?.work_id === id)?.key || null;
    curEvent = about; curId = id; remember(); problem = null; view = null; pendingChar = undefined;
    follower.stop();
    if (!spacious()) drawerOpen = false;
    thread.querySelectorAll(":scope > [data-round], :scope > .assistant-problem").forEach((node) => node.remove());
    thread.querySelectorAll(":scope > [data-review]").forEach(removeReview);
    render(); paintLayout();
    if (panel) { panel.removeAttribute("data-arrive"); void panel.offsetWidth; panel.setAttribute("data-arrive", ""); }
    if (id) { seeOpenWork?.(); await reload(); poll(); }
  };

  const { bindMore, growCode, paint: paintCode } = (${createAssistantCodeGrow.toString()})(globalThis.t.text);
  const placer = ${ASSISTANT_PLACER_SCRIPT};
${ASSISTANT_CONNECTION_PART}
${ASSISTANT_CONVERSATION_PART}
  /* ─── The side pane: what this work is, how it got here, what it used and what it made ─ */
  const usageBox = island.querySelector("[data-assistant-usage]");
  const WAITING = new Set(${JSON.stringify(Object.entries(ASSISTANT_WORK_STATE_TRAITS).flatMap(([state, traits]) => traits.waits_on_person ? [state] : []))});
  // Works with news for the person (done, a result handed back, new material) and works waiting on them, from notices.
  let unreadWorks = new Set(), urgentWorks = new Set();
  const when = (iso) => { const at = new Date(iso); return Number.isFinite(at.getTime()) ? readText("common.generated.formatted", { value: { kind: "date", at: at.toISOString(), style: "datetime" } }) : ""; };
  const problemOf = (next) => {
    if (!next || typeof next !== "object") return next;
    const data = next.body?.details;
    return data && (data.action || data.action_kind) ? { ...next, name: next.name, message: next.message, action: next.action ?? data.action, action_kind: next.action_kind ?? data.action_kind } : next;
  };
  const showError = (next) => { problem = problemOf(next); render(); };
  const adoptView = (workId, next) => { if (curId !== workId) return false; view = next; render(); return true; };
  const showWorkError = (workId, next) => { if (curId === workId) showError(next); };
  /* A change the Assistant made is announced once, so the surface that owns that data can show it (and not overwrite it). */
  const announced = new Set();
  let announcing = false;
  const announceEffects = (work, rounds) => {
    rounds.forEach((round) => round.activity.forEach((item) => {
      if (item.verb !== "change" || item.state !== "completed" || !item.capability_id || announced.has(item.call_id)) return;
      announced.add(item.call_id);
      if (announcing) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: item.capability_id } }));
    }));
  };
${ASSISTANT_SIDE_KIT_PART}

${ASSISTANT_SIDE_PATH_PART}

  /* 上下文, 工作环境, 连接与工具 are drawn in assistant-side-context.ts: what the next Send carries and what rounds used; where the work runs and what it can call. */
  const SUBTASK_PHASE = {
    "awaiting-input": "workbench.subtask-conversation.phase.awaiting-input",
    "awaiting-review": "workbench.subtask-conversation.phase.awaiting-review",
    cancelled: "workbench.subtask-conversation.phase.stopped",
    compacting: "workbench.subtask-conversation.phase.compacting",
    completed: "workbench.subtask-conversation.phase.completed",
    failed: "workbench.subtask-conversation.phase.failed",
    paused: "workbench.subtask-conversation.phase.paused",
    pausing: "workbench.subtask-conversation.phase.pausing",
    "reconcile-required": "workbench.subtask-conversation.phase.reconcile-required",
    running: "workbench.subtask-conversation.phase.running",
    starting: "workbench.subtask-conversation.phase.starting",
    stopped: "workbench.subtask-conversation.phase.stopped",
  };
  const subtaskPhaseLabel = state => globalThis.t.text(SUBTASK_PHASE[state]);

  /* 产出: what it made, a fixed version kept in the 成果库 (固定成果) apart from objects their owners keep changing (工作文件); each card opens it or takes it back. */
  const renderResults = (work) => {
    const node = blocks.results;
    if (!node) return;
    const results = work && view.objects ? view.objects.filter((o) => o.relation === "result") : [];
    const undoable = work && view.undoable ? view.undoable : [];
    const jobs = work && view.jobs ? view.jobs : [];
    const unsettled = work && view.unsettled ? view.unsettled : [];
    const kept = work && view.memory_changes ? view.memory_changes : [];
    const signature = JSON.stringify([work && work.work_id, results.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), undoable.map((u) => [u.undo_id, u.state, u.detail]),
      jobs.map((j) => [j.node_id, j.state]), unsettled.map((u) => [u.change_id, u.state, u.detail]), kept.map((m) => [m.change_id, m.state, m.undoable, m.text])]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    // A memory kept, replaced or undone in this work changes what the memory settings show: tell them to read again.
    const memorySignature = JSON.stringify([work && work.work_id, kept.map((m) => [m.change_id, m.state])]);
    if (node.dataset.memorySignature && node.dataset.memorySignature !== memorySignature && JSON.parse(node.dataset.memorySignature)[0] === (work && work.work_id))
      document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { work_id: work.work_id } }));
    node.dataset.memorySignature = memorySignature;
    keepFocus(node.parentNode, () => {
      const UNDO = { available: "workbench.assistant-island.can-be-undone", undone: "workbench.assistant-island.undone", failed: "workbench.assistant-island.could-not-undo" };
      const made = results.map((o) => pickable(objectCard(o, "done"), o, objectTitle(o))), fixed = made.filter((_, i) => results[i].subject.kind === ${JSON.stringify(ARTIFACT_SUBJECT_KIND)});
      const changes = undoable.slice().reverse().map((change) => card({ icon: change.state === "undone" ? "undo" : "edit", tone: change.state === "failed" ? "blocked" : "",
        title: change.title, sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(UNDO[change.state] ? UNDO[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(UNDO[change.state] ? UNDO[change.state] : "common.text.unavailable"), subTone: change.state === "failed" ? "blocked" : "", done: change.state === "undone",
        actions: change.state !== "undone" ? [sideAct(readText("workbench.assistant-island.undo"), change.title, async () => {
          const next = await api("/works/" + encodeURIComponent(work.work_id) + "/undo/" + encodeURIComponent(change.undo_id), "POST", {});
          // Taken back: the owner's page rereads, as it did when the change was made.
          const taken = (next.undoable || []).find((one) => one.undo_id === change.undo_id);
          if (taken && taken.state === "undone" && taken.capability_id) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: taken.capability_id } }));
          adoptView(work.work_id, next);
        }, false, "secondary", "undo")] : [] }));
      const JOB = { running: "workbench.assistant-island.progress", completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", unknown: "workbench.assistant-island.no-longer-followed-check-where-runs" };
      const background = jobs.map((job) => card({ icon: spinner(job.state === "running" ? "running" : job.state === "completed" ? "round-ended" : job.state === "failed" ? "failed" : "verify"),
        tone: job.state === "completed" ? "done" : job.state === "failed" ? "blocked" : "", title: job.title, sub: readText(JOB[job.state] ? JOB[job.state] : "common.text.unavailable"),
        actions: job.state === "running" ? [sideAct(readText("workbench.assistant-job.stop-following"), job.title, async () => {
          const next = await api("/works/" + encodeURIComponent(work.work_id) + "/control", "POST", { kind: "stop-following", node_id: job.node_id });
          adoptView(work.work_id, next);
        })] : [] }));
      /* A change still with its owner when the round stopped: what it finally did, never re-sent. */
      const SETTLED = { pending: "workbench.assistant-island.waiting-its-result-will-not-be-sent-again", completed: "workbench.assistant-island.finished-after-stop", failed: "workbench.assistant-island.failed-after-stop", "not-run": "workbench.assistant-island.had-not-started-nothing-done" };
      const stopped = unsettled.map((change) => card({ icon: spinner(({pending:"waiting",completed:"done",failed:"failed","not-run":"stopped"})[change.state] || "verify"), title: change.title, sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(SETTLED[change.state] ? SETTLED[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(SETTLED[change.state] ? SETTLED[change.state] : "common.text.unavailable") }));
      /* Memory the work kept (asked for, or kept on its own): the memory service owns it; this is where it can be taken back. */
      // The memory service names more kinds than these; one this panel does not know reads as plainly kept.
      const KEPT = { kept: "", auto_kept: "workbench.assistant-island.kept-its-own", replaced: "workbench.assistant-island.replaced-older-one", auto_replaced: "workbench.assistant-island.replaced-older-one-its-own", merged: "workbench.assistant-island.merged-older-one", edited: "workbench.assistant-island.edited",
        auto_disabled: "workbench.assistant-island.switched-off-its-own", disabled: "workbench.assistant-island.switched-off-assistant-asked" };
      // What undoing did depends on the kind: a memory kept on its own is deleted (its words go with it), a replacement
      // goes back to the earlier version, a memory switched off is on again. The last two keep the words they undid.
      const UNDONE = { auto_replaced: "workbench.assistant-island.undone-back-earlier-one", replaced: "workbench.assistant-island.undone-back-earlier-one", auto_disabled: "workbench.assistant-island.undone-switched-again", disabled: "workbench.assistant-island.undone-switched-again" };
      const remembered = kept.map((change) => {
        const undone = change.state === "undone";
        const actions = [];
        if (change.undoable && !undone) actions.push(sideAct(readText("workbench.assistant-island.undo"), change.text, async () => {
          if ((change.kind === "auto_kept" || change.kind === "kept") && !await confirmMemoryRemoval(readText("workbench.settings-memory.delete-memory"),
            globalThis.t.text("workbench.settings-memory.nothing-will-use-text-anywhere-once-deleted-its", { text: change.text }), readText("workbench.settings-memory.delete"))) return;
          await molisWorkRequest(host.route("/api/memory/changes/"+encodeURIComponent(change.change_id)+"/undo"),{method:"POST",fallback:readText("workbench.assistant-island.could-not-undo")});
          await reload();
        }, false, "secondary", "undo"));
        if (!undone) actions.push(sideAct(readText("workbench.assistant-island.see-settings"), change.text, async () => {
          // Project memory opens the project's settings cover by path; global memory opens the global memory section.
          const scoped = change.scope === "project" ? change.project_id || (project && project.id) : "";
          const href = scoped ? "/projects/" + encodeURIComponent(scoped) + "/settings/memory" : "/settings/memory";
          const handled = scoped
            ? !document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL(href, location.origin).href }, cancelable: true }))
            : !document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: "memory" }, cancelable: true }));
          if (handled) setPanel(false);
          else location.assign(href);
        }, true));
        const scope = proc.memoryScope(change.scope);
        if (undone && (!UNDONE[change.kind] || !change.text)) return card({ icon: "sparkles", title: readText("workbench.assistant-island.undone-deleted-memory"), done: true, sub: scope, actions });
        return card({ icon: "sparkles", tone: undone ? "" : "suggest", title: change.text, done: undone,
          sub: [scope, undone ? readText(UNDONE[change.kind]) : KEPT[change.kind] ? readText(KEPT[change.kind]) : ""].filter(Boolean).join(" · "), actions });
      });
      // Three groups of one kind (VUX-08): what it made, what it changed and how each stands, what still runs elsewhere; a failure shows folded.
      const list = (block, ...parts) => { const box = el("div", "assistant-group-list"); parts.forEach(([label, cards]) => cards.length && box.append(group(label, stack(cards, work.work_id + ":" + block + ":" + label)))); return box.children.length ? box : null; };
      const failed = undoable.concat(unsettled).filter((one) => one.state === "failed").length, canUndo = undoable.filter((one) => one.state === "available").length, running = jobs.filter((job) => job.state === "running").length, missed = jobs.filter((job) => job.state === "failed").length;
      paintBlock(node, readText("workbench.assistant-island.output"), "package", list("results", [readText("workbench.assistant-island.saved-versions"), fixed], [readText("workbench.assistant-island.working-files"), made.filter((card) => !fixed.includes(card))]), String(made.length));
      paintBlock(blocks.changes, readText("workbench.assistant-island.changes"), "edit", list("changes", ["", changes], [readText("workbench.assistant-island.still-running-when-stopped"), stopped], [readText("workbench.assistant-island.kept-memory"), remembered]), failed ? failed + " " + readText("workbench.assistant-island.failed") : canUndo ? canUndo + " " + readText("workbench.assistant-island.can-be-undone-2") : String(changes.length + stopped.length + remembered.length), failed > 0);
      paintBlock(blocks.background, readText("workbench.side-panel-tab.background-tasks"), "clock", list("background", ["", background]), missed ? missed + " " + readText("workbench.assistant-island.did-not-finish") : running ? running + " " + readText("workbench.assistant-island.running") : String(jobs.length), missed > 0);
    });
  };

${ASSISTANT_STRIP_PART}
  // 上下文, the last card of 信息: who the words go to, how it works, what the next words carry, where the work is kept.
  // Read from what the input is set to; a row with nothing to say is left out.
  const contextCard = island.querySelector("[data-info-context]");
  function eventPlaceholder() {
    const about = eventOf(), live = about ? host.lineEvent?.(about.subject) : null, name = live?.title || about?.title || "";
    return readText(live?.group === "you" ? "workbench.assistant-island.reply-to-event" : live?.group === "now" ? "workbench.assistant-island.add-to-event" : "workbench.assistant-island.say-to-event", { name });
  }
  function paintContext(work) { if (!contextCard) return;
    const offer = modeOffer(), mode = offer && offer.modes.length ? modeRows(offer).find((row) => row.id === ((work ? work.executor.mode : nextMode) || offer.default_mode)) : null;
    const leave = island.querySelector("[data-assistant-permission-summary]");
    const who = work ? (work.executor.kind === "plugin" ? work.executor.title : work.character?.title || readText("workbench.common.assistant"))
      : nextExec !== "assistant" ? executorChoices().find((one) => one.id === nextExec)?.label || "" : nextChar?.title || readText("workbench.common.assistant");
    const carried = stripPending().map((one) => one.title || one.name || "").filter(Boolean);
    const place = work ? scopeLabel(work.scope, work.scope_title) : nextScope === "personal" ? readText("workbench.assistant-island.personal") : project ? project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal");
    const values = { who, way: mode ? mode.label : leave && !leave.hidden ? leave.textContent.trim() : "", carry: carried.length ? globalThis.format.list.text(carried) : readText("workbench.work-line.context-carry-none"), place };
    for (const row of contextCard.querySelectorAll("[data-context-row]")) {
      const value = values[row.dataset.contextRow] || "", cell = row.querySelector("[data-context-value]");
      row.hidden = !value; if (cell.textContent !== value) { cell.textContent = value; cell.title = value; }
    }
  }
  // 「⋯ › 详情」: everything else known about the work (its path, what was agreed, where it runs, what it used) and the
  // choices of a new one take the information column's place; the back key, or Esc, returns to what the column showed.
  const detailsPane = island.querySelector("[data-info-details]"), infoColumn = island.querySelector("[data-assistant-side]");
  const setDetails = (open, back) => { if (!detailsPane) return;
    if (open && !spacious() && !drawerOpen) { drawerOpen = true; paintLayout(); } // a phone's width: asking for the details asks for the column
    if (detailsPane.hidden === !open) return; detailsPane.hidden = !open; infoColumn?.toggleAttribute("data-details", open);
    if (open) { setPanel(true); detailsPane.querySelector("[data-info-details-close]")?.focus(); } else if (back) island.querySelector("[data-assistant-more]")?.focus();
  };
  island.querySelector("[data-info-details-open]")?.addEventListener("click", () => setDetails(true)); detailsPane?.querySelector("[data-info-details-close]")?.addEventListener("click", () => setDetails(false, true));
  detailsPane?.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); setDetails(false, true); } });
  // The column was asked for something else (a tab, a list's key in the input, an event opened): the details give way.
  if (infoColumn && "MutationObserver" in window) new MutationObserver(() => setDetails(false)).observe(infoColumn, { attributes: true, attributeFilter: ["data-info"] });
  const metaRow = (label, ...content) => { const term = el("dt", "", label), detail = el("dd"); detail.append(...content); return [term, detail]; };
  function paintSum() {
    const work = view && view.work.work_id === curId ? view.work : getWork();
    titleEl.textContent = work ? work.title : readText("workbench.assistant-island.new-work");
    paintPermissionSummary(work);
    stateEl.textContent = work ? stateLabel(work.state) : "";
    stateEl.dataset.state = work ? work.state : ""; if (work) stateEl.dataset.mwState = ringState(work.state); else stateEl.removeAttribute("data-mw-state");
    const summary = island.querySelector(".assistant-summary");
    if (summary) summary.dataset.tone = !work ? "" : WAITING.has(work.state) ? "waiting" : work.state === "running" ? "running" : work.state === "failed" || work.state === "stopped" ? "failed" : "";
    const now = nowLine(work);
    if (nowEl) { nowEl.textContent = now; nowEl.hidden = !now; }
    const state = work ? work.state : "idle";
    // The same controls sit in the summary and in the conversation's top line: both follow the state.
    const controls = (kind) => island.querySelectorAll('[data-assistant-control="' + kind + '"]');
    controls("pause").forEach((btnEl) => { btnEl.hidden = state !== "running"; });
    controls("resume").forEach((btnEl) => { btnEl.hidden = state !== "paused"; });
    /* Stop also reaches the sub-tasks it handed out, so it stays offered while any of them still runs. */
    const liveChildren = work && view && view.delegated ? view.delegated.filter((child) => isLive(child.state)).length : 0;
    controls("stop").forEach((btnEl) => { btnEl.hidden = btnEl.hasAttribute("data-keep-connections") ? state !== "waiting-input" || work.executor.kind !== "assistant" : !isLive(state) && !liveChildren; });
    paintStrip(); paintContext(work);
    if (!metaEl) return;
    const signature = JSON.stringify([work?.work_id, work?.executor, work?.scope, work && isLive(work.state), roleButtonLabel(),
      nextExec, nextScope, nextMode, executors, executorSession(nextExec)]);
    if (metaEl.dataset.signature === signature) return;
    metaEl.dataset.signature = signature;
    keepFocus(metaEl, () => {
      const rows = [];
      const characterPicker = () => {
        const button = el("button", "mw-btn mw-btn--secondary mw-btn--sm", roleButtonLabel());
        button.type = "button"; button.addEventListener("click", openRolePicker);
        button.setAttribute("aria-haspopup", "dialog"); button.dataset.assistantRolePicker = "";
        return button;
      };
      if (work) {
        rows.push(...metaRow(readText("workbench.assistant-island.part"), document.createTextNode(scopeLabel(work.scope, work.scope_title))));
        if (work.executor.kind === "plugin") {
          const offer = modeOffer();
          rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), document.createTextNode(work.executor.title)));
          if (offer && offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), segmented(readText("workbench.assistant-island.mode-next-turn-same-setting-plugin-s-own"), modeRows(offer), work.executor.mode || offer.default_mode, (id) => void applyMode(id))));
        } else {
          rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), characterPicker()));
        }
        // The same work can change hands between rounds: to a plugin in its project, and back to the Assistant.
        const toPlugins = work.executor.kind === "assistant" ? executors.filter((one) => !one.problem) : [];
        if (!isLive(work.state) && (toPlugins.length || work.executor.kind === "plugin")) {
          const handOver = (label, to) => {
            const hand = el("button", "assistant-side-action", label); hand.type = "button";
            hand.addEventListener("click", async () => { hand.disabled = true;
              try { const next = await api("/works/" + encodeURIComponent(work.work_id) + "/handover", "POST", { to }); if (adoptView(work.work_id, next)) input.focus(); }
              catch (error) { showWorkError(work.work_id, error); } finally { if (hand.isConnected) hand.disabled = false; } });
            rows.push(...metaRow("", hand)); };
          toPlugins.forEach((one) => handOver(readText("workbench.assistant-island.hand-name", { name: one.title }), { kind: "plugin", plugin_id: one.plugin_id }));
          if (work.executor.kind === "plugin") handOver(readText("workbench.assistant-island.back-assistant"), { kind: "assistant" });
        }
      } else {
        // A new work: who carries it and where it lives are chosen here, before its first message.
        const who = executorChoices().map((one) => ({ id: one.id, label: one.label, hint: one.hint }));
        rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), segmented(readText("workbench.assistant-island.who-does"), who, nextExec, (id) => { nextExec = id; if (id !== "assistant") nextChar = undefined; paintAim(); paintSum(); })));
        if (allowsCharacter()) rows.push(...metaRow(readText("workbench.assistant-island.role"), characterPicker()));
        if (nextExec !== "assistant" && modeOffer()) {
          const offer = modeOffer();
          if (executorSession(nextExec)) rows.push(...metaRow(readText("workbench.assistant-island.mode"), document.createTextNode(readText("workbench.assistant-island.continues-session-that-open"))));
          else if (offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), segmented(readText("workbench.assistant-island.mode-first-turn"), modeRows(offer), nextMode || offer.default_mode, (id) => void applyMode(id))));
        }
        if (project && project.id !== personalSpaceId) {
          rows.push(...metaRow(readText("workbench.assistant-island.put"), segmented(readText("workbench.assistant-island.new-work-goes"), [{ id: "project", label: project.title || readText("workbench.assistant-island.project") }, { id: "personal", label: readText("workbench.assistant-island.personal") }], nextScope,
            (id) => { if (id === nextScope) return; nextChar = undefined; nextExec = "assistant"; nextMode = ""; nextScope = id; void ensureExecutors(); paintAim(); paintSum(); })));
        }
      }
      metaEl.replaceChildren(...rows);
    });
  }
  // Something in the side pane wants a look (an object changed or gone, a sub-task waiting, or a suggestion).
  const paintSideDot = (work) => {
    if (!sideDot) return;
    const objects = work && view.objects ? view.objects : [];
    const children = work && view.delegated ? view.delegated : [];
    const look = objects.some((o) => o.state !== "current") || children.some((child) => WAITING.has(child.state))
      || Boolean(work && (view.memory_candidates === null || view.memory_candidates?.length));
    sideDot.hidden = !look;
  };

${ASSISTANT_HEAD_PART}
  const objectSurface = el("div", "assistant-conversation-objects"); objectSurface.dataset.assistantObjectSurface = "";
  let surfaceWork = null, conversationObjects = null, conversationRevision = "";
  const conversationSurface = (work, rounds, put) => {
    const id = host.positions && work && work.scope.project_id === project?.id ? work.work_id : null;
    if (id !== surfaceWork) {
      conversationObjects?.destroy(); conversationObjects = null; surfaceWork = id; conversationRevision = "";
      if (id) {
        const path = "/api/assistant/works/" + encodeURIComponent(id) + "/surfaces";
        conversationObjects = host.positions.mount(objectSurface, (body, signal) => host.positionRead(path, body, signal), { source: () => ({}) });
      }
    }
    if (!conversationObjects) { objectSurface.remove(); return; }
    const signature = JSON.stringify([(view.objects || []).map(object => [object.subject, object.relation, object.current_revision]),
      rounds.map(round => [round.run_id, (round.materials || []).filter(material => material.object).map(material => material.material_id)])]);
    put(objectSurface);
    if (signature !== conversationRevision) { conversationRevision = signature; void conversationObjects.update(); }
    else void conversationObjects.update(false);
  };
  // A reply that came while the conversation was closed is said once, by a dot on the key that opens it (§4「底栏第十三版」第 3 条).
  // (\`work\` is the work in front once its conversation is read: what it already held when first read is not news — unless
  // the person's own Send made that work, \`askedIn\`: its answer may be there by the first read, and it is the news.)
  let lastReply = { work: null, reply: "" }, askedIn = null;
  const heardReply = (work) => {
    const replies = thread.querySelectorAll(":scope > [data-round] > .assistant-msg--assistant[data-reply-id]"), last = replies[replies.length - 1];
    const reply = last && String(last.dataset.text || "").trim() ? last.dataset.replyId : "", at = work ? work.work_id : null;
    if (at !== lastReply.work) { const asked = Boolean(at) && askedIn === at; lastReply = { work: at, reply: asked ? "" : reply }; if (!asked) { if (at) askedIn = null; return; } }
    if (reply && reply !== lastReply.reply) { lastReply.reply = reply; askedIn = null; if (panel && panel.hidden) host.lineConversation?.({ unread: true }); }
  };
  const render = () => {
    const before = nearBottom() ? null : thread.scrollHeight;
    const work = view && view.work.work_id === curId ? view.work : null;
    if (work) {
      const index = works.findIndex((row) => row.work_id === work.work_id);
      if (index >= 0) works[index] = Object.assign({}, works[index], work, { draft: works[index].draft, draft_revision: works[index].draft_revision });
      else works.unshift(work);
    }
    const memoryButton = island.querySelector("[data-assistant-memory]");
    if (memoryButton) {
      memoryButton.hidden = !work;
      if (work) memoryButton.href = ("/projects/" + encodeURIComponent(work.scope.project_id))
        + "/settings/memory?memory_session_kind=assistant&memory_session_id=" + encodeURIComponent(work.work_id);
      else memoryButton.removeAttribute("href");
    }
    renderAttention(work); renderPath(work); surroundings.paint(work); sideContext.paint(); renderResults(work); usagePane.paint(work);
    if (empty) { empty.hidden = Boolean(curId || curEvent); empty.textContent = readText("workbench.assistant-dock.empty-line", { name: project ? project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal") }); }
    paintEmpty(); receipts.paint(work && view.rounds[view.rounds.length - 1]);
    const rounds = work ? view.rounds : [];
    if (work) announceEffects(work, rounds);
    [...thread.children].forEach((node) => { if (node.dataset.round && !rounds.some((round) => round.run_id === node.dataset.round)) node.remove(); });
    const put = placer(thread);
    eventSurface();
    if (empty) put(empty);
    let earlier = thread.querySelector("[data-earlier-rounds]");
    if (work && view.earlier_rounds) {
      if (!earlier) {
        earlier = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.earlier-rounds"));
        earlier.type = "button"; earlier.dataset.earlierRounds = "";
        earlier.onclick = async () => {
          const id = curId, before = view.earlier_rounds;
          earlier.disabled = true;
          try {
            const page = await api("/works/" + encodeURIComponent(id) + "/rounds?before=" + encodeURIComponent(before));
            if (curId !== id || view?.earlier_rounds !== before) return;
            view = { ...view, rounds: [...page.rounds, ...view.rounds].sort((a, b) => a.started_at.localeCompare(b.started_at)), earlier_rounds: page.earlier_rounds };
            render();
          } catch (error) { if (curId === id) showError(error); }
          finally { earlier.disabled = false; }
        };
      }
      put(earlier);
    } else earlier?.remove();
    let moreObjects = thread.querySelector("[data-more-objects]");
    if (work && view.objects_next_cursor) {
      if (!moreObjects) {
        moreObjects = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.more-objects"));
        moreObjects.type = "button"; moreObjects.dataset.moreObjects = "";
        moreObjects.onclick = async () => {
          const id = curId, cursor = view.objects_next_cursor;
          moreObjects.disabled = true;
          try {
            const page = await api("/works/" + encodeURIComponent(id) + "/objects?cursor=" + encodeURIComponent(cursor));
            if (curId !== id || view?.objects_next_cursor !== cursor) return;
            view = { ...view, objects: [...view.objects, ...page.items], objects_next_cursor: page.next_cursor };
            render();
          } catch (error) { if (curId === id) showError(error); }
          finally { moreObjects.disabled = false; }
        };
      }
      put(moreObjects);
    } else moreObjects?.remove();
    // An event in front with nothing said about it yet: one quiet line says whose conversation this is.
    const unsaid = curEvent && !curId ? eventOf() : null;
    if (eventHint) { eventHint.hidden = !unsaid; if (unsaid) eventHint.textContent = readText("workbench.work-line.say-about-event", { name: unsaid.title }); put(eventHint); }
    const fromPages = work ? (view.cards || []).filter((card) => card.status !== "dismissed" && pageCard(card)) : [];
    [...thread.children].forEach((node) => { if (node.dataset.card && !fromPages.some((card) => card.card_id === node.dataset.card)) node.remove(); });
    let placed = 0;
    const putPageCards = (before) => {
      while (placed < fromPages.length && (before === null || fromPages[placed].created_at < before)) { placeCard(thread, work, fromPages[placed], put); placed += 1; }
    };
    placedRows(work, rounds, -1); waitingRows(work, rounds); waitingRows(work, rounds, -1, put);
    rounds.forEach((round, at) => { putPageCards(round.started_at); put(renderRound(work, round)); placedRows(work, rounds, at, put); waitingRows(work, rounds, at, put); });
    putPageCards(null);
    conversationSurface(work, rounds, put);
    receipts.after(thread, put, work && view);
    const reviews = work ? view.reviews : [];
    [...thread.children].forEach((card) => { if (card.dataset.review && !reviews.some((r) => r.review_id === card.dataset.review)) removeReview(card); });
    reviews.forEach((review) => {
      const card = keyed(thread, "data-review", review.review_id, () => el("div", "assistant-card assistant-card--review"));
      renderReview(card, work, review);
      put(card);
    });
    thread.querySelector(":scope > .assistant-problem")?.remove();
    const shown = problem || (work && view.problem) || null;
    if (shown) {
      const box = el("div", "assistant-problem"); box.setAttribute("role", "alert");
      const kicker = el("span", "assistant-card-kicker is-blocked"); kicker.append(spinner("failed"), document.createTextNode(readText("workbench.assistant-island.something-went-wrong")));
      const message=el("p", "");molisWorkRequest.show(message,shown,shown.message);box.append(kicker,message);
      if (work && work.state === "needs-check") {
        // What the interrupted round really did, then an explicit close. Nothing is re-run.
        const check = el("button", "mw-btn mw-btn--secondary mw-btn--sm", readText("workbench.assistant-island.see-what-actually-happened")); check.type = "button";
        check.addEventListener("click", async () => {
          check.disabled = true;
          try {
            const report = await api("/works/" + encodeURIComponent(work.work_id) + "/recovery");
            if (curId !== work.work_id || !check.isConnected) return;
            const OUTCOMES = { completed: "workbench.assistant-island.happened", failed: "workbench.assistant-island.failed-did-not-happen", "not-dispatched": "workbench.assistant-island.not-executed", unknown: "workbench.assistant-island.outcome-unknown-check-where-would-have-happened" };
            const list = el("ul", "assistant-recovery"), closes = [];
            report.rounds.forEach((round) => {
              round.operations.forEach((op) => { const item = el("li", "", op.summary + " — " + readText(OUTCOMES[op.outcome] ? OUTCOMES[op.outcome] : "common.text.unavailable")); item.dataset.state = op.outcome; list.append(item); });
              if (!round.operations.length) list.append(el("li", "", readText("workbench.assistant-island.turn-recorded-no-operations")));
              round.blockers.forEach((why) => list.append(el("li", "assistant-muted", why)));
              if (round.can_close) {
                const close = el("button", "mw-btn mw-btn--primary mw-btn--sm", readText("workbench.assistant-island.checked-close-turn")); close.type = "button";
                close.addEventListener("click", async () => {
                  close.disabled = true;
                  try { const next = await api("/works/" + encodeURIComponent(work.work_id) + "/recovery", "POST", { run_id: round.run_id, version: round.version }); adoptView(work.work_id, next); }
                  catch (error) { showWorkError(work.work_id, error); if (close.isConnected) close.disabled = false; }
                });
                closes.push(close);
              }
            });
            check.replaceWith(list, ...closes);
          } catch (error) { showWorkError(work.work_id, error); if (check.isConnected) check.disabled = false; }
        });
        box.append(check);
      }
      if (shown.action_kind || shown.action) {
        if (shown.action_kind === "open_model_settings") { const link = el("a", "mw-btn mw-btn--secondary mw-btn--sm", readText("workbench.assistant-island.open-model-settings")); link.href = "/settings/models"; link.addEventListener("click", (event) => { if (!event.metaKey && !event.ctrlKey) setPanel(false); }); box.append(link); }
        else if (shown.action) box.append(el("p", "assistant-muted", shown.action));
      }
      thread.append(box);
    }
    paintSum(); paintAim(); paintList(); drawHead(); paintSideDot(work); heardReply(work);
    if (before === null) scrollOwner()?.pin(); else if (thread.scrollHeight > before + 4) unseen = true;
    paintJump();
  };

  /* ─── All works ────────────────────────────────────────────────────────── */
  const paintList = () => {
    if (!workNav || workNav.hidden) return;
    const focused = document.activeElement && workNav.contains(document.activeElement) ? document.activeElement.dataset.workId || "new" : null;
    workNav.replaceChildren();
    const fresh = el("button", "assistant-works-item assistant-works-new", readText("workbench.assistant-island.new-work-2")); fresh.type = "button"; fresh.dataset.workId = "new";
    fresh.addEventListener("click", () => { setWorks(false); startNew(); input.focus(); });
    workNav.append(fresh);
    if (!works.length) workNav.append(el("p", "assistant-muted", readText("workbench.assistant-island.no-work-yet-send-message-start-first-one")));
    // Grouped the way the person looks for them: what waits on them, what is running, then the rest by recency.
    const groups = [[readText("workbench.assistant-island.group-waiting"), (work) => markOf(work) === "waiting"], [readText("workbench.assistant-island.group-in-progress"), (work) => work.state === "running" || work.state === "paused"], [readText("workbench.assistant-island.group-recent"), () => true]];
    const placed = new Set();
    groups.forEach(([label, fits]) => {
      const rows = works.filter((work) => !placed.has(work.work_id) && fits(work));
      if (!rows.length) return;
      workNav.append(el("p", "assistant-works-group", label));
      rows.forEach((work) => {
        placed.add(work.work_id);
        const item = el("button", "assistant-works-item"); item.type = "button"; item.dataset.workId = work.work_id;
        const mark = markOf(work);
        if (mark) item.dataset.mark = mark;
        if (work.work_id === curId) item.setAttribute("aria-current", "true");
        const meta = el("span", "assistant-works-meta", stateLabel(work.state) + " · " + scopeLabel(work.scope, work.scope_title));
        meta.dataset.state = work.state; meta.dataset.mwState = ringState(work.state);
        const head = el("span", "assistant-works-head");
        head.append(tabMark(mark, work), el("span", "assistant-works-title", work.title));
        item.append(head, meta);
        item.addEventListener("click", () => { setWorks(false); askAssistant(); switchTo(work.work_id); });
        workNav.append(item);
      });
    });
    if (focused) [...workNav.querySelectorAll("button")].find((btnEl) => btnEl.dataset.workId === focused)?.focus();
  };
  const setWorks = (open) => {
    if (!workNav) return;
    workNav.hidden = !open;
    worksToggle?.setAttribute("aria-expanded", String(open));
    if (open) { paintList(); (workNav.querySelector("[aria-current]") || workNav.querySelector("button"))?.focus(); loadWorks(); }
  };
  // Reads asked while one is in flight share it: the start, the panel opening, coming back to the page and a change the Home said
  // ask for the same list. A caller after a change of its own (fresh) waits for one read that starts after it, shared by every such caller.
  // Shared only for the same address: on the chooser the route follows the selected project, and another project's list is another read.
  let worksRead = null, worksAt = "", worksAgain = null, worksGeneration = 0;
  const loadWorks = (fresh) => {
    const at = host.route("/api/assistant/works");
    if (!worksRead || at !== worksAt) {
      worksAt = at; worksAgain = null;
      const read = worksRead = readWorks(at, ++worksGeneration).finally(() => { if (worksRead === read) worksRead = null; });
      return read;
    }
    if (!fresh) return worksRead;
    if (!worksAgain) worksAgain = worksRead.then(() => { worksAgain = null; return loadWorks(); });
    return worksAgain;
  };
  const readWorks = async (at, generation) => {
    try {
      const found = new Map();
      let cursor = null;
      do {
        const page = await api("/works", "GET", undefined, cursor ? at + "?cursor=" + encodeURIComponent(cursor) : at);
        if (generation !== worksGeneration || at !== worksAt || !island.isConnected) return;
        for (const work of page.items) found.set(work.work_id, work);
        cursor = page.next_cursor;
      } while (cursor);
      if (generation !== worksGeneration || at !== worksAt || at !== host.route("/api/assistant/works") || !island.isConnected) return;
      const drafts = new Map(works.map((work) => [work.work_id, { draft: work.draft, draft_revision: work.draft_revision }]));
      const states = (list) => list.map((work) => work.work_id + ":" + work.state).join(" "), was = states(works);
      works = [...found.values()].map((work) => ({ ...work, ...(work.work_id === curId ? drafts.get(work.work_id) : undefined) }));
      // A work began, ended or came to wait: the line and the task panel paint from the page's one attention read, asked again now.
      if (was && was !== states(works)) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
      if (curId && !works.some((work) => work.work_id === curId)) { curId = null; remember(); view = null; }
      // An event in front takes the conversation about it once there is one (said elsewhere), unless words are being written here.
      const about = !curId && curEvent && !String(input.value || "").trim() ? aboutEvent(eventOf().subject) : null;
      if (about) { curId = about.work_id; remember(); queueMicrotask(() => { if (curId === about.work_id && !view) reload().then(poll); }); }
      const currentWork = curId ? works.find((work) => work.work_id === curId) : null;
      if (currentWork && view && view.work.work_id === curId && (currentWork.revision !== view.work.revision || currentWork.state !== view.work.state || currentWork.updated_at !== view.work.updated_at)) {
        queueMicrotask(() => { if (curId === currentWork.work_id) void reload().then(poll); });
      }
      paintList(); paintAim(); paintSum(); drawHead();
    } catch { /* the list stays as it was; the next refresh retries */ }
  };

  /* ─── Keeping up with a running work ───────────────────────────────────── */
  const reload = async () => {
    if (!curId) return;
    const id = curId;
    try { const next = await api("/works/" + encodeURIComponent(id)); if (id === curId) { view = next; void ensureExecutors(); render(); } }
    catch (error) {
      if (id !== curId) return;
      if (error.code === "assistant.not_found") { curId = null; remember(); view = null; render(); return; }
      showError(error);
    }
  };
  // A work is followed while it, its last round (stopped, the work answers before the round has ended) or a sub-task it handed out is live.
  const followed = (seen) => isLive(seen.work.state) || /^(starting|running|compacting)$/.test(seen.rounds?.at(-1)?.phase || "") || (seen.delegated || []).some((child) => !child.taken_back && isLive(child.state)) || (seen.sdk_subtasks?.children || []).some(child => child.state === "running");
  const follower = (${ASSISTANT_FOLLOW_FACTORY_SCRIPT})({ route: host.route, headers: host.headers, followed, current: () => curId, show: (next) => { view = next; render(); },
    onMissing: (id) => { if (curId === id) { curId = null; remember(); view = null; render(); } } });
  const poll = () => { if (curId && view && view.work.work_id === curId && followed(view)) follower.follow(curId); else follower.stop(); };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { reload().then(poll); loadWorks(); } });
  // Another window may have changed this work (a mode, a new round): coming back to this one reads it again.
  window.addEventListener("focus", () => { if (!document.hidden && curId) reload().then(poll); });
  // The works change in the Assistant's store, which says so on the shell's one event stream (an attention frame of no one project);
  // the list is read again then, while the panel shows, or once when it opens next. Nothing is polled.
  let worksStale = false, worksLost = false;
  const worksChanged = () => { if (!document.hidden && panel && !panel.hidden) loadWorks(true); else worksStale = true; };
  const worksStream = globalThis.molisWorkSubscribeShellEvents?.({
    frame: (frame) => { if (frame.kind === "reset" || (frame.kind === "attention" && frame.partition_id === null)) worksChanged(); },
    status: (state) => { if (state === "lost") worksLost = true; else if (state === "open" && worksLost) { worksLost = false; worksChanged(); } },
  });
  seeWorksAgain = () => { if (worksStale) { worksStale = false; loadWorks(); } };

${ASSISTANT_NOTICES_PART}

${ASSISTANT_MATERIALS_PART}
${ASSISTANT_COMPOSER_PART}

${ASSISTANT_PAGE_MESSAGES_PART}
  ${ASSISTANT_SEND_CLIENT_SCRIPT}
  const nextRow = island.querySelector("[data-assistant-next-row]");
  stepRow = nextRow && (${ASSISTANT_STEP_ROW_FACTORY_SCRIPT})({ row: nextRow, thread, readText, el, drawn, jumpTo, bindText, setReviewWord, view: () => (view?.work.work_id === curId ? view : null), open: () => Boolean(panel && !panel.hidden),
    // A page's words and materials go in the input, in the work it named; nothing is sent.
    reply: (message) => replyToThread(message), take: async (message) => { if (message.work_id && works.some((work) => work.work_id === message.work_id)) await switchTo(message.work_id); bring(message); if (message.text) setWords(message.text); setPanel(true); input.focus(); },
    other: (id) => {
      const object = view.objects.find((one) => "open:" + one.subject.kind + ":" + one.subject.id === id), last = view.rounds[view.rounds.length - 1];
      if (object) showObject(object);
      else if (id === "check") jumpTo(".assistant-problem");
      else if (id.startsWith("work:")) switchTo(id.slice(5));
      else if (id === "retry" && last) { setWords(last.text); input.focus(); }
    } });
  presentation = (${ASSISTANT_MAX_FACTORY})({island,panel});
  /* ─── Head controls ────────────────────────────────────────────────────── */
  island.querySelector("[data-assistant-panel-close]")?.addEventListener("click", () => setPanel(false));
  island.querySelector("[data-assistant-memory]")?.addEventListener("click", (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) setPanel(false);
  });
  /** Pause, resume or stop the work in front: the summary's and the strip's buttons, and the composer's stop. */
  async function control(kind, extra) {
    const id = curId;
    if (!id) return;
    try { const next = await api("/works/" + encodeURIComponent(id) + "/control", "POST", { kind, ...extra }); adoptView(id, next); }
    catch (error) { showWorkError(id, error); }
    finally { if (curId === id) poll(); }
  }
  island.querySelectorAll("[data-assistant-control]").forEach((btnEl) => btnEl.addEventListener("click", async () => {
    btnEl.disabled = true;
    await control(btnEl.dataset.assistantControl, btnEl.hasAttribute("data-keep-connections") ? { keep_connections: true } : {});
    btnEl.disabled = false;
  }));
  newButton?.addEventListener("click", () => { startNew(); input.focus(); });
  worksToggle?.addEventListener("click", () => setWorks(workNav.hidden));
  workNav?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setWorks(false); worksToggle?.focus(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...workNav.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement);
    event.preventDefault();
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });

  const watchers = [];
  // The bar grows with the composer: what sits above it (the panel, the side panel, popovers, toasts) reads the bar's real height
  // from --dock-h, written here; while the bar is not drawn (a page embedded in a pane) the sheets' rest height stands.
  const bar = island.closest(".workbench-bar");
  if (bar && "ResizeObserver" in window) {
    const titlebar = bar.closest(".immersive-workspace")?.querySelector(".immersive-titlebar");
    const watcher = new ResizeObserver(() => {
      const height = bar.offsetHeight;
      if (height) document.body.style.setProperty("--dock-h", height + "px"); else document.body.style.removeProperty("--dock-h");
      bar.toggleAttribute("data-dock-hidden", !height);
      if (titlebar) document.body.style.setProperty("--workbench-titlebar-bottom", Math.ceil(titlebar.getBoundingClientRect().bottom) + "px");
      // How far the input sits below the bar's top (the line stacks over it at a phone's width): what rides above the bar starts there.
      const inset = parseFloat(getComputedStyle(bar).paddingTop) || 0;
      island.style.setProperty("--center-rise", Math.max(0, Math.round(island.getBoundingClientRect().top - bar.getBoundingClientRect().top - inset)) + "px");
    });
    watcher.observe(bar);
    watcher.observe(island);
    if (titlebar) watcher.observe(titlebar);
    watchers.push(watcher);
  }
  // A finished work is where the next message goes only while it is fresh: once it has rested a while (and its panel is
  // closed, the input empty) a message starts a new work. It stays in the list, and its notices still open it.
  const RESTING_MS = 15 * 60 * 1000;
  const restIfStale = () => {
    const work = getWork();
    if (!work || isLive(work.state) || (panel && !panel.hidden) || String(input.value || "").trim()) return;
    const at = Date.parse(work.updated_at || "");
    if (Number.isFinite(at) && Date.now() - at > RESTING_MS) void switchTo(null);
  };
  // Opening the panel shows the conversation first; a narrow panel's drawer waits to be asked for.
  if (panel && "MutationObserver" in window) new MutationObserver(() => {
    if (!panel.hidden && !spacious()) drawerOpen = false;
    paintLayout();
    if (panel.hidden) { conversationObjects?.clear(); setWorks(false); setDetails(false); restIfStale(); }
    else { void ensureExecutors(); void conversationObjects?.update(false); cardHandle?.update(); drawHead(); paintJump(); }
  }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  // The list of works is a dropdown under the conversation's head: a click anywhere else in the panel puts it away.
  panel?.addEventListener("pointerdown", (event) => {
    if (workNav && !workNav.hidden && event.target?.nodeType === 1 && !workNav.contains(event.target) && !worksToggle?.contains(event.target)) setWorks(false);
  });

  // The pill names what the page on show would bring, so it follows the page: another object, another surface.
  let materialsFrame = 0;
  const repaintMaterials = () => { if (!materialsFrame) materialsFrame = requestAnimationFrame(() => { materialsFrame = 0; paintMats(); }); };
  document.addEventListener("molis-work:place-changed", repaintMaterials);
  if ("MutationObserver" in window) {
    const targets = [document.querySelector("[data-tab-panes]"), document.getElementById("side-panel"), document.querySelector(".chooser")].filter(Boolean);
    for (const target of targets) {
      const watcher = new MutationObserver((records) => { if (records.some((record) => !island.contains(record.target))) repaintMaterials(); });
      watcher.observe(target, { subtree: true, attributes: true, attributeFilter: ["data-assistant-context", "hidden"] });
      watchers.push(watcher);
    }
  }

  render(); paintLayout(); repaintMaterials();
  // A work's own draft is known once the list arrives (the composer puts it back only into an empty box).
  // Changes already done before this page loaded are not news; only ones completing from now on are announced.
  void ensureExecutors();
  loadWorks().then(() => { worksArrived(); restIfStale(); if (curId) return reload().then(poll); }).finally(() => { worksArrived(); announcing = true; });
  return { isOpen: () => Boolean(panel && !panel.hidden),
    /** Words for the input, as if typed (the project list's prompts); nothing is sent. */
    fill: (text) => { setWords(text); input.focus(); },
    /** Search's 问助理: the words go now, to where the next Send goes. */
    ask: (text) => say(text, {}),
    /** A press on an event: the conversation about it, opened and in front (specs/work-line §4.4). */
    openEvent,
    /** The conversation put away or brought back as it was: the requirement column takes its place while open. */
    dialog: (open) => setPanel(open),
    /** What is known about this event went to the side panel: the conversation goes back to now and closes (WLN-14). */
    parked: (subject) => { if (subject.kind === WORK_KIND) { if (curId === subject.id) void switchTo(null); } else closeEvent(eventKey(subject)); setPanel(false); },
    /** The objects that want a look (the page's attention read), and their list opened over the key that asked. */
    attention: () => attentionSubjects,
    openAttention: (from, only) => { lookOnly = new Set((only || []).map(one => one.kind + ":" + one.id)); setNotices(true, "objects", from); },
    /** The steps given to sub-agents that this page knows of: the works another work handed out, and the sub-agents of the work in front. */
    subtasks: () => {
      const sdk = view && view.work.work_id === curId && view.sdk_subtasks && view.sdk_subtasks.children || [];
      return works.filter((work) => work.delegated_by && !work.delegated_by.taken_back_at && !work.archived).map((work) => ({ parent: { kind: WORK_KIND, id: work.delegated_by.work_id }, subject: { kind: WORK_KIND, id: work.work_id },
        key: JSON.stringify([work.work_id]), title: work.title, ring: ringState(work.state), step: stateLabel(work.state) }))
        .concat(sdk.map((child) => ({ parent: { kind: WORK_KIND, id: curId }, key: JSON.stringify([curId, child.parent_run.run_id, child.subagent_id]), title: child.role_name || child.role_id,
          ring: SUB_RING[child.state] || child.state,
          step: subtaskPhaseLabel(child.state) })));
    },
    openSubtask: (key) => { try { const [work, run, child] = JSON.parse(key); if (typeof work === "string") void openSubtask(work, run, child); } catch { /* not a key of this page */ } },
    /** Back to now (Esc on the line): no conversation in front (the next words start one), the caret in the input. */
    toNow: (quiet) => { void switchTo(null).then(() => { if (!quiet) input.focus(); }); },
    /** Where a new work goes, as the page changes what it is about: a project, or null for the person's own space. */
    setProject: (next) => {
      const chosen = next?.id ? next : null;
      if (chosen?.id === project?.id) { project = chosen; paintAim(); paintSum(); return; }
      closeSubtask(); changeMaterialProject(chosen); project = chosen; eventTabs = []; nextChar = undefined; talkDraft = ""; nextScope = project ? "project" : "personal";
      executors = []; nextExec = "assistant"; nextMode = ""; executorRequest++; executorsFor = null; executorsReady = false; executorsLoaded = Promise.resolve();
      catalogSeq++; catalog = null; rows = { capabilities: [], methods: [] }; rowsIn = false;
      characterCache.clear();
      void showWork(store.get(scoped("current")));
      if (panel && !panel.hidden) void ensureExecutors();
    },
    executors: () => (executorsReady && executorsFor && project && executorsFor === project.id ? executors : null),
    dispose: () => { closeSubtask(); releaseSubtaskAccount?.(); executorRequest++; executorsFor = null; executorsReady = false; disposeWorkItemPill(); document.removeEventListener("molis-work:plugins-changed", onExecutorPluginsChanged); document.removeEventListener("molis-work:attention", placedMoved); follower.stop(); retries.stop(); worksStream?.close(); cancelAnimationFrame(materialsFrame); watchers.forEach((watcher) => watcher.disconnect()); composer?.destroy(); } };
}`;
