import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { submittedOpening } from "./prologue-session-opening.js";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { PrologueControlPort, PrologueRestoredSession, PrologueRuntimePort } from "./prologue-ports.js";
import type { RunRecord, SessionRecord } from "./prologue-run-store.js";
import { noteResultIds, sanitizeInternalIds } from "./internal-ids.js";
import { applyRunEvent, closeInterruptedPrologueStream, runStreamState } from "./prologue-stream.js";

/** Restore only immutable observations. SDK reads and active execution stay with their existing owners. */
export function restoredSessionRecords(restored: PrologueRestoredSession, readCall?: PrologueRuntimePort["unexecutedApprovalCall"]): { session: SessionRecord; records: RunRecord[] } {
  const session: SessionRecord = { title: restored.title, owner: restored.owner, runs: [], ...(restored.continues ? { continues: restored.continues } : {}), ...(restored.forked_from ? { forked_from: restored.forked_from } : {}),
    ...(restored.recovery ? { recovery: restored.recovery } : {}) };
  const records: RunRecord[] = [];
  for (const saved of restored.runs) {
    const { state, phase, endedAt } = restorePrologueRun(saved, waiting => readCall?.(saved.ref, waiting), Boolean(saved.frozen.action_gateway || saved.frozen.action_tools?.length));
    // Replayed records are immutable observations. A new Run continues the
    // same SDK session; old control handles cannot be resurrected.
    const unavailable = (): never => { throw agentErrors.capability_unavailable("Historical run has no active control handle", { key: "workbench.prologue.error.history-read-only" }); };
    const control: PrologueControlPort = { state: phase === "reconcile-required" ? "reconcile-required" : "running",
      stop: unavailable, pause: unavailable, resume: unavailable, steer: unavailable, subscribe: () => () => {} };
    const view: AgentRunView = { ref: saved.ref, frozen: saved.frozen, started_at: saved.started_at, ended_at: endedAt,
      phase, turns: [], activity: [], usage: state.usage, awaiting_input: [],
      ...(saved.original_input ? { original_input: structuredClone(saved.original_input) } : {}),
      ...(saved.memory_context?.class_restrictions ? { class_restrictions: structuredClone(saved.memory_context.class_restrictions), memory_scene: saved.memory_context.current_scene } : {}) };
    records.push({ view, state, control, unsubscribe: () => {}, listeners: new Set(), timingReady: true,
      ...(saved.memory_context ? { memory_context: saved.memory_context } : {}) });
    session.runs.push(saved.ref);
  }
  return { session, records };
}

/** One interpretation of persisted progress for both the directory and full history. */
export function restorePrologueRun(saved: PrologueRestoredSession["runs"][number], readCall?: Parameters<typeof closeInterruptedPrologueStream>[1], actions = false) {
  const state = runStreamState(saved.frozen.model_context?.prompt_includes_cache ?? false, saved, saved.frozen);
  const ids = actions ? new Set<string>() : undefined;
  state.turns.push({ turn_id: "user-1", kind: "user", text: saved.task, at: saved.started_at, sequence: 0 });
  const isSubmitted = submittedOpening(saved.task_opening ?? saved.task);
  let endedAt: string | null = null;
  for (const event of saved.events ?? []) {
    if (isSubmitted(event)) continue;
    if (ids) noteResultIds(ids, event as { type: string; [key: string]: unknown });
    const atMs = (event as { atMs?: unknown }).atMs;
    const at = typeof atMs === "number" && Number.isFinite(atMs) ? new Date(atMs).toISOString() : null;
    applyRunEvent(state, event, at, readCall);
    if (isTerminalAgentPhase(state.phase) && typeof atMs === "number") endedAt = at;
  }
  if (state.phase === "failed" && saved.stop_category === "model-idle") {
    state.phase = "stopped";
    state.stop_category = saved.stop_category;
    state.stop_reason = tryUiText("workbench.assistant-stop.model-idle") ?? "MODEL_STREAM_IDLE";
  }
  if (saved.timing) {
    const turns = new Map(saved.timing.turns.map(item => [item.turn_id, item.at]));
    const activity = new Map(saved.timing.activity.map(item => [item.call_id, item.at]));
    state.turns = state.turns.map(item => turns.has(item.turn_id) ? { ...item, at: turns.get(item.turn_id)! } : item);
    state.activity = state.activity.map(item => activity.has(item.call_id) ? { ...item, at: activity.get(item.call_id)! } : item);
    if (isTerminalAgentPhase(state.phase)) endedAt = saved.timing.ended_at;
  }
  for (const question of saved.original_questions ?? []) {
    if (!state.awaiting_input.some(held => held.pending_id === question.pending_id)) state.awaiting_input.push({ ...question, sequence: state.next_sequence++ });
  }
  if (!saved.events || !isTerminalAgentPhase(state.phase)) {
    closeInterruptedPrologueStream(state, readCall);
    if (saved.terminal) {
      // The run is sealed. Whether its effects still need checking comes from the original effect ledger.
      state.phase = saved.stop_intent === "stopped" ? "stopped" : "failed";
      state.stop_reason = saved.uncertain_effect
        ? "The round ended with an incomplete record; its effects still need checking"
        : saved.stop_intent === "stopped"
        ? "Stopped; the service was interrupted as the round ended and the record is incomplete, nothing left to check"
        : "The round ended when the service was interrupted; the record is incomplete, nothing left to check";
      state.stop_category = saved.uncertain_effect ? "outcome-unknown" : saved.stop_intent === "stopped" ? "stopped" : "interrupted";
    } else if (saved.parked && !saved.uncertain_effect) {
      // Pure Q&A parked at a normal shutdown has no unverified external write, so it stays awaiting-input instead of reconcile-required (S2C-09).
      state.phase = "awaiting-input";
    } else {
      state.phase = "reconcile-required";
      state.stop_reason = "The round was interrupted before its event ledger was committed; its effects need checking";
      state.stop_category = "outcome-unknown";
    }
  }
  if (ids) {
    for (const turn of state.turns) {
      if (turn.kind === "assistant" && turn.text) turn.text = sanitizeInternalIds(turn.text, ids, saved.task).text;
    }
  }
  if (state.phase === "cancelled" && saved.stop_intent === "stopped") {
    state.phase = "stopped";
    state.stop_reason = saved.stop_reason ?? "Stopped";
    // The Host's own stop saved its category with its reason (`watchRoundLifecycle`); a stop with neither is the person's.
    state.stop_category = saved.stop_category ?? "stopped";
  }
  return { state, endedAt, phase: saved.uncertain_effect ? "reconcile-required" as const : state.phase };
}
