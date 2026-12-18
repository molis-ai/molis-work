import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { renderAssistantSavedText as savedAssistantText } from "../../assistant-text-html.js";
import type { createSideKit } from "./side-kit.js";
import { el } from "./stage.js";
import type { createStrip } from "./strip.js";
import type { createSubtaskEntry } from "./subtask-entry.js";
import type { ReadText, Host, Session, View, Api } from "./types.js";
import { requestTransfer } from "../shell/spatial-transfer.js";

interface Options {
  readText: ReadText;
  blocks: Record<string, HTMLElement>;
  switchTo: (id: string | null) => Promise<void>;
  thread: HTMLElement;
  nextRow: HTMLElement | null;
  ringState: (state: string) => string;
  stateLabel: (state: string) => string;
  isLive: (state: string) => boolean;
  poll: () => void;
  subtasks: ReturnType<typeof createSubtaskEntry>;
  subtaskPhaseLabel: (state: string) => string;
  reload: () => Promise<void>;
  session: Session;
  api: Api;
  adoptView: (id: string, view: View) => boolean;
  host: Host;
  kit: ReturnType<typeof createSideKit>;
  WAITING: Set<string>;
  stripPanel: ReturnType<typeof createStrip>;
}

export function createSidePath({
  readText, blocks, switchTo, thread, nextRow, ringState, stateLabel, isLive, poll, subtasks, subtaskPhaseLabel,
  reload, session, api, adoptView, host, kit, WAITING, stripPanel,
}: Options) {
  /* 还等你处理: everything in this work that waits on the person besides the conversation's own cards, each with its button. */
  const renderAttention = (work: AssistantWork | null) => {
    const node = blocks.attention;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects.filter((o) => o.state !== "current") : [];
    const children = work && session.view!.delegated ? session.view!.delegated.filter((child) => WAITING.has(child.state) && !child.taken_back) : [];
    const suggestions = work && session.view!.memory_candidates ? session.view!.memory_candidates : [];
    const suggestionsUnavailable = Boolean(work && session.view!.memory_candidates === null);
    const signature = JSON.stringify([work && work.work_id, objects.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), children.map((c) => [c.work_id, c.state, c.title]), suggestionsUnavailable, suggestions.map((c) => c.candidate_id)]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node, () => {
      const cards = [];
      children.forEach((child) => cards.push(kit.card({ icon: "workflow", tone: "attention", ask: true, title: child.title,
        sub: readText("workbench.assistant-island.sub-task") + " · " + stateLabel(child.state), actions: [kit.sideAct(child.state === "waiting-input" ? readText("workbench.assistant-island.answer") : readText("workbench.assistant-island.take-look"), child.title, async () => subtasks.openSubtask(child.work_id), false, "primary")] })));
      objects.forEach((object) => {
        const open = kit.openObject(object);
        cards.push(kit.card({ icon: "alert", tone: object.state === "missing" || object.state === "unavailable" ? "blocked" : "attention", ask: true, title: kit.objectTitle(object),
          sub: object.state === "changed" ? readText("workbench.assistant-island.changed-since-was-used") + " · " + kit.objectDetail(object) : kit.objectState(object),
          actions: open ? [kit.sideAct(readText("workbench.assistant-island.open"), object.title, open, false, "secondary")] : [] }));
      });
      if (suggestionsUnavailable) cards.push(kit.card({ icon: "alert", tone: "attention", title: readText("workbench.assistant-island.memory-candidates-unavailable"),
        actions: [kit.sideAct(readText("common.control.retry"), readText("workbench.assistant-island.memory-candidates-unavailable"), () => reload(), false, "secondary")] }));
      suggestions.forEach((candidate) => {
        const settle = (path: string) => async () => {
          await api("/memory-candidates/" + encodeURIComponent(candidate.candidate_id) + path, "POST", { expected_version: candidate.version });
          // Kept: the card flies to where memory is looked after (spatial transfer, T-22).
          if (path === "/accept") requestTransfer({ to: { kind: "settings-entry", section: "memory" } });
          await reload();
        };
        cards.push(kit.card({ icon: "sparkles", tone: "suggest", ask: true, title: readText(candidate.held ? "workbench.assistant-island.asked-me-remember-named" : "workbench.assistant-island.remember-named", { text: candidate.text }), detail: candidate.held,
          sub: (candidate.held ? "" : candidate.why + " · ") + kit.proc.memoryScope(candidate.scope),
          actions: [kit.sideAct(readText("workbench.assistant-island.keep"), candidate.text, settle("/accept"), false, "primary"), kit.sideAct(readText("workbench.assistant-island.no-thanks"), candidate.text, settle("/discard"), false, "secondary")] }));
      });
      kit.paintBlock(node, readText("workbench.assistant-island.still-waiting"), "bell", cards.length ? kit.stack(cards) : null, suggestionsUnavailable ? "" : String(cards.length), true, true);
    });
  };

  /* 路径: a line from who asked and where it started, through the session and the sub-tasks, to what comes later. */
  const renderPath = (work: AssistantWork | null) => {
    const node = blocks.path;
    if (!node) return;
    const objects = work && session.view!.objects ? session.view!.objects : [];
    const parent = work && work.delegated_by ? work.delegated_by : null;
    const children = work && session.view!.delegated ? session.view!.delegated : [];
    const sdk = work && session.view!.sdk_subtasks;
    const scheduled = work && session.view!.scheduled ? session.view!.scheduled : [];
    const signature = JSON.stringify([work && work.work_id, work && work.executor, work && work.origin, parent, children, sdk,
      objects.filter((o) => o.relation === "origin" || o.relation === "session").map((o) => [o.relation, o.subject.id, o.state, o.title, o.current_revision]),
      scheduled.map((f) => [f.followup_id, f.next_at, f.enabled, f.last]), work && session.view!.schedule_survives_close, kit.latestSteps(work), stripPanel.waitsOn(work), work && work.ask_each_step]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    kit.keepFocus(node, () => {
      const line = el("ol", "assistant-timeline");
      const step = (marker: string, tone: string, label: string, ...content: Node[]) => {
        const item = el("li", "assistant-step");
        const dot = el("span", "assistant-step-marker" + (tone ? " is-" + tone : ""));
        // A marker is a glyph, or a count such as “1/2”.
        dot.append(/^\d+\/\d+$/.test(marker) ? document.createTextNode(marker) : kit.glyph(marker));
        item.append(dot, el("p", "assistant-step-label", label), ...content);
        line.append(item);
      };
      if (parent) step("flag", "", globalThis.t.text("workbench.assistant-side-path.delegated"), kit.card({ icon: "workflow", title: parent.title, sub: globalThis.t.text("workbench.assistant-side-path.acceptance-named", { value: parent.acceptance }), open: () => switchTo(parent.work_id) }));
      objects.filter((o) => o.relation === "origin").forEach((o) => step("flag", "", globalThis.t.text("workbench.assistant-side-path.start"), kit.objectCard(o)));
      if (work && !objects.some((o) => o.relation === "origin") && work.origin && (work.origin.title || work.origin.surface)) {
        // The page is named as it names itself; its id is never shown, and the same name is not said twice.
        const name = kit.surfaceName(work.origin.surface), title = work.origin.title || name;
        step("flag", "", globalThis.t.text("workbench.assistant-side-path.start"), kit.card({ icon: kit.objectGlyph({}), title, sub: name !== title && name !== work.origin.surface ? name : "" }));
      }
      objects.filter((o) => o.relation === "session").forEach((o) => step("code", "", globalThis.t.text("workbench.assistant-side-path.agent-session"), kit.objectCard(o, "", globalThis.t.text("workbench.assistant-side-path.open-executor"))));
      const steps = kit.latestSteps(work);
      if (work && steps.length) {
        // The step in hand either runs, or waits on the person: then it says what to do and takes them to it.
        const next = stripPanel.waitsOn(work);
        const waitLabel = next ? (WAITING.has(work.state) ? stateLabel(work.state) : (nextRow?.querySelector<HTMLElement>("[data-ix-step][data-waiting] [data-ix-step-label], [data-ix-step] [data-ix-step-label]")?.textContent?.trim() || stateLabel(work.state))) : "";
        const jumpWaiting = () => {
          const target = (work.state === "needs-check" && thread.querySelector<HTMLElement>(".assistant-problem"))
            || thread.querySelector<HTMLElement>("[data-review], [data-question], [data-card][data-status='ready'], [data-card][data-status='needs-input'], .assistant-problem");
          if (target) stripPanel.jumpTo(target);
          else nextRow?.querySelector<HTMLElement>("[data-ix-step]")?.focus();
        };
        const doneSteps = steps.filter((item) => item.state === "done").length;
        const rows = steps.map((item) => {
          const cur = item.state === "in-progress", waiting = cur && next;
          const row = el("div", "assistant-subtask assistant-step-item" + (waiting ? " is-attention" : cur ? " is-current" : "") + (item.state === "abandoned" ? " is-abandoned" : ""));
          const mark = el("span", "assistant-subtask-mark" + (item.state === "done" ? " is-done" : waiting ? " is-attention" : ""));
          mark.append(kit.spinner(item.state === "done" ? "done" : waiting ? (work.state === "needs-check" ? "verify" : work.state === "waiting-review" ? "approval" : "answer") : cur ? (work.state === "running" ? "running" : work.state === "paused" ? "paused" : "doing") : item.state === "abandoned" ? "cancelled" : "idle"));
          if (waiting) {
            const name = el("button", "assistant-subtask-name", item.text); name.type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-path.action-named", { label: waitLabel, name: item.text }));
            name.addEventListener("click", jumpWaiting);
            row.append(mark, name, el("span", "assistant-subtask-state", waitLabel));
          } else row.append(mark, el("span", "assistant-subtask-name", item.text), el("span", "assistant-subtask-state", cur ? globalThis.t.text("workbench.assistant-side-path.hand") : item.state === "abandoned" ? globalThis.t.text("workbench.assistant-side-path.set-aside") : ""));
          return row;
        });
        step(doneSteps + "/" + steps.length, steps.some((item) => item.state === "in-progress") && next ? "attention" : doneSteps === steps.length ? "done" : "", globalThis.t.text("workbench.assistant-side-path.steps"), kit.progress(doneSteps, steps.length, globalThis.t.text("workbench.assistant-side-path.steps")), ...rows);
      }
      if (children.length) {
        const done = children.filter((child) => child.state === "completed" || child.taken_back).length;
        const waiting = children.some((child) => WAITING.has(child.state) && !child.taken_back);
        const meter = kit.progress(done, children.length, globalThis.t.text("workbench.assistant-side-path.sub-task"));
        const rows = children.map((child) => {
          const row = el("div", "assistant-subtask" + (WAITING.has(child.state) && !child.taken_back ? " is-attention" : ""));
          const tone = child.taken_back ? "" : child.state === "completed" ? "done" : WAITING.has(child.state) ? "attention" : child.state === "failed" ? "blocked" : "";
          const mark = el("span", "assistant-subtask-mark" + (tone ? " is-" + tone : ""));
          mark.append(kit.spinner(ringState(child.state)));
          const name = el("button", "assistant-subtask-name", child.title); name.type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-path.open-named", { title: child.title }));
          name.id = subtasks.subtaskEntryId(child.work_id);
          name.addEventListener("click", event => { event.stopPropagation(); subtasks.openSubtask(child.work_id); });
          row.append(mark, name, el("span", "assistant-subtask-state", (child.taken_back ? globalThis.t.text("workbench.assistant-side-path.taken-back") : stateLabel(child.state)) + (child.follow_ups ? " · " + globalThis.t.text("workbench.assistant-side-path.follow-ups") + " " + child.follow_ups : "")));
          /* Stop one sub-task from here, without opening it; what it already did stays. */
          if (!child.taken_back && isLive(child.state)) row.append(kit.sideAct(globalThis.t.text("workbench.assistant-side-path.stop"), child.title, async () => { await api("/works/" + encodeURIComponent(child.work_id) + "/control", "POST", { kind: "stop" }); await reload(); }, true));
          /* Take the part back: it stops, what it made stays, and this work finishes that part itself. */
          if (!child.taken_back) {
            const takeBack = kit.sideAct(globalThis.t.text("workbench.assistant-side-path.take-back"), child.title, async () => { const next = await api("/works/" + encodeURIComponent(child.work_id) + "/take-back", "POST", {}); adoptView(work!.work_id, next); }, true);
            takeBack.title = globalThis.t.text("workbench.assistant-side-path.stop-sub-task-finish-that-part-work-what");
            row.append(takeBack);
          }
          return row;
        });
        step(done + "/" + children.length, waiting ? "attention" : done === children.length ? "done" : "", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), meter, ...rows);
      }
      if (sdk?.error) step("workflow", "attention", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"),
        kit.card({ title: globalThis.t.text("workbench.subtask-conversation.read-failed"), sub: sdk.error, actions: [kit.sideAct(globalThis.t.text("workbench.subtask-conversation.retry"), "", async () => { await reload(); poll(); })] }));
      else if (sdk?.children?.length) {
        const rows = sdk.children.map(child => {
          const row = el("div", "assistant-subtask"), mark = el("span", "assistant-subtask-mark");
          mark.append(kit.spinner(child.state === "completed" ? "round-ended" : child.state === "reconcile-required" ? "verify" : child.state));
          const name = el("button", "assistant-subtask-name", child.role_name || child.role_id); name.type = "button"; name.title = child.task;
          name.id = subtasks.subtaskEntryId(work!.work_id, child.parent_run.run_id, child.subagent_id);
          name.addEventListener("click", event => { event.stopPropagation(); subtasks.openSubtask(work!.work_id, child.parent_run.run_id, child.subagent_id); });
          row.append(mark, name, el("span", "assistant-subtask-state", subtaskPhaseLabel(child.state)));
          return row;
        });
        step("workflow", sdk.children.some(child => child.state === "running") ? "attention" : "", globalThis.t.text("workbench.assistant-side-path.sub-tasks-handed-out"), ...rows);
      }
      const FOLLOW_LAST = {
        failed: "workbench.assistant-followup.last-failed",
        missed: "workbench.assistant-followup.last-missed",
        skipped: "workbench.assistant-followup.last-skipped",
        started: "workbench.assistant-followup.last-started",
      };
      const FOLLOW_NEXT = {
        daily: "workbench.assistant-followup.next-daily",
        none: "workbench.assistant-followup.next-none",
        weekly: "workbench.assistant-followup.next-weekly",
      };
      const FOLLOW_ENDED = {
        daily: "workbench.assistant-followup.ended-daily",
        none: "workbench.assistant-followup.ended-none",
        weekly: "workbench.assistant-followup.ended-weekly",
      };
      if (scheduled.length) step("clock", "later", globalThis.t.text("workbench.assistant-followup.later"), ...scheduled.map((followUp) => {
        const at = (value: string) => ({ kind: "date", style: "datetime", at: value, time_zone: followUp.time_zone } as const);
        const schedule = followUp.enabled && followUp.next_at
          ? globalThis.t.text(FOLLOW_NEXT[followUp.repeat], { at: at(followUp.next_at) })
          : globalThis.t.text(FOLLOW_ENDED[followUp.repeat]);
        const row = kit.card({ icon: "clock", title: followUp.label, sub: schedule,
          actions: followUp.enabled ? [kit.sideAct(globalThis.t.text("workbench.assistant-followup.cancel"), followUp.label, async () => { await api("/followups/remove", "POST", { followup_id: followUp.followup_id }); await reload(); }, true)] : [] });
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
        if (followUp.enabled) content.append(el("span", "assistant-item-sub", globalThis.t.text(session.view!.schedule_survives_close === undefined ? "workbench.assistant-followup.attaching" : session.view!.schedule_survives_close ? "workbench.assistant-followup.keep-running" : "workbench.assistant-followup.need-running")));
        return row;
      }));
      const done = children.filter((child) => child.state === "completed" || child.taken_back).length;
      const stepsDone = steps.filter((item) => item.state === "done").length;
      /* 「每步先问我」 (PWA-156): on a work the Assistant carries, each step it would go on to by itself first asks the person. */
      let content: HTMLElement | null = line.children.length ? line : null;
      if (work && work.executor.kind !== "plugin" && !work.reply_target) {
        const row = el("label", "assistant-item"), copy = el("span", "assistant-item-text");
        copy.append(el("span", "assistant-item-title", globalThis.t.text("workbench.assistant-side-path.ask-each-step")), el("span", "assistant-item-sub", globalThis.t.text("workbench.assistant-side-path.ask-each-step-hint")));
        const control = el("span", "mw-switch"), toggle = el("input"), track = el("span", "mw-switch__track");
        toggle.type = "checkbox"; toggle.setAttribute("role", "switch"); toggle.checked = Boolean(work.ask_each_step); track.setAttribute("aria-hidden", "true"); control.append(toggle, track);
        toggle.addEventListener("change", async () => {
          const wanted = toggle.checked;
          toggle.disabled = true;
          try { const next = await api("/works/" + encodeURIComponent(work.work_id) + "/ask-each-step", "POST", { on: wanted }); adoptView(work!.work_id, next); }
          catch (error) { if (toggle.isConnected) toggle.checked = !wanted; host.showToast?.(error); }
          finally { if (toggle.isConnected) toggle.disabled = false; }
        });
        row.append(copy, control);
        if (content) { const list = el("div", "assistant-group-list"); list.append(content, row); content = list; } else content = row;
      }
      kit.paintBlock(node, globalThis.t.text("workbench.assistant-side-path.path"), "workflow", content,
        steps.length ? globalThis.t.text("workbench.assistant-side-path.steps-count", { done: stepsDone, total: steps.length }) : children.length ? globalThis.t.text("workbench.assistant-side-path.sub-task-count", { done, total: children.length }) : "",
        children.some((child) => WAITING.has(child.state) && !child.taken_back) || (steps.some((item) => item.state === "in-progress") && stripPanel.waitsOn(work)));
    });
  };

  return { renderAttention, renderPath };
}
