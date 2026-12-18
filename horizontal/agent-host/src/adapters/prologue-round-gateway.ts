import type { ToolFailureRecords } from "./prologue-stream.js";
import { feedbackFor } from "../gateway-feedback.js";
import { modelActionFailure, roundReadResults } from "./prologue-action-invocation.js";
import { ActionError, requireSynchronous, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { EffectOrigin } from "@prologue/sdk";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { gatewayProblem, prologueActionGateway } from "./prologue-action-gateway.js";
import { accountPostQuery } from "./prologue-gateway-declared.js";
import { PrologueActionReviews } from "./prologue-action-reviews.js";
import { pinnedMaterialRevisions, prologueActionTools, SUGGEST_HOST_TOOL } from "./prologue-action-tools.js";
import { prepareRoundExtensions, type PreparedRoundExtension, type RoundExtension, type RoundExtensionPrepareContext } from "./prologue-round-extension.js";
import type { RunDeps } from "./prologue-run.js";
import type { RoundMcp } from "./prologue-round-mcp.js";
import { actionWorkVerdict, workToolVerdict, type PrologueWorkDelegation } from "./prologue-delegations.js";
import type { PrologueStartInput } from "./prologue.js";
import type { RoundState } from "./prologue-node-kit.js";

type Memory = RoundState["memoryRounds"] extends Map<string, infer M> ? M : never;

/**
 * The round's actions: the capability gateway's tools, or one tool per frozen action. What the round really keeps,
 * forgets and changes is counted for the stop check; a call to a capability that is gone is refused before review.
 * Scenario-specific per-round tools and hooks plug in through `extensions` with uniform lifecycle cleanup.
 */
export function roundGateway(
  deps: Pick<RunDeps, "state" | "runtime" | "options" | "index">,
  input: RoundExtensionPrepareContext["input"] & Pick<PrologueStartInput, "assertBeforeDispatch" | "text_materials"> & Partial<Pick<PrologueStartInput, "provenance">>,
  bare: boolean,
  stopping: () => boolean,
  work: PrologueWorkDelegation | undefined,
  mcp: RoundMcp | undefined,
  extensions: readonly RoundExtension[] = [],
) {
  const { state, runtime } = deps;
  const feedback = feedbackFor(input.selectPrompt);
  // A Host refusal is stored by call id when it happens (its label and its code), so the step never reads it back from its words.
  const recordRefusal = async (origin: EffectOrigin | undefined, refusal: ToolFailureRecords[string]) => {
    if (origin?.session !== input.session_id || !origin.run || !origin.toolCall || !await deps.index.read(input.session_id)) return;
    await deps.index.update(input.session_id, saved => {
      const attempt = saved.attempts.find(item => item.run_id === origin.run);
      if (!attempt) return;
      const id = origin.toolCall!;
      const previous = attempt.tool_refusals && Object.hasOwn(attempt.tool_refusals, id) ? attempt.tool_refusals[id] : undefined;
      attempt.tool_refusals = { ...attempt.tool_refusals, [id]: { ...previous, ...refusal } };
    });
  };
  // The run each gateway call came from, as its hook saw it, so a refusal the tool itself raises later is stored on the same attempt.
  const callOrigins = new Map<string, EffectOrigin>();
  const refusedInTool = async (callId: string | undefined, code: string, kind?: ActionError["kind"]) => {
    const origin = callId ? callOrigins.get(callId) : undefined;
    if (origin) await recordRefusal(origin, { code, kind });
  };
  const actionController = new AbortController();
  const reviews = new PrologueActionReviews(input.session_id, () => {
    if (stopping()) throw new Error("The original round is stopping.");
    actionController.signal.throwIfAborted(); requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  }, refusedInTool, work);
  state.actionReviews.set(input.session_id, reviews);
  // A round the person gave no memory (switched off) keeps nothing, so any claim of keeping is held too.
  const memory = input.action_gateway?.client.memory;
  const memoryDone: Memory = { keep: 0, forget: 0, off: !memory, without: { keep: !!memory && !memory.remember, forget: !!memory && !memory.forget } };
  if (input.action_gateway) state.memoryRounds.set(input.session_id, memoryDone); else state.memoryRounds.delete(input.session_id);
  const client = input.action_gateway?.client;
  const changesDone = client ? { client, invoked: [] as ExactActionReference[] } : undefined;
  if (changesDone) state.changeRounds.set(input.session_id, changesDone); else state.changeRounds.delete(input.session_id);
  const gatewayForRun = input.action_gateway && client ? { ...input.action_gateway, feedback, client: { ...client,
    ...(work && work.permission.mode !== "original" ? { direct: undefined } : {}),
    invoke: async (...args: Parameters<typeof client.invoke>) => { const result = await client.invoke(...args); changesDone!.invoked.push(args[0]); return result; },
    ...(memory ? { memory: {
      ...(memory.remember ? { remember: async (...args: Parameters<NonNullable<typeof memory.remember>>) => { const kept = await memory.remember!(...args); memoryDone.keep += 1; return kept; } } : {}),
      list: memory.list.bind(memory),
      ...(memory.forget ? { forget: async (...args: Parameters<NonNullable<typeof memory.forget>>) => { const result = await memory.forget!(...args); if (result.forgotten) memoryDone.forget += 1; return result; } } : {}),
      ...(memory.erase ? { erase: memory.erase.bind(memory) } : {}),
      ...(memory.propose ? { propose: memory.propose.bind(memory) } : {}),
    } } : {}),
  } } : input.action_gateway;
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
  }, feedback, input);
  const gatewayTools = bare || !gatewayForRun ? undefined : prologueActionGateway(gatewayForRun, runtime.tools.limits.maxTimeoutMs, actionController.signal, reviews, pinnedRevisions, refusedInTool, results);
  const extensionContext = { runtime, state, signal: actionController.signal, options: deps.options, input, bare };
  const hasExtensionTools = !bare && extensions.some(extension => extension.contributesTools(extensionContext));
  // Fixed tools can retry only this round's own queries. No directory or other changes are offered.
  const execution = input.provenance?.frozen.execution;
  const queries = input.actions?.tools.filter(accountPostQuery);
  const queryGateway = input.actions && queries?.length && execution === "operate"
    ? { operate: true, feedback, client: { ...input.actions.client, discover: async () => queries } } : undefined;
  const actionTools = bare ? undefined : gatewayTools ? { ...gatewayTools, scope: "gateway" }
    : prologueActionTools(input.actions, runtime.tools.limits.maxTimeoutMs, actionController.signal, input.character.tools.includes(SUGGEST_HOST_TOOL),
      // Extension tools are part of this pack's identity (the catalog allows one registration per name and `prepare` compares content).
      hasExtensionTools, reviews, pinnedRevisions, results, feedback, queryGateway);
  const gateway = gatewayForRun && { ...gatewayForRun, declare: gatewayTools?.declare };
  if (gateway) {
    state.gatewayRuns.set(input.session_id, gateway);
    if (gatewayTools) { state.gatewayKnown.set(input.session_id, gatewayTools.known); state.gatewayOffered.set(input.session_id, gatewayTools.offered); }
  }
  let hookId: string | undefined;
  let preparedExtensions: PreparedRoundExtension | undefined;
  try {
    if (input.action_gateway || input.actions || work || mcp) {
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
          const trustedRead = await mcp?.prepare(context.origin, context.toolName, context.input);
          const verdict = actionTools && "writes" in actionTools && actionTools.writes?.has(context.toolName)
            ? actionWorkVerdict(work, feedback) : workToolVerdict(work, context, feedback, trustedRead);
          if (verdict?.kind === "deny") return verdict;
          let reason: AgentToolActivity["failure_reason"] | null = null;
          const directory = gateway ?? (context.toolName === GATEWAY_TOOLS.change ? queryGateway : undefined);
          const problem = directory ? await gatewayProblem(directory, context.toolName, context.input, gatewayTools?.known, gatewayTools?.offered, { calls: reviews, origin: context.origin }, value => { reason = value; }) : null;
          if (problem) { await recordRefusal(context.origin, { reason, code: problem.code }); return { kind: "deny" as const, why: problem.why }; }
          if (actionTools && "prepareReview" in actionTools) await actionTools.prepareReview(context.origin, context.toolName, context.input);
          return verdict ?? { kind: "allow" as const };
        } catch (error) {
          await recordRefusal(context.origin, { reason: error instanceof ActionError && ["assistant.action_revoked", "actions.missing"].includes(error.code) ? "unavailable" : "not-authorized",
            ...(error instanceof ActionError ? { code: error.code, kind: error.kind } : {}) });
          // The model reads the code first (as in `gatewayProblem`'s reasons); the step takes its code from the record above, not these words.
          return { kind: "deny" as const, why: error instanceof ActionError ? modelActionFailure(error) : feedback("reviewUnavailable") };
        }
      } });
    }
    preparedExtensions = prepareRoundExtensions(extensions, { ...extensionContext, packScope: actionTools?.scope });
    let augmentedTools = actionTools;
    const toolOverrides = new Map<string, string>();
    const excludedHostTools = new Set<string>(preparedExtensions.excludedHostTools ?? []);
    if (augmentedTools && preparedExtensions.tools.length > 0) {
      let tools = augmentedTools.tools;
      let executors = augmentedTools.executors;
      const names = [...augmentedTools.names];
      for (const tool of preparedExtensions.tools) {
        const applied = tool.apply({ tools, executors });
        tools = applied.tools;
        executors = applied.executors;
        names.push(tool.name);
        if (tool.hostTool !== undefined) toolOverrides.set(tool.hostTool, tool.name);
      }
      augmentedTools = { ...augmentedTools, tools, executors, names };
    }
    return {
      actionController, results,
      actionTools: augmentedTools,
      reviews,
      parameterBranches: gatewayTools?.parameterBranches,
      hookId,
      extensions: preparedExtensions,
      toolOverrides,
      excludedHostTools,
      hasExtensionTools: preparedExtensions.tools.length > 0,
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
