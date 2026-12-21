import { beforeSendFailure, questionDraft, savedDraft } from "./assistant/drafts.js";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantTaskPage } from "./assistant/subtask-entry.js";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { agentHostNoticeText, isAgentHostNotice, isAgentPeerNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSubtaskBinding, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { needsReceiptCheck, requireSendReceipt } from "./assistant/receipts.js";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { subtaskDraft, type SubtaskActionOutcome, type SubtaskConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import type { ComposerDraftAdapter } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { t, type MwSubtaskConversationView, type MwSubtaskDetail, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "../assistant-composer-labels.js";

const PHASE_WORD = {
  "awaiting-input": "workbench.subtask-conversation.phase.awaiting-input",
  "awaiting-review": "workbench.subtask-conversation.phase.awaiting-review",
  cancelled: "workbench.subtask-conversation.phase.cancelled",
  compacting: "workbench.subtask-conversation.phase.compacting",
  completed: "workbench.subtask-conversation.phase.completed",
  failed: "workbench.subtask-conversation.phase.failed",
  paused: "workbench.subtask-conversation.phase.paused",
  pausing: "workbench.subtask-conversation.phase.pausing",
  "reconcile-required": "workbench.subtask-conversation.phase.reconcile-required",
  running: "workbench.subtask-conversation.phase.running",
  starting: "workbench.subtask-conversation.phase.starting",
  stopped: "workbench.subtask-conversation.phase.stopped",
} as const;
const RECEIPT_WORD = {
  applied: "workbench.subtask-conversation.receipt.applied",
  read: "workbench.subtask-conversation.receipt.read",
  received: "workbench.subtask-conversation.receipt.received",
  unread: "workbench.subtask-conversation.receipt.unread",
  withdrawn: "workbench.subtask-conversation.receipt.withdrawn",
} as const;
const NOTICE_WORD = {
  "peer-update": "workbench.subtask-conversation.notice.peer-update",
  "task-unavailable": "workbench.subtask-conversation.notice.task-unavailable",
  "subagent-input": "workbench.subtask-conversation.notice.subagent-input",
} as const;

export type AssistantSubtaskRequest = <T>(path: string, body?: unknown, signal?: AbortSignal) => Promise<T>;
const workIdOf = (target: string): string => JSON.parse(target)[1];
const pathOf = (target: string) => "/works/" + encodeURIComponent(workIdOf(target));

/** The server's original question renderer restores these values; saving uses the same owner as the main question card. */
export function assistantWorkQuestionDraft(api: AssistantSubtaskRequest, target: string, binding: string,
  question: AgentPendingQuestion): ComposerDraftAdapter & { flush(): Promise<unknown> } {
  const current = JSON.parse(binding) as AssistantSubtaskBinding | AssistantSubtaskBinding["run"];
  const run = "run" in current ? current.run : current;
  const draft = questionDraft(pathOf(target), { run_id: run.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision }, api);
  return { read: async () => "", sent: async () => {}, flush: async () => draft.pending(),
    write: async text => { await draft.write(JSON.parse(text)); },
  };
}

/** Work keeps its own draft, rounds and original Send receipts. Only unresolved request references use the browser draft owner. */
export function assistantWorkSubtaskSource(api: AssistantSubtaskRequest, storage: UiPageDrafts, details?: (target: string, binding: string, original: AssistantWorkView, current?: AssistantSubtaskBinding) => MwSubtaskDetail[],
  page?: Pick<AssistantTaskPage, "openSession" | "activityLine">): SubtaskConversationSource & { flush(): Promise<void> } {
  const retained = new Map<string, ReturnType<typeof subtaskDraft>>(), adapters = new Map<string, ComposerDraftAdapter & { prepare(text: string): Promise<number>; flush(): Promise<unknown> }>(), armed = new Set<string>();
  const pending = (target: string) => { let record = retained.get(target); if (!record) { record = subtaskDraft(storage, target); retained.set(target, record); } return record; };
  const draft = (target: string) => {
    let adapter = adapters.get(target); if (adapter) return adapter;
    let writing: Promise<unknown> = Promise.resolve();
    let editor: { text: string; revision: Promise<number>; failed?: boolean } | undefined;
    const write = (text: string) => {
      const saved = writing.catch(() => {}).then(() => api<{ work: AssistantWork }>(pathOf(target) + "/draft", { draft: text })).then(result => savedDraft(result, workIdOf(target), t.text).draft_revision);
      const edit = { text, revision: saved, failed: false };
      editor = edit; writing = saved;
      void saved.catch(() => { edit.failed = true; });
      return saved;
    };
    adapter = { serializesWrites: true, async prepare(text) {
      // The composer has already queued its latest edit. A restored draft still owns only the version it read.
      if (editor?.text !== text) throw new Error(t.text("workbench.subtask-conversation.draft-unsaved"));
      return editor.failed ? write(text) : editor.revision;
    }, flush: () => writing, write: async text => { await write(text); }, sent: async () => {},
    async read(signal) {
      const previous = writing;
      await previous.catch(() => {});
      signal.throwIfAborted();
      if (writing === previous && editor?.failed) return editor.text;
      const { work } = await api<AssistantWorkView>(pathOf(target), undefined, signal);
      if (!signal.aborted && writing === previous) editor = { text: work.draft, revision: Promise.resolve(work.draft_revision) };
      return work.draft;
    } };
    adapters.set(target, adapter); return adapter;
  };
  const check = async (target: string, requestId: string, signal: AbortSignal): Promise<SubtaskActionOutcome> => {
    const record = pending(target);
    const again = () => check(target, requestId, new AbortController().signal);
    try {
      const local = await record.checkUnsent(requestId, t.text("workbench.subtask-conversation.action-failed"));
      if (local) return local;
      type Receipt = { state: "applied" | "not-applied" | "unknown" };
      const stop = (await record.pendings()).some(p => p.requestId === requestId && p.action?.id === "stop");
      const found = stop ? await api<Receipt>(pathOf(target) + "/control", { kind: "check-stop", request_id: requestId }, signal)
        : await api<Receipt>(pathOf(target) + "/subtask/requests/" + encodeURIComponent(requestId), undefined, signal);
      if (found?.state !== "applied" && found?.state !== "not-applied") return { state: "unknown", check: again };
      await record.settle(requestId, found.state === "applied");
      return found.state === "applied" ? { state: "applied" } : { state: "not-applied", reason: t.text("workbench.subtask-conversation.action-failed") };
    } catch { return { state: "unknown", check: again }; }
  };
  const perform = async (view: MwSubtaskConversationView, requestId: string, kind: "input" | "action", signal: AbortSignal, operation: () => Promise<unknown>, action?: { id: string; ref: string }): Promise<SubtaskActionOutcome> => {
    const record = pending(view.target), cancel = () => record.cancelUnsent(requestId, t.text("workbench.subtask-conversation.action-failed"));
    try { await record.begin(requestId, kind, view.binding, undefined, { action, signal,
      alongside: kept => (kept.action?.id === "answer" || kept.action?.id === "resume-answer") && (kept.binding !== view.binding || kept.action.id === "answer" && action?.id === "resume-answer" && kept.action.ref === action.ref),
    }); } catch (error) {
      if (error instanceof Error && error.name === "SubtaskPendingConflict") return { state: "not-applied", reason: t.text("workbench.subtask-conversation.unknown") };
      if (signal.aborted) return cancel();
      throw error;
    }
    if (signal.aborted) return cancel();
    try { await operation(); }
    catch (error) {
      const recovery = stepOf(error);
      if (!codeOf(error) || needsReceiptCheck(error)) return check(view.target, requestId, new AbortController().signal);
      await record.settle(requestId, false);
      const errors = (error as { details?: { errors?: Record<string, string> } })?.details?.errors;
      return { state: "not-applied", recovery: recovery ?? undefined, reason: error instanceof Error ? error.message : t.text("workbench.subtask-conversation.action-failed"), ...(errors ? { errors } : {}) };
    }
    try { await record.settle(requestId, true); return { state: "applied" }; }
    catch { return { state: "unknown", check: () => check(view.target, requestId, new AbortController().signal) }; }
  };
  const source: SubtaskConversationSource & { flush(): Promise<void> } = {
    async flush() { await Promise.all([...retained.values()].map(one => one.flush())); await Promise.all([...adapters.values()].map(one => one.flush())); },
    check,
    async read(target, signal) {
      let result: { view: AssistantWorkView; binding: AssistantSubtaskBinding | null; parent_subtask: boolean; input_unavailable?: string };
      try { result = await api(pathOf(target) + "/subtask", undefined, signal); }
      catch (error) { if (error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status))) return { state: "denied", reason: t.text("workbench.subtask-conversation.not-available") }; throw error; }
      const { view: original, binding } = result, { work, rounds } = original, last = rounds.at(-1), phase = last?.phase ?? "unknown", token = JSON.stringify(binding);
      const running = ["starting", "running", "compacting", "awaiting-input", "awaiting-review", "pausing", "paused"].includes(phase);
      const held = ["stopped", "failed"].includes(work.state) || ["stopped", "cancelled", "failed"].includes(phase);
      const needsConsent = held && !armed.has(target + token);
      const current = binding && result.input_unavailable === undefined && binding.run.run_id === last?.run_id ? binding : undefined;
      const parked = current && (phase === "awaiting-input" || phase === "reconcile-required") && last?.awaiting_input.some(question => question.parked && question.answerable !== false);
      const unavailable = result.input_unavailable ?? (!current ? t.text("workbench.subtask-conversation.not-available")
        : parked ? t.text("workbench.assistant-parked-answer.answer-question")
        : phase === "reconcile-required" || phase === "unknown" ? t.text("workbench.subtask-conversation.reconcile")
        : needsConsent ? t.text("workbench.subtask-conversation.continue-note") : undefined);
      const state: StateRingState = phase === "completed" ? "round-ended" : parked || phase === "awaiting-input" ? "answer" : phase === "awaiting-review" ? "approval" : phase === "failed" ? "failed" : phase === "stopped" || phase === "cancelled" ? "stopped" : phase === "unknown" || phase === "reconcile-required" ? "interrupted" : "running";
      // The business session to open is the executor's own object. A runtime
      // session id or a plugin's name does not locate an item on that page.
      const { executor } = work;
      const candidates = page && executor.kind === "plugin" && executor.session_id ? original.objects.filter(object =>
        object.relation === "session" && object.subject.id === executor.session_id && (object.state === "current" || object.state === "changed") && object.open) : [];
      const destination = candidates.length === 1 && candidates[0];
      const activity = page ? rounds.flatMap(round => round.activity.map(page.activityLine)) : [];
      const kept = await pending(target).pending();
      const canAct = current && phase !== "reconcile-required" && phase !== "unknown";
      const queued = current && original.queued_inputs?.find(input => input.key?.startsWith("answer.") && input.left_by?.run_id === current.run.run_id && !input.left_by.applied);
      return { state: "available", view: { target, binding: token, title: work.title, parent: { target: result.parent_subtask && work.delegated_by ? JSON.stringify(["work", work.delegated_by.work_id]) : "", title: work.delegated_by?.title ?? t.text("workbench.subtask-conversation.parent-task") },
        summary: work.delegated_by?.acceptance, status: { state, label: t.text(phase === "unknown" ? "workbench.subtask-conversation.reconcile" : PHASE_WORD[parked ? "awaiting-input" : phase]) }, running, ...(unavailable ? { inputUnavailable: unavailable } : {}),
        messages: rounds.flatMap(round => [
          ...round.trigger === "subtask-update" ? [] : [
            { id: `${round.run_id}:input`, role: round.written_by === "host" ? "notice" as const : "user" as const, content: { text: round.text } },
          ],
          // The platform's repeat and reminder notices (62-4B-1f) carry facts this page does not word yet: they are left out. Host notices are worded from `common.agent.*`.
          ...round.turns.filter(turn => (turn.kind !== "user" || turn.steer) && (turn.notice === undefined || isAgentPeerNotice(turn.notice) || isAgentHostNotice(turn.notice))).map(turn => ({ id: `${round.run_id}:${turn.turn_id}`, role: turn.kind === "user" ? "user" as const : turn.kind === "assistant" ? "assistant" as const : "notice" as const, content: { text: turn.steer?.original?.text ?? (turn.kind !== "notice" || turn.text ? turn.text : isAgentPeerNotice(turn.notice) ? t.text(NOTICE_WORD[turn.notice]) : agentHostNoticeText(turn, t.text) ?? turn.text) }, ...(turn.steer ? { receipt: t.text(RECEIPT_WORD[turn.steer.state]) } : {}) })),
        ]),
        children: original.delegated?.map(child => ({ target: JSON.stringify(["work", child.work_id]), title: child.title })),
        details: [
          ...activity.length ? [{ id: "process", title: t.text("workbench.subtask-conversation.process"), content: { text: activity.join("\n") } }] : [],
          ...details?.(target, token, original, current) ?? [],
        ],
        actions: !canAct ? [] : [
          ...destination && executor.kind === "plugin" ? [{
            id: "open-session", ref: JSON.stringify([destination.open, destination.title, work.scope.project_id]),
            label: t.text("workbench.assistant-board.open-plugin", { plugin: executor.title }),
          }] : [],
          ...queued ? [{ id: "resume-answer", ref: JSON.stringify({ pending_id: queued.key!.slice(7), queued_input_id: queued.input_id }), label: t.text("workbench.subtask-conversation.continue"), pendingSafe: true }]
            : running ? [{ id: "stop", ref: token, label: t.text("workbench.subtask-conversation.stop") }]
            : needsConsent ? [{ id: "continue", ref: token, label: t.text("workbench.subtask-conversation.continue"), title: t.text("workbench.subtask-conversation.continue-note") }] : [],
          { id: "take-back", ref: token, label: t.text("workbench.assistant-side-path.take-back"), title: t.text("workbench.assistant-side-path.stop-sub-task-finish-that-part-work-what") },
        ],
        ...(kept ? { pending: { kind: kept.kind, requestId: kept.requestId, message: t.text("workbench.subtask-conversation.unknown"), blocking: !((kept.action?.id === "answer" || kept.action?.id === "resume-answer") && kept.binding !== token), check: { id: "pending.check", ref: kept.requestId, label: t.text("workbench.subtask-conversation.check") } } } : {}),
      } };
    },
    composer: view => ({ kind: "ai", entry: "assistant-subtask:" + view.target, labels: assistantComposerLabels(t.text, /Mac/i.test(navigator.platform)), sources: false,
      receiver: () => ({ label: view.title, icon: "user" }), draft: { adapter: draft(view.target) },
      delivery: () => ({ "next-boundary": { available: true }, interrupt: { available: false, reason: t.text("workbench.subtask-conversation.not-available") }, "after-run": { available: false, reason: t.text("workbench.subtask-conversation.not-available") } }),
      async submit(input, signal) {
        const binding = JSON.parse(view.binding) as AssistantSubtaskBinding;
        let revision: number;
        try { revision = await draft(view.target).prepare(input.text); }
        catch (error) {
          const failure = beforeSendFailure(error, t.text);
          return { state: "failed", message: failure.message, recovery: stepOf(failure) ?? undefined };
        }
        const outcome = await perform(view, input.request_id, "input", signal, () => api("/send", { work_id: binding.work_id, text: input.text, request_id: input.request_id, submission_id: input.request_id,
          draft_revision: revision, subtask: { binding, operation: view.running ? "send" : "continue" } }, signal).then(result => requireSendReceipt(result, t.text, input.request_id)));
        return outcome.state === "applied" ? { state: "sent" } : outcome.state === "not-applied" ? { state: "failed", message: outcome.reason, recovery: outcome.recovery }
          : { state: "unknown", check: async () => { const found = await outcome.check(); return found.state === "applied" ? "sent" : found.state === "not-applied" ? "not-sent" : "unknown"; } };
      },
    }),
    async act(view, action, requestId, signal) {
      if (action.id === "pending.check") return check(view.target, action.ref, signal);
      if (action.id === "open-session" && page && !signal.aborted && view.actions?.some(item => item.id === action.id && item.ref === action.ref)) {
        page.openSession(...JSON.parse(action.ref) as Parameters<AssistantTaskPage["openSession"]>);
        return { state: "applied" };
      }
      if (action.id === "continue") { armed.add(view.target + view.binding); return { state: "applied" }; }
      if (action.id === "answer" || action.id === "resume-answer") {
        const binding = JSON.parse(view.binding) as AssistantSubtaskBinding, answer = JSON.parse(action.ref) as { pending_id: string; pending_revision?: number; queued_input_id?: string };
        let accepted: AssistantWorkView | undefined;
        const outcome = await perform(view, requestId, "action", signal, async () => { accepted = await api<AssistantWorkView>(pathOf(view.target) + "/" + action.id,
          { ...answer, run_id: binding.run.run_id, subtask: binding, request_id: requestId }, signal); }, { id: action.id, ref: answer.pending_id });
        const queued = outcome.state === "applied" && action.id === "answer" && queuedAnswerFor(accepted?.queued_inputs, binding.run.run_id, answer.pending_id);
        if (!queued || signal.aborted) return outcome;
        const next = await source.act(view, { id: "resume-answer", ref: JSON.stringify({ pending_id: answer.pending_id, queued_input_id: queued.input_id }), label: t.text("workbench.subtask-conversation.continue") }, crypto.randomUUID(), signal);
        return next.state === "not-applied" ? { ...next, reason: t.text("workbench.subtask-conversation.answer-accepted") + " " + next.reason } : next;
      }
      if (action.id === "take-back" && action.ref === view.binding) return perform(view, requestId, "action", signal,
        () => api(pathOf(view.target) + "/take-back", { subtask: JSON.parse(view.binding), request_id: requestId }, signal));
      if (action.id === "stop" && action.ref === view.binding) return perform(view, requestId, "action", signal, () => api(pathOf(view.target) + "/control", { kind: "stop", subtask: JSON.parse(view.binding), request_id: requestId }, signal), { id: action.id, ref: requestId });
      return { state: "not-applied", reason: t.text("workbench.subtask-conversation.not-available") };
    },
  };
  return source;
}
