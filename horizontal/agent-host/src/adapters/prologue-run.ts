import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type DynamicTool, type ExactRef, type ResolveBatchChecks, type Run, type Runtime } from "@prologue/sdk";
import { requireSynchronous, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAskedEachUse, permissionScopeKey, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_AGENT_EXECUTION_REMINDERS } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import { agentErrors } from "../errors.js";
import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import type { ToldOpening } from "../rounds/going-on.js";
import { modelIdleMsOf, protocolSupportsKnob, roundTextReader, runModelParams } from "./prologue-common.js";
import { bindWorkDelegation, type PrologueWorkDelegation } from "./prologue-delegations.js";
import { memoryTokens, observationRetention } from "./prologue-frozen.js";
import { mcpConnectionId } from "./prologue-mcp-dispatch.js";
import { readerFacts } from "./prologue-memory-values.js";
import { recordOriginalInput } from "./prologue-model-switch.js";
import type { ChildDispatches, ChildMaterials, ChildRole, RunDeps, Session } from "./prologue-node-port.js";
import type { MountedOpening, RoundOpenings } from "./prologue-openings.js";
import { watchChild } from "./prologue-round-children.js";
import {
  cleanupFailedRoundStart,
  createRoundFences,
  finalizeStartedRound,
  handleRunStartError,
  prepareRoundResources,
  type RoundReach,
} from "./prologue-round-launch.js";
import { aroundSummaries, createPrologueCompactor, resultSubmissionTool, type CompactionConnection } from "./prologue-round-lifecycle.js";
import type { roundCharacter } from "./prologue-round-setup.js";
import type { SessionIndex, sessionOpeningReader } from "./prologue-session-index.js";
import type { PrologueRuntimePort, PrologueStartInput } from "./prologue.js";

/**
 * Starting one round on the Prologue runtime (W4-06 moved `startAgentRun` here from the Node composition, in stages):
 * the round's folder is checked against the frozen grant, the round's gateway, child roles, materials, surface and
 * Character are put together, its intent is saved before the SDK can dispatch anything, then the run is started and
 * handed back with its controls.
 */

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
    ...(input.memory.pinned.length ? { carried: input.memory.pinned.map(one => one.memory_id) } : {}),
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
  readonly resolveBatchChecks?: ResolveBatchChecks;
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
    ...(parts.resolveBatchChecks ? { resolveBatchChecks: parts.resolveBatchChecks } : {}),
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
      compactor: createPrologueCompactor({ runtime: deps.runtime, prompt: input.compaction.prompt, connection: parts.compactionConnection, ...(params.thinking === "disabled" && { thinking: params.thinking }),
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
        budgetChars: input.memory.budget_chars, budgetTokens: input.memory.budget_tokens ?? memoryTokens(input.provenance.frozen.model_context?.window_tokens) } } : {}),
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

async function startBoundRound(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, reach: RoundReach, work?: PrologueWorkDelegation, callerOwn?: () => void): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const { runtime, state } = deps;
  const modelIdleMs = modelIdleMsOf(input.provenance.frozen.budget?.max_duration_ms === undefined
    ? deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined);
  // The person's execution reminder switches, read once for the round and kept with it; repeat notices as the runtime holds them (62-4B-1f).
  const switches = deps.options.executionReminders?.() ?? DEFAULT_AGENT_EXECUTION_REMINDERS;
  input.provenance.frozen.execution_reminders = structuredClone(switches);
  const fences = createRoundFences(deps, input, index, work, done => pluginRevocationSignal(deps.options.permissions, index.owner, done));
  try {
    const res = await prepareRoundResources(deps, input, index, reach, work, fences, modelIdleMs);
    fences.assertStillThere();
    const { attemptIndex, abandon, recordMaterials } = await recordAttempt(deps, input, {
      ...input.provenance, task: input.task, ...(res.root ? { root_ref: res.root.ref } : {}),
      ...(input.model_selection ? { model_selection: structuredClone(input.model_selection) } : {}),
      frozen_model: structuredClone(input.model), told: [...fences.openings.told],
      ...(res.materials.stepBoard ? { plan_revision: res.materials.stepBoard.revision } : {}),
      ...(fences.goingOn && !input.queued_wait_id ? { by_itself: true as const } : input.started_by === "telling" ? { telling: true as const } : {}),
      ...(res.goes_on_from ? { goes_on_from: res.goes_on_from } : {}),
      ...(res.panel ? { side_panel: true as const } : {}), ...(res.saw_pick ? { saw_pick: res.saw_pick } : {}),
      ...(res.childRoles.size ? { subagent_roles: [...res.childRoles] } : {}),
      ...(input.delivered_questions?.length ? { delivered_questions: [...input.delivered_questions] } : {}),
      ...(res.surface.desktop_target ? { desktop_target: res.surface.desktop_target } : {}),
    }, fences.openings);
    const dispatchCompaction = <T>(send: () => Promise<T>) =>
      deps.dispatchGuards.run({ ...res.dispatchGuard, recheckTold: res.recheckTold, bindModelDispatch: () => () => input.onModelDispatch?.(input.provenance.frozen.compaction!.prompt_id) }, send);
    state.replyScopes.set(input.session_id, { actions: reach.actions, reader: input.action_gateway?.client.reader ?? "person", task: input.task });
    const compactionConnection: CompactionConnection = { current: {
      protocol: input.model.protocol, endpoint: input.model.endpoint, model: input.model.model, credentialRef: res.credentialRef } };
    let prepared = res.initialPrepared;
    let ended = res.initialEnded;
    // A new Run owns its dispatch scope. A callback from a completed Run may have asked for this start.
    const start = () => {
      const config = sdkStart(deps, input, index, {
        compactionConnection,
        childScope: enter => deps.dispatchGuards.run({ ...res.dispatchGuard, assertCurrent: fences.assertChild,
          prepareDispatch: () => fences.prepare(fences.assertChild), beforeEffect: async () => (await fences.prepare(fences.assertChild))() }, enter),
        attemptIndex, session: res.session, root: res.root, bare: reach.bare, credentialRef: res.credentialRef,
        childRoles: res.childRoles, childMaterials: res.childMaterials, childDispatches: res.childDispatches,
        isRevoked: fences.isRevoked, revocationSignal: fences.combinedRevocation, holds: fences.holds,
        usePolicy: (id, assert) => { fences.appliedPolicies.set(id, assert); }, ...prepared, work, reader: res.reader, readOpening: res.readOpening,
        submitResult: res.submitResult, textResources: [...res.materials.textResources, ...ended], binding: res.binding, referenceKinds: res.referenceKinds,
        ...(res.resolveBatchChecks ? { resolveBatchChecks: res.resolveBatchChecks } : {}),
        ...(modelIdleMs === undefined ? {} : { modelIdleMs }),
        repeatNotice: switches.repeat_notice,
      });
      const compact = config.compactor;
      fences.assertStillThere();
      return runtime.startAgentRun(compact ? { ...config, compactor: aroundSummaries(compact, (request, write) => dispatchCompaction(() => write(request))) } : config);
    };
    const started = await deps.memoryAuthority.forAttempt(input.session_id, attemptIndex, () =>
      deps.dispatchGuards.run({ ...res.dispatchGuard, recheckTold: res.recheckTold }, async () => {
        try { return await start(); }
        catch (error) {
          // The SDK packs the actual history before accepting a run. Only this pre-dispatch refusal may retry.
          if (errorCode(error) !== "CONTEXT_BUDGET_EXCEEDED" || deps.effects.accepted()
            || !input.character.instructions.some(part => part.on_demand_id)) throw error;
          fences.assertDispatchCurrent();
          const deferred = await res.prepareRole(true);
          if (deferred.paged <= prepared.paged) throw error;
          prepared = deferred;
          // The role may go by page only now, and what it is given then has not ended.
          ended = await res.endings();
          fences.assertDispatchCurrent();
          await recordMaterials(input.provenance.frozen.text_materials, fences.openings.told);
          return start();
        }
      }), fences.prepareDispatch, () => fences.over("round"), undefined, fences.allDone.signal)
      .catch(error => handleRunStartError(deps, input, attemptIndex, fences, abandon, error));
    fences.cleanup.accepted = started;
    return await finalizeStartedRound(deps, input, index, work, fences, res, started, { attemptIndex, switches, compactionConnection, callerOwn });
  } catch (error) {
    return await cleanupFailedRoundStart(deps, input, fences, error);
  }
}
