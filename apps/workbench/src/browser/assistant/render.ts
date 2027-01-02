import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ACTION_RECOVERY_SETTINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryItem } from "@molis-ai/molis-work-contracts/services/memory";
import type { AssistantMemoryCandidate, AssistantMemoryChange, AssistantRecovery, AssistantWork, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { recurrenceText, renderButton, renderOutcomes } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAssistantSavedText as savedAssistantText } from "../../assistant-text-html.js";
import type { createConversation } from "./conversation.js";
import type { createConversationMaterials } from "./conversation-materials.js";
import { withdrawnCard, type createHandoff } from "./handoff.js";
import type { createHead } from "./head.js";
import type { createInfo } from "./head.js";
import type { createReceipts } from "./receipts.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, placer, workApiPath } from "./stage.js";
import { openSide as openMemory } from "../memory/open.js";
import { correctionWords } from "../memory/words.js";
import { mayComeBack } from "../memory/noted.js";
import { memoryPlace } from "./process.js";
import type { createSubtaskEntry } from "./subtask-entry.js";
import type { createTurnActs } from "./turn-acts.js";
import type { TerminalPane } from "./terminal.js";
import type { Api, Host, Problem, ReadText, Round, Session, StableReply, View } from "./types.js";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { represented, workRoute } from "./work-stream.js";

export const problemOf = (error: unknown) => {
  const next = error as Problem;
  if (!next || typeof next !== "object") return next;
  const data = next.body?.details, recovery = next.recovery ?? next.body?.recovery;
  return data?.action || linkedRecovery(recovery) ? { ...next, name: next.name, message: next.message, action: next.action ?? data?.action, recovery } : next;
};
export const viewProblem = (problem: NonNullable<View["problem"]>): Problem => Object.assign(new Error(problem.message), problem);
export const linkedRecovery = (recovery: unknown): recovery is keyof typeof ACTION_RECOVERY_SETTINGS => recovery === "open_model_settings" || recovery === "reconnect";
export function problemAction(box: HTMLElement, shown: Pick<Problem, "action">) { if (shown.action) box.append(el("p", "assistant-muted", shown.action)); }

interface SummaryOptions {
  pickable: (node: HTMLElement, object: AssistantWorkObject, title: string) => HTMLElement;
  api: Api; adoptView: (id: string, view: View) => boolean;
  takeBackMemory: (change: AssistantMemoryChange) => Promise<void>;
  keepMemoryAfterAll: (change: AssistantMemoryChange) => Promise<void>;
  session: Session;
  kit: ReturnType<typeof createSideKit>; blocks: Record<string, HTMLElement>; readText: ReadText;
}

const UNDO_WORD = { available: "workbench.assistant-island.can-be-undone", undone: "workbench.assistant-island.undone", failed: "workbench.assistant-island.could-not-undo" };
const JOB_WORD = { running: "workbench.assistant-island.progress", completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", unknown: "workbench.assistant-island.no-longer-followed-check-where-runs" };
const SETTLED_WORD = { pending: "workbench.assistant-island.waiting-its-result-will-not-be-sent-again", completed: "workbench.assistant-island.finished-after-stop", failed: "workbench.assistant-island.failed-after-stop", "not-run": "workbench.assistant-island.had-not-started-nothing-done" };
const KEPT_WORD: Record<string, string> = { kept: "", auto_kept: "workbench.assistant-island.kept-its-own", replaced: "workbench.assistant-island.replaced-older-one", auto_replaced: "workbench.assistant-island.replaced-older-one-its-own", merged: "workbench.assistant-island.merged-older-one", edited: "workbench.assistant-island.edited",
  auto_disabled: "workbench.assistant-island.switched-off-its-own", disabled: "workbench.assistant-island.switched-off-assistant-asked" };
const UNDONE_WORD: Record<string, string> = { auto_replaced: "workbench.assistant-island.undone-back-earlier-one", replaced: "workbench.assistant-island.undone-back-earlier-one", auto_disabled: "workbench.assistant-island.undone-switched-again", disabled: "workbench.assistant-island.undone-switched-again" };
const FOLLOW_LAST = { failed: "workbench.assistant-followup.last-failed", missed: "workbench.assistant-followup.last-missed", skipped: "workbench.assistant-followup.last-skipped", started: "workbench.assistant-followup.last-started" };

export function createSummary({ pickable, api, adoptView, takeBackMemory, keepMemoryAfterAll, session, kit, blocks, readText }: SummaryOptions) {
  const renderResults = (work: AssistantWork | null) => {
    const node = blocks.results;
    if (!node) return;
    const results = work && session.view!.objects ? session.view!.objects.filter((o) => o.relation === "result") : [];
    const undoable = work && session.view!.undoable ? session.view!.undoable.slice(-10) : []; // The latest here; every round says its own.
    const jobs = work && session.view!.jobs ? session.view!.jobs : [];
    const unsettled = work && session.view!.unsettled ? session.view!.unsettled : [];
    const kept = work && session.view!.memory_changes ? session.view!.memory_changes : [];
    // What the latest round was given counts too: the block beside the conversation lists it.
    const latest = work ? session.view!.rounds.at(-1) : undefined;
    const memorySignature = JSON.stringify([work?.work_id, kept.map((m) => [m.change_id, m.state]), latest?.memories_used ? [latest.run_id, latest.memories_used.used.map((one) => one.memory_id)] : null]);
    if (node.dataset.memorySignature && node.dataset.memorySignature !== memorySignature && JSON.parse(node.dataset.memorySignature)[0] === work?.work_id)
      document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { work_id: work!.work_id } }));
    node.dataset.memorySignature = memorySignature;
    const signature = JSON.stringify([work?.work_id, results.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), undoable.map((u) => [u.undo_id, u.state, u.detail]),
      jobs.map((j) => [j.node_id, j.state]), unsettled.map((u) => [u.change_id, u.state, u.detail]), kept.map((m) => [m.change_id, m.state, m.undoable, m.text, m.now === null, mayComeBack(m)])]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node.parentElement!, () => {
      const made = results.map((o) => pickable(kit.objectCard(o, "done"), o, kit.objectTitle(o))), fixed = made.filter((_, i) => results[i].subject.kind === ARTIFACT_SUBJECT_KIND);
      const changes = undoable.slice().reverse().map((change) => kit.card({ icon: change.state === "undone" ? "undo" : "edit", tone: change.state === "failed" ? "blocked" : "",
        title: change.title, sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(UNDO_WORD[change.state] ? UNDO_WORD[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(UNDO_WORD[change.state] ? UNDO_WORD[change.state] : "common.text.unavailable"), subTone: change.state === "failed" ? "blocked" : "", done: change.state === "undone",
        actions: change.state !== "undone" ? [kit.sideAct(readText("workbench.assistant-island.undo"), change.title, async () => {
          const next = await api(workApiPath(work!.work_id, "/undo/" + encodeURIComponent(change.undo_id)), "POST", {});
          const taken = (next.undoable || []).find((one) => one.undo_id === change.undo_id);
          if (taken && taken.state === "undone" && taken.capability_id) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work!.work_id, capability_id: taken.capability_id } }));
          adoptView(work!.work_id, next);
        }, false, "secondary", "undo")] : [] }));
      const background = jobs.map((job) => kit.card({ icon: kit.spinner(job.state === "running" ? "running" : job.state === "completed" ? "round-ended" : job.state === "failed" ? "failed" : "verify"),
        tone: job.state === "completed" ? "done" : job.state === "failed" ? "blocked" : "", title: job.title, sub: readText(JOB_WORD[job.state] ? JOB_WORD[job.state] : "common.text.unavailable"),
        actions: job.state === "running" ? [kit.sideAct(readText("workbench.assistant-job.stop-following"), job.title, async () => {
          adoptView(work!.work_id, await api(workApiPath(work!.work_id, "/control"), "POST", { kind: "stop-following", node_id: job.node_id }));
        })] : [] }));
      const stopped = unsettled.map((change) => kit.card({ icon: kit.spinner(({ pending: "waiting", completed: "done", failed: "failed", "not-run": "stopped" })[change.state] || "verify"), title: change.title,
        sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(SETTLED_WORD[change.state] ? SETTLED_WORD[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(SETTLED_WORD[change.state] ? SETTLED_WORD[change.state] : "common.text.unavailable") }));
      const remembered = kept.map((change) => {
        const undone = change.state === "undone", actions = [];
        if (mayComeBack(change)) actions.push(kit.sideAct(readText("workbench.memory-page.ack-again"), change.text, () => keepMemoryAfterAll(change)));
        else if (!undone && change.now !== null) {
          if (change.undoable) actions.push(kit.sideAct(readText("workbench.assistant-island.undo"), change.text, () => takeBackMemory(change), false, "secondary", "undo"));
          const id = change.memory_id;
          if (id) actions.push(kit.sideAct(readText("workbench.assistant-island.see-memory"), change.text, () => openMemory({ view: "one", id }), true));
        }
        const scope = memoryPlace(change.spaces);
        if (undone && (!UNDONE_WORD[change.kind] || !change.text && !change.text_expired && !change.text_unreadable)) return kit.card({ icon: "sparkles", title: readText("workbench.assistant-island.undone-deleted-memory"), done: true, sub: scope, actions });
        return kit.card({ icon: "sparkles", tone: undone ? "" : "suggest", done: undone,
          title: change.text || readText(change.text_expired ? "workbench.settings-memory.changed-since-its-text-not-kept" : change.text_unreadable ? "common.text.unavailable" : "workbench.settings-memory.since-deleted-its-text-not-kept"),
          sub: [scope, undone ? readText(UNDONE_WORD[change.kind]) : KEPT_WORD[change.kind] ? readText(KEPT_WORD[change.kind]) : ""].filter(Boolean).join(" · "), actions });
      });
      const list = (block: string, ...parts: [string, HTMLElement[]][]) => { const box = el("div", "assistant-group-list"); parts.forEach(([label, cards]) => cards.length && box.append(kit.group(label, kit.stack(cards, work!.work_id + ":" + block + ":" + label)))); return box.children.length ? box : null; };
      const failed = [...undoable, ...unsettled].filter((one) => one.state === "failed").length, canUndo = undoable.filter((one) => one.state === "available").length, running = jobs.filter((job) => job.state === "running").length, missed = jobs.filter((job) => job.state === "failed").length;
      kit.paintBlock(node, readText("workbench.assistant-island.output"), "package", list("results", [readText("workbench.assistant-island.saved-versions"), fixed], [readText("workbench.assistant-island.working-files"), made.filter((card) => !fixed.includes(card))]), String(made.length));
      kit.paintBlock(blocks.changes, readText("workbench.assistant-island.changes"), "edit", list("changes", ["", changes], [readText("workbench.assistant-island.still-running-when-stopped"), stopped], [readText("workbench.assistant-island.kept-memory"), remembered]), failed ? failed + " " + readText("workbench.assistant-island.failed") : canUndo ? canUndo + " " + readText("workbench.assistant-island.can-be-undone-2") : String(changes.length + stopped.length + remembered.length), failed > 0);
      kit.paintBlock(blocks.background, readText("workbench.side-panel-tab.background-tasks"), "clock", list("background", ["", background]), missed ? missed + " " + readText("workbench.assistant-island.did-not-finish") : running ? running + " " + readText("workbench.assistant-island.running") : String(jobs.length), missed > 0);
    });
  };
  return { renderResults };
}

interface SidePathOptions {
  readText: ReadText; blocks: Record<string, HTMLElement>; switchTo: (id: string | null) => Promise<void>;
  ringState: (state: string) => string;
  stateLabel: (state: string) => string; poll: () => void; subtasks: ReturnType<typeof createSubtaskEntry>;
  subtaskPhaseLabel: (state: string) => string; reload: () => Promise<void>; session: Session;
  api: Api; adoptView: (id: string, view: View) => boolean; host: Host;
  kit: ReturnType<typeof createSideKit>; WAITING: Set<string>; terminal: TerminalPane;
}

function appendPathSteps(opts: SidePathOptions, work: AssistantWork | null,
  step: (marker: string, tone: string, label: string, ...content: Node[]) => void,
  children: NonNullable<View["delegated"]>,
) {
  const { kit, session, switchTo, WAITING, stateLabel, ringState, subtasks, reload, poll, subtaskPhaseLabel, api } = opts;
  const objects = work && session.view!.objects ? session.view!.objects : [];
  const parent = work?.delegated_by ?? null, sdk = work && session.view!.sdk_subtasks;
  const separate = sdk?.children?.filter(child => !represented(session, work!.work_id, child.parent_run.run_id, child.subagent_id));
  const scheduled = work && session.view!.scheduled ? session.view!.scheduled : [];
  if (parent) step("flag", "", globalThis.t.text("workbench.assistant-side-path.delegated"), kit.card({ icon: "workflow", title: parent.title, sub: globalThis.t.text("workbench.assistant-side-path.acceptance-named", { value: parent.acceptance }), open: () => switchTo(parent.work_id) }));
  objects.filter((o) => o.relation === "origin").forEach((o) => step("flag", "", globalThis.t.text("workbench.assistant-side-path.start"), kit.objectCard(o)));
  if (work && !objects.some((o) => o.relation === "origin") && work.origin && (work.origin.title || work.origin.surface)) {
    const name = kit.surfaceName(work.origin.surface), title = work.origin.title || name;
    step("flag", "", globalThis.t.text("workbench.assistant-side-path.start"), kit.card({ icon: kit.objectGlyph({}), title, sub: name !== title && name !== work.origin.surface ? name : "" }));
  }
  objects.filter((o) => o.relation === "session").forEach((o) => step("code", "", globalThis.t.text("workbench.assistant-side-path.agent-session"), kit.objectCard(o, "", globalThis.t.text("workbench.assistant-side-path.open-executor"))));
  if (children.length) {
    const done = children.filter((child) => child.state === "completed" || child.taken_back).length, waiting = children.some((child) => WAITING.has(child.state) && !child.taken_back);
    const rows = children.flatMap((child) => {
      const row = el("div", "assistant-subtask" + (WAITING.has(child.state) && !child.taken_back ? " is-attention" : ""));
      const tone = child.taken_back ? "" : child.state === "completed" ? "done" : WAITING.has(child.state) ? "attention" : child.state === "failed" ? "blocked" : "";
      const mark = el("span", "assistant-subtask-mark" + (tone ? " is-" + tone : "")); mark.append(kit.spinner(ringState(child.state)));
      // One a tool does is seen in that tool's session; until there is one, it leads nowhere.
      const tool = child.by?.tool, key = tool?.session_key, opens = tool ? key && (() => opts.host.openItem?.(EXTERNAL_SESSION_SURFACE, key, child.title)) : () => subtasks.openSubtask(child.work_id);
      const name = el(opens ? "button" : "span", "assistant-subtask-name", child.title); name.id = subtasks.subtaskEntryId(child.work_id);
      if (opens) {
        (name as HTMLButtonElement).type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-path.open-named", { title: child.title }));
        name.addEventListener("click", event => { event.stopPropagation(); opens(); });
      }
      row.append(mark, name, el("span", "assistant-subtask-state", (child.taken_back ? globalThis.t.text("workbench.assistant-side-path.taken-back") : stateLabel(child.state)) + (child.follow_ups ? " · " + globalThis.t.text("workbench.assistant-side-path.follow-ups") + " " + child.follow_ups : "")));
      return tool?.problem ? [row, el("p", "assistant-item-sub", tool.problem)] : [row];
    });
    step(done + "/" + children.length, waiting ? "attention" : done === children.length ? "done" : "", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), kit.progress(done, children.length, globalThis.t.text("workbench.assistant-side-path.sub-task")), ...rows);
  }
  if (sdk?.error) step("workflow", "attention", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), kit.card({ title: globalThis.t.text("common.conversation.read-failed"), sub: sdk.error, actions: [kit.sideAct(globalThis.t.text("common.conversation.read-again"), "", async () => { await reload(); poll(); })] }));
  else if (separate?.length) {
    const rows = separate.map(child => {
      const row = el("div", "assistant-subtask"), mark = el("span", "assistant-subtask-mark"); mark.append(kit.spinner(child.queued ? "queued" : child.state === "completed" ? "round-ended" : child.state === "reconcile-required" ? "verify" : child.state));
      const name = el("button", "assistant-subtask-name", child.role_name || child.role_id); name.type = "button"; name.title = child.task; name.id = subtasks.subtaskEntryId(work!.work_id, child.parent_run.run_id, child.subagent_id);
      name.addEventListener("click", event => { event.stopPropagation(); subtasks.openSubtask(work!.work_id, child.parent_run.run_id, child.subagent_id); });
      row.append(mark, name, el("span", "assistant-subtask-state", child.queued ? subtaskPhaseLabel("queued") : subtaskPhaseLabel(child.state))); return row;
    });
    step("workflow", separate.some(child => child.state === "running") ? "attention" : "", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), ...rows);
  }
  if (scheduled.length) step("clock", "later", globalThis.t.text("workbench.assistant-followup.later"), ...scheduled.map((followUp) => {
    const at = (value: string) => ({ kind: "date", style: "datetime", at: value, time_zone: followUp.time_zone } as const);
    const schedule = followUp.enabled && followUp.next_at ? followUp.repeat
        ? globalThis.t.text("workbench.assistant-followup.next-repeat", { rule: recurrenceText(followUp.repeat.rule), at: at(followUp.next_at) }) : globalThis.t.text("workbench.assistant-followup.next-none", { at: at(followUp.next_at) })
      : globalThis.t.text(followUp.repeat ? "workbench.assistant-followup.ended-repeat" : "workbench.assistant-followup.ended-none");
    const row = kit.card({ icon: "clock", title: followUp.label, sub: schedule, actions: followUp.enabled ? [kit.sideAct(globalThis.t.text("workbench.assistant-followup.cancel"), followUp.label, async () => { await api("/followups/remove", "POST", { followup_id: followUp.followup_id }); await reload(); }, true)] : [] });
    const content = row.querySelector<HTMLElement>(".assistant-item-text")!;
    content.querySelector<HTMLElement>(".assistant-item-title")!.translate = false;
    if (followUp.last) {
      content.append(el("span", "assistant-item-sub", globalThis.t.text(FOLLOW_LAST[followUp.last.outcome], { at: at(followUp.last.due_at) })));
      if (followUp.last.detail) {
        const detail = el("span", "assistant-item-sub", savedAssistantText(followUp.last.detail, globalThis.say.text));
        if ("original" in followUp.last.detail && typeof followUp.last.detail.original === "string") { detail.translate = false; detail.style.whiteSpace = "pre-wrap"; }
        content.append(detail);
      }
    }
    if (followUp.enabled) content.append(el("span", "assistant-item-sub", globalThis.t.text("workbench.assistant-followup.need-running")));
    return row;
  }));
}

function memoryCard(options: SidePathOptions, candidate: AssistantMemoryCandidate, project: string, key: string,
  originals: Map<string, Promise<{ item: MemoryItem }>>): HTMLElement {
  const { kit, readText, session, api, reload, host } = options, target = candidate.supersedes;
  let card: HTMLElement;
  const here = () => card.isConnected && !session.signal.aborted && session.curId === candidate.work_id;
  const address = (path: string) => workRoute(project, session, host.route, path);
  const lock = (on: boolean) => card.querySelectorAll("button").forEach(button => { button.disabled = on; });
  const decide = (accept: boolean, version?: number) => async () => {
    if (card.dataset.memoryDecision || !here()) return;
    card.dataset.memoryDecision = key;
    lock(true);
    const path = "/memory-candidates/" + encodeURIComponent(candidate.candidate_id) + (accept ? "/accept" : "/discard");
    try {
      await api(path, "POST", { expected_version: candidate.version, ...(version !== undefined ? { expected_target_version: version } : {}) }, target ? address("/api/assistant" + path) : undefined);
    } catch (error) {
      if (!here()) return;
      try { if (target) await reload(); }
      finally {
        delete card.dataset.memoryDecision;
        if (target && here()) await readOriginal(target);
        else lock(false);
      }
      if (here()) throw error;
      return;
    }
    if (!here()) return;
    if (accept) host.showToast?.(readText(target ? "workbench.memory-page.saved" : "workbench.memory-page.kept-now"));
    try { await reload(); }
    finally {
      // The answer was saved even if the refreshed view never arrived. Retry the read only.
      if (here()) {
        const done = kit.card({ icon: "sparkles", tone: "suggest", title: readText("workbench.memory-page.refresh-failed"),
          actions: [kit.sideAct(readText("workbench.memory-page.read-again"), candidate.text, reload, false, "secondary")] });
        done.dataset.memoryDecision = key;
        card.replaceWith(done);
      }
    }
  };
  const decline = () => kit.sideAct(readText("workbench.assistant-island.no-thanks"), candidate.text, decide(false), false, "secondary");
  if (!target) {
    card = kit.card({ icon: "sparkles", tone: "suggest", ask: true,
      title: readText(candidate.held ? "workbench.assistant-island.not-kept-as-yours" : "workbench.assistant-island.remember-named", { text: candidate.text }), detail: candidate.held, sub: (candidate.held ? "" : candidate.why + " · ") + memoryPlace(candidate.spaces),
      actions: [kit.sideAct(readText("workbench.assistant-island.keep"), candidate.text, decide(true), false, "primary"), decline()] });
    return card;
  }

  // The original belongs only to the person's management view, not the shared work or its model context.
  async function readOriginal(target: string, batch?: typeof originals) {
    const before = card;
    let old: MemoryItem | undefined, failure = "";
    try {
      const reading = batch?.get(target) ?? molisWorkRequest<{ item: MemoryItem }>(address("/api/memory/items/" + encodeURIComponent(target)), { signal: session.signal });
      batch?.set(target, reading);
      old = (await reading).item;
    } catch (error) { failure = molisWorkRequest.text(error); }
    if (card !== before || !here() || card.dataset.memoryDecision) return;
    const review = old && correctionWords(readText, candidate, old), actions: HTMLElement[] = [];
    if (!old) actions.push(kit.sideAct(readText("workbench.memory-page.read-again"), candidate.text, () => readOriginal(target), false, "secondary"));
    else if (review?.canUpdate) actions.push(kit.sideAct(readText("workbench.memory-page.ask-yes-replace"), candidate.text, decide(true, old.version), false, "primary"));
    else actions.push(kit.sideAct(readText("workbench.memory-page.did-look"), candidate.text, () => openMemory({ view: "one", id: target }), false, "secondary"));
    actions.push(decline());
    card = kit.card({ icon: "sparkles", tone: "suggest", ask: true, title: review?.title ?? candidate.text, actions,
      sub: [failure || review?.note, candidate.held ?? candidate.why, memoryPlace(candidate.spaces)].filter(Boolean).join(" · ") });
    const title = card.querySelector<HTMLElement>(".assistant-item-title");
    if (title) { title.translate = false; title.style.whiteSpace = "pre-wrap"; }
    before.replaceWith(card);
  }
  card = kit.card({ icon: "sparkles", tone: "suggest", ask: true, title: candidate.text, sub: readText("workbench.memory-page.reading") });
  void readOriginal(target, originals);
  return card;
}

export function createSidePath(options: SidePathOptions) {
  const { readText, blocks, stateLabel, subtasks, reload, session, api, adoptView, host, kit, WAITING, terminal } = options;
  const renderAttention = (work: AssistantWork | null) => {
    const node = blocks.attention;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects.filter((o) => o.state !== "current") : [];
    const children = work && session.view!.delegated ? session.view!.delegated.filter((child) => WAITING.has(child.state) && !child.taken_back && !child.by?.tool && !represented(session, child.work_id)) : [];
    const suggestions = work && session.view!.memory_candidates ? session.view!.memory_candidates : [];
    const suggestionsUnavailable = Boolean(work && session.view!.memory_candidates === null);
    const signature = JSON.stringify([work?.work_id, objects.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), children.map((c) => [c.work_id, c.state, c.title]), suggestionsUnavailable, suggestions.map((c) => [c.candidate_id, c.version])]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node, () => {
      const cards: HTMLElement[] = [];
      children.forEach((child) => cards.push(kit.card({ icon: "workflow", tone: "attention", ask: true, title: child.title, sub: readText("workbench.assistant-island.sub-task") + " · " + stateLabel(child.state), actions: [kit.sideAct(child.state === "waiting-input" ? readText("workbench.assistant-island.answer") : readText("workbench.assistant-island.take-look"), child.title, async () => subtasks.openSubtask(child.work_id), false, "primary")] })));
      objects.forEach((object) => {
        const open = kit.openObject(object);
        cards.push(kit.card({ icon: "alert", tone: object.state === "missing" || object.state === "unavailable" ? "blocked" : "attention", ask: true, title: kit.objectTitle(object), sub: object.state === "changed" ? readText("workbench.assistant-island.changed-since-was-used") + " · " + kit.objectDetail(object) : kit.objectState(object), actions: open ? [kit.sideAct(readText("workbench.assistant-island.open"), object.title, open, false, "secondary")] : [] }));
      });
      if (suggestionsUnavailable) cards.push(kit.card({ icon: "alert", tone: "attention", title: readText("workbench.assistant-island.memory-candidates-unavailable"), actions: [kit.sideAct(readText("common.control.retry"), readText("workbench.assistant-island.memory-candidates-unavailable"), () => reload(), false, "secondary")] }));
      // Repainting a sibling must not offer a second choice while a decision or its refresh is pending.
      const held = new Map([...node.querySelectorAll<HTMLElement>("[data-memory-decision]")].map(item => [item.dataset.memoryDecision, item]));
      // Share only the first read of the same original in this view. A retry always reads it anew.
      const originals = new Map<string, Promise<{ item: MemoryItem }>>();
      for (const candidate of suggestions) {
        const key = JSON.stringify([candidate.work_id, candidate.candidate_id, candidate.version]);
        cards.push(held.get(key) ?? memoryCard(options, candidate, work!.scope.project_id, key, originals));
      }
      kit.paintBlock(node, readText("workbench.assistant-island.still-waiting"), "bell", cards.length ? kit.stack(cards) : null, suggestionsUnavailable ? "" : String(cards.length), true, true);
    });
  };
  const renderPath = (work: AssistantWork | null) => {
    const node = blocks.path;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects : [], children = work && session.view!.delegated ? session.view!.delegated.filter(child => !represented(session, child.work_id)) : [];
    const sdk = work && session.view!.sdk_subtasks, separate = sdk?.children?.filter(child => !represented(session, work!.work_id, child.parent_run.run_id, child.subagent_id)), scheduled = work && session.view!.scheduled ? session.view!.scheduled : [];
    const signature = JSON.stringify([work?.work_id, work?.executor, work?.origin, work?.delegated_by ?? null, children, sdk?.error, separate, objects.filter((o) => o.relation === "origin" || o.relation === "session").map((o) => [o.relation, o.subject.id, o.state, o.title, o.current_revision]), scheduled.map((f) => [f.followup_id, f.next_at, f.enabled, f.last]), work && session.view!.ask_each_step, work?.terminal_hidden, Boolean(terminal.running())]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node, () => {
      const line = el("ol", "assistant-timeline");
      const step = (marker: string, tone: string, label: string, ...content: Node[]) => {
        const item = el("li", "assistant-step"), dot = el("span", "assistant-step-marker" + (tone ? " is-" + tone : ""));
        dot.append(/^\d+\/\d+$/.test(marker) ? document.createTextNode(marker) : kit.glyph(marker));
        item.append(dot, el("p", "assistant-step-label", label), ...content); line.append(item);
      };
      appendPathSteps(options, work, step, children);
      const done = children.filter((child) => child.state === "completed" || child.taken_back).length;
      let content: HTMLElement | null = line.children.length ? line : null;
      if (work && work.executor.kind !== "plugin" && !work.reply_target) {
        const switchRow = (title: string, hint: string, checked: boolean, set: (on: boolean) => Promise<unknown>) => {
          const row = el("label", "assistant-item"), copy = el("span", "assistant-item-text");
          copy.append(el("span", "assistant-item-title", title), el("span", "assistant-item-sub", hint));
          const control = el("span", "mw-switch"), toggle = el("input"), track = el("span", "mw-switch__track");
          toggle.type = "checkbox"; toggle.setAttribute("role", "switch"); toggle.checked = checked; track.setAttribute("aria-hidden", "true"); control.append(toggle, track);
          toggle.addEventListener("change", async () => {
            const wanted = toggle.checked; toggle.disabled = true;
            try { await set(wanted); }
            catch (error) { if (toggle.isConnected) toggle.checked = !wanted; host.showToast?.(error); }
            finally { if (toggle.isConnected) toggle.disabled = false; }
          });
          row.append(copy, control); return row;
        };
        const list = el("div", "assistant-group-list"); if (content) list.append(content);
        const asks = session.view!.ask_each_step;
        if (asks !== undefined) list.append(switchRow(globalThis.t.text("workbench.assistant-side-path.ask-each-step"), globalThis.t.text("workbench.assistant-side-path.ask-each-step-hint"), asks,
          async on => { adoptView(work.work_id, await api(workApiPath(work.work_id, "/ask-each-step"), "POST", { on })); }));
        if (terminal.running() || work.terminal_hidden) list.append(switchRow(globalThis.t.text("workbench.assistant-terminal.see"), globalThis.t.text("workbench.assistant-terminal.see-hint"), !work.terminal_hidden, terminal.see));
        content = list;
      }
      kit.paintBlock(node, globalThis.t.text("workbench.assistant-side-path.path"), "workflow", content,
        children.length ? globalThis.t.text("workbench.assistant-side-path.sub-task-count", { done, total: children.length }) : "",
        children.some((child) => WAITING.has(child.state) && !child.taken_back));
    });
  };
  return { renderAttention, renderPath };
}

interface Options {
  panel: HTMLElement; host: Host; island: HTMLElement;
  pathPanel: ReturnType<typeof createSidePath>;
  surroundings: { paint(work: AssistantWork | null): void };
  sideContext: { paint(): void };
  results: ReturnType<typeof createSummary>;
  usagePane: { paint(work: AssistantWork | null): void };
  announceEffects: (work: AssistantWork, rounds: Round[]) => void;
  empty: HTMLElement | null; showError: (error: unknown) => void; eventHint: HTMLElement | null;
  receipts: ReturnType<typeof createReceipts>; kit: ReturnType<typeof createSideKit>;
  api: Api; adoptView: (id: string, view: View) => boolean; showWorkError: (id: string, error: unknown) => void;
  readText: ReadText; paintAim: (sync?: boolean) => void; paintList: () => void;
  info: ReturnType<typeof createInfo>; handoff: ReturnType<typeof createHandoff>;
  acts: ReturnType<typeof createTurnActs>; library: ReturnType<typeof createConversationMaterials>;
  conversation: ReturnType<typeof createConversation>; thread: HTMLElement; session: Session;
  heading: ReturnType<typeof createHead>;
  reading: { show(): boolean | undefined };
  setPanel: (open: boolean) => void;
  /** The maximized conversation says why a message was not sent next to its words, not in the thread. */
  besideInput: (shown: Problem | null) => boolean;
}

/** What became of one round that was cut off, with the way to end it once that is allowed. */
function recoveryPanel(round: AssistantRecovery["rounds"][number], readText: ReadText): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = renderOutcomes({ items: round.operations.map((op) => ({ outcome: op.outcome, text: op.summary, verbatim: true })), blockers: round.blockers,
    ...(round.can_close ? { actions: renderButton({ variant: "primary", size: "sm", label: readText("workbench.assistant-island.close-turn"), attrs: { "data-assistant-round-close": round.run_id } }) } : {}) });
  return holder.firstElementChild as HTMLElement;
}

function renderProblemBox(opts: Pick<Options, "thread" | "session" | "kit" | "readText" | "setPanel" | "api" | "conversation" | "adoptView" | "showWorkError" | "besideInput">, work: AssistantWork | null) {
  const { thread, session, kit, readText, setPanel, api, conversation, adoptView, showWorkError, besideInput } = opts;
  thread.querySelector<HTMLElement>(":scope > .assistant-problem")?.remove();
  const shown = session.problem || (work && session.view!.problem ? viewProblem(session.view!.problem) : null);
  if (besideInput(shown) || !shown) return;
  const box = el("div", "assistant-problem"); box.setAttribute("role", "alert");
  const kicker = el("span", "assistant-card-kicker is-blocked"); kicker.append(kit.spinner("failed"), document.createTextNode(readText("workbench.assistant-island.something-went-wrong")));
  const message = el("p", "");
  molisWorkRequest.show(message, shown, readText("common.request-client.can-t-do-that-right-now-try-again"));
  message.addEventListener("click", (event) => { if ((event.target as Element).closest?.("a[href]") && !event.metaKey && !event.ctrlKey) setPanel(false); });
  box.append(kicker, message);
  if (work && work.state === "needs-check") {
    const check = el("button", "mw-btn mw-btn--secondary mw-btn--sm", readText("workbench.assistant-island.see-what-actually-happened")); check.type = "button";
    const results = el("div", "");
    results.setAttribute("role", "status");
    check.addEventListener("click", async () => {
      check.disabled = true;
      try {
        const report = await api<AssistantRecovery>(workApiPath(work.work_id, "/recovery"));
        if (session.curId !== work.work_id || !check.isConnected) return;
        const reasons = report.blockers.map(reason => el("p", "", reason));
        if (!reasons.length && !report.rounds.length) reasons.push(el("p", "", readText("workbench.assistant-island.no-interrupted-turn")));
        results.replaceChildren(...reasons, ...report.rounds.map((round) => {
          const shown = recoveryPanel(report.blockers.length ? { ...round, can_close: false } : round, readText), close = shown.querySelector<HTMLButtonElement>("[data-assistant-round-close]");
          close?.addEventListener("click", async () => {
            close.disabled = true;
            try {
              if (!await conversation.saveRound(round.run_id) || session.curId !== work.work_id || !close.isConnected) { close.disabled = false; return; }
              adoptView(work.work_id, await api(workApiPath(work.work_id, "/recovery"), "POST", { run_id: round.run_id, version: round.version }));
            } catch (error) { showWorkError(work.work_id, error); if (close.isConnected) close.disabled = false; }
          });
          return shown;
        }));
        if (reasons.length || !report.rounds.some(round => round.can_close)) {
          check.textContent = readText("workbench.assistant-island.check-execution-again");
          check.disabled = false;
        } else check.remove();
      } catch (error) { showWorkError(work.work_id, error); if (check.isConnected) check.disabled = false; }
    });
    box.append(results, check);
  }
  problemAction(box, shown);
  thread.append(box);
}

/** Objects already here keep their places: a reply names one by its place in the list it was drawn with. */
const mergeObjects = (kept: View["objects"], more: View["objects"]) => {
  const known = new Set(kept.map(object => JSON.stringify([object.relation, object.subject])));
  return [...kept, ...more.filter(object => !known.has(JSON.stringify([object.relation, object.subject])))];
};

export function createRender(options: Options) {
  const {
    panel, host, island, pathPanel, surroundings, sideContext, results, usagePane, announceEffects, empty,
    showError, eventHint, receipts, api, readText, paintAim, paintList, info, conversation, thread, session, heading, reading, handoff, acts, library,
  } = options;
  let lastReply: { work: string | null; reply: string } = { work: null, reply: "" };
  let shownRound: Round | undefined, pages = new AbortController(), readingEarlier: Promise<void> | undefined;
  const heardReply = (work: AssistantWork | null) => {
    const replies = thread.querySelectorAll<HTMLElement>(":scope > [data-round] > .assistant-msg--assistant[data-reply-id]"), last = replies[replies.length - 1];
    const reply = last && String(last.dataset.text || "").trim() ? last.dataset.replyId! : "", at = work ? work.work_id : null;
    if (at !== lastReply.work) { const asked = Boolean(at) && session.askedIn === at; lastReply = { work: at, reply: asked ? "" : reply }; if (!asked) { if (at) session.askedIn = null; return; } }
    if (reply && reply !== lastReply.reply) { lastReply.reply = reply; session.askedIn = null; if (panel && panel.hidden) host.lineConversation?.({ unread: true }); }
  };
  const resetPages = () => {
    pages.abort(); pages = new AbortController(); readingEarlier = undefined;
    for (const button of thread.querySelectorAll<HTMLButtonElement>("[data-earlier-rounds]")) button.disabled = false;
  };
  const readEarlier = async ({ signal }: AbortController) => {
    const before = session.view?.earlier_rounds, work = session.view?.work, earlier = thread.querySelector<HTMLButtonElement>("[data-earlier-rounds]");
    if (!work || !before || !earlier || earlier.disabled) return;
    earlier.disabled = true;
    const { work_id: id } = work;
    try {
      const page = await api<Pick<View, "rounds" | "objects" | "earlier_rounds">>(workApiPath(id, "/rounds?before=" + encodeURIComponent(before)), "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== id || session.view?.earlier_rounds !== before) return;
      session.view = { ...session.view!, rounds: [...page.rounds, ...session.view!.rounds].sort((a, b) => a.started_at.localeCompare(b.started_at)), objects: mergeObjects(session.view!.objects, page.objects), earlier_rounds: page.earlier_rounds };
      render();
    } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
    finally { if (!signal.aborted) earlier.disabled = false; }
  };
  const earlierPage = () => { const owner = pages; return readingEarlier ??= readEarlier(owner).finally(() => { if (pages === owner) readingEarlier = undefined; }); };
  /** The next page of what this conversation has to do with, for its list. */
  const moreObjects = async () => {
    const id = session.curId, cursor = session.view?.objects_next_cursor, { signal } = pages;
    if (!id || !cursor) return;
    try {
      const page = await api<{ items: View["objects"]; next_cursor?: string }>(workApiPath(id, "/objects?cursor=" + encodeURIComponent(cursor)), "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== id || session.view?.objects_next_cursor !== cursor) return;
      session.view = { ...session.view!, objects: mergeObjects(session.view!.objects, page.items), objects_next_cursor: page.next_cursor }; render();
    } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
  };
  const render = () => {
    const work = session.view && session.view.work.work_id === session.curId ? session.view.work : null;
    acts.sync();
    if (work) {
      const index = session.works.findIndex((row) => row.work_id === work.work_id);
      if (index >= 0) session.works[index] = Object.assign({}, work, { draft: session.works[index].draft, draft_revision: session.works[index].draft_revision });
      else session.works.unshift(work);
    }
    const memoryButton = island.querySelector<HTMLElement>("[data-assistant-memory]");
    if (memoryButton) memoryButton.hidden = !work;
    pathPanel.renderAttention(work); pathPanel.renderPath(work); surroundings.paint(work); sideContext.paint(); results.renderResults(work); usagePane.paint(work);
    if (empty) { empty.hidden = Boolean(session.curId || session.curEvent); empty.textContent = readText("workbench.assistant-dock.empty-line", { name: session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal") }); }
    heading.paintEmpty();
    const rounds = work ? session.view!.rounds : [];
    if (work) announceEffects(work, rounds);
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.round && !rounds.some((round) => round.run_id === node.dataset.round)) { conversation.releaseQuestions(node); node.remove(); } });
    const put = placer(thread);
    heading.eventSurface(); if (empty) put(empty); handoff.before(work && session.view, put);
    let earlier = thread.querySelector<HTMLButtonElement>("[data-earlier-rounds]");
    if (work && session.view!.earlier_rounds) {
      if (!earlier) { earlier = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.earlier-rounds")); earlier.type = "button"; earlier.dataset.earlierRounds = ""; earlier.onclick = () => earlierPage(); }
      put(earlier);
    } else earlier?.remove();
    const unsaid = session.curEvent && !session.curId ? heading.eventOf() : null;
    if (eventHint) { eventHint.hidden = !unsaid; if (unsaid) eventHint.textContent = readText("workbench.work-line.say-about-event", { name: unsaid.title }); put(eventHint); }
    const fromPages = work ? (session.view!.cards || []).filter((card) => card.status !== "dismissed" && conversation.pageCard(card)) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.card && !fromPages.some((card) => card.card_id === node.dataset.card)) node.remove(); });
    let placed = 0;
    const putPageCards = (before: string | null) => { while (placed < fromPages.length && (before === null || fromPages[placed].created_at < before)) { conversation.placeCard(thread, work!, fromPages[placed], put); placed += 1; } };
    heading.placedRows(work, rounds, -1); heading.waitingRows(work, rounds); heading.waitingRows(work, rounds, -1, put);
    rounds.forEach((round, at) => { putPageCards(round.started_at); put(conversation.renderRound(work!, round)); heading.placedRows(work, rounds, at, put); heading.waitingRows(work, rounds, at, put); });
    putPageCards(null); conversation.refreshSources();
    receipts.after(thread, put, work && session.view);
    if (work) conversation.putReviews(thread, work, null, put);
    else for (const card of [...thread.children] as HTMLElement[]) if (card.dataset.review) conversation.removeReview(card);
    conversation.putBelow(thread, work, put);
    if (work) conversation.forgetQuestions(work.work_id, true);
    const withdrawn = work ? (session.view!.withdrawn_reviews ?? []) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((card) => { if (card.dataset.withdrawn && !withdrawn.some((review) => review.review_id === card.dataset.withdrawn)) card.remove(); });
    for (const review of withdrawn) put(keyed(thread, "data-withdrawn", review.review_id, () => withdrawnCard(readText, review.summary)));
    conversation.putUnsettled(work, put);
    handoff.after(work && session.view, put);
    renderProblemBox(options, work);
    library.paint(); info.paintSum(); paintAim(); paintList(); heading.drawHead(); info.paintSideDot(work); heardReply(work); conversation.pending.draw();
    const latest = rounds.at(-1);
    if (!reading.show()) {
      if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
      else if (shownRound && latest && (latest.run_id !== shownRound.run_id || latest.phase !== shownRound.phase || latest.turns.at(-1)?.text !== shownRound.turns.at(-1)?.text || latest.activity.length !== shownRound.activity.length)) session.unseen = true;
    }
    shownRound = latest; heading.paintJump();
  };
  const renderLive = (round: Round, textOnly: boolean, stable: StableReply) => {
    const work = session.view?.work;
    if (!work || work.work_id !== session.curId) return;
    shownRound = round;
    if (!textOnly || !conversation.appendReply(work, round, stable)) conversation.renderRound(work, round, true);
    if (!textOnly) { receipts.settle(thread, session.view); heardReply(work); info.paintSum(); }
    if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
    else if (!session.unseen) { session.unseen = true; heading.paintJump(); }
  };
  return { render, renderLive, earlierPage, moreObjects, resetPages, clearObjects: () => { acts.clear(); library.close(); } };
}
