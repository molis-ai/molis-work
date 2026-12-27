import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AgentRoundOrigin } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { prepareToolClauses, type ActionLabels } from "./prologue-round-setup.js";
import { modelReceipts } from "./prologue-round-setup.js";
import { DELEGATION_TOOLS, feedbackFor } from "../gateway-prompts.js";
import { earlierStepReader } from "./prologue-earlier-steps.js";
import { OPENING_NONE, ROLE_POINTER } from "../run-prompts.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import { modelIdleMsOf } from "./prologue-common.js";
import { goingOnFrom, heldByStop, stillThere } from "./prologue-collaboration.js";
import { resultSubmissionTool } from "./prologue-round-lifecycle.js";
import { roundTextReader } from "./prologue-common.js";
import { bindChildGateway, attachChildTail, childSetup, keepHelpersOnStep, keepWithinCall, limitHelperTools } from "./prologue-round-children.js";
import { sessionOpeningReader } from "./prologue-session-index.js";
import { recordOriginalInput } from "./prologue-model-switch.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isTerminalEventType, type DynamicTool, type ExactRef, type ResolveCheck, type Run, type Runtime } from "@prologue/sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAskedEachUse, permissionScopeKey, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentTextMaterialContent, type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { remindersOn, withoutQueuedReminders } from "./prologue-execution-reminders.js";
import { DEFAULT_AGENT_EXECUTION_REMINDERS } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { bindRoundTools } from "./prologue-action-tools.js";
import { createPrologueCompactor, type CompactionConnection } from "./prologue-round-lifecycle.js";
import { mcpConnectionId } from "./prologue-mcp-dispatch.js";
import { isSkillSource } from "../start-materials.js";
import { roundReferenceKinds } from "./prologue-model-switch.js";
import { DEFAULT_ROUND_EXTENSIONS, type PreparedRoundExtension } from "./prologue-round-extension.js";
import { roundGateway } from "./prologue-round-gateway.js";
import { roundInstructions } from "./prologue-round-lifecycle.js";
import { protocolSupportsKnob, runModelParams } from "./prologue-common.js";
import { rolePromptReader } from "./prologue-model-switch.js";
import { childGrant } from "./prologue-subagents.js";
import type { SurfaceAttachment } from "./prologue-surfaces.js";
import type { PrologueEvent } from "./prologue-stream.js";
import type { PrologueRuntimePort, PrologueStartInput } from "./prologue.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { roundMcp } from "./prologue-mcp-dispatch.js";
import { stopSdkRun } from "./prologue-common.js";
import { bindWorkDelegation, type PrologueWorkDelegation } from "./prologue-delegations.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { worksOnBoard } from "../tool-catalog.js";
import { readerFacts } from "./prologue-memory-values.js";
import type { RunDeps, Session, ChildRole, ChildMaterials, ChildDispatches, Started } from "./prologue-node-port.js";
import { conversationRoot, roundCharacter, roundChecks, roundMaterials, roundPanel, roundSurface, roundBinding, roundFocus, systemTools } from "./prologue-round-setup.js";
import { watchChild } from "./prologue-round-children.js";
import { watchRoundLifecycle, roundReminders, attachStartedRound, roundHandle } from "./prologue-round-lifecycle.js";
import { observationRetention } from "./prologue-frozen.js";
import { roundOpenings, wholeOf, type MountedOpening, type RoundOpenings } from "./prologue-openings.js";
import { OPENING, materialOpening, type ToldOpening } from "../rounds/openings.js";
import { markDispatchRefusal } from "../inference.js";

/**
 * Starting one round on the Prologue runtime (W4-06 moved `startAgentRun` here from the Node composition, in stages):
 * the round's folder is checked against the frozen grant, the round's gateway, child roles, materials, surface and
 * Character are put together, its intent is saved before the SDK can dispatch anything, then the run is started and
 * handed back with its controls.
 */

// Codes the runtime raises before it creates a run: nothing ran, so the attempt is a settled refusal. The session's
// checks before any write (a run parked on a question, one being recovered or handed over, a parked set it could not
// read back) are among them.
const REFUSED_BEFORE_RUN = new Set(["AGENT_START_INVALID", "CONTEXT_BUDGET_EXCEEDED", "CONTEXT_SOURCE_MISSING", "CONTEXT_INBOUND_HELD", "EFFECT_RECONCILE_REQUIRED",
  "SESSION_RUN_PARKED", "SESSION_RECOVERY_BUSY", "SESSION_HISTORY_UNAVAILABLE"]);

/**
 * What the round was given to act on, as the Host froze it: a folder, the Host's actions (one tool each or the gateway), and whether
 * it was given nothing at all (not even the side panel) — a pure inference round, which gets no tool of the adapter's either, only the
 * reader of long texts when its conversation holds one: its own words, never an action's answer.
 */
interface RoundReach { readonly folder: boolean; readonly actions: boolean; readonly bare: boolean }

function reachOf(input: PrologueStartInput): RoundReach {
  const folder = input.root_path !== undefined, actions = Boolean(input.actions || input.action_gateway);
  return { folder, actions, bare: !folder && !actions && !input.character.tools.length && !input.mcp_tools?.length && !input.mcp_sources?.length
    && !input.subagents?.length && !input.skills?.length && !input.provenance.frozen.execution_plan && !input.side_panel };
}

/** The round is for the session it names, and its folder is the one the Host froze: a tool that works in a folder needs one. */
function assertRound(input: PrologueStartInput, index: SessionIndex | undefined): asserts index is SessionIndex {
  if (!index) throw new Error("Session owner mismatch");
  if ((input.root_path === undefined) !== (input.provenance.frozen.directory === undefined)
    || input.root_path !== undefined && input.root_path !== input.provenance.frozen.directory?.canonical_path) throw new Error("Run directory differs from the frozen grant");
}

/**
 * The caller is checked once more, then only this invocation's prepared intent is recorded: acceptance is the SDK's
 * initial durable Run commit. `abandon` takes back an intent the SDK never accepted.
 */
async function recordAttempt(deps: RunDeps, input: PrologueStartInput, attempt: SessionIndex["attempts"][number], openings: Pick<RoundOpenings, "needed">) {
  const intent = structuredClone({ ...attempt, ...(input.memory ? { memory_context: {
    spaces: input.memory.spaces, ...(input.memory.character_id ? { character_id: input.memory.character_id } : {}), consumer: input.memory.consumer, ...(input.memory.for_plugin ? { for_plugin: input.memory.for_plugin } : {}), current_scene: input.memory.current_scene,
    ...(input.memory.facts ? { facts: input.memory.facts } : {}),
    ...(input.memory.usage ? { usage: input.memory.usage } : {}),
  } } : {}) });
  await input.beforeStart?.(); requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous");
  let attemptIndex = -1;
  await deps.index.update(input.session_id, index => {
    attemptIndex = index.attempts.length;
    recordOriginalInput(index, intent, input.original_input);
    for (const round of [index.forked_from, ...index.attempts]) if (round?.told) round.told = round.told.filter(openings.needed);
    index.attempts.push(intent);
    if (input.session_title) index.title = input.session_title;
    if (input.session_item !== undefined) index.item_id = input.session_item;
  });
  const abandon = () => deps.effects.detach(() => deps.index.update(input.session_id, saved => {
    const held = saved.attempts[attemptIndex];
    if (held && !held.run_id && isDeepStrictEqual(held, intent)) saved.attempts.splice(attemptIndex, 1);
  }));
  // Packing can discover an overrun after seeing the session opening. Revise only this still-unaccepted intent.
  const recordMaterials = async (materials: AgentFrozenStart["text_materials"], told: readonly ToldOpening[]) => {
    await deps.index.update(input.session_id, saved => {
      const held = saved.attempts[attemptIndex];
      if (!held || held.run_id || !isDeepStrictEqual(held, intent)) throw agentErrors.capability_unavailable("Start intent changed before material commit", { key: "common.error.invalid" });
      held.frozen.text_materials = structuredClone(materials);
      held.told = structuredClone([...told]);
    });
    intent.frozen.text_materials = structuredClone(materials);
    intent.told = structuredClone([...told]);
  };
  return { attemptIndex, abandon, recordMaterials };
}

/** The SDK rejects blank queries. Test for content but pass the selected string whole, without the opening system messages. */
function recallText(task: string, query?: string): { taskText?: string } {
  const taskText = [query, task].find(text => text?.trim());
  return taskText ? { taskText } : {};
}

/** What the SDK is asked to start: the session, workspace, history, children, context, compaction, model and agent. */
function sdkStart(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, parts: {
  readonly compactionConnection: CompactionConnection;
  readonly reader?: ReturnType<typeof roundTextReader>;
  readonly readOpening: ReturnType<typeof sessionOpeningReader>;
  readonly submitResult?: ReturnType<typeof resultSubmissionTool>;
  readonly work?: PrologueWorkDelegation; readonly attemptIndex: number; readonly session: Session; readonly root: { ref: ExactRef<"authorized-root"> } | undefined; readonly bare: boolean; readonly credentialRef: ExactRef<"credential"> | undefined;
  readonly childRoles: Map<string, ChildRole>; readonly childMaterials: ChildMaterials; readonly childDispatches: ChildDispatches;
  readonly runTools: string[];
  readonly isRevoked: () => boolean;
  readonly revocationSignal?: AbortSignal;
  /** `watchChild`: a helper's run holds what the round's sends are checked by until it is over. */
  readonly holds: (run: Run) => void;
  readonly usePolicy: (id: string, assertCurrent: () => void) => void;
  readonly childScope: (enter: () => void) => void;
  readonly character: { ref: ExactRef<"character"> }; readonly textResources: MountedOpening[];
  readonly tools: DynamicTool[];
  readonly pinnedMemory: Awaited<ReturnType<typeof roundCharacter>>["pinnedMemory"];
  readonly tail: readonly string[];
  readonly binding: { board: string; node?: string; requestKey?: string } | undefined;
  readonly referenceKinds?: Array<{ kind: string; title: string }>;
  readonly resolveCheck?: ResolveCheck;
  readonly modelIdleMs?: number;
  readonly repeatNotice?: boolean;
}): Parameters<Runtime["startAgentRun"]>[0] {
  const { session, root, bare, credentialRef, childRoles } = parts;
  const { budget, reasoning_effort, model_context } = input.provenance.frozen;
  const params = { ...runModelParams(input.model, budget, reasoning_effort, model_context?.window_tokens),
    // The model's own reasoning goes back as it came, within a round and from one to the next: a service that caches by exact prefix then
    // reads the conversation at its cached price, instead of all of it again each round.
    ...(input.model.wire?.replay_reasoning && protocolSupportsKnob(input.model.protocol, "reasoningReplay") ? { reasoningReplay: true } : {}) };
  const cache = input.model.prompt_cache === undefined || input.model.prompt_cache === "off" ? {} : { promptCache: input.model.prompt_cache };
  const tools = [parts.reader, parts.submitResult, ...parts.tools].filter(tool => tool !== undefined);
  return {
    session,
    onAccepted: deps.effects.acceptance(),
    ...(parts.resolveCheck ? { resolveCheck: parts.resolveCheck } : {}),
    ...(tools.length ? { tools } : {}),
    ...(parts.binding ? { collaboration: { board: parts.binding.board, ...(parts.binding.node ? { node: parts.binding.node } : {}) } } : {}),
    // A root-free role with a long task can read its own frozen inputs. Its tool names still come solely from this round.
    ...(root ? { rootRef: root.ref } : !bare || parts.reader ? { workspace: "app" as const } : { workspace: "none" as const }),
    history: "session" as const, readOpening: parts.readOpening,
    // Supplements kept in the session for the next round come in only when the Host says so (specs/ai-input-receipts §4.4).
    ...(input.queued ? { queued: input.queued } : {}),
    ...(childRoles.size ? { subagents: {
      ...(input.childSlot && { admission: "app" as const, dispatchAs: DELEGATION_TOOLS.start, childScope: parts.childScope }),
      onStarted: watchChild(deps, input, index, parts.attemptIndex, {
        roles: childRoles, materials: parts.childMaterials, dispatches: parts.childDispatches, root, work: parts.work, isRevoked: parts.isRevoked, revocationSignal: parts.revocationSignal, usePolicy: parts.usePolicy, holds: parts.holds,
      }),
    } } : parts.runTools.includes(DELEGATION_TOOLS.start) ? {
      // Keep the SDK's pre-pruning argument check even when this Character has no native child role.
      // The canonical tool grant still refuses any nested subagent call.
      subagents: { dispatchAs: DELEGATION_TOOLS.start },
    } : {}),
    // Packed against the model's own window when it states a smaller one than the runtime default.
    ...(input.compaction || input.provenance.frozen.model_context || input.project_trusted ? { context: {
      // The repository's own instruction files come in only when the Host trusted the project (S-project-instructions-trust).
      ...(input.project_trusted ? { projectTrusted: true } : {}),
      // A round never ends for want of room (decision 118): a compaction that fails goes on with what fits, and what no longer
      // fits gives way in the runtime, in the same round.
      ...(input.compaction ? { compactAboveTokens: input.compaction.above_tokens, continueWhenCompactionFails: true, ...(input.compaction.keep_ratio === undefined ? {} : { keepTailRatio: input.compaction.keep_ratio }), ...observationRetention(input.provenance.frozen.model_context?.window_tokens) } : {}),
      ...(input.provenance.frozen.model_context ? { windowTokens: input.provenance.frozen.model_context.window_tokens } : {}),
    } } : {}),
    ...(input.compaction ? {
      compactor: createPrologueCompactor({ runtime: deps.runtime, prompt: input.compaction.prompt, connection: parts.compactionConnection,
        ...(params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens }),
        ...(deps.trackTextRun ? { trackTextRun: deps.trackTextRun } : {}),
        selectPrompt: clause => input.selectPrompt?.(clause, input.provenance.frozen.compaction!.prompt_id) }),
      ...(deps.options.beforeCompaction ? { beforeCompaction: deps.options.beforeCompaction } : {}),
    } : {}),
    start: {
      protocol: input.model.protocol,
      endpoint: input.model.endpoint,
      model: input.model.model,
      credentialRef,
      ...(Object.keys(params).length ? { params } : {}),
      // A round with a time budget keeps that budget; one without has no platform clock (Decision 88 D8). R8 (A2#35): the SDK's
      // native idle timeout stops a stream that stays silent too long (user 2026-12-10); MAX_TIMER_MS keeps the SDK timer finite.
      timeoutMs: input.provenance.frozen.budget?.max_duration_ms ?? MAX_TIMER_MS,
      ...(parts.modelIdleMs === undefined ? {} : { idleTimeoutMs: parts.modelIdleMs }),
      // The round's own words ride at the tail of the dynamic system part, after the cached instructions (decision 92 ⑤).
      messages: [...parts.tail.map(text => ({ role: "system" as const, zone: "dynamic" as const, text })),
        { role: "user", text: input.provenance.paged_task?.opening ?? input.task }],
      // Images the person brought ride on every model call of this Run; their bytes are spliced in by the Host.
      ...(input.image_materials?.length ? { attachments: input.image_materials.map(image => ({ ref: { kind: "resource" as const, id: image.resource.id, revision: image.resource.revision }, as: "original" as const })) } : {}),
      // `off` sends no field, so a Run with caching turned off is byte for byte the request it would have been before caching existed.
      ...cache,
    },
    agent: {
      budget: {
        // No turn limit unless the caller gave one (decision 118): a round ends once its steps have, or once nothing moves on. Said
        // outright, because the SDK takes a missing number to mean 20.
        maxTurns: input.provenance.frozen.budget?.max_turns ?? Number.MAX_SAFE_INTEGER,
        ...(input.provenance.frozen.budget?.max_total_tokens === undefined ? {} : { maxTokens: input.provenance.frozen.budget.max_total_tokens }),
        // R8 (A2#35): an unbudgeted round has no deadline. Infinity disarms the SDK wall-clock timer.
        maxWallClockMs: input.provenance.frozen.budget?.max_duration_ms ?? Infinity,
      },
      // A round that takes up a continuation starts under its request key: the Runtime lets only one run do that.
      idempotencyKey: parts.binding?.requestKey ?? `molis-work-${input.session_id}-${randomUUID()}`,
      mode: input.mode,
      toolNames: parts.runTools,
      mcpConnections: [...new Set([...(input.mcp_tools ?? []), ...(input.mcp_sources ?? [])].map(mcpConnectionId))],
      characterRef: parts.character.ref,
      ...(parts.textResources.length ? { mount: { textResources: parts.textResources } } : {}),
      // Memory IDs reach the model only in a round that can address a memory: the capability gateway (forget, replace, or a Memory
      // Action from the directory) or a frozen Memory Action. Elsewhere they were tokens on every recalled memory that nothing
      // could use (BL-1073).
      // What was recalled stays in the conversation too, by version: each run reads it again, and one the person deleted or changed is gone.
      ...(input.memory ? { memory: { stays: true as const, consumer: input.memory.consumer, currentScene: input.memory.current_scene,
        addressable: !!input.action_gateway || !!input.actions?.tools.some(tool => (tool.provider_id ?? tool.provider.provider_id) === MEMORY_PROVIDER_ID),
        ...readerFacts(input.memory),
        scopes: input.memory.scopes, resident: parts.pinnedMemory, task: input.memory.task, skip: input.memory.skip,
        ...(input.memory.task && !input.memory.skip ? recallText(input.task, input.memory.task_text) : {}),
        ...(input.memory.namespaces ? { filter: { namespace: input.memory.namespaces } } : {}),
        budgetChars: input.memory.budget_chars, budgetTokens: input.memory.budget_tokens } } : {}),
      // This round's project's kinds replace the Runtime's built-in ones; its subagents keep them (BL-152).
      ...(parts.referenceKinds ? { askUserReferenceKinds: parts.referenceKinds } : {}),
      ...(parts.repeatNotice === false ? { repeatNotice: { consecutiveErrors: Infinity, repeatedCalls: Infinity, repeatedText: Infinity } } : {}),
    },
  };
}

/** Start one round: the stages above, in order. */
export async function startPrologueRun(deps: RunDeps, input: PrologueStartInput): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const index = await deps.index.read(input.session_id);
  assertRound(input, index);
  const work = await bindWorkDelegation(deps.delegations, input, index.owner);
  let restore: (() => void) | undefined, callerOwn: (() => void) | undefined;
  if (work) {
    const original = input;
    const assertStart = () => { requireSynchronous(original.assertBeforeStart?.()); work.assertCurrent(); };
    const assertDispatch = () => { requireSynchronous(original.assertBeforeDispatch?.()); work.assertCurrent(); };
    // The caller's own check without the work's: a round whose work the person ended is still its caller's (S-subtask-stop-record).
    callerOwn = () => { requireSynchronous(original.assertBeforeDispatch?.("stop-record"), "Final authorization check must be synchronous"); };
    input = { ...original, assertBeforeStart: assertStart, assertBeforeDispatch: assertDispatch, beforeStart: async () => {
      await original.beforeStart?.(); assertStart();
    } };
    restore = deps.effects.bindStart(input);
  }
  try { return await startBoundRound(deps, input, index, reachOf(input), work, callerOwn); }
  catch (error) { work?.release(); throw error; }
  finally { restore?.(); }
}

/** Subscribes a live run to owner-level non-delegation revocations in `UnifiedPermissionService` (`C-09`, `ai-05`). */
export function pluginRevocationSignal(
  permissions: UnifiedPermissionService | undefined,
  owner: Pick<SessionIndex["owner"], "plugin_id" | "project_id">,
  done: AbortSignal,
): AbortSignal | undefined {
  if (!permissions || !owner.plugin_id) return undefined;
  const controller = new AbortController();
  const isAssistant = owner.plugin_id === ASSISTANT_PLUGIN_ID;
  const homeScope = permissionScopeKey({ kind: "home" });
  const subjectKey = subjectKeyOf(isAssistant ? { kind: "assistant" } : { kind: "plugin", pluginUuid: owner.plugin_id });
  const partitionScope = owner.project_id ? permissionScopeKey({ kind: "partition", partitionId: owner.project_id }) : undefined;
  const unsubscribe = permissions.onRevoked(event => {
    if (event.capability.startsWith("delegation:")) return;
    if (isAskedEachUse(event.capability)) return;
    // Per-action Assistant switches (`assistant:disabled:*`, `assistant:confirm:*`) are enforced per action by
    // `AssistantActionPolicies.hold()` so turning off one action rejects that action without aborting unrelated work (`APR-07`, `APR-08`).
    if (isAssistant && (event.capability.startsWith("assistant:disabled:") || event.capability.startsWith("assistant:confirm:"))) return;
    if (event.subjectKey !== subjectKey) return;
    if (event.scopeKey !== homeScope && event.scopeKey !== partitionScope) return;
    unsubscribe();
    controller.abort(agentErrors.review_not_permitted(isAssistant ? "Assistant grant revoked" : "Plugin grant revoked", { key: "workbench.prologue.error.run-revoked" }));
  });
  done.addEventListener("abort", () => unsubscribe(), { once: true });
  return controller.signal;
}

/** What of its conversation is still open as a round begins: it goes on from that, by itself or with an answer that was kept, or somebody began it meanwhile. */
async function openBefore({ waitsPort }: RunDeps, { session_id, queued_wait_id, answers }: PrologueStartInput, goingOn: ReturnType<typeof goingOnFrom>): Promise<AgentRoundOrigin | undefined> {
  const itself = goingOn && !queued_wait_id, rounds = answers ? [answers] : await waitsPort.waitedFor(session_id, itself ? goingOn.wait_id : undefined);
  return rounds.length ? { rounds, ...(itself || answers ? {} : { said: true as const }) } : undefined;
}

async function startBoundRound(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, reach: RoundReach, work?: PrologueWorkDelegation, callerOwn?: () => void): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const { runtime, state } = deps;
  const modelIdleMs = modelIdleMsOf(input.provenance.frozen.budget?.max_duration_ms === undefined
    ? deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined);
  // The person's execution reminder switches, read once for the round and kept with it; repeat notices as the runtime holds them (62-4B-1f).
  const switches = deps.options.executionReminders?.() ?? DEFAULT_AGENT_EXECUTION_REMINDERS;
  input.provenance.frozen.execution_reminders = structuredClone(switches);
  const ref = state.sessions.get(input.session_id);
  const stopping: { current: Promise<void> | undefined; replyOnly?: true } = { current: undefined };
  // What the Host is having the session go on from, when this is the round it asked for: the person may start one of their own meanwhile.
  const goingOn = input.started_by === "person" || input.started_by === "telling" ? undefined : goingOnFrom(runtime, input.session_id);
  // A round of theirs may have taken it up, or it was given up: then this one starts nothing (S-continuation-start). One they queued is taken out of its queue below, and that says the same.
  const assertStillThere = () => {
    if (goingOn && !input.queued_wait_id && !stillThere(runtime, goingOn)) throw agentErrors.queue_given_up("What the session was to go on from was given up or taken up", { key: "workbench.agent-host.error.wait-given-up" });
  };
  const runDone = new AbortController();
  const allDone = new AbortController();
  let aborted = false;
  let revoked = false;
  let accepted: Started | undefined;
  let lifecycle: ReturnType<typeof watchRoundLifecycle> | undefined;
  let actionController: AbortController | undefined;
  let actionReviews: ReturnType<typeof roundGateway>["reviews"] | undefined;
  let gatewayHookId: string | undefined;
  let extensions: PreparedRoundExtension | undefined;
  let surface: SurfaceAttachment | undefined;
  const openings = roundOpenings(runtime, index);
  let unsubMcp: (() => void) | undefined;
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
    actionController?.abort();
    if (accepted) void stopSdkRun(accepted.run).catch(() => undefined);
    for (const [id, helperRun] of [...activeHelpers]) {
      state.actionControllers.get(id)?.abort();
      void stopSdkRun(helperRun).catch(() => undefined);
    }
  };
  const revocationSignals = [input.revocationSignal, pluginRevocationSignal(deps.options.permissions, index.owner, allDone.signal)]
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
      const state = runtime.effects.get(ref)?.state;
      if (state !== "awaiting-approval" && state !== "authorized" && state !== "dispatching") exactPermissions.delete(id);
    }
    return exactPermissions.values();
  };
  try {
    const mcp = input.mcp_tools?.length || input.mcp_sources?.length ? roundMcp(runtime, deps.mcpLibrary, index.owner, input, deps.network) : undefined;
    // The Skills the round picks for itself get a share of this model's window as their text budget (D-15), not a fixed count.
    const windowTokens = input.provenance.frozen.model_context?.window_tokens;
    if (windowTokens) for (const client of new Set([input.action_gateway?.client, input.actions?.client])) client?.budgetSkills?.(skillAutoChars(windowTokens));
    const gateway = roundGateway(deps, input, reach.bare, () => stopping.current !== undefined || aborted, work, mcp, DEFAULT_ROUND_EXTENSIONS, undefined, openings);
    actionController = gateway.actionController;
    actionReviews = gateway.reviews;
    gatewayHookId = gateway.hookId;
    extensions = gateway.extensions;
    const { actionTools, parameterBranches, toolOverrides, excludedHostTools, hasExtensionTools } = gateway;
    // Which languages this round can understand (A4), looked up while it starts: a directory listing and PATH, nothing started or fetched.
    const codeReadiness = extensions.codeIntelligenceReadiness?.();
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
    const childDispatches: ChildDispatches = { prepared: new Map(), runs: new Map() };
    const labels = new Map<string, ActionLabels>();
    if (actionTools) labels.set(input.session_id, actionTools.effects);
    const dispatchGuard = { assertCurrent: assertDispatchCurrent, mcp: mcp?.dispatch, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), prepareDispatch,
      bindModelDispatch: modelReceipts(state, input.session_id, input.onModelDispatch, childDispatches.runs, labels, allDone.signal),
      beforeEffect: async () => { const fence = await prepareDispatch(); fence(); } };
    const { goneSources, keptFromAi = () => false } = input, stopped = () => runDone.signal.aborted || stopping.current !== undefined || aborted;
    const recheckTold = goneSources && (async () => { for (const { whole } of await openings.recheck({ goneSources, keptFromAi, stopped, assertCurrent: assertDispatchCurrent })) if (whole) originals.delete(whole.id); });
    /** What the caller said its held texts repeat, by the id each is read by. */
    const heldQuotes = new Map<string, readonly MaterialRef[]>();
    const originals = new Map((input.text_materials ?? []).filter(item => item.read_by_range).map(item => [item.material_id, wholeOf(item)]));
    const submitResult = input.character.result_schema
      ? resultSubmissionTool(input.character.result_schema, input.session_id, dispatchGuard.beforeEffect, input.selectPrompt) : undefined;
    const surfaceControl = { ...dispatchGuard,
      assertCurrent: () => { if (!accepted) requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); assertDispatchCurrent(); },
      beforeEffect: async () => { if (accepted) return dispatchGuard.beforeEffect(); await input.beforeStart?.(); surfaceControl.assertCurrent(); },
    };
    const resolveCheck = await roundChecks(deps, input, index);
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
    if (helper) limitHelperTools(runtime, input.session_id, helper.tools, runDone.signal);
    if (input.provenance.frozen.one_call) keepWithinCall(runtime, input.session_id, feedbackFor(input.selectPrompt)("oneCall"), runDone.signal);
    else if (childRoles.size && input.character.tools.includes("board-open")) keepHelpersOnStep(runtime, input.session_id, () => feedbackFor(input.selectPrompt)("delegateStep"), runDone.signal);
    const plan = input.provenance.frozen.execution_plan;
    // A round works on the board when it carries a plan, may hand out sub-tasks, or holds any tool the catalog marks as
    // working on the board (a delegation tool of the capability gateway included): it stands on its conversation's board,
    // and is told once how the board is used.
    const roundTools = [...input.character.tools, ...(actionTools?.names ?? [])];
    const onBoard = Boolean(plan) || childRoles.size > 0 || worksOnBoard(roundTools);
    const materials = await roundMaterials(deps, input, index, session, openings, onBoard, plan, roundTools.includes("board-report"));
    for (const whole of materials.wholes) originals.set(whole.id, whole);
    const panel = roundPanel(deps, input, index);
    surface = await roundSurface(deps, input, index, session, surfaceControl, panel);
    const readObservationText = surface.readObservationText;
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
    const readEarlierStep = earlierStepReader(deps, session, input.action_gateway?.client ?? input.actions?.client, feedbackFor(input.selectPrompt), runDone.signal);
    const reader = !reach.bare || originals.size || hasPagedHistory || readObservationText ? roundTextReader(async (id, offset, length, runId) => {
      const fence = await prepareDispatch();
      runDone.signal.throwIfAborted();
      fence();
      const original = originals.get(id), past = pastTasks.get(id), kept = original || past ? undefined : await input.readHeldText?.(id, runDone.signal);
      if (kept?.quotes) heldQuotes.set(id, kept.quotes);
      const text = original?.text ?? past?.text ?? kept?.text;
      runDone.signal.throwIfAborted();
      fence();
      if (text !== undefined) {
        const page = gateway.results.page(text, offset, length, {});
        const start = offset - (original?.header ?? past?.header ?? 0), end = start + page.text.length;
        if (original) input.materialDispatch?.select(id === input.provenance.paged_task?.id ? null : id, start, end);
        if (past) input.materialDispatch?.replay(past.spans, start, end);
        return page;
      }
      const page = await gateway.results.read(id, offset, length);
      runDone.signal.throwIfAborted();
      fence();
      if (page) return page;
      const observation = await readObservationText?.(id, offset, length);
      if (observation) return { ...observation, source: "untrusted-browser-observation" };
      const earlier = await readEarlierStep(id, runId);
      runDone.signal.throwIfAborted();
      fence();
      return earlier && gateway.results.page(earlier.text, offset, length, earlier.kind === "step" ? { source: "untrusted-earlier-result" } : {});
    }, index.ref.id, input.selectPrompt, id => {
      const quotes = heldQuotes.get(id);
      return originals.has(id) ? openings.whole(id) : quotes ? openings.of(subject => quotes.some(quote => quote.subject.kind === subject.kind && quote.subject.id === subject.id)) : gateway.results.from(id);
    }) : undefined;
    // A round the person queued, started because its wait is over or because they start it now anyway: it is taken out of the queue
    // here, before the round's intent is recorded and long before a tool can run, so nothing starts it a second time and the cell does
    // not keep the conversation waiting on them. One no longer there was given up meanwhile: this start is refused (C-09). A start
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
    if (focus) materials.textResources.splice(materials.boardAt, 0, ...await openings.stage([{ text: focus, name: OPENING.board, label: "agent-board-focus" }]));
    // What was asked in the round it goes on from was asked to be done by the Skills chosen there.
    // What is put together for the platform's ask may have been so before a pick that was made since: only one from before the ask is surely in it.
    const { saw_pick } = goingOn ?? input;
    const goes_on_from = await openBefore(deps, input, goingOn), { goes_on, continued_from } = input.provenance.frozen;
    // A step that was held for the person is given back as they have it go on, and waits no more: then only the round itself says which it was.
    const skills = await openings.again(goes_on_from && (goes_on || !goes_on_from.said) ? goes_on_from.rounds : goes_on && continued_from ? [continued_from.run_id] : [], ({ quotes }) => quotes?.some(isSkillSource));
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
        materials.textResources.push(...await openings.stage([{ text: agentTextMaterialContent(material, deps.options.budgets?.untrustedChars), name: materialOpening(material.material_id), label: "agent-material" }]));
        const { material_id, title, delivery: mode } = material;
        input.provenance.frozen.text_materials.push({ material_id, title, delivery: mode });
      }
      // The SDK intersects a named child's tools with the parent ceiling. Each reader holds only its own role's text.
      const tools: DynamicTool[] = [];
      if (delivery.materials.length || childMaterials.size) {
        const roleReader = rolePromptReader(delivery.originals, input.session_id, assertDispatchCurrent,
          windowTokens, deps.options.budgets, input.materialDispatch?.deferInstructions(delivery.originals.keys()), input.selectPrompt);
        // Run tools are inherited and override a child's own session tools. Bind each role's pages to its session.
        if (childMaterials.size) await runtime.sessions.open(session.ref, { tools: [...(dynamicTools ?? []), roleReader] });
        else tools.push(roleReader);
      }
      if (materials.stepBoard) tools.push(deps.stepBoards.progressTool(materials.stepBoard, input.session_id, assertDispatchCurrent, input.selectPrompt));
      return { character, runTools, pinnedMemory, tail, tools, paged: delivery.materials.length };
    };
    let prepared = await prepareRole(false);
    const endings = async () => { const over = await openings.end(OPENING_NONE.body); if (over.length) input.selectPrompt?.(OPENING_NONE); return over; };
    let ended = await endings();
    const referenceKinds = await roundReferenceKinds(deps.options, index.owner);
    // Exchange our reference for one Prologue can resolve, before the Run is started rather than when it first calls out.
    const credentialRef = await deps.credentials.modelRefFor(input.model.credential_ref);
    // A reminder an earlier round never got the answer to may wait in the session's queue: it is not carried into this round. Taken
    // out under the start's own check, before its intent is recorded, so a failure here leaves no attempt behind.
    if (input.queued || Object.values(index.supplements ?? {}).some(item => item.reminder)) {
      await surfaceControl.beforeEffect();
      await withoutQueuedReminders(index, session);
    }
    // For what a plugin's job starts: the Assistant has its own word on a stop, and a part it handed out still comes back after one.
    if (goingOn && input.started_by === "job" && await heldByStop(runtime, goingOn)) throw agentErrors.queue_given_up("The person stopped the session while this round was prepared", { key: "workbench.agent-host.error.wait-given-up" });
    assertStillThere();
    const { attemptIndex, abandon, recordMaterials } = await recordAttempt(deps, input, { ...input.provenance, task: input.task, ...(root ? { root_ref: root.ref } : {}),
      ...(input.model_selection ? { model_selection: structuredClone(input.model_selection) } : {}),
      frozen_model: structuredClone(input.model), told: [...openings.told],
      ...(materials.stepBoard ? { plan_revision: materials.stepBoard.revision } : {}), ...(goingOn && !input.queued_wait_id ? { by_itself: true as const } : input.started_by === "telling" ? { telling: true as const } : {}), ...(goes_on_from ? { goes_on_from } : {}), ...(panel ? { side_panel: true as const } : {}), ...(saw_pick ? { saw_pick } : {}), ...(childRoles.size ? { subagent_roles: [...childRoles] } : {}),
      ...(input.delivered_questions?.length ? { delivered_questions: [...input.delivered_questions] } : {}),
      ...(surface.desktop_target ? { desktop_target: surface.desktop_target } : {}) }, openings);
    const dispatchCompaction = <T>(send: () => Promise<T>) =>
      deps.dispatchGuards.run({ ...dispatchGuard, recheckTold, bindModelDispatch: () => () => input.onModelDispatch?.(input.provenance.frozen.compaction!.prompt_id) }, send);
    state.replyScopes.set(input.session_id, { actions: reach.actions, reader: input.action_gateway?.client.reader ?? "person", task: input.task });
    const compactionConnection: CompactionConnection = { current: {
      protocol: input.model.protocol, endpoint: input.model.endpoint, model: input.model.model, credentialRef } };
    // A new Run owns its dispatch scope. A callback from a completed Run may have asked for this start.
    const start = () => {
      const config = sdkStart(deps, input, index, {
        compactionConnection,
        childScope: enter => deps.dispatchGuards.run({ ...dispatchGuard, assertCurrent: assertChild,
          prepareDispatch: () => prepare(assertChild), beforeEffect: async () => (await prepare(assertChild))() }, enter),
        attemptIndex, session, root, bare: reach.bare, credentialRef, childRoles, childMaterials, childDispatches, isRevoked: () => revoked, revocationSignal: combinedRevocation, holds, usePolicy: (id, assert) => { appliedPolicies.set(id, assert); }, ...prepared, work, reader, readOpening, submitResult, textResources: [...materials.textResources, ...ended], binding, referenceKinds,
        ...(resolveCheck ? { resolveCheck } : {}),
        ...(modelIdleMs === undefined ? {} : { modelIdleMs }),
        repeatNotice: switches.repeat_notice,
      });
      const compact = config.compactor;
      assertStillThere();
      return runtime.startAgentRun(compact ? { ...config, compactor: request => dispatchCompaction(() => compact(request)) } : config);
    };
    const started = await deps.memoryAuthority.forAttempt(input.session_id, attemptIndex, () =>
      deps.dispatchGuards.run({ ...dispatchGuard, recheckTold }, async () => {
        try { return await start(); }
        catch (error) {
          // The SDK packs the actual history before accepting a run. Only this pre-dispatch refusal may retry.
          if ((error as { code?: string }).code !== "CONTEXT_BUDGET_EXCEEDED" || deps.effects.accepted()
            || !input.character.instructions.some(part => part.on_demand_id)) throw error;
          assertDispatchCurrent();
          const deferred = await prepareRole(true);
          if (deferred.paged <= prepared.paged) throw error;
          prepared = deferred;
          // The role may go by page only now, and what it is given then has not ended.
          ended = await endings();
          assertDispatchCurrent();
          await recordMaterials(input.provenance.frozen.text_materials, openings.told);
          return start();
        }
      }), prepareDispatch, () => over("round"), undefined, allDone.signal).catch(async (error: unknown) => {
      onAborted(); actionController?.abort();
      // Not accepted by the SDK: refused while the context was still being packed (the runtime creates the run only after
      // that) is a settled refusal; anything else, or a caller no longer current, takes the intent back.
      if (!deps.effects.accepted()) {
        const code = (error as { code?: string }).code;
        let current = true;
        try { requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); } catch { current = false; }
        // The conversation did not fit the window: nothing was sent, and the caller may say so instead of "unconfirmed".
        if (current && code === "CONTEXT_BUDGET_EXCEEDED" && error instanceof Error) markDispatchRefusal(error);
        if (!current || !code || !REFUSED_BEFORE_RUN.has(code)) await abandon();
        else await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.refused = { code, at: new Date().toISOString() }; }).catch(() => undefined);
      }
      if ((error as { code?: string }).code === "SESSION_HISTORY_UNAVAILABLE") throw agentErrors.capability_unavailable("Cannot verify original session opening for history replay", { key: "workbench.prologue.error.history-unverified" });
      throw error;
    });
    accepted = started;
    if (input.queued_wait_id) deps.conversationBoards.project.queueStarted(session.ref.id);
    if (revoked) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
    work?.accept(started.run);
    const reminders = root && remindersOn(switches) ? roundReminders(deps, input, switches, started, session, root) : undefined;
    lifecycle = watchRoundLifecycle(deps, input, { started, session, compactionConnection, projectDirectory: materials.projectDirectory, attemptIndex, actionController, surface, stepBoard: materials.stepBoard, onAborted, actionReviews, work, extensions, reminders,
      assertCallerCurrent, ...(work && callerOwn ? { stoppedByPerson: () => {
        if (revoked || !work.endedByPerson()) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
        callerOwn();
      } } : {}), onSettled: () => runDone.abort() });
    if (mcp) {
      let mcpDone = false;
      unsubMcp = started.run.subscribe(event => {
        if (event.type === "tool-result") mcp.release((event as Extract<PrologueEvent, { type: "tool-result" }>).callId);
        if (isTerminalEventType(event.type) && !mcpDone) {
          mcpDone = true;
          queueMicrotask(() => { unsubMcp?.(); });
        }
      });
    }
    watchReplyIds(state, started.run);
    // Every child this round dispatches is let out only after the round's own check passes again (the Runtime asks).
    state.dispatchChecks.set(started.run.ref.id, prepareDispatch);
    if (childRoles.size) state.childAdmissions.set(started.run.ref.id, async request => {
      const role = childGrant(childRoles, request.character);
      if (!role) throw agentErrors.role_not_declared("No authorized subagent role", { key: "common.error.invalid" });
      attachChildTail(runtime, request.childSessionId, role, allDone.signal, input.selectPrompt, request.character ? undefined : helper?.instructions);
      const originals = childMaterials.get(role)?.originals;
      const dispatch = state.childPromptDispatch?.(index.owner.plugin_id, role);
      if (dispatch) {
        prepareToolClauses(request.tools, dispatch.select);
        if (originals) dispatch.select(ROLE_POINTER);
        childDispatches.prepared.set(request.childSessionId, dispatch);
      }
      const reader = originals && rolePromptReader(originals, request.childSessionId, assertChild, windowTokens, deps.options.budgets,
        dispatch?.deferInstructions(originals.keys()), dispatch?.select);
      const ref = { kind: "session", id: request.childSessionId, revision: 1 } as const;
      // A child of a round that works through the gateway acts through a gateway of its own, bound to it here; any other child
      // has only the tools it was handed (and its role's reader).
      if (!input.action_gateway) {
        if (reader) await runtime.sessions.open(ref, { tools: [reader] });
        return;
      }
      if (!input.subagentGateway) throw agentErrors.role_not_declared("No authorized gateway for this subagent role", { key: "common.error.invalid" });
      const gateway = await input.subagentGateway(role, { runtime_id: "prologue", session_id: ref.id });
      const effects = await bindChildGateway(deps, ref, role, gateway, request.tools, {
        selectPrompt: dispatch?.select, assertCurrent: assertChild, stopping: stoppingChild, parentRun: started.run.ref.id, work, ...(windowTokens ? { windowTokens } : {}),
      }, reader);
      if (!request.character) deps.memoryAuthority.admitClone(request.parentSessionId, ref.id);
      labels.set(ref.id, effects);
    });

    await attachStartedRound(deps, input, { started, session, root, attemptIndex, actionController, surface, appliedPolicies, exactPermissions, work, mcp,
      hasActions: Boolean(actionTools?.names.length), projectDirectory: materials.projectDirectory,
      plan, stepBoard: materials.stepBoard, stopping: () => stopping.current !== undefined || aborted });
    lifecycle.markReady();
    // Recorded once with the round, and reported only when the owner update succeeded: the files the SDK actually packed, and which languages it can understand (A4).
    const freeze = async <K extends "instructions" | "code_intelligence">(key: K, value: AgentFrozenStart[K] | undefined) => value
      && await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.frozen[key] = structuredClone(value); }).then(() => value, () => undefined);
    const instructions = await freeze("instructions", roundInstructions(input, started.pack)), code_intelligence = await freeze("code_intelligence", await codeReadiness);
    work?.assertCurrent();
    const desktopTargets = [...new Set([...index.attempts.flatMap(item => item.desktop_target ? [item.desktop_target] : []),
      ...(surface.desktop_target ? [surface.desktop_target] : [])])];
    return { ...roundHandle(deps, input, { started, session, compactionConnection, attemptIndex, actionController, surface, stopping, onAborted, actionReviews, hostStop: lifecycle.hostStop }),
      ...(surface.desktop_target ? { desktop_target: surface.desktop_target } : {}),
      skill_read_pages: gateway.results.skill_read_pages, capability_words: gateway.capability_words, step_subjects: gateway.step_subjects,
      ...(desktopTargets.length ? { desktop_targets: desktopTargets } : {}), ...(instructions ? { instructions } : {}), ...(code_intelligence ? { code_intelligence } : {}) };
  } catch (error) {
    runDone.abort();
    onAborted();
    actionController?.abort();
    for (const [id, helperRun] of [...activeHelpers]) {
      state.actionControllers.get(id)?.abort();
      void stopSdkRun(helperRun).catch(() => undefined);
    }
    if (!accepted) over("round");
    const startFailures: unknown[] = [error];
    let lifecycleDisposed = false;
    let cancelFailed = false;
    if (accepted) {
      accepted.control.stop("cancelled");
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
      if (!accepted && !deps.effects.accepted()) await deps.effects.detach(() => openings.discard());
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
}
