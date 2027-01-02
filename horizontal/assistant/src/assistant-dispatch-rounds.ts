import { hostLog } from "@molis-ai/molis-work-host-base";
import { randomUUID } from "node:crypto";
import { askingNobody, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { agentRoundOver, isTerminalAgentPhase, type AgentActionReviewControl, type AgentChosenTaker, type AgentRunRef, type AgentRunView, type AgentSessionRef, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantContextSnapshot, AssistantMaterial, AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { QUESTION_REASK } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentActions, askedNow, PERSON_SAID, tellsOf, withRoundSkillHandles, type AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { ASSISTANT_LOOK_ROLE_ID, ASSISTANT_REPORT_ROLE_ID, ASSISTANT_SCHEDULED_ROLE_ID, assistantRoleOf, SCHEDULED_CONVERSATION, SCHEDULED_GOES_ON, SCHEDULED_HAND_IN, SCHEDULED_HANDS, SCHEDULED_NOT_LET, SCHEDULED_REQUEST, SCHEDULED_UNAVAILABLE } from "./assistant-agent.js";
import { ensureRootWorkGraph } from "./assistant-delegation.js";
import type { AssistantDispatch, AssistantDispatchLinks } from "./assistant-dispatch.js";
import { assistantErrors, controlRefused, delegationError, reaskBusy } from "./assistant-errors.js";
import { carriesPrivateSessionInput, chosenFile, sourceMaterials, stripExternalSessionPersistence, type MethodHandoff } from "./assistant-external-sessions.js";
import { asHanded, chosenAt } from "./assistant-hosted.js";
import { addressesRound, assertRoundToAddress, composeAssistantInput, deliverAssistantInput, inputEvent, inputsOf, pageEventOf, relaysWords, type SendIntent } from "./assistant-inputs.js";
import { assertSendCurrent, assertStoredCharacter, conversationOf, givenWith, ownerOf, recoveryAction, roundGetsSidePanel, roundStartInput, RUNTIME, sessionRef, type AssistantServicePorts, type RoundMaterials } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { byPerson, limited, limitOf, mayUsePanel } from "./assistant-given.js";
import { isLeftOut } from "./assistant-proactive.js";
import { reportOnlyAuthority } from "./assistant-task-reports.js";
import { threadReplyMaterials } from "./assistant-threads.js";
import { assertSubtaskRun } from "./assistant-work-control.js";
import { assistantAgentWork, holdAssistantWorkLifetime, inAssistantWorkEffect } from "./assistant-work-lifetimes.js";

/** A due request or accepted answer may only start its own turn. Neither can steer another run. */
function assertDispatchTarget(latest: Pick<AgentRunView, "ref" | "phase" | "ended_at"> | null | undefined, intent?: SendIntent) {
  if (intent?.folder && ((latest && !agentRoundOver(latest)) || (intent.folderAnswerRun && latest?.ref.run_id !== intent.folderAnswerRun)))
    throw assistantErrors.stale("A folder can only start its own round", { key: "workbench.assistant.error.work-changed" });
  if (intent?.schedule_label && latest && !agentRoundOver(latest))
    throw assistantErrors.busy("Previous round still active", { key: "workbench.assistant-followup.busy" });
  if (intent?.subtask) assertSubtaskRun(intent.subtask.binding, latest, intent.subtask.operation);
  const target = intent?.steer_run_id ?? intent?.only_after;
  if (target && (!latest || latest.ref.run_id !== target || (intent?.only_after && !isTerminalAgentPhase(latest.phase))))
    throw assistantErrors.stale("The addressed run is no longer current", { key: "workbench.assistant-send.run-changed" });
  if (intent?.resume_answer && (!latest || latest.ref.run_id !== intent.resume_answer.run_id || !agentRoundOver(latest)))
    throw assistantErrors.stale("Answer claimed by another round", { key: "workbench.assistant.error.answer-taken" });
  assertRoundToAddress(Boolean(latest), intent);
}

const GOES_ON_NOW = "The user had it go on now";
function opening(intent: SendIntent | undefined, title: string): StoredRound["opening"] {
  if (intent?.schedule_label) return { kind: "scheduled", label: intent.schedule_label };
  const event = pageEventOf(intent);
  if (event) return { kind: "page", event };
  if (intent?.event?.source === "handback") return { kind: "handback", title,
    results: [...intent.event.results], pending: intent.event.pending };
  if (intent?.event?.source === "report") return { kind: "report",
    tasks: intent.event.tasks.map(({ title, outcome, origin, detail }) => ({ title, outcome, origin, detail })) };
  if (intent?.event?.source === "look") return { kind: "look" };
  if (intent?.event?.source === "delegation" && intent.event.person_said?.length) return { kind: "delegation", person_said: intent.event.person_said };
  if (intent?.event?.source === "folder-answer") return { kind: "folder-answer" };
  if (intent?.event?.source === "parked-answer") return { kind: "parked-answer" };
  if (intent?.resume_wait === "subtask-update" || intent?.resume_wait === "arrived") return { kind: intent.resume_wait };
  if (intent?.reask) return { kind: "reask" };
}

/** Stop a round and wait (a bounded while) until it has ended. */
async function stopAndWait(adapter: { control(ref: AgentRunRef, control: { kind: "stop" }): Promise<unknown>; observe(ref: AgentRunRef, listener: (view: Pick<AgentRunView, "phase" | "ended_at">) => void): () => void }, ref: AgentRunRef): Promise<void> {
  await adapter.control(ref, { kind: "stop" }).catch(() => undefined);
  await new Promise<void>(resolve => {
    let done = false, off: (() => void) | undefined;
    const end = () => { if (done) return; done = true; clearTimeout(timer); queueMicrotask(() => off?.()); resolve(); };
    const timer = setTimeout(end, 10_000);
    off = adapter.observe(ref, view => { if (agentRoundOver(view)) end(); });
    if (done) off();
  });
}

type ReportTurnAdapter = Parameters<typeof stopAndWait>[0] & { readSession(ref: AgentSessionRef): Promise<AgentSessionView> };

/**
 * A round that only reports holds read-only authority, so the two never mix: a report is the first round of a conversation opened
 * for it. A person's words never join a running report. The runtime has already frozen its role even if the Host
 * stopped between acceptance and writing the local mark.
 */
export async function reportTurn(adapter: ReportTurnAdapter, ref: AgentSessionRef, session: AgentSessionView, reports: (runId: string) => boolean): Promise<AgentSessionView> {
  const running = session.latest_run && !agentRoundOver(session.latest_run) ? session.latest_run.ref : undefined;
  const role = session.latest_run?.frozen?.role_id;
  if (!running || (role !== ASSISTANT_REPORT_ROLE_ID && role !== ASSISTANT_SCHEDULED_ROLE_ID && role !== ASSISTANT_LOOK_ROLE_ID && !reports(running.run_id))) return session;
  await stopAndWait(adapter, running);
  const after = await adapter.readSession(ref);
  if (after.latest_run && !agentRoundOver(after.latest_run)) throw assistantErrors.state("Report round still active", { key: "workbench.assistant.error.report-running" });
  return after;
}

/** Every action this scope offers to agents, by whether it can run now. The Host re-checks each one at start and at dispatch. */
async function actionTools(authority: AgentStartAuthority): Promise<ReturnType<typeof agentActions>> {
  return authority.actions ? agentActions(await (await authority.actions(RUNTIME)).discover()) : { offered: [], unavailable: [] };
}

export type DispatchResultFn = (work: StoredWork, outcome: AssistantSendResult["outcome"], runId: string, current?: () => boolean, draftCurrent?: () => boolean, quiet?: boolean) => Promise<AssistantSendResult>;

export interface DispatchBaseDeps {
  store: Pick<AssistantStore, "addRound" | "get" | "update" | "relations" | "preferences" | "markTold" | "rounds">;
  ports: AssistantServicePorts;
  actorId: string;
  now: () => Date;
  result: DispatchResultFn;
}

export async function dispatchToExecutor(deps: DispatchBaseDeps & {
  startingRuns: Set<{ work: string; session: string; previous?: string }>;
  executorOf: AssistantDispatch["executorOf"];
}, work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, handoff?: MethodHandoff): Promise<AssistantSendResult> {
  if (intent?.report_only) throw assistantErrors.unsupported("Plugin executor cannot run a report-only round", { key: "common.error.invalid" });
  if (materials.some(item => item.kind === "image")) throw assistantErrors.unsupported("Executor does not accept images", { key: "workbench.assistant.error.executor-images" });
  if (carriesPrivateSessionInput(materials, context)) throw assistantErrors.unsupported("Executor cannot receive turn-only external context", { key: "workbench.assistant.error.executor-private" });
  const skills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
  const told = materials.filter(item => !(item.kind === "method" && item.method?.kind === "skill"));
  const locale = intent?.reply_locale ?? deps.ports.lastLocale?.();
  const assertCurrent = () => {
    requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous");
    assertSendCurrent(stillCurrent);
    handoff?.assertCurrent();
  };
  const page = pageEventOf(intent) ? inputEvent(intent, text) : undefined;
  const resume = intent?.event?.source === "parked-answer" ? intent.event : page?.event;
  let initial: ReturnType<typeof composeAssistantInput> | undefined;
  // A part goes there with the person's words beside the brief, told apart: the brief is the Assistant's.
  const handed = intent?.event?.source === "delegation" && intent.event.person_said?.length ? { source: intent.event.source, person_said: intent.event.person_said } : undefined;
  const openingTask = () => initial ??= composeAssistantInput(resume ? "" : text, told, context, { event: resume ?? handed, roles: intent?.roles });
  // Words a page wrote for the person, or theirs passed on, with nothing else for this executor to be given once: its round shows them as written.
  const relayed = intent?.byHost && intent.id && (!intent.event || relaysWords(intent)) && !intent.schedule_label && !intent.roles?.length && !skills.length && text.trim() ? { key: `send.${intent.id}`, text } : undefined;
  // A part another plugin took begins and is called back in the Assistant's words. An answer to a question there goes on from the round that asked.
  const own_words = intent?.byHost && !resume && text.trim() ? text : undefined;
  const { handed_for } = asHanded(deps.store, work, { host: intent?.byHost === true });
  const executor = await deps.executorOf(work, { pageInstruction: page?.prompt ?? (handed && PERSON_SAID), original: !intent?.byHost ? intent?.original_input : undefined, own_words, relayed, skills,
    roles: intent?.roles?.length ? { start: () => openingTask().delivery, uses: intent.roles.map(item => item.use) } : undefined,
    pieces_of_work: intent?.event?.source === "delegation" && intent.event.asks_nobody ? askingNobody(handed_for) : handed_for, given: work.opened_by ? givenWith(work) : undefined,
    tells: tellsOf(!intent?.byHost),
    control: { beforeEffect: async () => { await beforeStart?.(); assertCurrent(); },
      assert_authority_current: assertCurrent, ...(locale ? { locale } : {}) } });
  // It has had its session since it was handed out (`handedThere`).
  const sessionId = work.executor.kind === "plugin" && work.executor.session_id;
  if (!sessionId) throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  const read = await executor.read(sessionId, 2);
  assertSendCurrent(stillCurrent);
  if (read.recovery) throw assistantErrors.needs_check("Executor session needs reconciliation", { key: "workbench.assistant.error.executor-check" }, { action: uiText.text("workbench.assistant-dispatch.check-executor-s-page") });
  const latest = read.runs.at(-1);
  assertDispatchTarget(latest, intent);
  // What a work hands on, or asks to do more, begins a round of its own: whatever else goes on there is the person's, and is not steered.
  if (latest && !agentRoundOver(latest) && intent?.event?.source === "delegation") throw delegationError("state", "delegateRunning", "The person is at work there", { key: "workbench.agent-host.error.handout-running" });
  if (latest && (!agentRoundOver(latest) || intent?.about || addressesRound(intent))) {
    if (skills.length) throw assistantErrors.invalid("Named skills require a new executor turn", { key: "workbench.assistant.error.skills-next" });
    const outcome = await deliverAssistantInput(latest, text, materials, context, {
      send: async ({ original: _original, ...send }) => {
        assertCurrent();
        const response = await executor.control(sessionId, latest.ref.run_id, { kind: "steer", ...send }).catch(error => {
          if (!controlRefused(error)) intent?.handed?.();
          throw error;
        });
        intent?.handed?.();
        handoff?.accepted(latest.ref.run_id);
        return response.receipt;
      },
    }, intent);
    assertCurrent();
    return deps.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
  }
  const task = openingTask();
  assertCurrent();
  intent?.handed?.();
  const call = { work: work.work_id, session: sessionId, previous: latest?.ref.run_id };
  deps.startingRuns.add(call);
  let runId: string;
  try {
    runId = await executor.start(sessionId, task, skills, intent?.resume_answer).catch(async error => {
      if (intent?.unsent && await executor.read(sessionId, 1).then(now => now.runs.at(-1)?.ref.run_id === latest?.ref.run_id, () => false)) intent.unsent();
      throw error;
    });
    handoff?.accepted(runId);
    assertCurrent();
    if (work.continuation_hold) work = deps.store.update(deps.actorId, work.work_id, null, { continuation_hold: undefined }, false);
    // What came from an external session is that session's: the round keeps that it was there, not what it said.
    const kept = stripExternalSessionPersistence(materials, context);
    deps.store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: runId, executor: "plugin", text, materials: kept.materials, context: kept.context, started_at: deps.now().toISOString(), ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title) });
  } finally {
    deps.startingRuns.delete(call);
  }
  return deps.result(work, "started", runId, stillCurrent, intent?.draftCurrent);
}

export async function dispatchAssistantRound(deps: DispatchBaseDeps & {
  store: Pick<AssistantStore, "addRound" | "get" | "update" | "relations" | "preferences" | "markTold" | "rounds" | "permissionTransitions">;
  starting: Map<string, string>;
  chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>;
  link: AssistantDispatchLinks;
  openSession: (host: AgentHost, work: StoredWork, authority: AgentStartAuthority, role: string, stillHeld: (current: StoredWork) => boolean) => Promise<StoredWork>;
  setAskEachStep: (workId: string, on: unknown) => Promise<void>;
  setDoneWhen: (workId: string, doneWhen: unknown) => Promise<void>;
  inFolder: (work: StoredWork, intent: SendIntent | undefined, writtenBy: StoredRound["written_by"]) => SendIntent | undefined;
}, work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy: StoredRound["written_by"] | undefined, stillCurrent: (() => boolean) | undefined, beforeStart: (() => Promise<void>) | undefined, assertBeforeStart: (() => void) | undefined, intent: SendIntent | undefined, replyLocale: ReturnType<NonNullable<AssistantServicePorts["lastLocale"]>> | undefined, handoff: MethodHandoff): Promise<AssistantSendResult> {
  const { store, ports, actorId, link } = deps;
  assertStoredCharacter(work.character);
  const assertFreshReport = (hasRun = false) => {
    if (intent?.report_only && (hasRun || store.rounds(work.work_id, 1).length))
      throw assistantErrors.state("Report requires an empty report conversation", { key: "common.error.conflict" });
  };
  assertFreshReport();
  const host = await ports.host();
  const adapter = host.adapter(RUNTIME);
  const assertLifetime = intent?.delivery === "after-run" ? undefined : await holdAssistantWorkLifetime(host, work);
  const namedSkills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill"
    ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
  // What goes on from a round the person wanted without automatic Skills is without them too, until they speak again (as a plugin's: `startedLike`).
  const goesOn = intent?.resume_answer?.run_id ?? (intent?.byHost ? intent.continued_from?.run_id ?? intent.goes_on_from?.at(-1) : undefined);
  const autoSkills = intent?.auto_skills !== false && !(goesOn !== undefined && work.session_id && (await adapter.read({ session_id: work.session_id, run_id: goesOn })).frozen.auto_skills === false);
  const files = intent?.byHost || writtenBy ? [] : materials.flatMap(item => {
    const file = chosenFile(item);
    return file ? [structuredClone(file)] : [];
  });
  // A time that came and nobody there: this round and those the Host goes on with from it only read, and hand on to whom the person chose.
  const chosen = chosenAt(store, work, { host: intent?.byHost === true, goes_on_from: intent?.goes_on_from }), only_reads = intent?.report_only || chosen !== undefined;
  const limit = limitOf(work, intent, writtenBy, () => work.delegated_by && link.delegations.parentOf(work));
  if (limit !== work.limited_to) work = store.update(actorId, work.work_id, null, { limited_to: limit }, false);
  const roundAuthority = async () => { const now_so = await ports.authority(work, intent?.byHost ? { source: "host", ...(intent.goes_on_from ? { goes_on_from: intent.goes_on_from } : {}) } : undefined, replyLocale, namedSkills, autoSkills, intent?.connector_categories, { files, materials, context }), authority = limited(now_so, limit); return only_reads ? reportOnlyAuthority(authority, { report: intent?.report, chosen, ...(intent?.event?.source === "look" ? { inside: true, left_out: (id: string) => isLeftOut(store.preferences, actorId, id) } : {}) }) : authority; };
  let base = await roundAuthority();
  const original_input = !intent?.byHost ? intent?.original_input : undefined;
  const stillHeld = (current: StoredWork) => !current.archived && !current.delegated_by?.taken_back_at && current.executor.kind === "assistant" && ownerOf(current) === ownerOf(work);
  // A parked or paused run keeps the authority of the assignment even after its sender's turn ended.
  const assignment = work.delegated_by && !work.delegated_by.taken_back_at
    ? await link.delegations.dispatches.starts.guardRound(conversationOf(work), intent?.subtask?.operation === "continue") : undefined;
  let prepared: RoundMaterials | undefined;
  const assertDispatchCurrent = (purpose?: "stop-record") => {
    assignment?.check(purpose);
    intent?.folder?.assertCurrent();
    requireSynchronous(base.assertBeforeDispatch?.(), "Final authority check must be synchronous");
    const current = store.get(actorId, work.work_id);
    if (!stillHeld(current) || current.session_id !== work.session_id) throw assistantErrors.state("Executor changed before approval", { key: "workbench.assistant.error.approval-owner" });
  };
  const assertStartCurrent = () => {
    assertFreshReport();
    store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
    assertLifetime?.();
    assertDispatchCurrent();
    // Handed-back results are checked until the round that carries them starts. After that they are part of what the round was
    // told: putting the finished sub-task away, or going on with it, is no reason to end its delegating work's reply.
    prepared?.assertResults?.();
    requireSynchronous(base.assertBeforeStart?.(), "Final authority check must be synchronous");
    requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent();
  };
  const startAuthority = () => ({ ...base,
    childSlot: (session: string) => link.delegations.dispatches.helperSlot(conversationOf(work), session, assertDispatchCurrent),
    ...(work.delegated_by ? { beforeDispatch: async () => {
      await link.delegations.slots.enter(work.work_id);
      assertDispatchCurrent();
      return base.beforeDispatch?.();
    } } : {}),
    beforeStart: async () => {
      await base.beforeStart?.(); await beforeStart?.(); assertStartCurrent();
    }, assertBeforeStart: assertStartCurrent, assertBeforeDispatch: assertDispatchCurrent, original_input, ...(replyLocale ? { reply_language: link.replyLanguage(replyLocale) } : {}) });
  let authority = startAuthority();
  const inputEffect = {
    beforeEffect: async () => { await authority.beforeStart?.(); },
    assertCurrent: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous"); },
  };
  const role = only_reads && !work.reply_target ? intent?.event?.source === "look" ? ASSISTANT_LOOK_ROLE_ID : intent?.schedule_label || chosen ? ASSISTANT_SCHEDULED_ROLE_ID : ASSISTANT_REPORT_ROLE_ID : assistantRoleOf(work);
  if (!work.session_id) {
    work = await deps.openSession(host, work, authority, role, stillHeld);
    assertStartCurrent();
    base = await roundAuthority(); authority = startAuthority();
  }
  const { ask_each_step, done_when } = store.get(actorId, work.work_id);
  if (ask_each_step) await deps.setAskEachStep(work.work_id, true);
  if (done_when) await deps.setDoneWhen(work.work_id, done_when);
  const quiet = store.get(actorId, work.work_id).remembering;
  if (quiet) link.keepRemembering(work.work_id, quiet);
  assertSendCurrent(stillCurrent);
  const snapshot = await adapter.readSession(sessionRef(work));
  assertFreshReport(Boolean(snapshot.latest_run));
  // Finishing a setup cannot stop a report another window has since started.
  const session = intent?.only_after ? snapshot : await reportTurn(adapter, sessionRef(work), snapshot, runId => store.rounds(work.work_id, 1).some(round => round.run_id === runId && round.report_only));
  if (session.recovery) throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: recoveryAction([session.latest_run && await adapter.read(session.latest_run.ref).catch(() => null)]) });
  assertSendCurrent(stillCurrent);
  const latest = session.latest_run;
  assertDispatchTarget(latest, intent);
  // Starting a round takes the queue. An automatic follow-up needs to know it is empty.
  if (intent?.only_after && (session.queued_inputs?.length !== 0 || session.unsettled_write || session.unsettled_below || session.checkpoint_busy))
    throw assistantErrors.stale("The conversation has pending work", { key: "workbench.assistant-send.run-changed" });
  // A round that ended on a write nobody knows the outcome of is over: the person is heard, and only writing waits for their word on it.
  if (latest && (!agentRoundOver(latest) || intent?.about || addressesRound(intent))) {
    if (latest.phase === "reconcile-required" && !agentRoundOver(latest)) throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: readWorkbenchText("workbench.assistant.error.check-work") });
    if (intent?.reask) throw reaskBusy();
    const outcome = await deliverAssistantInput(latest, text, materials, context, {
      send: async input => {
        await authority.beforeStart?.();
        const assertCurrent = () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent(); };
        assertCurrent();
        intent?.handed?.();
        const receipt = await inputsOf(adapter).send(latest.ref, input, assertCurrent).catch(error => { if (controlRefused(error)) intent?.unsent?.(); throw error; });
        handoff.accepted(latest.ref.run_id); return receipt;
      },
      beforeSteer: () => { if (materials.some(item => item.kind === "image")) throw assistantErrors.state("Images require a new turn", { key: isTerminalAgentPhase(latest.phase) ? "workbench.assistant.error.image-resend" : "workbench.assistant.error.image-next" }); } }, { ...intent, original_input });
    return deps.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
  }
  // Only a round that starts now takes it: words for a round under way go to that round as they always did.
  intent = deps.inFolder(work, intent, writtenBy);
  return startFreshAssistantRound({
    store, ports, actorId, now: deps.now,
    starting: deps.starting, chosenMemory: deps.chosenMemory,
    prepared: ready => { prepared = ready; }, accepted: () => assignment?.accepted(),
    link, host, adapter, role, chosen, autoSkills, original_input, inputEffect, handoff,
    refreshAuthority: async () => { base = await roundAuthority(); authority = startAuthority(); return authority; },
    result: deps.result,
  }, work, text, materials, context, writtenBy, stillCurrent, intent);
}

async function startFreshAssistantRound(deps: DispatchBaseDeps & {
  starting: Map<string, string>;
  chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>;
  link: AssistantDispatchLinks;
  host: AgentHost;
  adapter: ReturnType<AgentHost["adapter"]>;
  role: string;
  /** Whom a round nobody is there for may hand work to (`chosenAt`). */
  chosen: AgentChosenTaker | undefined;
  autoSkills: boolean;
  original_input: SendIntent["original_input"];
  inputEffect: AgentActionReviewControl;
  handoff: MethodHandoff;
  refreshAuthority: () => Promise<AgentStartAuthority>;
  /** The final start check also covers the results these materials hand back. */
  prepared(materials: RoundMaterials): void;
  /** The runtime took the round: an explicit new Send to a delegated work adopts its fresh grant. */
  accepted(): void | Promise<void>;
}, work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent): Promise<AssistantSendResult> {
  const { store, actorId, now, starting, chosenMemory, link, host, adapter, role, chosen, autoSkills, original_input, inputEffect, handoff } = deps;
  const clearPending = () => { chosenMemory.delete(work.work_id); starting.delete(work.work_id); };
  // What waited as the person spoke: their words may take up what it was for.
  const waiting = intent?.byHost && !intent.only_after ? intent.goes_on_from ?? [] : await link.continuations.waiting(work);
  if (intent?.only_after && waiting.length)
    throw assistantErrors.stale("The conversation is waiting for a reply", { key: "workbench.assistant-send.run-changed" });
  // The person has it go on now: that wait is over as the round begins, which is told of it. It stands until the runtime has the round, so that one that cannot begin loses them nothing.
  const gives_up = intent?.gives_up_wait, named = gives_up === undefined ? undefined : (await link.continuations.waits(work)).find(({ wait }) => wait.wait_id === gives_up);
  const over = intent?.byHost && !named ? [] : [...await link.continuations.heard(work, inputEffect, gives_up), ...(named ? [{ ...named, wait: { ...named.wait, ...(named.wait.state === "waiting" ? { state: "cancelled" as const } : {}), note: GOES_ON_NOW } }] : [])];
  if (writtenBy) starting.delete(work.work_id); else starting.set(work.work_id, text);
  chosenMemory.delete(work.work_id);
  let prepared: RoundMaterials | undefined, dispatchHanded = false, handle: Awaited<ReturnType<AgentHost["start"]>>;
  const startedAt = now().toISOString();
  try {
    if (!work.reply_target) await link.memoryForRound(work, context, waiting.length || !intent?.byHost && !writtenBy ? waiting : undefined);
    // Build the round's tools from the same frozen recipe that its materials and Runtime receive.
    let authority = await deps.refreshAuthority();
    const { offered, unavailable } = await actionTools(authority);
    if (!work.thread_round) materials = sourceMaterials(materials);
    const ready: RoundMaterials = await (work.thread_round ? threadReplyMaterials(work.thread_round) : link.roundMaterials(work, materials, context, offered, unavailable, { open: (await link.continuations.waits(work)).filter(({ wait }) => wait.wait_id !== gives_up), over, here: !intent?.byHost || intent.given !== undefined || byPerson(intent, writtenBy) }, autoSkills, intent?.bindings, intent?.folder?.folder ?? (intent?.no_folder ? { unavailable: intent.no_folder.default ? "the default folder" : intent.no_folder.name } : undefined), intent?.hand_to, chosen?.plugin_id));
    prepared = ready;
    deps.prepared(ready);
    authority = { ...authority, ...(ready.earlierText ? { readHeldText: ready.earlierText } : {}), ...(ready.sourceStands ? { sourceStands: ready.sourceStands } : {}) };
    const knowledge = ready.knowledgeDispatch;
    if (knowledge) {
      const original = authority.beforeDispatch;
      authority = { ...authority, disposeDispatch: knowledge.dispose, beforeDispatch: async () => {
        const callerFence = await original?.();
        const sourceFence = await knowledge.beforeDispatch();
        return () => { requireSynchronous(callerFence?.(), "Final dispatch check must be synchronous"); requireSynchronous(sourceFence(), "Material dispatch check must be synchronous"); };
      } };
    }
    if (ready.skillHandles?.size && authority.actions) {
      const originalActions = authority.actions, handles = ready.skillHandles, parentSessionId = work.session_id;
      authority = { ...authority, actions: async (runtimeId, round) => {
        const client = await originalActions(runtimeId, round), session = round?.session;
        // Child subagent sessions never inherit the parent round's ephemeral skill handles (S-skill-delegation).
        if (!session || session.session_id !== parentSessionId) return client;
        return withRoundSkillHandles(client, handles);
      } };
    }
    if (!work.delegated_by && work.session_id) work = await inAssistantWorkEffect(adapter, inputEffect, () => ensureRootWorkGraph(adapter.collaboration?.boards, store, actorId, work, inputEffect.assertCurrent));
    handle = await link.delegations.dispatches.placeRound(conversationOf(work), inputEffect, async () => {
      assertSendCurrent(stillCurrent);
      dispatchHanded = true;
      const whole = (!intent?.report_only || chosen) && host.workLifetimes?.(RUNTIME) ? assistantAgentWork(work) : undefined;
      // The work is the conversation's, whichever narrower role this one round runs as.
      const agentWork = whole && chosen ? { ...whole, round_role_id: role } : whole;
      const event = inputEvent(intent, text);
      const directives = [...ready.instructions ?? []];
      // What a round is held to goes with its own rules and is gone with it: a report only reads, and the person's next round does not. What to
      // do with a task the Host wrote stands with that task.
      if (event && intent?.report_only) directives.push(event.prompt);
      if (intent?.schedule_label) directives.push(...!intent.report_only ? [SCHEDULED_REQUEST] : intent.report ? [SCHEDULED_HAND_IN] : chosen ? [SCHEDULED_HANDS] : [SCHEDULED_CONVERSATION, ...intent.not_handed ? [intent.not_handed === "not-let" ? SCHEDULED_NOT_LET : SCHEDULED_UNAVAILABLE] : []]);
      else if (chosen) directives.push(SCHEDULED_GOES_ON);
      const task = intent?.reask ? { text: QUESTION_REASK.task } : event ? fencedMaterialText(event.event, "EVENT_" + randomUUID()) : { text };
      const started = await host.start(RUNTIME, roundStartInput(work, { directory: intent?.folder?.directory, actor_id: actorId, session: sessionRef(work), role_id: role, task, reask: intent?.reask, text_materials: ready.materials, materials, original_input, continued_from: intent?.continued_from, resume_answer: intent?.resume_answer,
        ...(!autoSkills ? { auto_skills: false as const } : {}),
        ...((intent?.subtask || intent?.parent_answer) && intent.resume_answer ? { queued: [intent.resume_answer.queued_input_id] }
          : intent?.event?.source === "delegation" || intent?.event?.source === "handback" || intent?.resume_wait && !intent.persons_part ? { queued: "leave" as const } : {}),
        ...(intent?.report_only ? { report_only: true as const } : {}) }),
        { ...authority, ...intent?.folder?.authority, ...(agentWork ? { work: agentWork } : {}), ...(intent?.report_only && !intent.schedule_label ? { startedBy: "telling" as const } : {}), ...(roundGetsSidePanel(work, intent?.report_only || chosen !== undefined) ? { sidePanel: () => mayUsePanel(work.limited_to, deps.ports.surfaces?.() ?? []) } : {}),
          ...(ready.handedBack ? { delivered_questions: askedNow(ready.handedBack) } : {}),
          round_instructions: directives, ...(event && !intent?.report_only ? { task_instruction: event.prompt } : {}), prompt_materials: work.thread_round ? undefined : intent?.roles,
          handing: () => intent?.handed?.() });
      handoff.accepted(started.ref.run_id); return started;
    });
  } catch (error) {
    if (!dispatchHanded) prepared?.knowledgeDispatch?.dispose();
    clearPending();
    throw error;
  }
  try { await inputEffect.beforeEffect(); inputEffect.assertCurrent(); }
  catch (error) {
    clearPending();
    try { await adapter.control(handle.ref, { kind: "cancel" }); } catch (failure) { throw new AggregateError([error, failure], "Accepted stop still needs reconciliation"); }
    // Nobody watches this run: it never became a round. The place it took goes back here.
    if (work.delegated_by) link.delegations.slots.forget(work.work_id);
    throw error;
  }
  await deps.accepted();
  // Where it cannot be given up just then, it still stands and shows as it does: the round is the person's all the same.
  if (named) await link.continuations.withdraw(work, GOES_ON_NOW, inputEffect, ({ wait }) => wait.wait_id === gives_up, true).catch(error => hostLog.warn("assistant", "wait_not_given_up", error, { work_id: work.work_id }));
  const persisted = stripExternalSessionPersistence(materials, context);
  store.markTold(actorId, work.work_id, prepared.told);
  store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: handle.ref.run_id, ...(intent?.folder ? { folder: intent.folder.folder } : intent?.no_folder ? { no_folder: intent.no_folder } : {}), ...prepared.receipts,
    text, ...(intent?.hand_to ? { hand_to: intent.hand_to } : {}), materials: persisted.materials, context: persisted.context, started_at: startedAt, ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title), ...(intent?.report_only ? { report_only: true as const } : {}), ...(waiting.length ? { goes_on_from: { rounds: waiting, ...(intent?.byHost ? {} : { said: true as const }) } } : {}), ...(work.character ? { character: { ...work.character } } : {}) });
  // Told only once the round is the work's: until then what came back is still to be handed over.
  try { if (prepared.handedBack && work.session_id) await adapter.collaboration?.boards?.handouts.tell(work.session_id, { delivered: prepared.handedBack.delivered, unread: prepared.handedBack.unread, run_id: handle.ref.run_id, ...(prepared.handedBack.read ? { read: prepared.handedBack.read } : {}) }); }
  finally { clearPending(); link.continuations.watch(work, handle.ref); }
  return deps.result(work, "started", handle.ref.run_id, stillCurrent, intent?.draftCurrent, intent?.event?.source === "report");
}
