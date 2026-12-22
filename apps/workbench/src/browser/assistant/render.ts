import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ACTION_RECOVERY_SETTINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantRecovery, AssistantWork, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { recurrenceText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAssistantSavedText as savedAssistantText } from "../../assistant-text-html.js";
import type { createConversation } from "./conversation.js";
import { withdrawnCard, type createHandoff } from "./handoff.js";
import type { createHead } from "./head.js";
import type { createInfo } from "./head.js";
import type { createReceipts } from "./receipts.js";
import { requestTransfer } from "../shell/spatial-transfer.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, placer, workApiPath } from "./stage.js";
import type { createStrip } from "./strip.js";
import type { createSubtaskEntry } from "./subtask-entry.js";
import type { TerminalPane } from "./terminal.js";
import type { Api, Host, PositionList, Problem, Put, ReadText, Round, Session, StableReply, View } from "./types.js";
import { represented } from "./work-stream.js";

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
  confirmMemoryRemoval: (title: string, body: string, confirmLabel: string) => Promise<boolean>;
  host: Host; reload: () => Promise<void>; session: Session; setPanel: (open: boolean) => void;
  kit: ReturnType<typeof createSideKit>; blocks: Record<string, HTMLElement>; readText: ReadText;
}

const UNDO_WORD = { available: "workbench.assistant-island.can-be-undone", undone: "workbench.assistant-island.undone", failed: "workbench.assistant-island.could-not-undo" };
const JOB_WORD = { running: "workbench.assistant-island.progress", completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", unknown: "workbench.assistant-island.no-longer-followed-check-where-runs" };
const SETTLED_WORD = { pending: "workbench.assistant-island.waiting-its-result-will-not-be-sent-again", completed: "workbench.assistant-island.finished-after-stop", failed: "workbench.assistant-island.failed-after-stop", "not-run": "workbench.assistant-island.had-not-started-nothing-done" };
const KEPT_WORD: Record<string, string> = { kept: "", auto_kept: "workbench.assistant-island.kept-its-own", replaced: "workbench.assistant-island.replaced-older-one", auto_replaced: "workbench.assistant-island.replaced-older-one-its-own", merged: "workbench.assistant-island.merged-older-one", edited: "workbench.assistant-island.edited",
  auto_disabled: "workbench.assistant-island.switched-off-its-own", disabled: "workbench.assistant-island.switched-off-assistant-asked" };
const UNDONE_WORD: Record<string, string> = { auto_replaced: "workbench.assistant-island.undone-back-earlier-one", replaced: "workbench.assistant-island.undone-back-earlier-one", auto_disabled: "workbench.assistant-island.undone-switched-again", disabled: "workbench.assistant-island.undone-switched-again" };
const FOLLOW_LAST = { failed: "workbench.assistant-followup.last-failed", missed: "workbench.assistant-followup.last-missed", skipped: "workbench.assistant-followup.last-skipped", started: "workbench.assistant-followup.last-started" };
const RECOVERY_OUTCOME = { completed: "workbench.assistant-island.happened", failed: "workbench.assistant-island.failed-did-not-happen", "not-dispatched": "workbench.assistant-island.not-executed", unknown: "workbench.assistant-island.outcome-unknown-check-where-would-have-happened" };

export function createSummary({ pickable, api, adoptView, confirmMemoryRemoval, host, reload, session, setPanel, kit, blocks, readText }: SummaryOptions) {
  const renderResults = (work: AssistantWork | null) => {
    const node = blocks.results;
    if (!node) return;
    const results = work && session.view!.objects ? session.view!.objects.filter((o) => o.relation === "result") : [];
    const undoable = work && session.view!.undoable ? session.view!.undoable : [];
    const jobs = work && session.view!.jobs ? session.view!.jobs : [];
    const unsettled = work && session.view!.unsettled ? session.view!.unsettled : [];
    const kept = work && session.view!.memory_changes ? session.view!.memory_changes : [];
    const signature = JSON.stringify([work?.work_id, results.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), undoable.map((u) => [u.undo_id, u.state, u.detail]),
      jobs.map((j) => [j.node_id, j.state]), unsettled.map((u) => [u.change_id, u.state, u.detail]), kept.map((m) => [m.change_id, m.state, m.undoable, m.text])]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    const memorySignature = JSON.stringify([work?.work_id, kept.map((m) => [m.change_id, m.state])]);
    if (node.dataset.memorySignature && node.dataset.memorySignature !== memorySignature && JSON.parse(node.dataset.memorySignature)[0] === work?.work_id)
      document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { work_id: work!.work_id } }));
    node.dataset.memorySignature = memorySignature;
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
        if (change.undoable && !undone) actions.push(kit.sideAct(readText("workbench.assistant-island.undo"), change.text, async () => {
          if ((change.kind === "auto_kept" || change.kind === "kept") && !await confirmMemoryRemoval(readText("workbench.settings-memory.delete-memory"),
            globalThis.t.text("workbench.settings-memory.nothing-will-use-text-anywhere-once-deleted-its", { text: change.text }), readText("workbench.settings-memory.delete"))) return;
          await molisWorkRequest(host.route("/api/memory/changes/" + encodeURIComponent(change.change_id) + "/undo"), { method: "POST", fallback: readText("workbench.assistant-island.could-not-undo") });
          await reload();
        }, false, "secondary", "undo"));
        if (!undone) actions.push(kit.sideAct(readText("workbench.assistant-island.see-settings"), change.text, async () => {
          const scoped = change.scope === "project" ? change.project_id || session.project?.id : "";
          const href = scoped ? "/projects/" + encodeURIComponent(scoped) + "/settings/memory" : "/settings/memory";
          const handled = scoped
            ? !document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL(href, location.origin).href }, cancelable: true }))
            : !document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: "memory" }, cancelable: true }));
          if (handled) setPanel(false); else location.assign(href);
        }, true));
        const scope = kit.proc.memoryScope(change.scope);
        if (undone && (!UNDONE_WORD[change.kind] || !change.text)) return kit.card({ icon: "sparkles", title: readText("workbench.assistant-island.undone-deleted-memory"), done: true, sub: scope, actions });
        return kit.card({ icon: "sparkles", tone: undone ? "" : "suggest", title: change.text, done: undone,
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
  thread: HTMLElement; nextRow: HTMLElement | null; ringState: (state: string) => string;
  stateLabel: (state: string) => string; poll: () => void; subtasks: ReturnType<typeof createSubtaskEntry>;
  subtaskPhaseLabel: (state: string) => string; reload: () => Promise<void>; session: Session;
  api: Api; adoptView: (id: string, view: View) => boolean; host: Host;
  kit: ReturnType<typeof createSideKit>; WAITING: Set<string>; stripPanel: ReturnType<typeof createStrip>; terminal: TerminalPane;
}

function appendPathSteps(opts: SidePathOptions, work: AssistantWork | null,
  step: (marker: string, tone: string, label: string, ...content: Node[]) => void,
  children: NonNullable<View["delegated"]>, steps: ReturnType<ReturnType<typeof createSideKit>["latestSteps"]>,
) {
  const { kit, session, switchTo, WAITING, stateLabel, nextRow, thread, stripPanel, ringState, subtasks, reload, poll, subtaskPhaseLabel, api } = opts;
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
  if (work && steps.length) {
    const next = stripPanel.waitsOn(work);
    const waitLabel = next ? (WAITING.has(work.state) ? stateLabel(work.state) : (nextRow?.querySelector<HTMLElement>("[data-ix-step][data-waiting] [data-ix-step-label], [data-ix-step] [data-ix-step-label]")?.textContent?.trim() || stateLabel(work.state))) : "";
    const jumpWaiting = () => {
      const target = (work.state === "needs-check" && thread.querySelector<HTMLElement>(".assistant-problem")) || thread.querySelector<HTMLElement>("[data-review], [data-question], [data-card][data-status='ready'], [data-card][data-status='needs-input'], .assistant-problem");
      if (target) stripPanel.jumpTo(target); else nextRow?.querySelector<HTMLElement>("[data-ix-step]")?.focus();
    };
    const doneSteps = steps.filter((item) => item.state === "done").length;
    const rows = steps.map((item) => {
      const cur = item.state === "in-progress", waiting = cur && next;
      const row = el("div", "assistant-subtask assistant-step-item" + (waiting ? " is-attention" : cur ? " is-current" : "") + (item.state === "abandoned" ? " is-abandoned" : ""));
      const mark = el("span", "assistant-subtask-mark" + (item.state === "done" ? " is-done" : waiting ? " is-attention" : ""));
      mark.append(kit.spinner(item.state === "done" ? "done" : waiting ? (work.state === "needs-check" ? "verify" : work.state === "waiting-review" ? "approval" : "answer") : cur ? (work.state === "running" ? "running" : work.state === "paused" ? "paused" : "doing") : item.state === "abandoned" ? "cancelled" : "idle"));
      if (waiting) { const name = el("button", "assistant-subtask-name", item.text); name.type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-path.action-named", { label: waitLabel, name: item.text })); name.addEventListener("click", jumpWaiting); row.append(mark, name, el("span", "assistant-subtask-state", waitLabel)); }
      else row.append(mark, el("span", "assistant-subtask-name", item.text), el("span", "assistant-subtask-state", cur ? globalThis.t.text("workbench.assistant-side-path.hand") : item.state === "abandoned" ? globalThis.t.text("workbench.assistant-side-path.set-aside") : ""));
      return row;
    });
    step(doneSteps + "/" + steps.length, steps.some((item) => item.state === "in-progress") && next ? "attention" : doneSteps === steps.length ? "done" : "", globalThis.t.text("workbench.assistant-side-path.steps"), kit.progress(doneSteps, steps.length, globalThis.t.text("workbench.assistant-side-path.steps")), ...rows);
  }
  if (children.length) {
    const done = children.filter((child) => child.state === "completed" || child.taken_back).length, waiting = children.some((child) => WAITING.has(child.state) && !child.taken_back);
    const rows = children.map((child) => {
      const row = el("div", "assistant-subtask" + (WAITING.has(child.state) && !child.taken_back ? " is-attention" : ""));
      const tone = child.taken_back ? "" : child.state === "completed" ? "done" : WAITING.has(child.state) ? "attention" : child.state === "failed" ? "blocked" : "";
      const mark = el("span", "assistant-subtask-mark" + (tone ? " is-" + tone : "")); mark.append(kit.spinner(ringState(child.state)));
      const name = el("button", "assistant-subtask-name", child.title); name.type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-path.open-named", { title: child.title })); name.id = subtasks.subtaskEntryId(child.work_id);
      name.addEventListener("click", event => { event.stopPropagation(); subtasks.openSubtask(child.work_id); });
      row.append(mark, name, el("span", "assistant-subtask-state", (child.taken_back ? globalThis.t.text("workbench.assistant-side-path.taken-back") : stateLabel(child.state)) + (child.follow_ups ? " · " + globalThis.t.text("workbench.assistant-side-path.follow-ups") + " " + child.follow_ups : "")));
      return row;
    });
    step(done + "/" + children.length, waiting ? "attention" : done === children.length ? "done" : "", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), kit.progress(done, children.length, globalThis.t.text("workbench.assistant-side-path.sub-task")), ...rows);
  }
  if (sdk?.error) step("workflow", "attention", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), kit.card({ title: globalThis.t.text("workbench.subtask-conversation.read-failed"), sub: sdk.error, actions: [kit.sideAct(globalThis.t.text("workbench.subtask-conversation.retry"), "", async () => { await reload(); poll(); })] }));
  else if (separate?.length) {
    const rows = separate.map(child => {
      const row = el("div", "assistant-subtask"), mark = el("span", "assistant-subtask-mark"); mark.append(kit.spinner(child.queued ? "queued" : child.state === "completed" ? "round-ended" : child.state === "reconcile-required" ? "verify" : child.state));
      const name = el("button", "assistant-subtask-name", child.role_name || child.role_id); name.type = "button"; name.title = child.task; name.id = subtasks.subtaskEntryId(work!.work_id, child.parent_run.run_id, child.subagent_id);
      name.addEventListener("click", event => { event.stopPropagation(); subtasks.openSubtask(work!.work_id, child.parent_run.run_id, child.subagent_id); });
      row.append(mark, name, el("span", "assistant-subtask-state", child.queued ? globalThis.t.text("workbench.assistant-line.state-queued") : subtaskPhaseLabel(child.state))); return row;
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

export function createSidePath(options: SidePathOptions) {
  const { readText, blocks, stateLabel, subtasks, reload, session, api, adoptView, host, kit, WAITING, stripPanel, terminal } = options;
  const renderAttention = (work: AssistantWork | null) => {
    const node = blocks.attention;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects.filter((o) => o.state !== "current") : [];
    const children = work && session.view!.delegated ? session.view!.delegated.filter((child) => WAITING.has(child.state) && !child.taken_back && !represented(session, child.work_id)) : [];
    const suggestions = work && session.view!.memory_candidates ? session.view!.memory_candidates : [];
    const suggestionsUnavailable = Boolean(work && session.view!.memory_candidates === null);
    const signature = JSON.stringify([work?.work_id, objects.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), children.map((c) => [c.work_id, c.state, c.title]), suggestionsUnavailable, suggestions.map((c) => c.candidate_id)]);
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
      suggestions.forEach((candidate) => {
        const settle = (path: string) => async () => { await api("/memory-candidates/" + encodeURIComponent(candidate.candidate_id) + path, "POST", { expected_version: candidate.version }); if (path === "/accept") requestTransfer({ to: { kind: "settings-entry", section: "memory" } }); await reload(); };
        cards.push(kit.card({ icon: "sparkles", tone: "suggest", ask: true, title: readText(candidate.held ? "workbench.assistant-island.asked-me-remember-named" : "workbench.assistant-island.remember-named", { text: candidate.text }), detail: candidate.held, sub: (candidate.held ? "" : candidate.why + " · ") + kit.proc.memoryScope(candidate.scope), actions: [kit.sideAct(readText("workbench.assistant-island.keep"), candidate.text, settle("/accept"), false, "primary"), kit.sideAct(readText("workbench.assistant-island.no-thanks"), candidate.text, settle("/discard"), false, "secondary")] }));
      });
      kit.paintBlock(node, readText("workbench.assistant-island.still-waiting"), "bell", cards.length ? kit.stack(cards) : null, suggestionsUnavailable ? "" : String(cards.length), true, true);
    });
  };
  const renderPath = (work: AssistantWork | null) => {
    const node = blocks.path;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects : [], children = work && session.view!.delegated ? session.view!.delegated.filter(child => !represented(session, child.work_id)) : [];
    const sdk = work && session.view!.sdk_subtasks, separate = sdk?.children?.filter(child => !represented(session, work!.work_id, child.parent_run.run_id, child.subagent_id)), scheduled = work && session.view!.scheduled ? session.view!.scheduled : [];
    const steps = kit.latestSteps(work);
    const signature = JSON.stringify([work?.work_id, work?.executor, work?.origin, work?.delegated_by ?? null, children, sdk?.error, separate, objects.filter((o) => o.relation === "origin" || o.relation === "session").map((o) => [o.relation, o.subject.id, o.state, o.title, o.current_revision]), scheduled.map((f) => [f.followup_id, f.next_at, f.enabled, f.last]), steps, stripPanel.waitsOn(work), work?.ask_each_step, work?.terminal_hidden, Boolean(terminal.running())]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node, () => {
      const line = el("ol", "assistant-timeline");
      const step = (marker: string, tone: string, label: string, ...content: Node[]) => {
        const item = el("li", "assistant-step"), dot = el("span", "assistant-step-marker" + (tone ? " is-" + tone : ""));
        dot.append(/^\d+\/\d+$/.test(marker) ? document.createTextNode(marker) : kit.glyph(marker));
        item.append(dot, el("p", "assistant-step-label", label), ...content); line.append(item);
      };
      appendPathSteps(options, work, step, children, steps);
      const done = children.filter((child) => child.state === "completed" || child.taken_back).length, stepsDone = steps.filter((item) => item.state === "done").length;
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
        list.append(switchRow(globalThis.t.text("workbench.assistant-side-path.ask-each-step"), globalThis.t.text("workbench.assistant-side-path.ask-each-step-hint"), Boolean(work.ask_each_step),
          async on => { adoptView(work.work_id, await api(workApiPath(work.work_id, "/ask-each-step"), "POST", { on })); }));
        if (terminal.running() || work.terminal_hidden) list.append(switchRow(globalThis.t.text("workbench.assistant-terminal.see"), globalThis.t.text("workbench.assistant-terminal.see-hint"), !work.terminal_hidden, terminal.see));
        content = list;
      }
      kit.paintBlock(node, globalThis.t.text("workbench.assistant-side-path.path"), "workflow", content,
        steps.length ? globalThis.t.text("workbench.assistant-side-path.steps-count", { done: stepsDone, total: steps.length }) : children.length ? globalThis.t.text("workbench.assistant-side-path.sub-task-count", { done, total: children.length }) : "",
        children.some((child) => WAITING.has(child.state) && !child.taken_back) || (steps.some((item) => item.state === "in-progress") && stripPanel.waitsOn(work)));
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
  conversation: ReturnType<typeof createConversation>; thread: HTMLElement; session: Session;
  heading: ReturnType<typeof createHead>;
  reading: { show(): boolean | undefined };
  setPanel: (open: boolean) => void;
  /** The maximized conversation says why a message was not sent next to its words, not in the thread. */
  besideInput: (shown: Problem | null) => boolean;
}

function buildRecoveryList(rounds: AssistantRecovery["rounds"], readText: ReadText) {
  const list = el("ul", "assistant-recovery");
  rounds.forEach((round) => {
    round.operations.forEach((op) => {
      const item = el("li", "", op.summary + " — " + readText(RECOVERY_OUTCOME[op.outcome] ? RECOVERY_OUTCOME[op.outcome] : "common.text.unavailable"));
      item.dataset.state = op.outcome; list.append(item);
    });
    if (!round.operations.length) list.append(el("li", "", readText("workbench.assistant-island.turn-recorded-no-operations")));
    round.blockers.forEach((why) => list.append(el("li", "assistant-muted", why)));
  });
  return list;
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
    check.addEventListener("click", async () => {
      check.disabled = true;
      try {
        const report = await api<AssistantRecovery>(workApiPath(work.work_id, "/recovery"));
        if (session.curId !== work.work_id || !check.isConnected) return;
        const list = buildRecoveryList(report.rounds, readText), closes: HTMLButtonElement[] = [];
        report.rounds.forEach((round) => {
          if (!round.can_close) return;
          const close = el("button", "mw-btn mw-btn--primary mw-btn--sm", readText("workbench.assistant-island.checked-close-turn")); close.type = "button";
          close.addEventListener("click", async () => {
            close.disabled = true;
            try {
              if (!await conversation.saveRound(round.run_id) || session.curId !== work.work_id || !close.isConnected) { close.disabled = false; return; }
              adoptView(work.work_id, await api(workApiPath(work.work_id, "/recovery"), "POST", { run_id: round.run_id, version: round.version }));
            } catch (error) { showWorkError(work.work_id, error); if (close.isConnected) close.disabled = false; }
          });
          closes.push(close);
        });
        check.replaceWith(list, ...closes);
      } catch (error) { showWorkError(work.work_id, error); if (check.isConnected) check.disabled = false; }
    });
    box.append(check);
  }
  problemAction(box, shown);
  thread.append(box);
}

export function createRender(options: Options) {
  const {
    panel, host, island, pathPanel, surroundings, sideContext, results, usagePane, announceEffects, empty,
    showError, eventHint, receipts, api, readText, paintAim, paintList, info, conversation, thread, session, heading, reading, handoff,
  } = options;
  let surfaceWork: string | null = null, conversationObjects: PositionList | null = null, conversationRevision = "";
  let lastReply: { work: string | null; reply: string } = { work: null, reply: "" };
  let shownRound: Round | undefined, pages = new AbortController(), readingEarlier: Promise<void> | undefined;
  const objectSurface = el("div", "assistant-conversation-objects"); objectSurface.dataset.assistantObjectSurface = "";
  thread.addEventListener("click", async event => {
    const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("[data-check-step]");
    const work = session.curId;
    if (!button || !work || button.ariaDisabled === "true") return;
    const run = button.closest<HTMLElement>("[data-round]")?.dataset.round, result = button.nextElementSibling as HTMLElement, { signal } = pages;
    button.ariaDisabled = "true";
    try {
      const report = await api<AssistantRecovery>(workApiPath(work, "/recovery"), "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== work || !button.isConnected) return;
      const own = report.rounds.filter(round => round.run_id === run);
      result.replaceChildren(own.length ? buildRecoveryList(own, readText) : readText("workbench.assistant-process.no-receipt"));
    } catch (error) { if (!signal.aborted && session.curId === work && button.isConnected) molisWorkRequest.show(result, error, readText("workbench.assistant-process.cannot-check")); }
    finally { button.ariaDisabled = null; }
  }, { signal: session.signal });
  const conversationSurface = (work: AssistantWork | null, rounds: Round[], put: Put) => {
    const id = host.positions && work && work.scope.project_id === session.project?.id ? work.work_id : null;
    if (id !== surfaceWork) {
      conversationObjects?.destroy(); conversationObjects = null; surfaceWork = id; conversationRevision = "";
      if (id) {
        const path = "/api/assistant" + workApiPath(id, "/surfaces");
        conversationObjects = host.positions!.mount(objectSurface, (body, signal) => host.positionRead!(path, body, signal), { source: () => ({}) });
      }
    }
    if (!conversationObjects) { objectSurface.remove(); return; }
    const signature = JSON.stringify([(session.view!.objects || []).map(object => [object.subject, object.relation, object.current_revision]),
      rounds.map(round => [round.run_id, (round.materials || []).filter(material => material.object).map(material => material.material_id)])]);
    put(objectSurface);
    if (signature !== conversationRevision) { conversationRevision = signature; void conversationObjects.update(); }
    else void conversationObjects.update(false);
  };
  const heardReply = (work: AssistantWork | null) => {
    const replies = thread.querySelectorAll<HTMLElement>(":scope > [data-round] > .assistant-msg--assistant[data-reply-id]"), last = replies[replies.length - 1];
    const reply = last && String(last.dataset.text || "").trim() ? last.dataset.replyId! : "", at = work ? work.work_id : null;
    if (at !== lastReply.work) { const asked = Boolean(at) && session.askedIn === at; lastReply = { work: at, reply: asked ? "" : reply }; if (!asked) { if (at) session.askedIn = null; return; } }
    if (reply && reply !== lastReply.reply) { lastReply.reply = reply; session.askedIn = null; if (panel && panel.hidden) host.lineConversation?.({ unread: true }); }
  };
  const resetPages = () => {
    pages.abort(); pages = new AbortController(); readingEarlier = undefined;
    for (const button of thread.querySelectorAll<HTMLButtonElement>("[data-earlier-rounds], [data-more-objects]")) button.disabled = false;
  };
  const readEarlier = async ({ signal }: AbortController) => {
    const before = session.view?.earlier_rounds, work = session.view?.work, earlier = thread.querySelector<HTMLButtonElement>("[data-earlier-rounds]");
    if (!work || !before || !earlier || earlier.disabled) return;
    earlier.disabled = true;
    const { work_id: id } = work;
    try {
      const page = await api<Pick<View, "rounds" | "earlier_rounds">>(workApiPath(id, "/rounds?before=" + encodeURIComponent(before)), "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== id || session.view?.earlier_rounds !== before) return;
      session.view = { ...session.view!, rounds: [...page.rounds, ...session.view!.rounds].sort((a, b) => a.started_at.localeCompare(b.started_at)), earlier_rounds: page.earlier_rounds };
      render();
    } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
    finally { if (!signal.aborted) earlier.disabled = false; }
  };
  const earlierPage = () => { const owner = pages; return readingEarlier ??= readEarlier(owner).finally(() => { if (pages === owner) readingEarlier = undefined; }); };
  const render = () => {
    const work = session.view && session.view.work.work_id === session.curId ? session.view.work : null;
    if (work) {
      const index = session.works.findIndex((row) => row.work_id === work.work_id);
      if (index >= 0) session.works[index] = Object.assign({}, session.works[index], work, { draft: session.works[index].draft, draft_revision: session.works[index].draft_revision });
      else session.works.unshift(work);
    }
    const memoryButton = island.querySelector<HTMLAnchorElement>("[data-assistant-memory]");
    if (memoryButton) {
      memoryButton.hidden = !work;
      if (work) memoryButton.href = "/projects/" + encodeURIComponent(work.scope.project_id) + "/settings/memory?memory_session_kind=assistant&memory_session_id=" + encodeURIComponent(work.work_id);
      else memoryButton.removeAttribute("href");
    }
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
    let moreObjects = thread.querySelector<HTMLButtonElement>("[data-more-objects]");
    if (work && session.view!.objects_next_cursor) {
      if (!moreObjects) {
        moreObjects = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.more-objects")); moreObjects.type = "button"; moreObjects.dataset.moreObjects = "";
        moreObjects.onclick = async () => {
          const id = session.curId!, cursor = session.view!.objects_next_cursor, { signal } = pages; moreObjects!.disabled = true;
          try {
            const page = await api<{ items: View["objects"]; next_cursor?: string }>(workApiPath(id, "/objects?cursor=" + encodeURIComponent(cursor!)), "GET", undefined, undefined, signal);
            if (signal.aborted || session.curId !== id || session.view?.objects_next_cursor !== cursor) return;
            session.view = { ...session.view!, objects: [...session.view!.objects, ...page.items], objects_next_cursor: page.next_cursor }; render();
          } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
          finally { if (!signal.aborted) moreObjects!.disabled = false; }
        };
      }
      put(moreObjects);
    } else moreObjects?.remove();
    const unsaid = session.curEvent && !session.curId ? heading.eventOf() : null;
    if (eventHint) { eventHint.hidden = !unsaid; if (unsaid) eventHint.textContent = readText("workbench.work-line.say-about-event", { name: unsaid.title }); put(eventHint); }
    const fromPages = work ? (session.view!.cards || []).filter((card) => card.status !== "dismissed" && conversation.pageCard(card)) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.card && !fromPages.some((card) => card.card_id === node.dataset.card)) node.remove(); });
    let placed = 0;
    const putPageCards = (before: string | null) => { while (placed < fromPages.length && (before === null || fromPages[placed].created_at < before)) { conversation.placeCard(thread, work!, fromPages[placed], put); placed += 1; } };
    heading.placedRows(work, rounds, -1); heading.waitingRows(work, rounds); heading.waitingRows(work, rounds, -1, put);
    rounds.forEach((round, at) => { putPageCards(round.started_at); put(conversation.renderRound(work!, round)); heading.placedRows(work, rounds, at, put); heading.waitingRows(work, rounds, at, put); });
    putPageCards(null); conversation.refreshSources();
    if (work) conversation.forgetQuestions(work.work_id, true);
    conversationSurface(work, rounds, put); receipts.after(thread, put, work && session.view);
    const reviews = work ? session.view!.reviews : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((card) => { if (card.dataset.review && !reviews.some((r) => r.review_id === card.dataset.review)) conversation.removeReview(card); });
    reviews.forEach((review) => { const card = keyed(thread, "data-review", review.review_id, () => el("div", "assistant-card assistant-card--review")); conversation.renderReview(card, work!, review); put(card); });
    const withdrawn = work ? (session.view!.withdrawn_reviews ?? []) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((card) => { if (card.dataset.withdrawn && !withdrawn.some((review) => review.review_id === card.dataset.withdrawn)) card.remove(); });
    for (const review of withdrawn) put(keyed(thread, "data-withdrawn", review.review_id, () => withdrawnCard(readText, review.summary)));
    handoff.after(work && session.view, put);
    renderProblemBox(options, work);
    info.paintSum(); paintAim(); paintList(); heading.drawHead(); info.paintSideDot(work); heardReply(work); conversation.pending.draw();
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
    if (!textOnly) { heardReply(work); info.paintSum(); }
    if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
    else if (!session.unseen) { session.unseen = true; heading.paintJump(); }
  };
  return { render, renderLive, earlierPage, resetPages, clearObjects: () => conversationObjects?.clear(), updateObjects: () => { void conversationObjects?.update(false); } };
}
