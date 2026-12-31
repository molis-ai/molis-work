import { ActionError, requireSynchronous, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import type { AgentCompactionChoice, AgentCompactionExecution, AgentConversationCompactResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { dispatchParts } from "../model-dispatch.js";
import { modelIdleMsOf, runModelParams } from "./prologue-common.js";
import { recordIdleCompaction } from "./prologue-run-observation.js";
import { effectiveCompactionAboveTokens, effectiveContextWindow } from "./prologue-frozen.js";
import type { DispatchControl } from "./prologue-node-kit.js";
import type { RunDeps } from "./prologue-node-port.js";
import { aroundSummaries, createPrologueCompactor } from "./prologue-round-lifecycle.js";
import { conversationCharacterId, heldRoot, lastRan } from "./prologue-round-setup.js";
import { pluginRevocationSignal } from "./prologue-run.js";
import type { PrologueUsageReceipt } from "./prologue-stream.js";
import { sessionOpeningReader, startedIn } from "./prologue-session-index.js";
import { withdrawTold } from "./prologue-openings.js";

/**
 * Compact a conversation because the person asked to, not because its window is full.
 *
 * A running round takes it up before its next model call. An idle conversation is compacted here and now: the runtime keeps where it
 * got to, and the next round opens from there. No round starts and nothing is added to the conversation. Its model call is held to what a
 * round's is: the caller's authority is asked just before it is sent and before anything is kept, and a caller withdrawn meanwhile ends it.
 */
export async function compactConversation(deps: RunDeps, { session_id }: AgentSessionRef, compaction: AgentCompactionChoice,
  execution: AgentCompactionExecution, starting: () => boolean): Promise<AgentConversationCompactResult> {
  const { runtime, state } = deps;
  for (const [run, session] of state.runSessions) {
    const active = session === session_id ? state.activeRuns.get(run) : undefined;
    if (active?.live() && active.compact) { active.compact(); return { status: "requested" }; }
  }
  const index = await deps.index.read(session_id), session = index && await runtime.sessions.open(index.ref);
  if (!index || !session || session.state === "purged") throw agentErrors.session_unknown("Session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
  // Compact for the model and the folder the next round goes on with: a branch with no round of its own yet, those of the last one it carried over.
  const carried = index.forked_from?.run, last = lastRan(index)
    ?? (carried === undefined ? undefined : (await startedIn(index, deps.index, carried))?.attempts.find(attempt => attempt.run_id === carried));
  if (!last) return { status: "nothing" };
  const model = await deps.options.modelConfiguration(last.switched_to ?? last.model_selection);
  if (!model) throw new ActionError("actions.model_required", "No model configured for the compaction", { text_key: "common.error.model-required" });
  const window = effectiveContextWindow(model.context_tokens, DEFAULT_CONTEXT_WINDOW_TOKENS);
  const context = window && { ...window, ...(model.compact_at_percent === undefined ? {} : { compact_at_percent: model.compact_at_percent }) };
  const { maxOutputTokens, thinking } = runModelParams(model, undefined, undefined, window?.window_tokens);
  const target = { protocol: model.protocol, endpoint: model.endpoint, model: model.model, credentialRef: await deps.credentials.modelRefFor(model.credential_ref) };

  const done = new AbortController();
  const withdrawn = [execution.revocationSignal, pluginRevocationSignal(deps.options.permissions, index.owner, done.signal)].filter(signal => signal !== undefined);
  const signal = AbortSignal.any([...withdrawn, ...(execution.signal ? [execution.signal] : [])]);
  const assertCurrent = () => {
    if (withdrawn.some(one => one.aborted)) throw agentErrors.review_not_permitted("Caller withdrawn", { key: "workbench.prologue.error.run-revoked" });
    requireSynchronous(execution.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  const { check, sent, select } = dispatchParts(execution.beforeDispatch);
  const prepareDispatch = async () => {
    assertCurrent();
    const fence = await check?.();
    return () => { requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); assertCurrent(); };
  };
  const modelIdleMs = modelIdleMsOf(deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES);
  const guard: DispatchControl = { assertCurrent, prepareDispatch, beforeEffect: async () => (await prepareDispatch())(),
    ...(modelIdleMs === undefined ? {} : { modelIdleMs }), bindModelDispatch: () => () => sent?.() };

  const receipts: Array<{ callId: string; receipt: PrologueUsageReceipt }> = [];
  const compactor = createPrologueCompactor({ runtime, prompt: compaction.prompt, connection: { current: target }, timeoutMs: MAX_TIMER_MS,
    ...(maxOutputTokens !== undefined && { maxOutputTokens }), ...(thinking === "disabled" && { thinking }), ...(deps.trackTextRun && { trackTextRun: deps.trackTextRun }), ...(select && { selectPrompt: clause => { select(clause); } }) });
  const counted = aroundSummaries(compactor, (request, write) => write({ ...request, reportUsage: async entry => { receipts.push(entry); await request.reportUsage?.(entry); } }));
  /** What it spent is on record however it ended. The conversation's own total is written only while the caller is still current (C-09). */
  const settle = async (outcome: "compacted" | "nothing" | "failed", code?: string) => {
    try { recordIdleCompaction(deps.options.observeRun?.({ owner: index.owner }), session_id, { provider: model.protocol, model_id: model.model }, outcome, receipts, code); }
    catch { /* A record that cannot be made never changes what happened. */ }
    if (!receipts.length) return;
    try { signal.throwIfAborted(); assertCurrent(); } catch { return; }
    const spent = (side: "input" | "output") => receipts.reduce((sum, { receipt }) => sum + (receipt[side].tokens ?? 0), 0);
    await deps.index.update(session_id, saved => {
      const { calls, tokens, after_run } = saved.compactions ?? { calls: 0, tokens: { input: 0, output: 0 } };
      saved.compactions = { calls: calls + receipts.length, tokens: { input: tokens.input + spent("input"), output: tokens.output + spent("output") },
        ...(outcome === "compacted" ? { after_run: last.run_id! } : after_run ? { after_run } : {}) };
    });
  };
  let status: "compacted" | "nothing";
  try {
    await prepareDispatch().then(fence => fence());
    signal.throwIfAborted();
    // The summary is made by a model like any round: what may not be sent any more is out of the conversation before it is read. Only rounds
    // that ran: one on its way has a record already, and what it brings is its own.
    if (starting()) throw busy();
    await withdrawTold(runtime, { ...index, attempts: index.attempts.filter(attempt => attempt.run_id || attempt.refused) }, execution.goneSources, [], undefined, execution.keptFromAi);
    // What was read in the folder is there to sum up under the handle it was read by, and only while the project may still work there (C-09). A
    // summary is of use in the folder it was made in alone: where no round of the project may work any more, none is paid for.
    const { directory } = last.frozen, path = directory?.canonical_path;
    const mayWork = path === undefined ? undefined : await deps.options.checks?.directoryAuthorized?.(index.owner.project_id, path);
    if (mayWork === false && !directory!.read_only) { await settle("nothing"); return { status: "nothing" }; }
    const root = path === undefined ? undefined : (mayWork ? heldRoot(runtime, index, path) : undefined) ?? await runtime.workspace.authorize({ path, posture: "read-only" });
    assertCurrent();
    signal.throwIfAborted();
    // From this check to the runtime's own hold on the session nothing is awaited: a round on its way registers the same Character.
    if (starting()) throw busy();
    const character = runtime.characters.create({ id: conversationCharacterId(session_id), name: "compaction", role: "compaction", tools: [] });
    const outcome = await deps.dispatchGuards.run(guard, () => runtime.compactSession({
      session, start: target, ...(root && { rootRef: root.ref }), signal,
      readOpening: sessionOpeningReader(index, deps.index, () => true),
      agent: { characterRef: character.ref, toolNames: [] },
      context: { compactAboveTokens: effectiveCompactionAboveTokens(compaction, context, { protocol: model.protocol, thinking: model.thinking, max_output_tokens: model.max_output_tokens }),
        ...(compaction.keep_ratio !== undefined && { keepTailRatio: compaction.keep_ratio }), ...(window && { windowTokens: window.window_tokens }) },
      compactor: counted,
    }));
    status = outcome.status === "compacted" ? "compacted" : "nothing";
  } catch (error) {
    const code = errorCode(error);
    if (receipts.length) await settle("failed", code).catch(() => undefined);
    throw code === "SESSION_RUN_ACTIVE" || code === "SESSION_RECOVERY_BUSY" ? busy() : error;
  } finally { done.abort(); }
  await settle(status);
  return { status };
}

const busy = () => agentErrors.session_busy("The conversation started working again", { key: "workbench.prologue.error.session-busy" });
