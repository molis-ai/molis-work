import { readWorkbenchText, readWorkbenchRef } from "@molis-ai/molis-work-host-base";
import { assistantChildActivity, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryChange } from "@molis-ai/molis-work-contracts/services/memory";
import { pendingAssistantControl, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantStore } from "./assistant-store.js";
import { assistantWorkEnding } from "./assistant-work-permissions.js";
import { assistantSessionLifecycleProblem } from "./assistant-session-lifecycle.js";
import { handoffChecks } from "./assistant-handoff.js";
import { assistantFailureWords } from "./assistant-error.js";
import { stateOf } from "./assistant-present.js";
import { cardView } from "./assistant-card-view.js";
import type { AssistantWorkReads, AssistantRunSource } from "./assistant-work-reads.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantUsageStats } from "./assistant-budget.js";
import type { AssistantOffers } from "./assistant-offers.js";
import type { AssistantNotices } from "./assistant-notices.js";
import type { AssistantRound, AssistantWork, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { StoredWork } from "./assistant-store.js";
import { characterSelectionView } from "./assistant-characters.js";

/** The fields `T` may leave out. */
type OptionalOf<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T];

/**
 * A work as the person sees it: the `AssistantWork` contract's fields, each taken by name from what is stored. Whatever
 * else a stored body holds (the host's own bookkeeping, or a key an older version wrote) never reaches the view.
 * Both halves name every field the contract has, so a field the contract gains and this leaves out does not compile.
 */
export function workView(work: StoredWork, state: AssistantWorkState, delegated_by: AssistantWork["delegated_by"]): AssistantWork {
  const origin = work.report && work.origin
    ? { ...work.origin, title: readWorkbenchText("workbench.assistant-notice.report-origin") } : work.origin;
  const view: AssistantWork = {
    work_id: work.work_id, executor: work.executor, revision: work.revision, title: work.title, scope: work.scope, origin, state,
    session_id: work.session_id, draft: work.draft, draft_revision: work.draft_revision, created_at: work.created_at, updated_at: work.updated_at, archived: work.archived,
  };
  const optional: { [K in OptionalOf<AssistantWork>]-?: AssistantWork[K] | undefined } = {
    pending_control: pendingAssistantControl(work, state),
    reply_target: work.reply_target, scope_title: work.scope_title, delegated_by, ask_each_step: work.ask_each_step,
    character: undefined, character_selection_required: undefined, ...characterSelectionView(work.character, work.executor),
    work_item_id: work.work_item_id, serves: work.serves, line_event: work.line_event,
  };
  // An optional field is in the view only when the work has it.
  for (const key of Object.keys(optional) as Array<keyof typeof optional>) if (optional[key] !== undefined) Object.assign(view, { [key]: optional[key] });
  return view;
}

/** The model a round really ran on, from the run's own frozen start and switch (specs/visual-ui-experience VUX-11); none without a run. */
export function roundModel(run: AgentRunView | undefined): Pick<AssistantRound, "model"> {
  if (!run?.frozen?.model_id) return {};
  const { model_id, model_context } = run.frozen, now = run.model_switch?.now;
  return { model: { model_id, ...(now && now !== model_id ? { now } : {}), ...(model_context ? { window_tokens: model_context.window_tokens } : {}) } };
}

type WorkViewLinks = {
  reads: Pick<AssistantWorkReads, "named" | "assistantPart" | "executorPart" | "publicWork" | "workObjectPage">;
  dispatcher: Pick<AssistantDispatch, "carried" | "settleUnsent">;
  continuations: Pick<AssistantContinuations, "state">;
  delegations: Pick<AssistantDelegations, "parts" | "questions">;
  sdkSubtasks: Pick<AssistantSdkSubtasks, "list">;
  followUps: Pick<AssistantFollowUps<StoredWork>, "list" | "claim">;
  jobs: Pick<AssistantJobs, "views">;
  memory: Pick<AssistantMemoryBridge, "memoryCandidates" | "memoryTrail">;
  usage: Pick<AssistantUsageStats, "forWork">;
  offers: Pick<AssistantOffers, "sweep">;
};

export async function listWorkViews(works: readonly StoredWork[], ports: AssistantServicePorts, reads: Pick<AssistantWorkReads, "stateFor" | "publicWork" | "named">, notices: Pick<AssistantNotices, "notice">): Promise<AssistantWork[]> {
    if (!works.length) return [];
    const host = await ports.host();
    return Promise.all(works.map(async work => {
      const state = await reads.stateFor(host, work);
      notices.notice(work, state);
      return reads.publicWork(await reads.named(work), state);
    }));
  }

/** A live connection's last authorised object page remains valid through pure
 * display updates. Invalidate on a new round, a completed write or a final receipt. */
export interface WorkSnapshotOptions {
  capture(source: AssistantRunSource): void;
  objects?: Pick<AssistantWorkView, "objects" | "objects_next_cursor">;
}
export async function readWorkView(workId: string, store: AssistantStore, ports: AssistantServicePorts, actorId: string, link: WorkViewLinks, stream?: WorkSnapshotOptions): Promise<AssistantWorkView> {
    const work = await link.reads.named(store.get(actorId, workId));
    // Suggestions whose moment has passed are put away while the rest of the view is read (B-08), and before its cards are listed.
    const swept = link.offers.sweep(work).then(() => null, (error: unknown) => ({ error }));
    // One work, whoever ran each round: the Assistant's own session, and the executor's session it carries or handed to.
    const assistant = work.session_id ? await link.reads.assistantPart(work, undefined, stream?.capture) : null;
    const carried = await link.dispatcher.carried(work).catch(() => null);
    const plugin = carried ? await link.reads.executorPart(work, carried) : null;
    // History spans handovers. Only the current executor receives a withdrawal.
    const queue = (work.executor.kind === "plugin" ? plugin : assistant)?.queued_inputs;
    const rounds = link.dispatcher.settleUnsent(work, [...(assistant?.rounds ?? []), ...(plugin?.rounds ?? [])].sort((a, b) => a.started_at.localeCompare(b.started_at)));
    const latest = rounds.at(-1);
    const problem = await assistantSessionLifecycleProblem(ports, work) ?? assistant?.problem ?? plugin?.problem;
    const phase = plugin?.starting ? "starting" : latest && latest.phase !== "unknown" ? latest.phase : latest ? null : undefined;
    const state = plugin?.unreadable && work.executor.kind === "plugin" ? "unreadable"
      : await link.continuations.state(work, stateOf(phase, Boolean(assistant?.recovery || plugin?.recovery)));
    const shown: StoredWork = work.executor.kind === "plugin" && plugin?.mode ? { ...work, executor: { ...work.executor, mode: plugin.mode } } : work;
    // Its task board: the sub-tasks it handed out, each as its own work.
    const delegated = await link.delegations.parts(work);
    const sdk_subtasks = work.session_id ? await readChildList(link.sdkSubtasks, work.work_id) : undefined;
    const mayAsk = sdk_subtasks && "children" in sdk_subtasks && sdk_subtasks.children.some(child =>
      !child.queued && (child.state === "running" || child.state === "reconcile-required"));
    if (latest?.phase === "completed" && (mayAsk || state === "waiting-input" || delegated.some(child => child.state === "waiting-input" || child.state === "needs-check"))) {
      const questions = await link.delegations.questions(work, latest.started_at);
      if (questions.length) latest.awaiting_input = [...latest.awaiting_input, ...questions];
    }
    if (sdk_subtasks && "children" in sdk_subtasks) {
      for (const round of rounds) round.activity = assistantChildActivity(round, sdk_subtasks.children);
    }
    const scheduled = link.followUps.list(work.work_id);
    const claim = scheduled.length ? await link.followUps.claim() : null;
    const unsettled = store.unsettled(actorId, work.work_id, true).map(({ action: _action, failure, ...view }) =>
      failure ? { ...view, detail: readWorkbenchRef(failure) } : view);
    const jobs = await link.jobs.views(work);
    const undoable = store.undos(actorId, work.work_id).slice(-10).map(({ work_id: _work, action: _action, reference, input: _input, told: _told, failure, ...view }) =>
      ({ ...view, capability_id: reference.capability_id, ...(failure ? { detail: readWorkbenchRef(failure) } : {}) }));
    const memory_candidates = await link.memory.memoryCandidates(work.work_id).catch(() => null);
    const { changes: memory_changes } = await link.memory.memoryTrail(work, rounds, store.rounds(work.work_id), assistant?.memory ?? new Map()).catch(() => ({ changes: [] as MemoryChange[] }));
    const usage = work.executor.kind === "plugin" ? null : await link.usage.forWork(work).catch(() => null);
    const sweepFailed = await swept;
    if (sweepFailed) throw sweepFailed.error;
    const objects = stream?.objects ? { items: stream.objects.objects, next_cursor: stream.objects.objects_next_cursor } : await link.reads.workObjectPage(work, {});
    // Use the same lifetime receipt as archive, including after a reload or a grant in another window.
    // An unreadable receipt cannot prove the ending, so keep the work view readable (needs-check).
    const owner = !work.archived && work.executor.kind === "assistant" && !work.reply_target && !work.delegated_by?.taken_back_at
      ? (work.session_id ? await ports.host() : await ports.hostForDraftPermissions?.()) : undefined;
    const grant = owner ? await assistantWorkEnding(owner, work)?.read().catch(() => null) : null;
    return { ...(grant?.lifecycle === "ended" && grant.ended_reason === "archived" ? { archived_permission_ended: true } : {}),
      ...(assistant?.withdrawn_reviews ? { withdrawn_reviews: assistant.withdrawn_reviews } : {}),
      ...(shown.handoff ? { handoff: shown.handoff.facts,
        ...(shown.handoff.checks.length ? { handoff_checks: await handoffChecks(shown, await ports.host()) } : {}),
        ...(shown.handoff.facts.some(item => item.kind === "approval") ? { handoff_source: shown.handoff.source } : {}) } : {}), work: link.reads.publicWork(shown, state), ...(sdk_subtasks ? { sdk_subtasks } : {}), rounds, ...(assistant?.earlier_rounds ? { earlier_rounds: assistant.earlier_rounds } : {}), reviews: [...(assistant?.reviews ?? []), ...(plugin?.reviews ?? [])],
      cards: store.cards(work.work_id).map(card => cardView(card)), objects: [...objects.items], ...(objects.next_cursor ? { objects_next_cursor: objects.next_cursor } : {}), ...(delegated.length ? { delegated } : {}),
      ...(scheduled.length ? { scheduled } : {}), ...(claim ? { schedule_survives_close: claim.survives_window_close } : {}), ...(unsettled.length ? { unsettled } : {}), ...(jobs.length ? { jobs } : {}), ...(undoable.length ? { undoable } : {}), ...(memory_candidates === null || memory_candidates.length ? { memory_candidates } : {}), ...(memory_changes.length ? { memory_changes } : {}),
      ...(usage?.rounds ? { usage } : {}), ...(problem ? { problem } : {}),
      ...(queue ? { queued_inputs: queue } : {}) };
  }

export const readChildList = (source: Pick<AssistantSdkSubtasks, "list">, workId: string) =>
  source.list(workId).then(children => ({ children }), error => ({ error: assistantFailureWords(error) }));
