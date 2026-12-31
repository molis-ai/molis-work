import { subtaskSegment, type AssistantSubtaskBinding, type AssistantSubtaskCommand, type AssistantSubtaskReview, type AssistantSubtaskView, type AssistantWork, type AssistantWorkView, type AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import { type AgentRunRef, type AgentSubagentCommand, type AgentSubagentRequestResult, agentHostNoticeText, type AgentSubagentConversation, isAgentHostNotice, isAgentPeerNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AgentPendingQuestion, queuedAnswerFor, answerablePhase } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ComposerDraftAdapter, InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions, type SubtaskConversationOptions, type SubtaskConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { t, type MwSubtaskAction, type MwSubtaskDetail } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels, subtaskConversationLabels } from "../assistant-composer-labels.js";
import { accountTransition } from "./account-transition.js";
import { beforeSendFailure, questionDraft, savedDraft } from "./assistant/drafts.js";
import type { AssistantTaskPage } from "./assistant/subtask-entry.js";
import { pageDraftStore } from "./browser-utils.js";
import { openReviewPermission } from "./plugin-frame/review-permission.js";
import type { FrameScope } from "./plugin-frame/types.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

export type AssistantSubtaskRequest = <T>(path: string, body?: unknown, signal?: AbortSignal) => Promise<T>;

type DrawnReview = AssistantSubtaskView["reviews"][number] & { html: string };
export interface AssistantWorkReviewMount {
  mount(root: HTMLElement, review: DrawnReview, control: { current(): boolean; decide(decision: "approve" | "reject", version: string, more: Pick<AssistantSubtaskReview, "remember" | "folder">): Promise<unknown>; refresh(): void; error(error: unknown): void; permission?(trigger: HTMLElement, reviewId: string, version: string): void }): { update(review: DrawnReview): void; destroy(): void };
  permission?(trigger: HTMLElement, work: AssistantWorkView["work"], review: DrawnReview, signal: AbortSignal): Promise<boolean>;
}
type MountPluginClient = (root: HTMLElement) => FrameScope | null;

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

/** Which sub-task: `["part", work]`, or `["helper", work, run, child]` for one a round sent off. A stable key for its place and its drafts, no authority. */
export const subtaskTarget = (work_id: string, parent_run_id?: string, child_id?: string) => JSON.stringify(child_id ? ["helper", work_id, parent_run_id, child_id] : ["part", work_id]);
const isPart = (target: string) => (JSON.parse(target) as string[])[0] === "part";
const workIdOf = (target: string): string => JSON.parse(target)[1];
/** Everything about one sub-task is under here, whichever kind it is. */
const subtaskPath = (target: string) => {
  const [, work_id, parent_run_id, child_id] = JSON.parse(target) as string[];
  return `/works/${encodeURIComponent(work_id!)}/subtasks/${encodeURIComponent(subtaskSegment({ work_id: work_id!, ...(child_id ? { helper: { parent_run_id: parent_run_id!, child_id } } : {}) }))}`;
};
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

/** What it asks the person to agree to stands in the shell's own cards, as in the conversation above. These projections never own decisions or receipts. */
export function assistantSubtaskReviews(ports: { mountPluginClient: MountPluginClient; api: AssistantSubtaskRequest; work: AssistantWorkReviewMount; refresh(): void }) {
  const seen = new Map<string, AssistantSubtaskView>(), key = (target: string, binding: string) => JSON.stringify([target, binding]);
  const reviewsOf = (target: string, binding: string) => (seen.get(key(target, binding))?.reviews ?? []) as DrawnReview[];
  const mount: NonNullable<SubtaskConversationOptions["mountDetail"]> = (root, { target, binding }, detail) => {
    const find = () => reviewsOf(target, binding).find(one => "review:" + one.review_id === detail.id), review = find(), view = seen.get(key(target, binding));
    if (!review || !view) return;
    const lifetime = ports.mountPluginClient(root); if (!lifetime) return;
    const content = document.createElement("div"), up = () => lifetime.alive && lifetime.visible; root.replaceChildren(content);
    content.className = "assistant-card assistant-review"; content.dataset.followHead = ""; content.dataset.review = review.review_id;
    const error = (err: unknown) => {
      if (!up()) return;
      let note = root.querySelector<HTMLElement>("[data-review-load-error]");
      if (!note) { note = document.createElement("p"); note.dataset.reviewLoadError = ""; note.className = "agent-review-error"; note.setAttribute("role", "alert"); root.append(note); }
      molisWorkRequest.show(note, err);
    };
    const mounted = ports.work.mount(content, review, { current: up, refresh: () => ports.refresh(), error,
      decide: (decision, version, more) => ports.api(subtaskPath(target) + "/reviews/" + encodeURIComponent(review.review_id),
        { decision, version, ...more, child_run: JSON.parse(binding), ...(view.part?.binding ? { part: view.part.binding } : {}) }, lifetime.signal),
      // A part is a conversation with permissions of its own; a helper works under those of the one that sent it off, asked for by the card.
      permission: (trigger, reviewId, version) => {
        const now = find();
        if (now?.review_id !== reviewId || now.version !== version) return;
        if (view.part) void ports.work.permission?.(trigger, view.part.work, now, lifetime.signal).then(changed => { if (changed && up()) ports.refresh(); }).catch(error);
        else openReviewPermission(trigger, reviewId, version, lifetime, path => "/projects/" + encodeURIComponent(view.project_id) + path, () => ({}));
      } });
    lifetime.own(() => mounted.destroy());
    return { update: () => { const now = lifetime.alive && find(); if (now) mounted.update(now); }, destroy: () => lifetime.dispose() };
  };
  return { mount, remember(target: string, binding: string, view: AssistantSubtaskView): MwSubtaskDetail[] {
    for (const known of seen.keys()) if (JSON.parse(known)[0] === target && known !== key(target, binding)) seen.delete(known);
    seen.set(key(target, binding), view);
    return reviewsOf(target, binding).filter(review => typeof review.html === "string").map(review => ({ id: "review:" + review.review_id, title: review.summary, content: { text: "" }, expanded: true }));
  } };
}

/** The server's original question renderer restores these values; saving uses the same owner as the main question card. */
export function assistantWorkQuestionDraft(api: AssistantSubtaskRequest, target: string, binding: string,
  question: AgentPendingQuestion): ComposerDraftAdapter & { flush(): Promise<unknown> } {
  const run = JSON.parse(binding) as AgentRunRef;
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

/**
 * The Assistant's sub-tasks as the platform shows any sub-task. What a part has beside that is added here: the draft kept with its conversation, where
 * its plugin shows it, and taking it back. `details`: the questions and approvals that stand in it.
 */
export function assistantSubtaskSource(ports: { api: AssistantSubtaskRequest; drafts: UiPageDrafts; page?: Pick<AssistantTaskPage, "openSession" | "activityLine">;
  details?(target: string, binding: string, view: AssistantSubtaskView): MwSubtaskDetail[] }): SubtaskConversationSource & { flush(): Promise<void> } {
  const { api, page } = ports, parts = new Map<string, { binding: string; part: AssistantSubtaskBinding }>(), adapters = new Map<string, WorkDraftAdapter>();
  const draft = (target: string) => { if (!isPart(target)) return undefined; let adapter = adapters.get(target); if (!adapter) { adapter = createWorkDraftAdapter(api, target); adapters.set(target, adapter); } return adapter; };
  /** With the assignment the person had in front of them, for the round they acted on. */
  const post = (target: string, command: AssistantSubtaskCommand["command"], signal: AbortSignal, more: { draft_revision?: number } = {}) => {
    const known = parts.get(target), part = known?.binding === JSON.stringify(command.child_run) ? known.part : undefined;
    return api<AgentSubagentRequestResult>(subtaskPath(target), { command, ...(part ? { part } : {}), ...more } satisfies AssistantSubtaskCommand, signal);
  };
  const source = createAgentSubtaskSource({ drafts: ports.drafts, labels: assistantComposerLabels(t.text, /Mac/i.test(navigator.platform)), text: subtaskText, draft, subscribe: subscribeAssistantEvents,
    async read(target, signal) {
      const view = await api<AssistantSubtaskView>(subtaskPath(target), undefined, signal), { conversation, parent, children, note, process, part } = view;
      const { child_run } = conversation.child, binding = JSON.stringify(child_run ?? null), lines = page ? process.map(page.activityLine) : [];
      if (part?.binding && child_run) parts.set(target, { binding, part: part.binding }); else parts.delete(target);
      const actions: MwSubtaskAction[] = [
        ...(part?.opens && page ? [{ id: "open-session", ref: JSON.stringify([part.opens.open, part.opens.title, view.project_id]), label: t.text("workbench.assistant-board.open-plugin", { plugin: part.opens.plugin }) }] : []),
        ...(part?.stoppable ? [{ id: "stop", ref: binding, label: subtaskText("stop") }] : []),
        ...(part?.returnable ? [{ id: "take-back", ref: binding, label: t.text("workbench.assistant-side-path.take-back"), title: t.text("workbench.assistant-side-path.stop-sub-task-finish-that-part-work-what") }] : []),
      ];
      return { conversation, parent: { target: parent.work_id ? subtaskTarget(parent.work_id) : "", title: parent.title }, ...(note === undefined ? {} : { note }), actions,
        ...(children ? { children: children.map(child => ({ target: subtaskTarget(child.work_id), title: child.title })) } : {}),
        details: [...(lines.length ? [{ id: "process", title: subtaskText("process"), content: { text: lines.join("\n") } }] : []), ...ports.details?.(target, binding, view) ?? []] };
    },
    async command(target, command: AgentSubagentCommand, signal) {
      const kept = command.kind === "send" || command.kind === "continue" ? draft(target) : undefined;
      if (!kept || !("text" in command) || command.text === undefined) return post(target, command, signal);
      let draft_revision: number;
      try { draft_revision = await kept.prepare(command.text); }
      catch (error) { const failure = beforeSendFailure(error, t.text), recovery = stepOf(failure); return { state: "not-applied", reason: failure.message, ...(recovery ? { recovery } : {}) }; }
      return post(target, command, signal, { draft_revision });
    },
    check: (target, requestId, signal) => api<AgentSubagentRequestResult>(subtaskPath(target) + "/requests/" + encodeURIComponent(requestId), {}, signal),
    own: (view, action) => action.id !== "take-back" || action.ref !== view.binding ? undefined
      : (request_id, signal) => post(view.target, { kind: "take-back", request_id, child_run: JSON.parse(view.binding) as AgentRunRef }, signal),
    async action(view, action, _requestId, signal) {
      if (action.id !== "open-session" || !page || signal.aborted || !view.actions?.some(item => item.id === action.id && item.ref === action.ref)) return { state: "not-applied", reason: subtaskText("unavailable") };
      page.openSession(...JSON.parse(action.ref) as Parameters<AssistantTaskPage["openSession"]>);
      return { state: "applied" };
    },
  });
  return { ...source, async flush() { await Promise.all([source.flush(), ...[...adapters.values()].map(one => one.flush())]); } };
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
export function installAssistantSubtasks({ mountPluginClient }: { mountPluginClient: MountPluginClient }): void {
  const account = accountTransition();
  const open = (event: Event) => {
    const input = (event as CustomEvent<AssistantTaskOpen>).detail;
    if (account.preparing || !input?.page?.root.isConnected || !(input.signal instanceof AbortSignal) || input.signal.aborted || typeof input.interaction !== "function" || typeof input.base !== "string" || !/^\/(?:projects\/[^/]+\/)?api\/assistant$/.test(input.base) || typeof input.work_id !== "string" || !input.work_id || input.work_id.length > 1000
      || typeof input.reviews?.mount !== "function"
      || (input.parent_run_id === undefined) !== (input.child_id === undefined) || input.parent_run_id !== undefined && (typeof input.parent_run_id !== "string" || typeof input.child_id !== "string")) return;
    const base = input.base, target = subtaskTarget(input.work_id, input.parent_run_id, input.child_id);
    const { page, signal } = input;
    if (page.handle) { page.handle.show(target, input.focus); return; }
    const root = page.root;
    const api: AssistantSubtaskRequest = (path, body, signal) => molisWorkRequest(base + path, { method: body === undefined ? "GET" : "POST", body, signal });
    const assert = () => { if (input.signal.aborted || !root.isConnected) throw new DOMException("View closed", "AbortError"); };
    const drafts = pageDraftStore("molis-plugin-page:native-assistant:" + base + ":drafts", assert);
    const reviews = assistantSubtaskReviews({ mountPluginClient, api, work: input.reviews, refresh: () => { void handle.refresh(); } });
    const questions = createSubtaskQuestions({ drafts, text: subtaskText,
      render: (question: AgentPendingQuestion & { html?: string }) => question.html,
      refresh: target => { if (current === target) page.handle?.refresh(); },
      draft: (target, binding, question: AgentPendingQuestion & { shared_draft?: true }) =>
        question.shared_draft ? assistantWorkQuestionDraft(api, target, binding, question) : undefined,
      interaction: (root, options) => input.interaction(root, { references: async (source, query) => {
        const found = await molisWorkRequest<{ candidates: Array<{ kind: string; id: string; label: string; plugin_title: string }> }>(base.replace(/\/assistant$/, "/search/references"), { body: { kinds: source.split(","), query } });
        return { items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) };
      }, ...options }) });
    const kept = assistantSubtaskSource({ api, drafts, page, details(target, binding, view) {
      const { conversation: { child: { child_run }, messages, questions: asked }, part } = view;
      const visible = (prior: string) => {
        if (part?.closed) return false;
        // The two reads can straddle an attempt change. No editor is live until the owner is known. A denied read forgets the target below.
        if (!child_run || part?.unconfirmed) return undefined;
        if (prior === binding) return true;
        // A later round of the same conversation: what was typed for the one before is still there to be read.
        const saved = JSON.parse(prior) as AgentRunRef | null;
        return saved?.session_id === child_run.session_id && messages.some(({ run }) => run.run_id === saved.run_id);
      };
      return [...questions.remember(target, binding, asked, visible), ...reviews.remember(target, binding, view)];
    } });
    const source: SubtaskConversationSource = { ...kept,
      async read(target, signal) {
        const result = await kept.read(target, signal);
        if (result.state === "denied" && !signal.aborted) questions.forget(target);
        return result;
      },
      composer(view) {
        const own = kept.composer(view);
        return { ...own, labels: { ...own.labels, input: t.text("workbench.assistant-board.say", { name: view.title }) } };
      },
    };
    const handle = createSubtaskConversation(root, {
      get labels() { return subtaskConversationLabels(); }, source,
      mountDetail: (...args) => questions.mount(...args) ?? reviews.mount(...args),
      onBack: page.back, onClose: page.close,
    });
    // This is the same composer's root, with the same draft owner. Place it in the input slot so switching tasks cannot leave two active recipients.
    page.input.replaceChildren(root.querySelector<HTMLElement>("[data-subtask-composer]")!);
    // What is read fades out under the bar above it, by the one shared fade and only while something is there.
    const read = root.querySelector<HTMLElement>("[data-subtask-thread]")!;
    read.dataset.overflowFade = "block";
    read.addEventListener("scroll", () => { if (read.scrollTop > 1) read.dataset.more = "start"; else delete read.dataset.more; }, { passive: true, signal });
    let current: string | undefined;
    const release = () => {
      if (!page.handle) return;
      page.handle = undefined;
      unregister(); handle.destroy(); page.input.replaceChildren();
    };
    const unregister = account.page(root, async () => {
      handle.close(); await Promise.all([kept.flush(), questions.flush()]);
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
