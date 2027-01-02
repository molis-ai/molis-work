import { subtaskOver } from "./prologue-round-over.js";
import { observeChildSlot } from "./prologue-round-children.js";
import { prepareToolClauses, type ActionLabels } from "./prologue-round-setup.js";
import { modelReceipts, roundChecks } from "./prologue-round-setup.js";
import { aroundSummaries, createPrologueCompactor } from "./prologue-round-lifecycle.js";
import type { ChildPromptDispatch } from "../model-dispatch.js";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { appliedSupplements, runControls, steerNotice } from "./prologue-subagents.js";
import { MEMORY_TOOLS } from "../gateway-prompts.js";
import { CHILD_MEMORY, CHILD_RETRY, PARKED_ANSWER, ROLE_POINTER, SUBTASK_STOPPED, hostNote } from "../run-prompts.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import { modelIdleMsOf, pushUniqueReceipt } from "./prologue-common.js";
import { isTerminalEventType, type SessionOpeningReader, type SubagentHandle } from "@prologue/sdk";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { attemptEnded, personalContinuationOpenings } from "./prologue-session-index.js";
import { bindChildGateway, childPromptDelivery, childRoleRestorer, childTail } from "./prologue-round-children.js";
import { rolePromptReader } from "./prologue-model-switch.js";
import { sayStopping, stopControl } from "./prologue-common.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { bindOpenWork, type PrologueWork } from "./prologue-work-lifetimes.js";
import { SUBTASK_AUTHORITY_KEYS, subagentAuthorityProblem } from "./prologue-subagents.js";
import { answerPending, readPendingQuestion, childQuestionScope } from "./prologue-questions.js";
import { realpath } from "node:fs/promises";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { watchSourceLinks } from "./prologue-source-links.js";
import { runModelParams } from "./prologue-common.js";
import { createPrologueSubagents, childGrant, SUBAGENT_DEFAULT_MAX_ATTEMPTS, type PrologueSubagentHooks } from "./prologue-subagents.js";
import type { PrologueRuntimePort } from "./prologue.js";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
import { agentErrors } from "../errors.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { sameRef, type DispatchControl, type DispatchGuard } from "./prologue-node-kit.js";
import { sameSessionOwner, type ChildAttemptOpening, type SessionIndex } from "./prologue-session-index.js";
import type { PortDeps } from "./prologue-node-port.js";
import { worksInFolder } from "../tool-catalog.js";

/** Going on with a subtask after its first attempt: whose directory and grant it still holds, how its next attempt opens, and the port that lists, asks and stops subtasks. */

/** A child works in its original parent's directory. The Host gives none a directory of its own, so one the SDK has bound to another is refused. */
function continuationDirectory(child: SubagentHandle, parent: SessionIndex["attempts"][number]): string | undefined {
  if (!child.root) return undefined;
  const atDispatch = sameRef(child.attempts?.[0] ?? child.run, child.run);
  if (!child.workspace && parent.root_ref && parent.frozen.directory?.realpath_verified && (!atDispatch || sameRef(child.root, parent.root_ref))) {
    return parent.frozen.directory.canonical_path;
  }
  throw agentErrors.directory_unauthorized("Cannot verify the subtask directory grant", { key: "workbench.prologue.error.subtask-folder" });
}

async function assertContinuationDirectory(deps: PortDeps, owner: SessionIndex["owner"], directory: string): Promise<void> {
  const authorized = deps.options.checks?.directoryAuthorized;
  if (await realpath(directory).catch(() => undefined) !== directory || (authorized && !await authorized(owner.project_id, directory))) {
    throw agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
  }
}

async function renewContinuationDirectory(deps: PortDeps, directory: string, posture: "workspace-write" | "read-only") {
  try {
    const grant = await deps.host.authorizeRoot({ path: directory, requireCanonical: true });
    return await deps.runtime.workspace.adopt(grant, { posture });
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ROOT_PATH_DENIED" || error.code === "ROOT_NOT_FOUND")) {
      throw agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
    }
    throw error;
  }
}

/** Rechecks the original child directory and MCP grants for every new dispatch. */
function continuationGrantGuard(deps: PortDeps, parentRun: AgentRunRef, owner: SessionIndex["owner"], parentAttempt: SessionIndex["attempts"][number], directory: string | undefined, directoryProof?: ReviewDecisionControl): DispatchGuard {
  return async () => {
    const latestParent = await deps.index.read(parentRun.session_id);
    if (!latestParent || !sameSessionOwner(latestParent.owner, owner)) throw agentErrors.session_unknown("Cannot continue a subtask without its parent session", { key: "workbench.prologue.error.parent-missing" });
    if (directoryProof) await directoryProof.beforeEffect();
    else if (directory) await assertContinuationDirectory(deps, owner, directory);
    await deps.mcpLibrary.validate(owner, parentAttempt.frozen.mcp_tools ?? []);
    await deps.mcpLibrary.validateSources(owner, parentAttempt.frozen.mcp_sources ?? []);
    return directoryProof?.assertCurrent;
  };
}

function continuationAuthority(deps: PortDeps, input: Pick<Parameters<NonNullable<PrologueSubagentHooks["continueChild"]>>[0], "parentRun" | "execution">,
  role: NonNullable<SessionIndex["attempts"][number]["subagent_roles"]>[number][1],
  work: PrologueWork | undefined, fallbackGuard: DispatchGuard, session: string) {
  const { state } = deps, { parentRun, execution } = input;
  let stopped = false;
  const policies = new Map<string, () => void>();
  const assertCurrent = () => {
    if (stopped) throw agentErrors.capability_unavailable("Original subtask run ended", { key: "workbench.prologue.error.round-ended" });
    work?.assertCurrent();
    for (const check of policies.values()) check();
    requireSynchronous(execution?.assertBeforeDispatch?.()); execution?.assertSubagent?.(role);
  };
  let releaseBinding!: () => void, refuseBinding!: (reason: unknown) => void;
  const bound = { promise: new Promise<void>((resolve, reject) => { releaseBinding = resolve; refuseBinding = reject; }),
    resolve: () => releaseBinding(), reject: (reason: unknown) => refuseBinding(reason) };
  void bound.promise.catch(() => undefined);
  const prepare = async () => {
    assertCurrent();
    const assertGrant = await fallbackGuard();
    const original = await state.dispatchChecks.get(parentRun.run_id)?.();
    const current = await execution?.beforeDispatch?.();
    execution?.assertSubagent?.(role);
    return () => { original?.(); current?.(); assertGrant?.(); assertCurrent(); };
  };
  // The SDK recalls while preparing the attempt. Its actual run dispatch must also wait for the new run id to be bound.
  const guard = async () => {
    await bound.promise;
    assertCurrent();
    const slot = await state.childSlots.get(session)?.enter();
    const fence = await prepare();
    return () => { slot?.(); fence(); };
  };
  const control: DispatchControl = {
    assertCurrent,
    prepareDispatch: guard,
    beforeEffect: async () => { const fence = await guard(); requireSynchronous(fence?.()); assertCurrent(); },
  };
  return { assertCurrent, control, bound, prepare, stopping: () => stopped,
    finish: () => { stopped = true; work?.release(); },
    usePolicy: (id: string, check: () => void) => { policies.set(id, check); },
  };
}

type ChildContinuation = Parameters<NonNullable<PrologueSubagentHooks["continueChild"]>>[0];

async function holdRenewalDirectory(deps: PortDeps, projectId: string, directory: string): Promise<ReviewDecisionControl> {
  const refuse = () => agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
  const proof = await deps.options.checks?.holdWorkspaceDirectory?.(projectId, directory).catch(() => undefined);
  if (!proof) throw refuse();
  return {
    beforeEffect: async () => { try { await proof.beforeEffect(); } catch { throw refuse(); } },
    assertCurrent: () => { try { requireSynchronous(proof.assertCurrent()); } catch { throw refuse(); } },
  };
}

async function prepareContinuationWorkspace(deps: PortDeps, { child, parentRun, actorId }: ChildContinuation,
  parent: SessionIndex, attempt: SessionIndex["attempts"][number], role: NonNullable<SessionIndex["attempts"][number]["subagent_roles"]>[number][1]) {
  const childIndex = await deps.index.read(child.session.id);
  const baseFrozen = childIndex?.attempts[0]?.frozen;
  const directory = continuationDirectory(child, attempt);
  // A child with no tool that works in a folder takes nothing from it, so it goes on also when its parent's folder is no longer the project's.
  const held = role.host_tools.some(worksInFolder) ? directory : undefined;
  if (childIndex && (!sameRef(childIndex.ref, child.session) || !sameSessionOwner(childIndex.owner, parent.owner)
      || childIndex.parent_run?.session_id !== parentRun.session_id || childIndex.parent_run.run_id !== parentRun.run_id
      || held !== undefined && held !== baseFrozen?.directory?.canonical_path)) {
    throw agentErrors.directory_unauthorized("Cannot verify subtask ownership or workspace", { key: "common.error.invalid" });
  }
  const currentRoot = child.root && deps.runtime.workspace.get(child.root);
  const renew = child.root !== undefined && !sameRef(currentRoot?.ref, child.root);
  if (renew && (!directory || actorId !== parent.owner.actor_id)) throw agentErrors.directory_unauthorized("Caller cannot renew the subtask directory grant", { key: "workbench.prologue.error.folder-renewal" });
  const directoryProof = renew ? await holdRenewalDirectory(deps, parent.owner.project_id, directory!) : undefined;
  if (held && !directoryProof) await assertContinuationDirectory(deps, parent.owner, held);
  const writes = role.execution === "operate" || role.execution === "text-edit";
  const canWrite = child.envelope?.sandbox === "workspace-write" || child.envelope?.sandbox === "danger-full-access";
  const renewed = renew ? await renewContinuationDirectory(deps, directory!, writes && canWrite ? "workspace-write" : "read-only") : undefined;
  return { childIndex, baseFrozen, directory: held, directoryProof, rootRef: renewed?.ref ?? currentRoot?.ref, renewedRoot: renewed ? { previous: child.root!, current: renewed.ref } : undefined };
}

function childAttempt({ queued, text, source, baseTask, attemptNumber, reason, reservation }: ChildContinuation,
  dispatch?: ReturnType<ChildPromptDispatch>): { opening: ChildAttemptOpening; directive?: string } {
  if (reservation) return { opening: { kind: "dispatch", text: baseTask } };
  if (queued) {
    dispatch?.select(PARKED_ANSWER);
    return { opening: { kind: "resume-answer", text: "", source }, directive: PARKED_ANSWER.body };
  }
  if (text !== undefined) return { opening: { kind: "continue", text, source } };
  const feedback = reason?.trim();
  const evidence = fencedMaterialText({ source: "subagent-retry", cause: source, ...(feedback ? { reason: feedback } : {}) });
  const task = joinMaterialText(baseTask, "\n\n", evidence);
  dispatch?.select(CHILD_RETRY);
  const notice = dispatch?.select(MATERIALS_NOTICE);
  if (dispatch && notice) for (const at of task.material_notice_offsets ?? []) dispatch.tagMaterial(null, at, at + MATERIALS_NOTICE.body.length, notice);
  return {
    opening: { kind: "retry", text: task.text, source, ...(feedback ? { reason: feedback } : {}), task_spans: dispatch?.taskSpans },
    directive: fillPrompt(CHILD_RETRY.body, { attempt: attemptNumber }),
  };
}

function continuationOpening(child: SubagentHandle, baseTask: string, retryTasks: Readonly<Record<string, ChildAttemptOpening>> | undefined,
  dispatch?: ReturnType<ChildPromptDispatch>): SessionOpeningReader {
  const firstRunId = (child.attempts?.[0] ?? child.run).id;
  const original = { ...retryTasks };
  return async ({ sessionRef, runRef }) => {
    if (!sameRef(sessionRef, child.session) || runRef.kind !== "run" || runRef.revision !== 1) return { status: "unavailable" };
    if (runRef.id === firstRunId) return { status: "original", user: [baseTask] };
    const priorTask = original[runRef.id];
    if (typeof priorTask?.text !== "string") return { status: "unavailable" };
    dispatch?.replay(priorTask.task_spans);
    return { status: "original", user: priorTask.text ? [priorTask.text] : [] };
  };
}

async function continueSubagentAttempt(
  deps: PortDeps,
  input: ChildContinuation,
  restoreRole: ReturnType<typeof childRoleRestorer>,
): Promise<AgentRunRef> {
  const { parentRun, child, baseTask, requestKey, queued, execution } = input;
  const { runtime, state } = deps;
  const parentIndex = await deps.index.read(parentRun.session_id);
  const parentAttempt = parentIndex?.attempts.find(item => item.run_id === parentRun.run_id);
  if (!parentIndex || !parentAttempt) throw agentErrors.run_unknown("Missing parent run for subtask retry", { key: "workbench.prologue.error.parent-run-missing" });
  const role = childGrant(new Map(parentAttempt.subagent_roles), child.character);
  if (!role) throw agentErrors.role_not_declared("Cannot verify original subagent role", { key: "common.error.invalid" });
  const model = parentAttempt.model_selection
    ? await deps.options.modelConfiguration(parentAttempt.model_selection)
    : parentAttempt.frozen_model ?? await deps.options.modelConfiguration();
  if (!model) throw new ActionError("actions.model_required", "No model configured for subtask retry", { text_key: "common.error.model-required" });
  const credentialRef = await deps.credentials.modelRefFor(model.credential_ref);
  const { budget, reasoning_effort, model_context } = parentAttempt.frozen;
  const params = runModelParams(model, budget, reasoning_effort, model_context?.window_tokens);
  const cache = model.prompt_cache === undefined || model.prompt_cache === "off" ? {} : { promptCache: model.prompt_cache };
  await deps.effects.beforeEffect();
  deps.effects.assertCurrent();
  execution?.assertSubagent?.(role);
  const { childIndex, baseFrozen, directory, directoryProof, rootRef, renewedRoot } = await prepareContinuationWorkspace(deps, input, parentIndex, parentAttempt, role);
  // A child of a round that worked through the gateway continues through a gateway of its own.
  const gatewayParent = parentAttempt.frozen.action_gateway === true;
  const delivery = childPromptDelivery(role, parentAttempt.frozen.model_context?.window_tokens, deps.options.budgets);
  if (child.character) await restoreRole(child.character, role, child, gatewayParent, delivery);
  const dispatch = state.childPromptDispatch?.(parentIndex.owner.plugin_id, role);
  prepareToolClauses(child.tools ?? [], dispatch?.select);
  const labels = new Map<string, ActionLabels>();
  if (delivery.materials.length) dispatch?.select(ROLE_POINTER);
  if (child.tools?.includes(MEMORY_TOOLS.list)) dispatch?.select(CHILD_MEMORY);
  const { opening, directive } = childAttempt(input, dispatch);
  const readOpening = continuationOpening(child, baseTask, parentAttempt.subagent_retry_tasks, dispatch);
  const { compaction } = parentAttempt.frozen, words = compaction && dispatch?.summary(compaction.prompt_id);
  // The project's own instruction files, where it was handed out with them and the person still trusts that folder's.
  const trusted = directory !== undefined && child.envelope?.context?.projectTrusted === true && await execution?.trustsInstructions?.(directory) === true;
  const work = await bindOpenWork(deps.workLifetimes, execution?.work, parentAttempt.frozen.role_id, parentIndex.owner);
  const authority = continuationAuthority(deps, { parentRun, execution }, role, work,
    continuationGrantGuard(deps, parentRun, parentIndex.owner, parentAttempt, directory, directoryProof), child.session.id);
  const { assertCurrent, control, bound } = authority;
  const reader = delivery.materials.length ? rolePromptReader(delivery.originals, child.session.id, assertCurrent,
    parentAttempt.frozen.model_context?.window_tokens, deps.options.budgets, dispatch?.deferInstructions(delivery.originals.keys()), dispatch?.select) : undefined;
  if (gatewayParent) {
    if (!execution?.subagentGateway || !execution.beforeDispatch) throw agentErrors.capability_unavailable("Subtask continuation lacks gateway authority", { key: "common.error.invalid" });
    const gateway = await execution.subagentGateway(role, { runtime_id: PROLOGUE_RUNTIME_ID, session_id: child.session.id }).catch(error => { work?.release(); throw error; });
    const effects = await bindChildGateway(deps, child.session, role, gateway, child.tools ?? [], { selectPrompt: dispatch?.select, assertCurrent, stopping: authority.stopping, parentRun: parentRun.run_id, work,
      ...(parentAttempt.frozen.model_context ? { windowTokens: parentAttempt.frozen.model_context.window_tokens } : {}) }, reader).catch(error => { work?.release(); throw error; });
    labels.set(child.session.id, effects);
    const scope = state.replyScopes.get(child.session.id);
    if (scope) scope.task = opening.text;
  } else if (reader) {
    await runtime.sessions.open(child.session, { tools: [reader] });
  }
  // It goes on as it was handed out: the runtime keeps its window settings, and what only the Host can give is given again.
  const summarize = words === undefined ? undefined : createPrologueCompactor({ runtime, prompt: words,
    connection: { current: { protocol: model.protocol, endpoint: model.endpoint, model: model.model, credentialRef } }, ...(params.thinking === "disabled" && { thinking: params.thinking }),
    ...(params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens }), ...(deps.trackTextRun ? { trackTextRun: deps.trackTextRun } : {}),
    selectPrompt: clause => { dispatch!.select(clause, compaction!.prompt_id); } });
  const compactor: typeof summarize = summarize && aroundSummaries(summarize, (request, write) => deps.dispatchGuards.run({ ...control, bindModelDispatch: () => () => dispatch!.sent(compaction!.prompt_id) }, () => write(request)));
  const parentFolder = parentAttempt.frozen.directory?.canonical_path;
  const resolveBatchChecks = directory && parentFolder ? roundChecks(deps, { root_path: parentFolder, beforeDispatch: authority.prepare }) : undefined;
  // A new child attempt has its own ongoing authority; the submitting call still controls the SDK acceptance write.
  const modelIdleMs = modelIdleMsOf(parentAttempt.frozen.budget?.max_duration_ms === undefined
    ? deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined);
  const childCleanup = new AbortController();
  const resume = () => deps.dispatchGuards.run({ ...control, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), bindModelDispatch: modelReceipts(state, child.session.id, dispatch?.sent, undefined, labels, childCleanup.signal) }, () => runtime.subagents.continue({
    child: child.ref,
    expected: { parent: { session: child.parentSession, run: child.parentRun }, expectedRun: child.run },
    assertBeforeAccept: () => { requireSynchronous(execution?.assertBeforeStart?.()); execution?.assertSubagent?.(role); directoryProof?.assertCurrent(); },
    ...(renewedRoot ? { renewedRoot } : {}),
    ...(compactor ? { compactor } : {}),
    ...(resolveBatchChecks ? { resolveBatchChecks } : {}),
    ...(trusted ? { context: { projectTrusted: true } } : {}),
    ...(input.reservation ? { resumeReservation: input.reservation } : { history: "session" as const, readOpening }),
    ...(queued ? { queued } : {}),
    start: {
      protocol: model.protocol,
      endpoint: model.endpoint,
      model: model.model,
      credentialRef,
      ...(Object.keys(params).length ? { params } : {}),
      timeoutMs: parentAttempt.frozen.budget?.max_duration_ms ?? MAX_TIMER_MS,
      messages: [
        ...(directive ? [{ role: "system" as const, zone: "dynamic" as const, text: directive }] : []),
        ...childTail(role, child.character ? undefined : delivery.instructions, child.tools), ...(opening.text ? [{ role: "user" as const, text: opening.text }] : []),
      ],
      ...cache,
    },
    agent: {
      idempotencyKey: requestKey,
      mode: child.envelope?.mode ?? "autonomous",
      toolNames: child.tools ? [...child.tools] : [],
      budget: {
        maxWallClockMs: parentAttempt.frozen.budget?.max_duration_ms ?? Infinity,
      },
    },
  }));
  const continued = await (!child.character && parentAttempt.memory_context
    ? deps.memoryAuthority.forAttempt(parentRun.session_id, parentIndex.attempts.indexOf(parentAttempt), resume, undefined, child.session)
    : resume()).catch(error => { childCleanup.abort(); bound.reject(error); work?.release(); state.childActionControllers.get(child.session.id)?.abort(); state.childActionControllers.delete(child.session.id); throw error; });
  deps.effects.accept();
  try { work?.assertCurrent(); } catch (error) { childCleanup.abort(); bound.reject(error); stopControl(continued.run, continued.control, "cancelled"); work?.release(); throw error; }
  const newRunId = continued.run.ref.id;
  const childRun = { session_id: child.session.id, run_id: newRunId };
  state.sessionRuns.add(newRunId);
  state.activeRuns.set(newRunId, {
    ...runControls(continued, dispatch?.select), usePolicy: authority.usePolicy, assertAuthority: assertCurrent,
    steer: steerNotice(deps.index, parentRun.session_id, continued.control, assertCurrent),
  });
  state.liveSessions.set(child.session.id, newRunId);
  state.runSessions.set(newRunId, child.session.id); state.runRefs.set(newRunId, continued.run.ref);
  const childController = state.childActionControllers.get(child.session.id);
  if (childController) {
    state.childActionControllers.delete(child.session.id);
    state.actionControllers.set(newRunId, childController);
    watchReplyIds(state, continued.run);
    watchSourceLinks(state, child.session.id, continued.run);
  }
  if (rootRef) {
    state.runRoots.set(newRunId, rootRef);
    // Not waited for: its events are listened to below. Its first step that changes anything waits until what may not be changed is known.
    void deps.folderChecks?.roundStarted(child.session.id, newRunId).catch(() => undefined);
  }
  const bridgeFailed = async () => {
    const failReason = "Host review or ownership record of the subtask failed; it was stopped";
    const errors = state.subagentBridgeErrors.get(parentRun.run_id) ?? {};
    errors[newRunId] = failReason;
    state.subagentBridgeErrors.set(parentRun.run_id, errors);
    stopControl(continued.run, continued.control, "cancelled");
    try {
      await deps.index.update(parentRun.session_id, saved => {
        const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
        if (attempt) attempt.subagent_errors = { ...attempt.subagent_errors, [newRunId]: failReason };
      });
    } catch {
      errors[newRunId] = failReason + " (this record could not be saved)";
    }
  };
  let continuedDone = false;
  let unsubContinued: (() => void) | undefined;
  const observeSupplement = appliedSupplements(deps.index, parentRun.session_id, dispatch?.select, () => stopControl(continued.run, continued.control, "cancelled"));
  unsubContinued = continued.run.subscribe(event => {
    observeSupplement(event);
    deps.state.laterSteps.observe(newRunId, event);
    deps.folderChecks?.observe(child.session.id, newRunId, event);
    for (const changed of state.subagentListeners) changed(parentRun.run_id, event.type === "text-delta" || event.type === "reasoning-delta" ? "delta" : undefined);
    if (isTerminalEventType(event.type)) {
      if (!continuedDone) {
        continuedDone = true;
        queueMicrotask(() => { unsubContinued?.(); });
      }
      authority.finish();
      if (state.liveSessions.get(child.session.id) === newRunId) state.liveSessions.delete(child.session.id);
      state.activeRuns.delete(newRunId);
      deps.options.reviewQueue?.releaseRun(newRunId);
      state.runRefs.delete(newRunId);
      state.runRoots.delete(newRunId);
      attemptEnded(deps.index, childRun);
      void deps.folderChecks?.roundEnded(newRunId).catch(() => undefined);
      childController?.abort(subtaskOver(event.type === "completed" || event.type === "failed", assertCurrent, state.actionControllers.get(parentRun.run_id)?.signal)); state.actionControllers.delete(newRunId);
      childCleanup.abort();
    }
    if (event.type === "command-receipt") {
      const events = state.commandEvents.get(newRunId) ?? [];
      pushUniqueReceipt(events, event, sameRef);
      state.commandEvents.set(newRunId, events);
    }
    if (event.type === "awaiting-approval" && deps.approvals) {
      void deps.approvals.mirrorPending({ pendingRef: event.pendingRef, owner: parentIndex.owner, run: childRun })
        .catch(rootRef ? bridgeFailed : () => stopControl(continued.run, continued.control, "cancelled"));
    }
  });
  try {
    const slot = await execution?.childSlot?.(child.session.id);
    await deps.effects.start(execution, async () => {
    await deps.index.update(parentRun.session_id, saved => {
      const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
      if (!attempt) return;
      (attempt.subagent_retry_tasks ??= {})[newRunId] = slot ? { ...opening, reservation: slot.reservation } : opening;
      if (opening.kind === "continue") (attempt.subagent_person_continuations ??= []).push(newRunId);
    });
    if (childIndex && baseFrozen && (rootRef || baseFrozen.action_gateway)) {
      await deps.index.update(child.session.id, saved => {
        saved.attempts.push({ started_at: new Date().toISOString(), task: opening.text, task_spans: opening.task_spans, run_id: newRunId, ...(rootRef ? { root_ref: rootRef } : {}), frozen: structuredClone(baseFrozen) });
      });
    }
    });
    if (slot) {
      observeChildSlot(state, child.session.id, continued, slot, execution?.revocationSignal);
    }
    bound.resolve();
  } catch (error) {
    bound.reject(error);
    stopControl(continued.run, continued.control, "cancelled");
    throw error;
  }
  return childRun;
}

export function nodeSubagentsPort(deps: PortDeps): NonNullable<PrologueRuntimePort["subagents"]> {
  const restoreRole = childRoleRestorer(deps.runtime, deps.options.budgets);
  const port = createPrologueSubagents(deps.runtime, async run => {
      const index = await deps.index.read(run.session_id), attempts = index?.attempts.filter(attempt => attempt.run_id === run.run_id) ?? [], attempt = attempts[0];
      if (!attempt || !attempt.frozen.directory && !attempt.frozen.action_gateway) throw agentErrors.directory_unauthorized("Parent lacks a directory or action gateway", { key: "common.error.invalid" });
      return {
        child_openings: attempts.length === 1 && !attempt.refused ? attempt.child_openings : undefined,
        path: attempt.frozen.directory?.canonical_path ?? null,
        roles: attempt.subagent_roles ?? [],
        plan_revision: attempt.plan_revision,
        budgets: attempt.subagent_budgets,
        person_openings: personalContinuationOpenings(attempts),
        retry_openings: attempts.length === 1 && !attempt.refused ? attempt.subagent_retry_tasks : undefined,
        nodes: attempt.subagent_nodes,
        errors: { ...attempt.subagent_errors, ...deps.state.subagentBridgeErrors.get(run.run_id) },
      };
    }, {
      inputs: deps.index,
      unconfirmedQueues: deps.state.unconfirmedQueues,
      stopping: run => sayStopping(run),
      // A record of it that cannot be read keeps none of the other sub-tasks from being told of.
      attemptOf: async ({ session_id, run_id }) => (await deps.index.read(session_id).catch(() => undefined))?.attempts.find(attempt => attempt.run_id === run_id),
      // The round at work where it was sent from hears of it now, which may be a later one than sent it; with none, the next one as it opens.
      stoppedByPerson: async ({ ref, key, session, run, parentSession, parentRun }) => {
        // Who stopped it is not in what the runtime keeps of it, and what it left behind is read by that.
        await deps.index.update(session.id, saved => { const attempt = saved.attempts.find(one => one.run_id === run.id); if (attempt) attempt.stopped_by_person = true; }).catch(() => undefined);
        const active = deps.state.activeRuns.get(deps.state.liveSessions.get(parentSession.id) ?? parentRun.id);
        const told = active?.live() && active.selectPrompt && await active.steer(hostNote(SUBTASK_STOPPED, { source: "subtasks-stopped", subtasks: [{ subagent: ref.id, key }] }), SUBTASK_STOPPED, { note: { notice: "host-note" } }).then(() => true, () => false);
        // Not kept, it is not told; the stop itself goes ahead all the same.
        if (!told) await deps.index.update(parentSession.id, saved => { saved.stopped_subtasks = [...saved.stopped_subtasks ?? [], { subagent: ref.id, key, run: run.id }]; }).catch(() => undefined);
      },
      waitingForSlot: session => deps.state.childSlots.get(session)?.waiting() === true,
      defaultMaxTurns: (deps.options.budgets ?? DEFAULT_ASSISTANT_BUDGETS).childTurns,
      readQuestion: async (parent, child, id, revision) => readPendingQuestion(deps, { session_id: child.session.id, run_id: child.run.id }, id, revision, await childQuestionScope(deps.index, parent, child)),
      answerQuestion: async (parent, child, answer, fromParent) => (await answerPending(deps, await childQuestionScope(deps.index, parent, child))({ session_id: child.session.id, run_id: child.run.id }, answer, fromParent)) as "delivered" | "queued",
      async extendBudget(parentRun, subagentId, addAttempts) {
        await deps.index.update(parentRun.session_id, saved => {
          const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
          if (!attempt) throw agentErrors.run_unknown("Missing parent run for subtask budget change", { key: "workbench.prologue.error.parent-run-missing" });
          const budgets = attempt.subagent_budgets ??= {};
          const current = budgets[subagentId]?.max_attempts ?? SUBAGENT_DEFAULT_MAX_ATTEMPTS;
          budgets[subagentId] = { max_attempts: current + addAttempts };
        });
      },
      continueChild: input => continueSubagentAttempt(deps, input, restoreRole),
    });
  return {
    ...port,
    async stoppedByPerson(sessions) {
      const children = new Map(deps.runtime.subagents.list().map(child => [child.run.id, child] as const));
      const kept = (await Promise.all(sessions.map(async session => ((await deps.index.read(session))?.stopped_subtasks ?? []).map(one => ({ ...one, session }))))).flat();
      const subtasks = kept.flatMap(({ subagent, key, run }) => children.get(run)?.state === "cancelled" ? [{ subagent, key }] : []);
      if (!subtasks.length) return undefined;
      return { subtasks, told: async () => { for (const session of new Set(kept.map(one => one.session))) await deps.index.update(session, saved => { saved.stopped_subtasks = saved.stopped_subtasks?.filter(one => !kept.some(({ run }) => run === one.run)); }); } };
    },
    async admission(parent, child) {
      const index = await deps.index.read(parent.session_id);
      const attempt = index?.attempts.find(one => one.run_id === parent.run_id && !one.refused);
      const original = attempt?.child_openings?.find(item => item.parent_run === parent.run_id && item.session.id === child.session_id);
      if (!original) return;
      return original.run.id === child.run_id ? original.reservation : attempt?.subagent_retry_tasks?.[child.run_id]?.reservation;
    },
    questionCandidates: session => deps.runtime.subagents.list().flatMap(child =>
      child.parentSession.id === session && !child.queued && (child.state === "running" || child.state === "reconcile-required")
        && deps.runtime.effects.pendings.openOf(child.session.id).some(item => item.origin?.run === child.run.id && item.kind !== "effect-approval")
        ? [{ parent_run: { session_id: session, run_id: child.parentRun.id }, subagent_id: child.ref.id }] : []),
    async queuedParents(owner) {
      const sessions = new Set<string>();
      const candidates = deps.runtime.subagents.list().filter(child => child.queued && child.state === "failed");
      for (const id of new Set(candidates.map(child => child.parentSession.id))) {
        const parent = await deps.index.read(id);
        if (parent && !parent.parent_run && sameSessionOwner(parent.owner, owner)) sessions.add(id);
      }
      return sessions;
    },
    queueCandidates: sessions => deps.runtime.subagents.list().flatMap(child =>
      !child.queued || child.state !== "failed" || !sessions.has(child.parentSession.id) ? [] : [{
        parent_run: { session_id: child.parentSession.id, run_id: child.parentRun.id }, child_run: { session_id: child.session.id, run_id: child.run.id },
        subagent_id: child.ref.id, accepted_at: child.startedAtMs, reservation: child.queued,
      }]),
    queueUnconfirmed(parent, id, attempt) {
      const child = deps.runtime.subagents.list().find(item => item.queued && item.state === "failed"
        && item.ref.id === id && item.parentSession.id === parent.session_id && item.parentRun.id === parent.run_id
        && item.session.id === attempt.session_id && item.run.id === attempt.run_id);
      if (!child || deps.state.unconfirmedQueues.has(child)) return;
      deps.state.unconfirmedQueues.add(child);
      for (const notify of deps.state.viewChanges) notify(parent.session_id);
      for (const notify of deps.state.subagentListeners) notify(parent.run_id);
    },
    async resumeQueued(parentRun, id, expected, { execution, actor_id }) {
      const child = deps.runtime.subagents.list().find(item => item.ref.id === id && item.parentSession.id === parentRun.session_id
        && item.parentRun.id === parentRun.run_id && item.session.id === expected.session_id && item.run.id === expected.run_id);
      if (!child?.queued || child.state !== "failed" || !execution.childSlot) throw agentErrors.collaboration_conflict("The queued subtask changed", { key: "workbench.prologue.error.subtask-changed" });
      port.assertCurrent!(parentRun, id, expected);
      const view = (await port.list(parentRun)).find(item => item.subagent_id === id);
      if (view?.continuation_task?.status !== "available") throw agentErrors.capability_unavailable("Original input unavailable", { key: "common.conversation.notice.task-unavailable" });
      const slot = await execution.childSlot(child.session.id);
      if (slot.reservation !== child.queued) throw agentErrors.review_not_permitted("Reservation owner changed", { key: "workbench.prologue.error.run-revoked" });
      const baseTask = view.continuation_task.text;
      return deps.effects.start(execution, () => continueSubagentAttempt(deps, {
        parentRun, child, execution, baseTask, actorId: actor_id, attemptNumber: 1, requestKey: "admit-" + child.run.id,
        reservation: child.queued,
      }, restoreRole));
    },
    async subscribe(run, changed) {
      const listen = (parentRunId: string, kind?: "delta") => { if (parentRunId === run.run_id) changed(kind); };
      deps.state.subagentListeners.add(listen);
      const stopSdk = deps.runtime.subagents.subscribe(event => {
        if (event.handle.parentRun.id === run.run_id) changed();
      });
      // A decision is no event of the child's: what it allowed may run for long before the next one.
      const asked = () => deps.runtime.subagents.list().filter(child => child.parentSession.id === run.session_id && child.parentRun.id === run.run_id)
        .flatMap(child => deps.runtime.effects.pendings.openOf(child.session.id).map(one => one.ref.id)).sort().join();
      let before = asked();
      const stopPendings = deps.runtime.effects.pendings.subscribe(() => { const now = asked(); if (now !== before) { before = now; changed(); } });
      return () => { deps.state.subagentListeners.delete(listen); stopSdk(); stopPendings(); };
    },
    command: async (run, id, input, control) => {
      const child = deps.runtime.subagents.list().find(one => one.ref.id === id && one.parentRun.id === run.run_id && one.parentSession.id === run.session_id);
      if (!child) throw agentErrors.collaboration_unknown("Subtask does not belong to this parent run", { key: "common.error.invalid" });
      const parent = await deps.index.read(run.session_id);
      const role = childGrant(new Map(parent?.attempts.find(one => one.run_id === run.run_id)?.subagent_roles), child.character);
      if (!role) throw agentErrors.role_not_declared("Cannot verify original subagent role", { key: "common.error.invalid" });
      const execution = { ...control.execution, assertBeforeStart: () => {
        control.execution.assertBeforeStart?.(); control.execution.assertSubagent?.(role);
        if (input.kind !== "answer") return;
        const current = deps.runtime.subagents.list().find(one => one.ref.id === id);
        if (!current || current.parentSession.id !== run.session_id || current.parentRun.id !== run.run_id
          || current.run.id !== input.child_run.run_id || current.session.id !== input.child_run.session_id) throw agentErrors.collaboration_conflict("Original subtask run changed", { key: "workbench.prologue.error.subtask-changed" });
        const problem = subagentAuthorityProblem(deps.runtime, current);
        if (problem) throw agentErrors.collaboration_conflict("Subtask authority changed", { key: SUBTASK_AUTHORITY_KEYS[problem] });
      } };
      try { return await deps.effects.start(execution, () => port.command!(run, id, input, { ...control, execution })); }
      finally { for (const changed of deps.state.subagentListeners) changed(run.run_id); }
    },
  };
}
