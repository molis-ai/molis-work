import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AgentRoundOrigin } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTerminalEventType, type DynamicTool, type ExactRef, type Run } from "@prologue/sdk";
import { requireSynchronous, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentTextMaterialContent, type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { agentErrors } from "../errors.js";
import { feedbackFor, MEMORY_TOOLS } from "../gateway-prompts.js";
import { markDispatchRefusal } from "../inference.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { OPENING, materialOpening } from "../rounds/going-on.js";
import { CHILD_MEMORY, OPENING_NONE, ROLE_POINTER } from "../run-prompts.js";
import { isSkillSource } from "../start-materials.js";
import { worksOnBoard } from "../tool-catalog.js";
import { bindRoundTools } from "./prologue-action-tools.js";
import { goingOnFrom, heldByStop, stillThere } from "./prologue-collaboration.js";
import { roundTextReader, stopControl, stopSdkRun } from "./prologue-common.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import { earlierStepReader } from "./prologue-earlier-steps.js";
import { remindersOn, queuedForLater } from "./prologue-execution-reminders.js";
import { roundMcp } from "./prologue-mcp-dispatch.js";
import { rolePromptReader, roundReferenceKinds } from "./prologue-model-switch.js";
import type { ChildDispatches, ChildMaterials, ChildRole, RunDeps, Session, Started } from "./prologue-node-port.js";
import { roundOpenings, wholeOf, type RoundOpenings } from "./prologue-openings.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { watchSourceLinks } from "./prologue-source-links.js";
import { attachChildTail, bindChildGateway, childSetup, keepHelpersOnStep, keepWithinCall, limitHelperTools } from "./prologue-round-children.js";
import { DEFAULT_ROUND_EXTENSIONS, type PreparedRoundExtension } from "./prologue-round-extension.js";
import { roundGateway } from "./prologue-round-gateway.js";
import {
  attachStartedRound,
  resultSubmissionTool,
  roundHandle,
  roundInstructions,
  roundReminders,
  watchRoundLifecycle,
  type CompactionConnection,
} from "./prologue-round-lifecycle.js";
import {
  conversationRoot,
  modelReceipts,
  prepareToolClauses,
  roundBinding,
  roundCharacter,
  roundChecks,
  roundFocus,
  roundMaterials,
  roundPanel,
  roundSurface,
  systemTools,
  type ActionLabels,
} from "./prologue-round-setup.js";
import { sessionOpeningReader, type SessionIndex } from "./prologue-session-index.js";
import type { PrologueEvent } from "./prologue-stream.js";
import { childGrant } from "./prologue-subagents.js";
import type { SurfaceAttachment } from "./prologue-surfaces.js";
import type { PrologueRuntimePort, PrologueStartInput } from "./prologue.js";

/**
 * What the round was given to act on, as the Host froze it: a folder, the Host's actions (one tool each or the gateway), and whether
 * it was given nothing at all (not even the side panel) — a pure inference round, which gets no tool of the adapter's either, only the
 * reader of long texts when its conversation holds one: its own words, never an action's answer.
 */
export interface RoundReach { readonly folder: boolean; readonly actions: boolean; readonly bare: boolean }

// Codes the runtime raises before it creates a run: nothing ran, so the attempt is a settled refusal. The session's
// checks before any write (a run parked on a question, one being recovered or handed over, a parked set it could not
// read back) are among them.
const REFUSED_BEFORE_RUN = new Set(["AGENT_START_INVALID", "CONTEXT_BUDGET_EXCEEDED", "CONTEXT_SOURCE_MISSING", "CONTEXT_INBOUND_HELD", "EFFECT_RECONCILE_REQUIRED",
  "SESSION_RUN_PARKED", "SESSION_RECOVERY_BUSY", "SESSION_HISTORY_UNAVAILABLE"]);

export interface RoundCleanupState {
  accepted?: Started;
  lifecycle?: ReturnType<typeof watchRoundLifecycle>;
  actionController?: AbortController;
  actionReviews?: ReturnType<typeof roundGateway>["reviews"];
  gatewayHookId?: string;
  extensions?: PreparedRoundExtension;
  surface?: SurfaceAttachment;
  unsubMcp?: () => void;
}

export interface RoundFences {
  readonly cleanup: RoundCleanupState;
  readonly stopping: { current: Promise<void> | undefined; replyOnly?: true };
  readonly goingOn: ReturnType<typeof goingOnFrom>;
  readonly assertStillThere: () => void;
  readonly runDone: AbortController;
  readonly allDone: AbortController;
  readonly isAborted: () => boolean;
  readonly isRevoked: () => boolean;
  readonly onAborted: () => void;
  readonly activeHelpers: Map<string, Run>;
  readonly holds: (run: Run) => void;
  readonly over: (who: string) => void;
  readonly combinedRevocation?: AbortSignal;
  readonly assertCallerCurrent: () => void;
  readonly appliedPolicies: Map<string, () => void>;
  readonly exactPermissions: Map<string, { ref: ExactRef<"effect">; control: ReviewDecisionControl }>;
  readonly stoppingChild: () => boolean;
  readonly assertDispatchCurrent: () => void;
  readonly assertChild: () => void;
  readonly prepare: (check: () => void) => Promise<() => void>;
  readonly prepareDispatch: () => Promise<() => void>;
  readonly openings: RoundOpenings;
}

/** Creates the live revocation, helper-lifetime, stopping, and per-dispatch authorization fences for one round. */
export function createRoundFences(
  deps: RunDeps,
  input: PrologueStartInput,
  index: SessionIndex,
  work: PrologueWorkDelegation | undefined,
  ownerRevocation: (done: AbortSignal) => AbortSignal | undefined,
): RoundFences {
  const { runtime, state } = deps;
  const stopping: { current: Promise<void> | undefined; replyOnly?: true } = { current: undefined };
  // What the Host is having the session go on from, when this is the round it asked for: the person may start one of their own meanwhile.
  const goingOn = input.started_by === "person" || input.started_by === "telling" ? undefined : goingOnFrom(runtime, input.session_id);
  // A round of theirs may have taken it up, or it was given up: then this one starts nothing (S-continuation-start). One they queued is taken out of its queue below, and that says the same.
  const assertStillThere = () => {
    if (goingOn && !input.queued_wait_id && !stillThere(runtime, goingOn)) throw agentErrors.queue_given_up("What the session was to go on from was given up or taken up", { key: "workbench.agent-host.error.wait-given-up" });
  };
  const runDone = new AbortController();
  const allDone = new AbortController();
  const cleanup: RoundCleanupState = {};
  const openings = roundOpenings(runtime, index);
  let aborted = false;
  let revoked = false;
  const onAborted = () => { aborted = true; };
  // What the round's sends are checked by is let go when the round and every helper it sent are over: a helper's sends pass the same checks, and one
  // sent off in the background goes on after the round.
  const activeHelpers = new Map<string, Run>();
  const sending = new Set(["round"]);
  const finishAll = () => {
    if (allDone.signal.aborted) return;
    allDone.abort();
    work?.release();
    input.disposeDispatch?.();
  };
  const over = (who: string) => {
    activeHelpers.delete(who);
    if (sending.delete(who) && !sending.size) finishAll();
  };
  const holds = (run: Run) => {
    const id = run.ref.id;
    sending.add(id);
    activeHelpers.set(id, run);
    let settled = false, unsub: (() => void) | undefined;
    const done = () => {
      if (settled) return;
      settled = true;
      queueMicrotask(() => { unsub?.(); });
      over(id);
    };
    unsub = run.subscribe(event => { if (isTerminalEventType(event.type)) done(); });
    if (settled) unsub();
    else if (revoked) {
      state.actionControllers.get(id)?.abort();
      void stopSdkRun(run).catch(() => undefined);
    }
  };
  const onRevocation = () => {
    if (revoked) return;
    revoked = true;
    onAborted();
    cleanup.actionController?.abort();
    if (cleanup.accepted) void stopSdkRun(cleanup.accepted.run).catch(() => undefined);
    for (const [id, helperRun] of [...activeHelpers]) {
      state.actionControllers.get(id)?.abort();
      void stopSdkRun(helperRun).catch(() => undefined);
    }
  };
  const revocationSignals = [input.revocationSignal, ownerRevocation(allDone.signal)]
    .filter((signal): signal is AbortSignal => Boolean(signal));
  const combinedRevocation = revocationSignals.length > 1 ? AbortSignal.any(revocationSignals) : revocationSignals[0];
  if (combinedRevocation) {
    if (combinedRevocation.aborted) onRevocation();
    else combinedRevocation.addEventListener("abort", onRevocation, { once: true, signal: allDone.signal });
  }
  const assertCallerCurrent = () => {
    if (revoked) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  const appliedPolicies = new Map<string, () => void>();
  const exactPermissions = new Map<string, { ref: ExactRef<"effect">; control: ReviewDecisionControl }>();
  const activeExact = () => {
    for (const [id, { ref }] of exactPermissions) {
      const effectState = runtime.effects.get(ref)?.state;
      if (effectState !== "awaiting-approval" && effectState !== "authorized" && effectState !== "dispatching") exactPermissions.delete(id);
    }
    return exactPermissions.values();
  };
  // A child keeps the original policy and project checks. Only the reply's stop flag is local to the foreground.
  const stoppingChild = () => revoked || (!stopping.replyOnly && (stopping.current !== undefined || aborted));
  const assertDispatch = (child: boolean) => {
    if (child ? stoppingChild() : stopping.current !== undefined || aborted) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
    for (const check of appliedPolicies.values()) check();
    for (const { control } of activeExact()) control.assertCurrent();
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  const assertDispatchCurrent = () => assertDispatch(false);
  const assertChild = () => assertDispatch(true);
  const prepare = async (check: () => void) => {
    check();
    const original = await input.beforeDispatch?.();
    if (input.mcp_tools?.length) await deps.mcpLibrary.validate(index.owner, input.mcp_tools);
    if (input.mcp_sources?.length) await deps.mcpLibrary.validateSources(index.owner, input.mcp_sources);
    for (const { control } of activeExact()) await control.beforeEffect();
    return () => { requireSynchronous(original?.()); check(); };
  };
  const prepareDispatch = () => prepare(assertDispatchCurrent);
  return {
    cleanup, stopping, goingOn, assertStillThere, runDone, allDone,
    isAborted: () => aborted, isRevoked: () => revoked, onAborted,
    activeHelpers, holds, over, combinedRevocation, assertCallerCurrent,
    appliedPolicies, exactPermissions, stoppingChild, assertDispatchCurrent, assertChild,
    prepare, prepareDispatch, openings,
  };
}

/** What of its conversation is still open as a round begins: it goes on from that, by itself or with an answer that was kept, or somebody began it meanwhile. */
async function openBefore({ waitsPort }: RunDeps, { session_id, queued_wait_id, answers }: PrologueStartInput, goingOn: ReturnType<typeof goingOnFrom>): Promise<AgentRoundOrigin | undefined> {
  const itself = goingOn && !queued_wait_id, rounds = answers ? [answers] : await waitsPort.waitedFor(session_id, itself ? goingOn.wait_id : undefined);
  return rounds.length ? { rounds, ...(itself || answers ? {} : { said: true as const }) } : undefined;
}

function buildRoundReader(
  deps: RunDeps,
  input: PrologueStartInput,
  index: SessionIndex,
  session: Session,
  reach: RoundReach,
  fences: RoundFences,
  gateway: ReturnType<typeof roundGateway>,
  originals: Map<string, ReturnType<typeof wholeOf>>,
  heldQuotes: Map<string, readonly MaterialRef[]>,
  readObservationText: SurfaceAttachment["readObservationText"],
) {
  const pastTasks = new Map<string, { text: string; header: number; spans: PrologueStartInput["provenance"]["task_spans"] }>();
  const readOpening = sessionOpeningReader(index, deps.index, attempt => {
    const page = attempt.paged_task;
    if (!page) { input.materialDispatch?.replay(attempt.task_spans); return true; }
    const material = attempt.frozen.text_materials.find(item => item.material_id === page.id);
    if (!material?.title || material.delivery !== "on-demand" || !page.opening || originals.has(page.id)) return false;
    input.materialDispatch?.replay(page.use);
    pastTasks.set(page.id, { text: material.title + "\n\n" + attempt.task, header: material.title.length + 2, spans: attempt.task_spans });
    return true;
  });
  const hasPagedHistory = index.attempts.some(item => item.run_id && !item.refused && item.paged_task);
  const readEarlierStep = earlierStepReader(deps, session, input.action_gateway?.client ?? input.actions?.client, feedbackFor(input.selectPrompt), fences.runDone.signal);
  const reader = !reach.bare || originals.size || hasPagedHistory || readObservationText ? roundTextReader(async (id, offset, length, runId) => {
    const fence = await fences.prepareDispatch();
    fences.runDone.signal.throwIfAborted();
    fence();
    const original = originals.get(id), past = pastTasks.get(id), kept = original || past ? undefined : await input.readHeldText?.(id, fences.runDone.signal);
    if (kept?.quotes) heldQuotes.set(id, kept.quotes);
    const text = original?.text ?? past?.text ?? kept?.text;
    fences.runDone.signal.throwIfAborted();
    fence();
    if (text !== undefined) {
      const page = gateway.results.page(text, offset, length, {});
      const start = offset - (original?.header ?? past?.header ?? 0), end = start + page.text.length;
      if (original) input.materialDispatch?.select(id === input.provenance.paged_task?.id ? null : id, start, end);
      if (past) input.materialDispatch?.replay(past.spans, start, end);
      return page;
    }
    const page = await gateway.results.read(id, offset, length);
    fences.runDone.signal.throwIfAborted();
    fence();
    if (page) return page;
    const observation = await readObservationText?.(id, offset, length);
    if (observation) return { ...observation, source: "untrusted-browser-observation" };
    const earlier = await readEarlierStep(id, runId);
    fences.runDone.signal.throwIfAborted();
    fence();
    return gateway.results.page(earlier.text, offset, length, earlier.kind === "step" ? { source: "untrusted-earlier-result" } : {});
  }, index.ref.id, input.selectPrompt, id => {
    const quotes = heldQuotes.get(id);
    return originals.has(id) ? fences.openings.whole(id) : quotes ? fences.openings.of(subject => quotes.some(quote => quote.subject.kind === subject.kind && quote.subject.id === subject.id)) : gateway.results.from(id);
  }, deps.state.childReaders) : undefined;
  return { readOpening, reader };
}

/** Stages queued-round handover, board focus, carried skills, role prompt delivery, and credentials before recording intent. */
async function stageRoundOpenings(
  deps: RunDeps,
  input: PrologueStartInput,
  index: SessionIndex,
  fences: RoundFences,
  context: {
    readonly session: Session;
    readonly surface: SurfaceAttachment;
    readonly surfaceControl: { beforeEffect: () => Promise<void> };
    readonly materials: Awaited<ReturnType<typeof roundMaterials>>;
    readonly originals: Map<string, ReturnType<typeof wholeOf>>;
    readonly onBoard: boolean;
    readonly reader: ReturnType<typeof roundTextReader> | undefined;
    readonly childInstructions: Awaited<ReturnType<typeof childSetup>>["childInstructions"];
    readonly childMaterials: ChildMaterials;
    readonly childRoles: Map<string, ChildRole>;
    readonly gateway: ReturnType<typeof roundGateway>;
    readonly dynamicTools: readonly DynamicTool[] | undefined;
    readonly windowTokens: number | undefined;
  },
) {
  const { runtime } = deps;
  const { session, surface, surfaceControl, materials, originals, onBoard, reader, childInstructions, childMaterials, childRoles, gateway, dynamicTools, windowTokens } = context;
  const { actionTools, toolOverrides, excludedHostTools } = gateway;
  // A round the person queued, started because its wait is over or because they start it now anyway: it is taken out of the queue
  // here, before the round's intent is recorded and long before a tool can run, so nothing starts it a second time and the cell
  // does not keep the conversation waiting on them. One no longer there was given up meanwhile: this start is refused (C-09). A start
  // revoked or stopped by now leaves the queue as it was: the start's check comes first, and each write of the taking (the cell,
  // then the queue dropped from the conversation's scope) passes the same fence again just before it is written.
  if (input.queued_wait_id) {
    await surfaceControl.beforeEffect();
    if (!await deps.conversationBoards.project.takeQueued(session.ref.id, input.queued_wait_id, index.owner.actor_id ?? "user",
      tryUiText("workbench.agent-host.wait.started-without-waiting") ?? "You started this turn without waiting"))
      throw agentErrors.queue_given_up("The queued round was given up or already started", { key: "workbench.agent-host.error.wait-given-up" });
  }
  const binding = await roundBinding(deps, index, session, onBoard, input);
  if (input.background_wait_id) {
    const continuation = binding?.requestKey && binding.node
      ? runtime.boards.get({ kind: "task-board", id: binding.board, revision: 1 }).nodes.find(node => node.id === binding.node)?.continuation : undefined;
    if (!continuation || continuation.requestKey !== binding?.requestKey || continuation.wait.ref.id !== input.background_wait_id)
      throw agentErrors.collaboration_unknown("Background continuation changed", { key: "workbench.prologue.error.subtask-changed" });
  }
  // Read once and staged with the round's opening materials, so every model call of the round, a role retry included, reads the same bytes.
  const focus = binding && onBoard ? await roundFocus(deps, input, session, binding, systemTools(input, toolOverrides, excludedHostTools)) : undefined;
  if (focus) materials.textResources.splice(materials.boardAt, 0, ...await fences.openings.stage([{ text: focus, name: OPENING.board, label: "agent-board-focus" }]));
  // What was asked in the round it goes on from was asked to be done by the Skills chosen there.
  // What is put together for the platform's ask may have been so before a pick that was made since: only one from before the ask is surely in it.
  const { saw_pick } = fences.goingOn ?? input;
  const goes_on_from = await openBefore(deps, input, fences.goingOn), { goes_on, continued_from } = input.provenance.frozen;
  // A step that was held for the person is given back as they have it go on, and waits no more: then only the round itself says which it was.
  const skills = await fences.openings.again(goes_on_from && (goes_on || !goes_on_from.said) ? goes_on_from.rounds : goes_on && continued_from ? [continued_from.run_id] : [], ({ quotes }) => quotes?.some(isSkillSource));
  materials.textResources.push(...skills.mounts);
  for (const whole of skills.wholes) originals.set(whole.id, whole);
  const roleParts = { hasTextReader: !!reader, childInstructions, childNeedsReader: childMaterials.size > 0, childRoles, surface, stepBoard: materials.stepBoard, onBoard, actionTools, toolOverrides, excludedHostTools };
  // Packing against the real conversation can displace additional documents. The retry for the same
  // frozen role walks the same largest-first order, so keep each previous resource and receipt once.
  const stagedRoleMaterials = new Set<string>();
  const prepareRole = async (defer: boolean) => {
    const { character, runTools, pinnedMemory, delivery, tail } = await roundCharacter(deps, input, index, roleParts, defer);
    for (const material of delivery.materials) {
      if (stagedRoleMaterials.has(material.material_id)) continue;
      stagedRoleMaterials.add(material.material_id);
      materials.textResources.push(...await fences.openings.stage([{ text: agentTextMaterialContent(material, deps.options.budgets?.untrustedChars), name: materialOpening(material.material_id), label: "agent-material" }]));
      const { material_id, title, delivery: mode } = material;
      input.provenance.frozen.text_materials.push({ material_id, title, delivery: mode });
    }
    // The SDK intersects a named child's tools with the parent ceiling. Each reader holds only its own role's text.
    const tools: DynamicTool[] = [];
    if (delivery.materials.length || childMaterials.size) {
      const roleReader = rolePromptReader(delivery.originals, input.session_id, fences.assertDispatchCurrent,
        windowTokens, deps.options.budgets, input.materialDispatch?.deferInstructions(delivery.originals.keys()), input.selectPrompt);
      // Run tools are inherited and override a child's own session tools. Bind each role's pages to its session.
      if (childMaterials.size) await runtime.sessions.open(session.ref, { tools: [...(dynamicTools ?? []), roleReader] });
      else tools.push(roleReader);
    }
    if (materials.stepBoard) tools.push(deps.stepBoards.progressTool(materials.stepBoard, input.session_id, fences.assertDispatchCurrent, input.selectPrompt));
    return { character, runTools, pinnedMemory, tail, tools, paged: delivery.materials.length };
  };
  const initialPrepared = await prepareRole(false);
  const endings = async () => { const over = await fences.openings.end(OPENING_NONE.body); if (over.length) input.selectPrompt?.(OPENING_NONE); return over; };
  const initialEnded = await endings();
  const referenceKinds = await roundReferenceKinds(deps.options, index.owner);
  // Exchange our reference for one Prologue can resolve, before the Run is started rather than when it first calls out.
  const credentialRef = await deps.credentials.modelRefFor(input.model.credential_ref);
  // What was for an earlier round alone and never got its answer may wait in the session's queue: it is not carried into this round. Taken
  // out under the start's own check, before its intent is recorded, so a failure here leaves no attempt behind.
  if (input.queued || Object.values(index.supplements ?? {}).some(item => item.reminder || item.this_round)) {
    await surfaceControl.beforeEffect();
    await queuedForLater(index, session);
  }
  // For what a plugin's job starts: the Assistant has its own word on a stop, and a part it handed out still comes back after one.
  if (fences.goingOn && input.started_by === "job" && await heldByStop(runtime, fences.goingOn)) throw agentErrors.queue_given_up("The person stopped the session while this round was prepared", { key: "workbench.agent-host.error.wait-given-up" });
  return { binding, saw_pick, goes_on_from, prepareRole, initialPrepared, endings, initialEnded, referenceKinds, credentialRef };
}

/** Assembles MCP, action gateway, session, workspace root, children, materials, surface, text reader, and staged openings. */
export async function prepareRoundResources(
  deps: RunDeps,
  input: PrologueStartInput,
  index: SessionIndex,
  reach: RoundReach,
  work: PrologueWorkDelegation | undefined,
  fences: RoundFences,
  modelIdleMs: number | undefined,
) {
  const { runtime, state } = deps;
  const ref = state.sessions.get(input.session_id);
  const mcp = input.mcp_tools?.length || input.mcp_sources?.length ? roundMcp(runtime, deps.mcpLibrary, index.owner, input, deps.network) : undefined;
  // The Skills the round picks for itself get a share of this model's window as their text budget (D-15), not a fixed count.
  const windowTokens = input.provenance.frozen.model_context?.window_tokens;
  if (windowTokens) for (const client of new Set([input.action_gateway?.client, input.actions?.client])) client?.budgetSkills?.(skillAutoChars(windowTokens));
  const gateway = roundGateway(deps, input, reach.bare, () => fences.stopping.current !== undefined || fences.isAborted(), work, mcp, DEFAULT_ROUND_EXTENSIONS, undefined, fences.openings);
  fences.cleanup.actionController = gateway.actionController;
  fences.cleanup.actionReviews = gateway.reviews;
  fences.cleanup.gatewayHookId = gateway.hookId;
  fences.cleanup.extensions = gateway.extensions;
  const { actionTools, parameterBranches, hasExtensionTools } = gateway;
  // Which languages this round can understand (A4), looked up while it starts: a directory listing and PATH, nothing started or fetched.
  const codeReadiness = gateway.extensions.codeIntelligenceReadiness?.();
  const childDispatches: ChildDispatches = { prepared: new Map(), runs: new Map() };
  const labels = new Map<string, ActionLabels>();
  if (actionTools) labels.set(input.session_id, actionTools.effects);
  const dispatchGuard = { assertCurrent: fences.assertDispatchCurrent, mcp: mcp?.dispatch, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), prepareDispatch: fences.prepareDispatch,
    bindModelDispatch: modelReceipts(state, input.session_id, input.onModelDispatch, childDispatches.runs, labels, fences.allDone.signal),
    beforeEffect: async () => { const fence = await fences.prepareDispatch(); fence(); } };
  const { goneSources, keptFromAi = () => false } = input, stopped = () => fences.runDone.signal.aborted || fences.stopping.current !== undefined || fences.isAborted();
  const recheckTold = goneSources && (async () => { for (const { whole } of await fences.openings.recheck({ goneSources, keptFromAi, stopped, assertCurrent: fences.assertDispatchCurrent })) if (whole) originals.delete(whole.id); });
  /** What the caller said its held texts repeat, by the id each is read by. */
  const heldQuotes = new Map<string, readonly MaterialRef[]>();
  const originals = new Map((input.text_materials ?? []).filter(item => item.read_by_range).map(item => [item.material_id, wholeOf(item)]));
  const submitResult = input.character.result_schema
    ? resultSubmissionTool(input.character.result_schema, input.session_id, dispatchGuard.beforeEffect, input.selectPrompt) : undefined;
  const surfaceControl = { ...dispatchGuard,
    assertCurrent: () => { if (!fences.cleanup.accepted) requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); fences.assertDispatchCurrent(); },
    beforeEffect: async () => { if (fences.cleanup.accepted) return dispatchGuard.beforeEffect(); await input.beforeStart?.(); surfaceControl.assertCurrent(); },
  };
  const resolveBatchChecks = roundChecks(deps, input);
  const bindActions = !reach.bare && (!!input.actions || !!input.action_gateway || state.actionToolSessions.has(input.session_id) || hasExtensionTools);
  // The gateway also declares, on its capability tools, the capabilities this round called with an input of the wrong shape (`declaredCapabilities`).
  const dynamicTools = bindActions ? bindRoundTools(actionTools!.tools, actionTools!.executors, parameterBranches, deps.network.attempt, gateway.results.answerFrom) : undefined;
  // A pure inference round in a session an earlier round gave actions clears the session's tools: it is given none.
  const clearTools = reach.bare && state.actionToolSessions.has(input.session_id);
  const session = ref === undefined ? undefined : await runtime.sessions.open(ref, dynamicTools ? { tools: dynamicTools } : clearTools ? { tools: [] } : undefined);
  if (bindActions && session) state.actionToolSessions.add(input.session_id);
  if (clearTools && session) state.actionToolSessions.delete(input.session_id);
  if (session === undefined) throw agentErrors.session_unknown("Session not found", { key: "workbench.prologue.error.session-missing" });
  // A read-only round's directory is read-only in the runtime itself: a write, an edit or a command there is refused by the
  // directory, whatever tools the round holds (a coordinator holds the writing tools only to hand them to children in their own trees).
  const root = input.root_path === undefined ? undefined
    : await conversationRoot(runtime, index, input.root_path, input.provenance.frozen.execution === "read-only" || input.provenance.frozen.directory?.read_only === true);
  // Admission binds the reader before the SDK starts the child. Its observer must use the same
  // selection, even if several children were given the same role and frozen documents.
  const { childRoles, childInstructions, childMaterials, helper } = await childSetup(deps, input, actionTools?.names ?? [], work);
  if (helper) limitHelperTools(runtime, input.session_id, helper.tools, fences.runDone.signal);
  if (input.provenance.frozen.one_call) keepWithinCall(runtime, input.session_id, feedbackFor(input.selectPrompt)("oneCall"), fences.runDone.signal);
  else if (childRoles.size && input.character.tools.includes("board-open")) keepHelpersOnStep(runtime, input.session_id, () => feedbackFor(input.selectPrompt)("delegateStep"), fences.runDone.signal);
  const plan = input.provenance.frozen.execution_plan;
  // A round works on the board when it carries a plan, may hand out sub-tasks, or holds any tool the catalog marks as
  // working on the board (a delegation tool of the capability gateway included): it stands on its conversation's board,
  // and is told once how the board is used.
  const roundTools = [...input.character.tools, ...(actionTools?.names ?? [])];
  const onBoard = Boolean(plan) || childRoles.size > 0 || worksOnBoard(roundTools);
  const materials = await roundMaterials(deps, input, index, session, fences.openings, onBoard, plan, roundTools.includes("board-report"));
  for (const whole of materials.wholes) originals.set(whole.id, whole);
  const panel = roundPanel(deps, input, index);
  const surface = await roundSurface(deps, input, index, session, surfaceControl, panel);
  fences.cleanup.surface = surface;
  const { readOpening, reader } = buildRoundReader(deps, input, index, session, reach, fences, gateway, originals, heldQuotes, surface.readObservationText);
  const staged = await stageRoundOpenings(deps, input, index, fences, {
    session, surface, surfaceControl, materials, originals, onBoard, reader, childInstructions, childMaterials, childRoles, gateway, dynamicTools, windowTokens,
  });
  return {
    mcp, gateway, codeReadiness, childDispatches, labels, dispatchGuard, recheckTold, submitResult, resolveBatchChecks,
    session, root, childRoles, childMaterials, helper, plan, materials, panel, surface, readOpening, reader, windowTokens,
    ...staged,
  };
}

export type PreparedRoundResources = Awaited<ReturnType<typeof prepareRoundResources>>;

/** Translates a pre-acceptance refusal or start error, abandoning unaccepted intent when appropriate. */
export async function handleRunStartError(
  deps: RunDeps,
  input: PrologueStartInput,
  attemptIndex: number,
  fences: RoundFences,
  abandon: () => Promise<void>,
  error: unknown,
): Promise<never> {
  fences.onAborted(); fences.cleanup.actionController?.abort();
  // Not accepted by the SDK: refused while the context was still being packed (the runtime creates the run only after
  // that) is a settled refusal; anything else, or a caller no longer current, takes the intent back.
  if (!deps.effects.accepted()) {
    const code = errorCode(error);
    let current = true;
    try { requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); } catch { current = false; }
    // The conversation did not fit the window: nothing was sent, and the caller may say so instead of "unconfirmed".
    if (current && code === "CONTEXT_BUDGET_EXCEEDED" && error instanceof Error) markDispatchRefusal(error);
    if (!current || !code || !REFUSED_BEFORE_RUN.has(code)) await abandon();
    else await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.refused = { code, at: new Date().toISOString() }; }).catch(() => undefined);
  }
  if (errorCode(error) === "SESSION_HISTORY_UNAVAILABLE") throw agentErrors.capability_unavailable("Cannot verify original session opening for history replay", { key: "workbench.prologue.error.history-unverified" });
  throw error;
}

/** Wires lifecycle watching, MCP release, child admissions, attachments, and frozen metadata onto an accepted run. */
export async function finalizeStartedRound(
  deps: RunDeps,
  input: PrologueStartInput,
  index: SessionIndex,
  work: PrologueWorkDelegation | undefined,
  fences: RoundFences,
  res: PreparedRoundResources,
  started: Started,
  options: {
    readonly attemptIndex: number;
    readonly switches: AgentExecutionReminders;
    readonly compactionConnection: CompactionConnection;
    readonly callerOwn?: () => void;
  },
): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const { runtime, state } = deps;
  const { attemptIndex, switches, compactionConnection, callerOwn } = options;
  const { mcp, gateway, codeReadiness, childDispatches, labels, session, root, childRoles, childMaterials, helper, plan, materials, surface, windowTokens } = res;
  if (input.queued_wait_id) deps.conversationBoards.project.queueStarted(session.ref.id);
  if (fences.isRevoked()) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
  work?.accept(started.run);
  const reminders = root && remindersOn(switches) ? roundReminders(deps, input, switches, started, session, root) : undefined;
  const lifecycle = watchRoundLifecycle(deps, input, {
    started, session, compactionConnection, projectDirectory: materials.projectDirectory, attemptIndex,
    actionController: gateway.actionController, surface, stepBoard: materials.stepBoard,
    onAborted: fences.onAborted, actionReviews: gateway.reviews, work, extensions: gateway.extensions, reminders,
    assertCallerCurrent: fences.assertCallerCurrent, ...(work && callerOwn ? { stoppedByPerson: () => {
      if (fences.isRevoked() || !work.endedByPerson()) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
      callerOwn();
    } } : {}), onSettled: () => fences.runDone.abort(),
  });
  fences.cleanup.lifecycle = lifecycle;
  if (mcp) {
    let mcpDone = false;
    fences.cleanup.unsubMcp = started.run.subscribe(event => {
      if (event.type === "tool-result") mcp.release((event as Extract<PrologueEvent, { type: "tool-result" }>).callId);
      if (isTerminalEventType(event.type) && !mcpDone) {
        mcpDone = true;
        queueMicrotask(() => { fences.cleanup.unsubMcp?.(); });
      }
    });
  }
  watchReplyIds(state, started.run);
  watchSourceLinks(state, session.ref.id, started.run);
  // Every child this round dispatches is let out only after the round's own check passes again (the Runtime asks).
  state.dispatchChecks.set(started.run.ref.id, fences.prepareDispatch);
  if (childRoles.size) state.childAdmissions.set(started.run.ref.id, async request => {
    const role = childGrant(childRoles, request.character);
    if (!role) throw agentErrors.role_not_declared("No authorized subagent role", { key: "common.error.invalid" });
    attachChildTail(runtime, request.childSessionId, role, fences.allDone.signal, input.selectPrompt, request.character ? undefined : helper?.instructions, request.tools);
    const originals = childMaterials.get(role)?.originals;
    const dispatch = state.childPromptDispatch?.(index.owner.plugin_id, role);
    if (dispatch) {
      prepareToolClauses(request.tools, dispatch.select);
      if (originals) dispatch.select(ROLE_POINTER);
      if (request.tools.includes(MEMORY_TOOLS.list)) dispatch.select(CHILD_MEMORY);
      childDispatches.prepared.set(request.childSessionId, dispatch);
    }
    const reader = originals && rolePromptReader(originals, request.childSessionId, fences.assertChild, windowTokens, deps.options.budgets,
      dispatch?.deferInstructions(originals.keys()), dispatch?.select);
    const ref = { kind: "session", id: request.childSessionId, revision: 1 } as const;
    // A child of a round that works through the gateway acts through a gateway of its own, bound to it here; any other child
    // has only the tools it was handed (and its role's reader).
    if (!input.action_gateway) {
      if (reader) await runtime.sessions.open(ref, { tools: [reader] });
      return;
    }
    if (!input.subagentGateway) throw agentErrors.role_not_declared("No authorized gateway for this subagent role", { key: "common.error.invalid" });
    const childGateway = await input.subagentGateway(role, { runtime_id: "prologue", session_id: ref.id });
    const effects = await bindChildGateway(deps, ref, role, childGateway, request.tools, {
      selectPrompt: dispatch?.select, assertCurrent: fences.assertChild, stopping: fences.stoppingChild, parentRun: started.run.ref.id, work, ...(windowTokens ? { windowTokens } : {}),
    }, reader);
    if (!request.character) deps.memoryAuthority.admitClone(request.parentSessionId, ref.id);
    labels.set(ref.id, effects);
  });

  await attachStartedRound(deps, input, {
    started, session, root, attemptIndex, actionController: gateway.actionController, surface,
    appliedPolicies: fences.appliedPolicies, exactPermissions: fences.exactPermissions, work, mcp,
    hasActions: Boolean(gateway.actionTools?.names.length), projectDirectory: materials.projectDirectory,
    plan, stepBoard: materials.stepBoard, stopping: () => fences.stopping.current !== undefined || fences.isAborted(),
  });
  lifecycle.markReady();
  // Recorded once with the round, and reported only when the owner update succeeded: the files the SDK actually packed, and which languages it can understand (A4).
  const freeze = async <K extends "instructions" | "code_intelligence">(key: K, value: AgentFrozenStart[K] | undefined) => value
    && await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.frozen[key] = structuredClone(value); }).then(() => value, () => undefined);
  const instructions = await freeze("instructions", roundInstructions(input, started.pack)), code_intelligence = await freeze("code_intelligence", await codeReadiness);
  work?.assertCurrent();
  const desktopTargets = [...new Set([...index.attempts.flatMap(item => item.desktop_target ? [item.desktop_target] : []),
    ...(surface.desktop_target ? [surface.desktop_target] : [])])];
  return {
    ...roundHandle(deps, input, { started, session, compactionConnection, attemptIndex, actionController: gateway.actionController, surface, stopping: fences.stopping, onAborted: fences.onAborted, actionReviews: gateway.reviews, hostStop: lifecycle.hostStop }),
    ...(surface.desktop_target ? { desktop_target: surface.desktop_target } : {}), ...(surface.no_browser ? { no_browser: surface.no_browser } : {}),
    skill_read_pages: gateway.results.skill_read_pages, capability_words: gateway.capability_words, step_subjects: gateway.step_subjects, step_looks: gateway.step_looks, memories_answered: gateway.memories_answered,
    ...(desktopTargets.length ? { desktop_targets: desktopTargets } : {}), ...(instructions ? { instructions } : {}), ...(code_intelligence ? { code_intelligence } : {}),
  };
}

/** Rolls back every resource acquired during a failed round start, preserving AggregateError semantics. */
export async function cleanupFailedRoundStart(deps: RunDeps, input: PrologueStartInput, fences: RoundFences, error: unknown): Promise<never> {
  const { runtime, state } = deps;
  const { accepted, lifecycle, actionController, actionReviews, gatewayHookId, surface, extensions, unsubMcp } = fences.cleanup;
  fences.runDone.abort();
  fences.onAborted();
  actionController?.abort();
  for (const [id, helperRun] of [...fences.activeHelpers]) {
    state.actionControllers.get(id)?.abort();
    void stopSdkRun(helperRun).catch(() => undefined);
  }
  if (!accepted) fences.over("round");
  const startFailures: unknown[] = [error];
  let lifecycleDisposed = false;
  let cancelFailed = false;
  if (accepted) {
    stopControl(accepted.run, accepted.control, "cancelled");
    try {
      await accepted.run.cancel();
      if (lifecycle) {
        lifecycle.dispose("cancelled");
        lifecycleDisposed = true;
      }
    } catch (failure) {
      cancelFailed = true;
      lifecycle?.markReady();
      startFailures.push(failure);
    }
  }
  if (!accepted || lifecycleDisposed) unsubMcp?.();
  const lifecycleOwnsCleanup = lifecycleDisposed || (lifecycle !== undefined && (cancelFailed || lifecycle.isSettled()));
  if (!lifecycleOwnsCleanup) {
    if (!accepted && !deps.effects.accepted()) await deps.effects.detach(() => fences.openings.discard());
    if (actionReviews && state.actionReviews.get(input.session_id) === actionReviews) state.actionReviews.delete(input.session_id);
    if (!accepted && gatewayHookId) {
      runtime.hooks.unregister(gatewayHookId);
      state.gatewayHooks.delete(input.session_id);
    }
    if (surface) {
      try { await surface.release("failed"); } catch (failure) { startFailures.push(failure); }
    }
    if (extensions) {
      try { await extensions.close(); } catch (failure) { startFailures.push(failure); }
    }
  }
  if (startFailures.length > 1) throw new AggregateError(startFailures, "Run start and cleanup failed");
  throw error;
}
