import { agentHostNoticeText, type AgentSubagentConversation, type AgentSubagentRequestResult, isAgentHostNotice, isAgentPeerNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { answerablePhase, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantPendingReview, AssistantSubtaskBinding, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { overflowSides } from "@molis-ai/molis-work-design-system/browser";
import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ComposerDraftAdapter, InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import {
  createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions, subtaskDraft,
  type SubtaskActionOutcome, type SubtaskConversationOptions, type SubtaskConversationSource,
} from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { t, type MwSubtaskConversationView, type MwSubtaskDetail, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels, subtaskConversationLabels } from "../assistant-composer-labels.js";
import { accountTransition } from "./account-transition.js";
import { agentReviews } from "./agent-review/entry.js";
import { beforeSendFailure, questionDraft, savedDraft } from "./assistant/drafts.js";
import { needsReceiptCheck, requireSendReceipt } from "./assistant/receipts.js";
import type { AssistantTaskPage } from "./assistant/subtask-entry.js";
import { pageDraftStore } from "./browser-utils.js";
import { pageDialogs } from "./plugin-frame/dialogs.js";
import { openReviewPermission } from "./plugin-frame/review-permission.js";
import { keepLatest } from "./plugin-frame/review-slots.js";
import type { FrameScope } from "./plugin-frame/types.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

export type AssistantSubtaskRequest = <T>(path: string, body?: unknown, signal?: AbortSignal) => Promise<T>;

type DrawnReview = AssistantPendingReview & { html: string };
export interface AssistantWorkReviewMount {
  mount(root: HTMLElement, review: DrawnReview, control: { current(): boolean; decide(decision: "approve" | "reject", version: string): Promise<unknown>; refresh(): void; error(error: unknown): void; permission?(trigger: HTMLElement, reviewId: string, version: string): void }): { update(review: DrawnReview): void; destroy(): void };
  permission?(trigger: HTMLElement, work: AssistantWorkView["work"], review: DrawnReview, signal: AbortSignal): Promise<boolean>;
}
export interface AssistantSubtaskReviewFactories {
  mountPluginClient(root: HTMLElement): FrameScope | null;
  reviews: typeof agentReviews;
}

interface AssistantTaskOpen {
  focus: HTMLElement | null;
  interaction(root: HTMLElement, host: InteractionClientHost): InteractionClient;
  reviews: AssistantWorkReviewMount;
  base: string;
  signal: AbortSignal;
  page: AssistantTaskPage;
  work_id: string;
  parent_run_id?: string;
  child_id?: string;
}

type WorkDraftAdapter = ComposerDraftAdapter & { prepare(text: string): Promise<number>; flush(): Promise<unknown> };
type WorkSubtaskRead = { view: AssistantWorkView; binding: AssistantSubtaskBinding | null; parent_subtask: boolean; input_unavailable?: string };
type SdkView = { conversation: AgentSubagentConversation; parent_title: string; scope: AssistantWork["scope"]; has_reviews: boolean };

const sdkPath = (target: string) => { const [, work, run, child] = JSON.parse(target) as string[]; return `/works/${encodeURIComponent(work!)}/sdk-subtasks/${encodeURIComponent(run!)}/${encodeURIComponent(child!)}`; };
const kind = (target: string) => (JSON.parse(target) as string[])[0];
const workIdOf = (target: string): string => JSON.parse(target)[1];
const pathOf = (target: string) => "/works/" + encodeURIComponent(workIdOf(target));

const SUBTASK_WORD: Record<string, string> = {
  "draft-unsaved": "common.conversation.draft-unsaved",
  "answer-needed": "common.conversation.answer-needed",
  "action-failed": "common.conversation.action-failed",
  "answer-accepted": "common.conversation.answer-accepted",
  "budget-exhausted": "common.conversation.budget-exhausted",
  check: "common.conversation.check",
  continue: "workbench.subtask-conversation.continue",
  "continue-note": "common.conversation.continue-note",
  "extend-budget": "common.conversation.extend-budget",
  process: "common.conversation.process",
  reconcile: "common.conversation.reconcile",
  stop: "common.conversation.stop",
  unknown: "common.conversation.unknown",
  "phase.awaiting-input": "common.conversation.phase.awaiting-input",
  "phase.awaiting-review": "common.conversation.phase.awaiting-review",
  "phase.cancelled": "common.conversation.phase.cancelled",
  "phase.compacting": "common.conversation.phase.compacting",
  "phase.completed": "common.conversation.phase.completed",
  "phase.failed": "common.conversation.phase.failed",
  "phase.paused": "common.conversation.phase.paused",
  "phase.pausing": "common.conversation.phase.pausing",
  "phase.reconcile-required": "common.conversation.phase.reconcile-required",
  "phase.queued": "workbench.assistant-line.state-queued",
  "phase.running": "common.conversation.phase.running",
  "phase.starting": "common.conversation.phase.starting",
  "phase.stopped": "common.conversation.phase.stopped",
  "receipt.applied": "common.conversation.receipt.applied",
  "receipt.read": "common.conversation.receipt.read",
  "receipt.received": "common.conversation.receipt.received",
  "receipt.unread": "common.conversation.receipt.unread",
  "receipt.withdrawn": "common.conversation.receipt.withdrawn",
  "notice.peer-update": "common.conversation.notice.peer-update",
  "notice.task-unavailable": "common.conversation.notice.task-unavailable",
  "notice.subagent-input": "workbench.subtask-conversation.notice.subagent-input",
  unavailable: "workbench.subtask-conversation.not-available",
};
const subtaskText: typeof t.text = (key, values) => t.text(SUBTASK_WORD[key]!, values);

/** The shared float mounts the original review clients. These projections never own decisions or recovery receipts. */
export function assistantSubtaskReviews(ports: AssistantSubtaskReviewFactories & {
  api: AssistantSubtaskRequest; sdkPath(target: string): string; work: AssistantWorkReviewMount; refresh(): void;
}) {
  const works = new Map<string, { binding: AssistantSubtaskBinding; workId: string; work: AssistantWorkView["work"]; reviews: DrawnReview[] }>();
  const children = new Map<string, { scope: AssistantWork["scope"]; conversation: AgentSubagentConversation }>();
  const key = (target: string, binding: string) => JSON.stringify([target, binding]);
  const mount: NonNullable<SubtaskConversationOptions["mountDetail"]> = (root, view, detail) => {
    const record = works.get(key(view.target, view.binding)), review = record?.reviews.find(one => "review:" + one.review_id === detail.id);
    const sdk = detail.id === "sdk-reviews" ? children.get(key(view.target, view.binding)) : undefined;
    if (!review && !sdk) return;
    const lifetime = ports.mountPluginClient(root); if (!lifetime) return;
    const content = document.createElement("div"); root.replaceChildren(content);
    const error = (err: unknown) => {
      if (!lifetime.alive || !lifetime.visible) return;
      let note = root.querySelector<HTMLElement>("[data-review-load-error]");
      if (!note) { note = document.createElement("p"); note.dataset.reviewLoadError = ""; note.className = "agent-review-error"; note.setAttribute("role", "alert"); root.append(note); }
      molisWorkRequest.show(note, err);
    };
    let update: () => void;
    if (review && record) {
      content.className = "assistant-card assistant-review"; content.dataset.followHead = "";
      const mounted = ports.work.mount(content, review, { current: () => lifetime.alive && lifetime.visible,
        decide: (decision, version) => ports.api("/works/" + encodeURIComponent(record.workId) + "/reviews/" + encodeURIComponent(review.review_id),
          { decision, version, subtask: record.binding }, lifetime.signal), refresh: () => ports.refresh(), error,
        permission: (trigger, reviewId, version) => { const original = works.get(key(view.target, view.binding))?.reviews.find(one => one.review_id === reviewId && one.version === version);
          if (original) void ports.work.permission?.(trigger, record.work, original, lifetime.signal).then(changed => { if (changed && lifetime.alive && lifetime.visible) ports.refresh(); }).catch(error); },
      });
      lifetime.own(() => mounted.destroy());
      update = () => { if (lifetime.alive) { const current = works.get(key(view.target, view.binding))?.reviews.find(one => one.review_id === review.review_id); if (current) mounted.update(current); } };
    } else {
      const original = sdk!, childRun = original.conversation.child.child_run!;
      const route = (path: string) => "/projects/" + encodeURIComponent(original.scope.project_id) + path;
      const show = ports.reviews({ mountPluginClient: node => { const child = ports.mountPluginClient(node); if (child) lifetime.own(() => child.dispose()); return child; }, route, headers: () => ({}),
        confirm: pageDialogs(lifetime, t.text, true).confirm,
        permission: (trigger, reviewId, version) => openReviewPermission(trigger, reviewId, version, lifetime, route, () => ({})),
        decide: (input, signal) => ports.api(ports.sdkPath(view.target) + "/reviews/" + encodeURIComponent(input.review_id), { ...input, child_run: childRun }, signal),
        onDecision: () => { if (lifetime.alive && lifetime.visible) ports.refresh(); } });
      // The list is read after the conversation was drawn and brought to its end.
      update = () => { if (lifetime.alive) void show(content, [{ run_id: childRun.run_id }], null, null, { limit: 20 }, { lifetime, signal: lifetime.signal }).then(() => keepLatest(content)).catch(error); };
    }
    return { update, destroy: () => lifetime.dispose() };
  };
  return {
    mount,
    rememberWork(target: string, binding: string, original: AssistantWorkView): MwSubtaskDetail[] {
      const parsed = JSON.parse(binding) as AssistantSubtaskBinding | null;
      if (!parsed) return [];
      const reviews = original.reviews.filter(one => one.run_id === parsed.run.run_id).filter((one): one is DrawnReview => typeof (one as Partial<DrawnReview>).html === "string");
      works.set(key(target, binding), { binding: parsed, workId: original.work.work_id, work: original.work, reviews });
      return reviews.map(review => ({ id: "review:" + review.review_id, title: review.summary, content: { text: "" }, expanded: true }));
    },
    rememberSdk(target: string, scope: AssistantWork["scope"], conversation: AgentSubagentConversation, hasReviews: boolean): MwSubtaskDetail[] {
      if (!conversation.child.child_run || !hasReviews) return [];
      children.set(key(target, JSON.stringify(conversation.child.child_run)), { scope, conversation });
      return [{ id: "sdk-reviews", title: t.text("workbench.subtask-conversation.approvals"), content: { text: "" }, expanded: true }];
    },
  };
}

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

function createWorkDraftAdapter(api: AssistantSubtaskRequest, target: string): WorkDraftAdapter {
  let writing: Promise<unknown> = Promise.resolve();
  let editor: { text: string; revision: Promise<number>; failed?: boolean } | undefined;
  const write = (text: string) => {
    const saved = writing.catch(() => {}).then(() => api<{ work: AssistantWork }>(pathOf(target) + "/draft", { draft: text })).then(result => savedDraft(result, workIdOf(target), t.text).draft_revision);
    const edit = { text, revision: saved, failed: false };
    editor = edit; writing = saved;
    void saved.catch(() => { edit.failed = true; });
    return saved;
  };
  return {
    serializesWrites: true,
    async prepare(text) {
      // The composer has already queued its latest edit. A restored draft still owns only the version it read.
      if (editor?.text !== text) throw new Error(t.text("common.conversation.draft-unsaved"));
      return editor.failed ? write(text) : editor.revision;
    },
    flush: () => writing,
    write: async text => { await write(text); },
    sent: async () => {},
    async read(signal) {
      const previous = writing;
      await previous.catch(() => {});
      signal.throwIfAborted();
      if (writing === previous && editor?.failed) return editor.text;
      const { work } = await api<AssistantWorkView>(pathOf(target), undefined, signal);
      if (!signal.aborted && writing === previous) editor = { text: work.draft, revision: Promise.resolve(work.draft_revision) };
      return work.draft;
    },
  };
}

function buildWorkSubtaskView(
  target: string, result: WorkSubtaskRead, armed: ReadonlySet<string>,
  kept: Awaited<ReturnType<ReturnType<typeof subtaskDraft>["pending"]>>,
  details?: (target: string, binding: string, original: AssistantWorkView, current?: AssistantSubtaskBinding) => MwSubtaskDetail[],
  page?: Pick<AssistantTaskPage, "openSession" | "activityLine">,
): MwSubtaskConversationView {
  const { view: original, binding } = result, { work, rounds } = original, last = rounds.at(-1), phase = last?.phase ?? "unknown", token = JSON.stringify(binding);
  const running = ["starting", "running", "compacting", "awaiting-input", "awaiting-review", "pausing", "paused"].includes(phase);
  const held = ["stopped", "failed"].includes(work.state) || ["stopped", "cancelled", "failed"].includes(phase);
  const needsConsent = held && !armed.has(target + token);
  const current = binding && result.input_unavailable === undefined && binding.run.run_id === last?.run_id ? binding : undefined;
  const parked = current && (phase === "awaiting-input" || phase === "reconcile-required") && last?.awaiting_input.some(question => question.parked && question.answerable !== false);
  const unavailable = result.input_unavailable ?? (!current ? t.text("workbench.subtask-conversation.not-available")
    : parked ? t.text("workbench.assistant-parked-answer.answer-question")
    : phase === "reconcile-required" || phase === "unknown" ? t.text("common.conversation.reconcile")
    : needsConsent ? t.text("common.conversation.continue-note") : undefined);
  const state: StateRingState = phase === "completed" ? "round-ended" : parked || phase === "awaiting-input" ? "answer" : phase === "awaiting-review" ? "approval" : phase === "failed" && !last?.activity.some(step => step.said_at) ? "failed" : ["failed", "stopped", "cancelled"].includes(phase) ? "stopped" : phase === "unknown" || phase === "reconcile-required" ? "interrupted" : "running";
  // The business session to open is the executor's own object. A runtime session id or a plugin's name does not locate an item on that page.
  const { executor } = work;
  const candidates = page && executor.kind === "plugin" && executor.session_id ? original.objects.filter(object =>
    object.relation === "session" && object.subject.id === executor.session_id && (object.state === "current" || object.state === "changed") && object.open) : [];
  const destination = candidates.length === 1 && candidates[0];
  const activity = page ? rounds.flatMap(round => round.activity.map(page.activityLine)) : [];
  const canAct = current && phase !== "reconcile-required" && phase !== "unknown";
  const queued = current && original.queued_inputs?.find(input => input.key?.startsWith("answer.") && input.left_by?.run_id === current.run.run_id && !input.left_by.applied);
  return {
    target, binding: token, title: work.title,
    parent: { target: result.parent_subtask && work.delegated_by ? JSON.stringify(["work", work.delegated_by.work_id]) : "", title: work.delegated_by?.title ?? t.text("workbench.subtask-conversation.parent-task") },
    // What was asked of it, not what came of it.
    ...(work.delegated_by?.acceptance ? { summary: t.text("workbench.subtask-conversation.done-when", { acceptance: work.delegated_by.acceptance }) } : {}),
    // Why it failed is on record with the round: the word alone would leave the person to look for it elsewhere.
    status: { state, label: phase === "unknown" ? t.text("common.conversation.reconcile")
      : phase === "failed" && last?.stop_reason ? t.text("workbench.assistant-conversation.did-not-finish-reason", { reason: last.stop_reason })
      : subtaskText("phase." + (parked ? "awaiting-input" : phase)) },
    running, ...(unavailable ? { inputUnavailable: unavailable } : {}),
    messages: rounds.flatMap(round => [
      ...round.trigger === "subtask-update" ? [] : [
        { id: `${round.run_id}:input`, role: round.written_by === "host" ? "notice" as const : "user" as const, content: { text: round.text } },
      ],
      // The platform's repeat and reminder notices (62-4B-1f) carry facts this page does not word yet: they are left out. Host notices are worded from `common.agent.*`.
      ...round.turns.filter(turn => (turn.kind !== "user" || turn.steer) && (turn.notice === undefined || isAgentPeerNotice(turn.notice) || isAgentHostNotice(turn.notice))).map(turn => ({
        id: `${round.run_id}:${turn.turn_id}`,
        role: turn.kind === "user" ? "user" as const : turn.kind === "assistant" ? "assistant" as const : "notice" as const,
        content: { text: turn.steer?.original?.text ?? (turn.kind !== "notice" || turn.text ? turn.text : isAgentPeerNotice(turn.notice) ? subtaskText("notice." + turn.notice) : agentHostNoticeText(turn, t.text) ?? turn.text) },
        ...(turn.steer ? { receipt: subtaskText("receipt." + turn.steer.state) } : {}),
      })),
    ]),
    children: original.delegated?.map(child => ({ target: JSON.stringify(["work", child.work_id]), title: child.title })),
    details: [
      ...activity.length ? [{ id: "process", title: t.text("common.conversation.process"), content: { text: activity.join("\n") } }] : [],
      ...details?.(target, token, original, current) ?? [],
    ],
    // Where it is done can be looked at however it stands; what changes it waits until that is known.
    actions: [...destination && executor.kind === "plugin" ? [{
      id: "open-session", ref: JSON.stringify([destination.open, destination.title, work.scope.project_id]),
      label: t.text("workbench.assistant-board.open-plugin", { plugin: executor.title }),
    }] : [], ...!canAct ? [] : [
      ...queued ? [{ id: "resume-answer", ref: JSON.stringify({ pending_id: queued.key!.slice(7), queued_input_id: queued.input_id }), label: t.text("workbench.subtask-conversation.continue"), pendingSafe: true }]
        : running ? [{ id: "stop", ref: token, label: t.text("common.conversation.stop") }]
        : needsConsent ? [{ id: "continue", ref: token, label: t.text("workbench.subtask-conversation.continue"), title: t.text("common.conversation.continue-note") }] : [],
      { id: "take-back", ref: token, label: t.text("workbench.assistant-side-path.take-back"), title: t.text("workbench.assistant-side-path.stop-sub-task-finish-that-part-work-what") },
    ]],
    ...(kept ? { pending: { kind: kept.kind, requestId: kept.requestId, message: t.text("common.conversation.unknown"), blocking: !((kept.action?.id === "answer" || kept.action?.id === "resume-answer") && kept.binding !== token), check: { id: "pending.check", ref: kept.requestId, label: t.text("common.conversation.check") } } } : {}),
  };
}

/** Work keeps its own draft, rounds and original Send receipts. Only unresolved request references use the browser draft owner. */
export function assistantWorkSubtaskSource(api: AssistantSubtaskRequest, storage: UiPageDrafts, details?: (target: string, binding: string, original: AssistantWorkView, current?: AssistantSubtaskBinding) => MwSubtaskDetail[],
  page?: Pick<AssistantTaskPage, "openSession" | "activityLine">): SubtaskConversationSource & { flush(): Promise<void> } {
  const retained = new Map<string, ReturnType<typeof subtaskDraft>>(), adapters = new Map<string, WorkDraftAdapter>(), armed = new Set<string>();
  const pending = (target: string) => { let record = retained.get(target); if (!record) { record = subtaskDraft(storage, target); retained.set(target, record); } return record; };
  const draft = (target: string) => { let adapter = adapters.get(target); if (!adapter) { adapter = createWorkDraftAdapter(api, target); adapters.set(target, adapter); } return adapter; };
  const check = async (target: string, requestId: string, signal: AbortSignal): Promise<SubtaskActionOutcome> => {
    const record = pending(target);
    const again = () => check(target, requestId, new AbortController().signal);
    try {
      const local = await record.checkUnsent(requestId, t.text("common.conversation.action-failed"));
      if (local) return local;
      type Receipt = { state: "applied" | "not-applied" | "unknown" };
      const stop = (await record.pendings()).some(p => p.requestId === requestId && p.action?.id === "stop");
      const found = stop ? await api<Receipt>(pathOf(target) + "/control", { kind: "check-stop", request_id: requestId }, signal)
        : await api<Receipt>(pathOf(target) + "/subtask/requests/" + encodeURIComponent(requestId), undefined, signal);
      if (found?.state !== "applied" && found?.state !== "not-applied") return { state: "unknown", check: again };
      await record.settle(requestId, found.state === "applied");
      return found.state === "applied" ? { state: "applied" } : { state: "not-applied", reason: t.text("common.conversation.action-failed") };
    } catch { return { state: "unknown", check: again }; }
  };
  const perform = async (view: MwSubtaskConversationView, requestId: string, kind: "input" | "action", signal: AbortSignal, operation: () => Promise<unknown>, action?: { id: string; ref: string }): Promise<SubtaskActionOutcome> => {
    const record = pending(view.target), cancel = () => record.cancelUnsent(requestId, t.text("common.conversation.action-failed"));
    try { await record.begin(requestId, kind, view.binding, undefined, { action, signal,
      alongside: kept => (kept.action?.id === "answer" || kept.action?.id === "resume-answer") && (kept.binding !== view.binding || kept.action.id === "answer" && action?.id === "resume-answer" && kept.action.ref === action.ref),
    }); } catch (error) {
      if (error instanceof Error && error.name === "SubtaskPendingConflict") return { state: "not-applied", reason: t.text("common.conversation.unknown") };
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
      return { state: "not-applied", recovery: recovery ?? undefined, reason: error instanceof Error ? error.message : t.text("common.conversation.action-failed"), ...(errors ? { errors } : {}) };
    }
    try { await record.settle(requestId, true); return { state: "applied" }; }
    catch { return { state: "unknown", check: () => check(view.target, requestId, new AbortController().signal) }; }
  };
  const source: SubtaskConversationSource & { flush(): Promise<void> } = {
    async flush() { await Promise.all([...retained.values()].map(one => one.flush())); await Promise.all([...adapters.values()].map(one => one.flush())); },
    check,
    async read(target, signal) {
      let result: WorkSubtaskRead;
      try { result = await api(pathOf(target) + "/subtask", undefined, signal); }
      catch (error) { if (error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status))) return { state: "denied", reason: t.text("workbench.subtask-conversation.not-available") }; throw error; }
      return { state: "available", view: buildWorkSubtaskView(target, result, armed, await pending(target).pending(), details, page) };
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
        return next.state === "not-applied" ? { ...next, reason: t.text("common.conversation.answer-accepted") + " " + next.reason } : next;
      }
      if (action.id === "take-back" && action.ref === view.binding) return perform(view, requestId, "action", signal,
        () => api(pathOf(view.target) + "/take-back", { subtask: JSON.parse(view.binding), request_id: requestId }, signal));
      if (action.id === "stop" && action.ref === view.binding) return perform(view, requestId, "action", signal, () => api(pathOf(view.target) + "/control", { kind: "stop", subtask: JSON.parse(view.binding), request_id: requestId }, signal), { id: action.id, ref: requestId });
      return { state: "not-applied", reason: t.text("workbench.subtask-conversation.not-available") };
    },
  };
  return source;
}

async function subscribeAssistantEvents(_target: string, invalidate: () => void, signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw new DOMException("View closed", "AbortError");
  let lost = false;
  const stream = subscribeShellEvents({
    frame(frame) {
      if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "assistant") || (frame.kind === "attention" && frame.partition_id === null)) {
        invalidate();
      }
    },
    status(state) {
      if (state === "lost") lost = true;
      else if (state === "open" && lost) { lost = false; invalidate(); }
    },
  });
  const stop = () => { signal.removeEventListener("abort", stop); stream.close(); };
  signal.addEventListener("abort", stop, { once: true });
  return stop;
}

/** One SDK surface per live conversation. Switching a local tab suspends the
 * previous reader and composer, retaining their original draft and reading place. */
export function installAssistantSubtasks(factories: Pick<AssistantSubtaskReviewFactories, "mountPluginClient">): void {
  const account = accountTransition();
  const open = (event: Event) => {
    const input = (event as CustomEvent<AssistantTaskOpen>).detail;
    if (account.preparing || !input?.page?.root.isConnected || !(input.signal instanceof AbortSignal) || input.signal.aborted || typeof input.interaction !== "function" || typeof input.base !== "string" || !/^\/(?:projects\/[^/]+\/)?api\/assistant$/.test(input.base) || typeof input.work_id !== "string" || !input.work_id || input.work_id.length > 1000
      || typeof input.reviews?.mount !== "function"
      || (input.parent_run_id === undefined) !== (input.child_id === undefined) || input.parent_run_id !== undefined && (typeof input.parent_run_id !== "string" || typeof input.child_id !== "string")) return;
    const base = input.base, target = JSON.stringify(input.child_id ? ["sdk", input.work_id, input.parent_run_id, input.child_id] : ["work", input.work_id]);
    const { page, signal } = input;
    if (page.handle) { page.handle.show(target, input.focus); return; }
    const root = page.root;
    const api: AssistantSubtaskRequest = (path, body, signal) => molisWorkRequest(base + path, { method: body === undefined ? "GET" : "POST", body, signal });
    const assert = () => { if (input.signal.aborted || !root.isConnected) throw new DOMException("View closed", "AbortError"); };
    const drafts = pageDraftStore("molis-plugin-page:native-assistant:" + base + ":drafts", assert);
    const reviews = assistantSubtaskReviews({ ...factories, reviews: agentReviews, api, sdkPath, work: input.reviews, refresh: () => { void handle.refresh(); } });
    const questions = createSubtaskQuestions({ drafts, text: subtaskText,
      render: (question: AgentPendingQuestion & { html?: string }) => question.html,
      refresh: target => { if (current === target) page.handle?.refresh(); },
      draft: (target, binding, question: AgentPendingQuestion & { shared_draft?: true }) =>
        kind(target) === "work" || question.shared_draft ? assistantWorkQuestionDraft(api, target, binding, question) : undefined,
      interaction: (root, options) => input.interaction(root, { references: async (source, query) => {
        const found = await molisWorkRequest<{ candidates: Array<{ kind: string; id: string; label: string; plugin_title: string }> }>(base.replace(/\/assistant$/, "/search/references"), { body: { kinds: source.split(","), query } });
        return { items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) };
      }, ...options }) });
    const work = assistantWorkSubtaskSource(api, drafts, (target, binding, original, current) => {
      // A parked question can still take its answer while ordinary Send is held.
      const cards = original.rounds.flatMap(round => round.awaiting_input.map(card =>
        round.run_id === current?.run.run_id && round.phase === answerablePhase(card)
          ? card : { ...card, answerable: false }));
      const visible = (prior: string) => {
        if (original.work.archived || original.work.delegated_by?.taken_back_at) return false;
        // The two reads can straddle an attempt change. No editor is live until the owner is known. A denied read forgets the target below.
        if (!current) return undefined;
        if (prior === binding) return true;
        const saved = JSON.parse(prior) as AssistantSubtaskBinding;
        // Only the attempt may have changed. The parent, task, executor and both session identities still have to match, with the old run in this read.
        return saved.run.session_id === current.run.session_id && JSON.stringify({ ...saved, run: current.run }) === binding
          && original.rounds.some(round => round.run_id === saved.run.run_id && round.executor === saved.executor.kind);
      };
      return [...questions.remember(target, binding, cards, visible), ...reviews.rememberWork(target, binding, original)];
    }, page);
    const present = (target: string, { conversation, parent_title, scope, has_reviews }: SdkView) => ({
      conversation, parent: { target: "", title: parent_title },
      get details() { return [...questions.remember(target, JSON.stringify(conversation.child.child_run), conversation.questions), ...reviews.rememberSdk(target, scope, conversation, has_reviews)]; },
    });
    const sdk = createAgentSubtaskSource({ drafts, labels: assistantComposerLabels(t.text, /Mac/i.test(navigator.platform)), text: subtaskText,
      read: async (target, signal) => present(target, await api<SdkView>(sdkPath(target), undefined, signal)),
      subscribe: subscribeAssistantEvents,
      command: (target, command, signal) => api<AgentSubagentRequestResult>(sdkPath(target), command, signal),
      check: (target, requestId, signal) => api<AgentSubagentRequestResult>(sdkPath(target) + "/requests/" + encodeURIComponent(requestId), undefined, signal),
    });
    const sourceOf = (target: string) => kind(target) === "sdk" ? sdk : work;
    const source: SubtaskConversationSource = {
      async read(target, signal) {
        const result = await sourceOf(target).read(target, signal);
        if (result.state === "denied" && !signal.aborted) questions.forget(target);
        return result;
      },
      composer(view) {
        const source = sourceOf(view.target).composer(view);
        const label = t.text("workbench.assistant-board.say", { name: view.title });
        return { ...source, labels: { ...source.labels, input: label } };
      },
      check: (target, requestId, signal) => sourceOf(target).check(target, requestId, signal),
      act: (view, action, requestId, signal) => sourceOf(view.target).act(view, action, requestId, signal),
      subscribe: subscribeAssistantEvents,
    };
    const handle = createSubtaskConversation(root, {
      get labels() { return subtaskConversationLabels(); }, source,
      mountDetail: (...args) => questions.mount(...args) ?? reviews.mount(...args),
      onBack: page.back, onClose: page.close,
    });
    // The action row stays put. Only the text that passes under it fades, never the focus ring.
    const thread = root.querySelector<HTMLElement>("[data-subtask-thread]")!;
    const frame = document.createElement("div");
    frame.className = "assistant-task-reading";
    thread.before(frame);
    frame.append(thread);
    thread.dataset.overflowFade = "block";
    const fade = () => {
      const more = overflowSides(thread.scrollTop, thread.scrollHeight - thread.clientHeight);
      const above = more === "start" || more === "both";
      if (above === (thread.dataset.more === "start")) return;
      if (above) thread.dataset.more = "start"; else delete thread.dataset.more;
    };
    const size = new ResizeObserver(fade);
    size.observe(thread);
    thread.addEventListener("scroll", fade, { passive: true });
    // This is the same composer's root, with the same draft owner. Place it in the input slot so switching tasks cannot leave two active recipients.
    page.input.replaceChildren(root.querySelector<HTMLElement>("[data-subtask-composer]")!);
    let current: string | undefined;
    const release = () => {
      if (!page.handle) return;
      page.handle = undefined;
      size.disconnect();
      thread.removeEventListener("scroll", fade);
      unregister(); handle.destroy(); page.input.replaceChildren();
    };
    const unregister = account.page(root, async () => {
      handle.close(); await Promise.all([work.flush(), sdk.flush(), questions.flush()]);
    }, release, () => { if (current && !signal.aborted) void handle.open(current); });
    page.handle = {
      show(next, from) {
        current = next;
        const island = root.closest<HTMLElement>("[data-assistant-island]");
        const request = island?.hasAttribute("data-focus-request");
        const origin = document.activeElement;
        void handle.open(next).then(() => {
          if (!request || !island?.hasAttribute("data-focus-request") || current !== next || signal.aborted ||
            origin !== document.activeElement || !(origin?.matches(".assistant-records [aria-selected=true]") || (origin === from && from?.matches("[data-task]")))) return;
          const card = root.querySelector<HTMLElement>("[data-subtask-owner-mounted]");
          if (!card) return;
          // A question carries its own heading. Only a titled group has a disclosure.
          const detail = card.closest("details[data-subtask-detail]");
          if (detail instanceof HTMLDetailsElement) detail.open = true;
          const control = card.querySelector<HTMLElement>("[data-ix-focus]:not(:disabled)")
            ?? card.querySelector<HTMLElement>("button:not(:disabled),input:not(:disabled),textarea:not(:disabled)")
            ?? detail?.querySelector("summary");
          (control ?? card).scrollIntoView({ block: "nearest" });
          control?.focus({ preventScroll: true });
        });
      },
      hide() { current = undefined; handle.close(); },
      refresh() { if (current) void handle.refresh(); },
    };
    signal.addEventListener("abort", release, { once: true });
    page.handle.show(target, input.focus);
  };
  document.addEventListener("molis:assistant-subtask-open", open);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) document.removeEventListener("molis:assistant-subtask-open", open);
  });
}
