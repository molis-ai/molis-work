import type { SessionIndex } from "./prologue-session-index.js";
import type { CapabilityWords, StepLooks, StepSubjects, ToolFailureRecords } from "./prologue-stream-helpers.js";
import { feedbackFor } from "../gateway-prompts.js";
import { modelActionFailure, roundReadResults } from "./prologue-action-invocation.js";
import { ActionError, actionDotPathValue, actionInputSubject, exactBoundActionView, requireSynchronous, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentMemoryRecallFact } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentActionClient, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { EffectOrigin } from "@prologue/sdk";
import { GATEWAY_TOOLS, MEMORY_TOOLS } from "../gateway-prompts.js";
import { childAnswerTool, memoryLookupTool, gatewayProblem, isGatewayChange, prologueActionGateway, refusalOf, refusedFields } from "./prologue-action-gateway.js";
import { accountPostQuery, offeredKey } from "./prologue-action-invocation.js";
import { noteRefusalCode } from "./internal-ids.js";
import { sourceLinksOf } from "./prologue-source-links.js";
import { actionReaches } from "./prologue-network.js";
import { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { RoundOpenings } from "./prologue-openings.js";
import { agentActionToolName, pinnedMaterialRevisions, prologueActionTools, SUGGEST_HOST_TOOL } from "./prologue-action-tools.js";
import { prepareRoundExtensions, type PreparedRoundExtension, type RoundExtension, type RoundExtensionPrepareContext } from "./prologue-round-extension.js";
import type { RunDeps } from "./prologue-node-port.js";
import type { RoundMcp } from "./prologue-mcp-dispatch.js";
import { actionWorkVerdict, callIsHeld, handedTo, workToolVerdict, type PrologueWorkDelegation } from "./prologue-delegations.js";
import type { PrologueStartInput } from "./prologue.js";

/** L5: how much of a search is kept with its step: enough of the words for a line, and the first of what it found. */
const LOOKED_WORDS = 200, LOOKED_IDS = 20;

/**
 * The round's actions: the capability gateway's tools, or one tool per frozen action. A call to a capability
 * that is gone is refused before review.
 * Scenario-specific per-round tools and hooks plug in through `extensions` with uniform lifecycle cleanup.
 */
export function roundGateway(
  deps: Pick<RunDeps, "state" | "runtime" | "options" | "index" | "network" | "heldByGroup">,
  input: RoundExtensionPrepareContext["input"] & Pick<PrologueStartInput, "assertBeforeDispatch" | "beforeDispatch" | "text_materials" | "informChild" | "memory_lookup" | "childSlot" | "subagents"> & Partial<Pick<PrologueStartInput, "provenance">>,
  bare: boolean,
  stopping: () => boolean,
  work: PrologueWorkDelegation | undefined,
  mcp: RoundMcp | undefined,
  extensions: readonly RoundExtension[] = [],
  /** For a subtask's own gateway: the round that started it, which its calls are recorded under. */
  parentRun?: string,
  /** What the round's conversation was told, for an answer that repeats a source of it. */
  told?: RoundOpenings,
) {
  const { state, runtime } = deps;
  const feedback = feedbackFor(input.selectPrompt);
  const actionController = new AbortController();
  const assertCanPersistRefusal = (runId: string): void => {
    if (stopping()) throw new Error("The original round is stopping.");
    actionController.signal.throwIfAborted();
    const active = state.activeRuns.get(runId);
    if (!active) throw new Error("The original round ended.");
    active.assertAuthority();
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  // What the Host learns of a call is kept with the round's attempt. C-09 (P0-12): never after revocation, disablement, or stop.
  const keepOnAttempt = async (runId: string, change: (attempt: SessionIndex["attempts"][number]) => void) => {
    if (!await deps.index.read(input.session_id)) return;
    try {
      await deps.index.update(input.session_id, saved => {
        assertCanPersistRefusal(runId);
        const attempt = saved.attempts.find(item => item.run_id === runId);
        if (attempt) change(attempt);
      });
    } catch {
      // Nothing is kept when authority is gone or the round is stopping (C-09).
    }
  };
  // A Host refusal is stored by call id when it happens (its label and its code), so the step never reads it back from its words.
  const recordRefusal = async (origin: EffectOrigin | undefined, refusal: ToolFailureRecords[string]) => {
    if (origin?.session !== input.session_id || !origin.run || !origin.toolCall) return;
    const runId = origin.run, id = origin.toolCall;
    try { assertCanPersistRefusal(runId); } catch { return; }
    const issued = state.replyIds.get(runId);
    if (issued) noteRefusalCode(issued, refusal.code);
    await keepOnAttempt(runId, attempt => {
      const previous = attempt.tool_refusals && Object.hasOwn(attempt.tool_refusals, id) ? attempt.tool_refusals[id] : undefined;
      attempt.tool_refusals = { ...attempt.tool_refusals, [id]: { ...previous, ...refusal } };
    });
  };
  // The run each gateway call came from, as its hook saw it, so a refusal the tool itself raises later is stored on the same attempt.
  const callOrigins = new Map<string, EffectOrigin>();
  const refusedInTool = async (callId: string | undefined, refusal: ToolFailureRecords[string]) => {
    const origin = callId ? callOrigins.get(callId) : undefined;
    if (origin) await recordRefusal(origin, refusal);
  };
  // What people call each capability the round used, by its identity, and the object each call was asked to act on: read with its steps, kept once with the attempt.
  const capability_words: CapabilityWords = Object.create(null);
  const step_subjects: StepSubjects = Object.create(null);
  // What each search looked for, and where its answer keeps what it found.
  const step_looks: StepLooks = Object.create(null), searching = new Map<string, { words?: string; list: string; id: string }>();
  const found = async (callId: string | undefined, value: unknown) => {
    const asked = callId === undefined ? undefined : searching.get(callId), run = callId ? callOrigins.get(callId)?.run : undefined, list = asked && actionDotPathValue(value, asked.list);
    if (!asked || !run || !Array.isArray(list) || Object.hasOwn(step_looks, callId!)) return;
    const ids = list.flatMap(one => { const id = actionDotPathValue(one, asked.id); return typeof id === "string" ? [id] : []; }).slice(0, LOOKED_IDS);
    const looked = step_looks[callId!] = { ...(asked.words ? { words: asked.words } : {}), count: list.length, ids };
    await keepOnAttempt(run, attempt => { (attempt.step_looks ??= {})[callId!] = looked; });
  };
  const memories_answered: NonNullable<AgentMemoryRecallFact["answered"]> = [];
  const answered = async (memories: readonly (typeof memories_answered)[number][], callId: string | undefined) => {
    const run = callId ? callOrigins.get(callId)?.run : undefined, added = memories.filter(({ memory_id }) => !memories_answered.some(one => one.memory_id === memory_id));
    if (!run || !added.length) return;
    memories_answered.push(...added);
    await keepOnAttempt(run, attempt => { (attempt.memories_answered ??= []).push(...added); });
  };
  const note = async (view: ActionView, callId: string | undefined, args: unknown) => {
    const key = offeredKey(view), run = callId ? callOrigins.get(callId)?.run : undefined;
    if (!run) return;
    const { result_items: items } = view.action, sought = items?.words && actionDotPathValue(args, items.words);
    if (items?.words && typeof items.id === "string") searching.set(callId!, { list: items.list, id: items.id, ...(typeof sought === "string" && sought.trim() ? { words: cutHead(sought.trim(), LOOKED_WORDS) } : {}) });
    const subject = actionInputSubject(view.action, args);
    if (subject && !Object.hasOwn(step_subjects, callId!)) {
      step_subjects[callId!] = subject;
      await keepOnAttempt(run, attempt => { (attempt.step_subjects ??= {})[callId!] = subject; });
    }
    if (Object.hasOwn(capability_words, key)) return;
    const { action: { title, title_text }, provider: { provider_id, kind, title: named, title_text: named_text, title_args, text_prefix, plugin_id } } = view;
    const words = capability_words[key] = { title, ...(title_text && { title_text }), provider: { provider_id, kind, title: named,
      ...(named_text && { title_text: named_text }), ...(title_args && { title_args }), ...(text_prefix && { text_prefix }), ...(plugin_id && { plugin_id }) } };
    await keepOnAttempt(run, attempt => { (attempt.capability_words ??= {})[key] = words; });
  };
  const reviews = new PrologueActionReviews(input.session_id, () => {
    if (stopping()) throw new Error("The original round is stopping.");
    actionController.signal.throwIfAborted(); requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  }, refusedInTool, work, !input.provenance ? async () => {
    const fence = await state.childSlots.get(input.session_id)?.enter();
    fence?.();
  } : (input.action_gateway?.client ?? input.actions?.client)?.reader === "work" ? async () => {
    const fence = await input.beforeDispatch?.();
    requireSynchronous(fence?.(), "Final dispatch check must be synchronous");
  } : undefined);
  state.actionReviews.set(input.session_id, reviews);
  // While the person has the network off, an action that would reach it is refused before anyone is asked to approve it, and again where it is sent.
  const networked = <Client extends AgentActionClient>(client: Client): Client => ({ ...client, invoke: async (...[reference, value, signal, memory, review, holdRead, step]: Parameters<AgentActionClient["invoke"]>) => {
    if (!deps.network.open(input.session_id) && await actionReaches(client, await exactBoundActionView(client, reference))) deps.network.assertOpen(input.session_id);
    const run_id = step && (parentRun ?? callOrigins.get(step.call_id)?.run);
    const answer = await client.invoke(reference, value, signal, memory, review, holdRead, step && run_id ? { ...step, run_id } : step);
    await found(step?.call_id, answer);
    return answer;
  } });
  const client = input.action_gateway && networked(input.action_gateway.client);
  const actions = input.actions && { ...input.actions, client: networked(input.actions.client) };
  const suggests = input.character.tools.includes(SUGGEST_HOST_TOOL);
  const gatewayForRun = input.action_gateway && client ? { ...input.action_gateway, feedback, suggests, note, answered, helpers: Boolean(input.childSlot && input.subagents?.length),
    client: work && work.permission.mode !== "original" ? { ...client, direct: undefined } : client } : input.action_gateway;
  const pinnedRevisions = bare ? undefined : pinnedMaterialRevisions(input.text_materials);
  const results = roundReadResults(actionController.signal, deps.options.budgets?.observationBytes, async (id, page, check) => {
    // Large reads keep only their names and identities beside the SDK ledger. The ledger owns success or failure.
    const origin = callOrigins.get(page.call_id);
    if (!origin?.run || origin.session !== input.session_id) throw new Error("Missing catalog read origin.");
    await deps.index.update(input.session_id, saved => {
      // Both the session queue and the read of its index can outlast a tool or its authority.
      check();
      const active = state.activeRuns.get(origin.run!);
      if (!active) throw new Error("The original catalog read ended.");
      active.assertAuthority();
      const attempt = saved.attempts.find(item => item.run_id === origin.run);
      if (!attempt) throw new Error("Missing catalog read attempt.");
      (attempt.skill_read_pages ??= {})[id] = page;
    });
  }, feedback, input, told);
  const gatewayTools = bare || !gatewayForRun ? undefined : prologueActionGateway(gatewayForRun, runtime.tools.limits.maxTimeoutMs, actionController.signal, reviews, pinnedRevisions, refusedInTool, results);
  const extensionContext = { runtime, state, signal: actionController.signal, options: deps.options, input, bare, networkOpen: () => deps.network.open(input.session_id) };
  const hasExtensionTools = !bare && (!!input.memory_lookup || extensions.some(extension => extension.contributesTools(extensionContext)));
  // Fixed tools can retry only this round's own queries. No directory or other changes are offered.
  const execution = input.provenance?.frozen.execution;
  const queries = input.actions?.tools.filter(accountPostQuery);
  const queryGateway = actions && queries?.length && execution === "operate"
    ? { operate: true, feedback, client: { ...actions.client, discover: async () => queries } } : undefined;
  /** The catalog action a tool call names: one tool per frozen action, or the gateway's tools with the identity in their input. */
  const calledAction = async (toolName: string, args: unknown): Promise<ActionView | undefined> => {
    const fixed = input.actions?.tools.find(view => agentActionToolName(actionReferenceOf(view)) === toolName);
    if (fixed) return fixed;
    const lookup = client ?? (isGatewayChange(toolName) ? queryGateway?.client : undefined);
    if (!lookup || toolName !== GATEWAY_TOOLS.read && !isGatewayChange(toolName) || !isRecord(args)) return undefined;
    const { capability_id, provider_id } = args;
    return typeof capability_id === "string" && typeof provider_id === "string" ? exactBoundActionView(lookup, { capability_id, provider_id }) : undefined;
  };
  const actionTools = bare ? undefined : gatewayTools ? { ...gatewayTools, scope: "gateway" }
    : prologueActionTools(actions, runtime.tools.limits.maxTimeoutMs, actionController.signal, suggests,
      // Extension tools are part of this pack's identity (the catalog allows one registration per name and `prepare` compares content).
      hasExtensionTools, reviews, pinnedRevisions, results, feedback, queryGateway);
  const gateway = gatewayForRun && { ...gatewayForRun, meet: gatewayTools?.meet, declare: gatewayTools?.declare, drop: gatewayTools?.drop };
  if (gateway) {
    state.gatewayRuns.set(input.session_id, gateway);
    // An identity from an earlier round's lookup is still in the conversation: gone since, it was taken away, not guessed.
    if (gatewayTools) for (const identity of state.gatewayOffered.get(input.session_id) ?? []) gatewayTools.offered.add(identity);
    if (gatewayTools) { state.gatewayKnown.set(input.session_id, gatewayTools.known); state.gatewayOffered.set(input.session_id, gatewayTools.offered); }
  }
  let hookId: string | undefined;
  let preparedExtensions: PreparedRoundExtension | undefined;
  try {
    if (!bare) {
      const sessionId = input.session_id;
      hookId = `molis-action-gateway-${sessionId}`;
      if (state.gatewayHooks.has(sessionId)) runtime.hooks.unregister(hookId);
      state.gatewayHooks.add(sessionId);
      runtime.hooks.register({ id: hookId, event: "tool-before", forSession: sessionId, handler: async context => {
        if (!context.toolName) return { kind: "allow" as const };
        if (context.origin?.toolCall) callOrigins.set(context.origin.toolCall, context.origin);
        try {
          const runId = context.origin?.run;
          const active = runId ? state.activeRuns.get(runId) : undefined;
          if (active) active.assertAuthority();
          else if (runId && state.sessionRuns.has(runId)) return { kind: "deny" as const, why: feedback("closed") };
          else {
            if (stopping()) throw new Error("The original round is stopping.");
            requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
          }
          const called = deps.network.open(sessionId) ? undefined : await calledAction(context.toolName, context.input);
          const caller = client ?? actions?.client;
          if (called && caller && await actionReaches(caller, called)) {
            await recordRefusal(context.origin, { reason: "not-authorized", code: "actions.forbidden" });
            return { kind: "deny" as const, why: feedback("networkOff") };
          }
          const trustedRead = await mcp?.prepare(context.origin, context.toolName, context.input), changes = !!actionTools && "writes" in actionTools && !!actionTools.writes?.has(context.toolName);
          // Refused before anybody is asked about it. What was asked about already is stopped as it is sent (`holdDispatches`). The runtime takes a step on a board and a letter for no write.
          const handed = handedTo(context);
          if ((handed || changes || callIsHeld(context, trustedRead === true)) && await deps.heldByGroup(sessionId, runId, handed)) {
            await recordRefusal(context.origin, { reason: "unavailable", code: "EFFECT_PAUSED_FOR_RECONCILE" });
            return { kind: "deny" as const, why: feedback("heldByGroup") };
          }
          if (context.toolName === MEMORY_TOOLS.erase && client?.memory?.erase_unasked) {
            await recordRefusal(context.origin, { reason: "not-authorized", code: "actions.forbidden" });
            return { kind: "deny" as const, why: feedback("memoryEraseUnasked") };
          }
          const verdict = changes ? actionWorkVerdict(work, feedback) : workToolVerdict(work, context, feedback, trustedRead);
          if (verdict?.kind === "deny") return verdict;
          // Before the person is asked to approve it: a link in what is saved leads where the source is, or the model says it means another.
          const slips = changes || isGatewayChange(context.toolName) ? sourceLinksOf(state, sessionId).slips(context.input) : [];
          if (slips.length) {
            await recordRefusal(context.origin, { reason: null, code: "actions.input_invalid" });
            return { kind: "deny" as const, why: modelActionFailure({ code: "actions.input_invalid", message: feedback("linkSlip", { links: JSON.stringify(slips) }) }) };
          }
          let reason: AgentToolActivity["failure_reason"] | null = null;
          const directory = gateway ?? (context.toolName === GATEWAY_TOOLS.change ? queryGateway : undefined);
          const problem = directory ? await gatewayProblem(directory, context.toolName, context.input, gatewayTools?.known, gatewayTools?.offered, { calls: reviews, origin: context.origin }, value => { reason = value; }) : null;
          if (problem) { await recordRefusal(context.origin, { reason, code: problem.code, ...(problem.fields ? { fields: problem.fields } : {}) }); return { kind: "deny" as const, why: problem.why }; }
          if (actionTools && "prepareReview" in actionTools) await actionTools.prepareReview(context.origin, context.toolName, context.input);
          return verdict ?? { kind: "allow" as const };
        } catch (error) {
          await recordRefusal(context.origin, { reason: error instanceof ActionError && ["assistant.action_revoked", "actions.missing"].includes(error.code) ? "unavailable" : "not-authorized",
            ...(error instanceof ActionError ? { ...refusalOf(error), ...(refusedFields(error)?.length ? { fields: refusedFields(error) } : {}) } : {}) });
          // The model reads the code first (as in `gatewayProblem`'s reasons); the step takes its code from the record above, not these words.
          return { kind: "deny" as const, why: error instanceof ActionError ? modelActionFailure(error) : feedback("reviewUnavailable") };
        }
      } });
    }
    preparedExtensions = prepareRoundExtensions(extensions, { ...extensionContext, packScope: actionTools?.scope });
    let augmentedTools = actionTools;
    const toolOverrides = new Map<string, string>();
    const excludedHostTools = new Set<string>(preparedExtensions.excludedHostTools ?? []);
    const additions = [...preparedExtensions.tools];
    if (!bare && input.informChild) additions.push(childAnswerTool(input.informChild, input.session_id,
      runtime.tools.limits.maxTimeoutMs, feedback, actionController.signal, reviews, refusedInTool));
    if (!bare && input.memory_lookup) additions.push(memoryLookupTool(input.memory_lookup, runtime.tools.limits.maxTimeoutMs, feedback, actionController.signal, reviews, refusedInTool, answered));
    if (augmentedTools && additions.length > 0) {
      let tools = augmentedTools.tools;
      let executors = augmentedTools.executors;
      const names = [...augmentedTools.names];
      for (const tool of additions) {
        const applied = tool.apply({ tools, executors });
        tools = applied.tools;
        executors = applied.executors;
        names.push(tool.name);
        if (tool.hostTool !== undefined) toolOverrides.set(tool.hostTool, tool.name);
      }
      augmentedTools = { ...augmentedTools, tools, executors, names };
    }
    return {
      actionController, results, capability_words, step_subjects, step_looks, memories_answered,
      actionTools: augmentedTools,
      reviews,
      parameterBranches: gatewayTools?.parameterBranches,
      hookId,
      extensions: preparedExtensions,
      toolOverrides,
      excludedHostTools,
      hasExtensionTools: additions.length > 0,
    };
  } catch (error) {
    actionController.abort();
    if (state.actionReviews.get(input.session_id) === reviews) state.actionReviews.delete(input.session_id);
    if (hookId) {
      runtime.hooks.unregister(hookId);
      state.gatewayHooks.delete(input.session_id);
    }
    if (preparedExtensions) void preparedExtensions.close().catch(() => undefined);
    throw error;
  }
}
