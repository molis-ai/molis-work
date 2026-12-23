import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExactRef, Runtime } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
type SdkBoard = ReturnType<Runtime["boards"]["get"]>;
type TaskNode = SdkBoard["nodes"][number];
import { isTerminalOrReconcilingAgentPhase, type AgentStepBoard, type AgentStepProgressSummary, type AgentStoryPoints, type AgentToolActivity, type AgentBoardTask, type AgentBoardTaskState, type AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isValidStoryPoints } from "../tool-catalog.js";
import { createHash } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { BOARD_FOCUS, BOARD_FOCUS_FOLLOWED, BOARD_FOCUS_READ } from "../run-prompts.js";

/**
 * The person's amendments and the step holder's intermediate progress, recorded by the Host. Step metrics and
 * reconcile state are read from these facts. Report notes are for reading.
 * `reported`: a board report at `at_ms` records a reconcile decision (otherwise the projection shows one for it).
 */
export type StepFact =
  | { kind: "insert"; at_ms: number; insertion: NonNullable<AgentStepBoard["nodes"][number]["inserted"]> }
  | { kind: "confirm-done" | "rerun"; at_ms: number; note: string; reported: boolean }
  | { kind: "unblock"; at_ms: number; note: string; reported: true }
  | { kind: "skip" | "remove-scope"; at_ms: number }
  | { kind: "estimate"; at_ms: number; story_points: AgentStoryPoints | null; reason?: string }
  | { kind: "progress"; at_ms: number; progress: number; basis: string };

/** A plan's step facts by step id, oldest first. */
export type StepFactLog = Record<string, StepFact[]>;

/** The facts of every round that ran the same plan, as one log: each fact once, oldest first. */
export function mergeStepFacts(logs: ReadonlyArray<StepFactLog | undefined>): StepFactLog {
  const merged: StepFactLog = {};
  for (const log of logs) {
    for (const [stepId, facts] of Object.entries(log ?? {})) {
      const seen = new Set((merged[stepId] ??= []).map(fact => JSON.stringify(fact)));
      for (const fact of facts) if (!seen.has(JSON.stringify(fact))) { merged[stepId]!.push(fact); seen.add(JSON.stringify(fact)); }
    }
  }
  for (const facts of Object.values(merged)) facts.sort((a, b) => a.at_ms - b.at_ms);
  return merged;
}

/**
 * Leaf-only story-point weighted progress (`Σ(sᵢ × pᵢ) / Σsᵢ`, CHO-29..33):
 * - Parent nodes (`id` referenced by any child's `parent_id`) never double-count on top of their children (CHO-31).
 * - Scope-removed leaves (`scope_removed`) leave the active denominator while keeping history (CHO-32),
 *   whereas unfinished or skipped steps stay in the denominator.
 * - Unestimated leaves are counted separately without inventing default story points, and `weighted_percent` is capped
 *   at `99` whenever any active leaf (estimated or unestimated) is not `succeeded` or still has `unknown_outcome` (CHO-33, BL-222).
 */
export function computeWeightedStepBoardProgress(
  nodes: ReadonlyArray<{
    readonly id: string;
    readonly state: AgentStepBoard["nodes"][number]["state"];
    readonly parent_id?: string;
    readonly story_points?: AgentStoryPoints | null;
    readonly progress?: number;
    readonly scope_removed?: boolean;
    readonly unknown_outcome?: boolean;
  }>,
): AgentStepProgressSummary {
  const parentIds = new Set<string>();
  for (const node of nodes) {
    if (node.parent_id) parentIds.add(node.parent_id);
  }
  let completedPointsRaw = 0;
  let totalPoints = 0;
  let estimatedLeaves = 0;
  let unestimatedLeaves = 0;
  let completedUnestimatedLeaves = 0;
  let removedScopeLeaves = 0;
  let removedScopePoints = 0;
  let anyActiveUnsucceeded = false;

  for (const node of nodes) {
    if (parentIds.has(node.id)) continue;
    if (node.scope_removed) {
      removedScopeLeaves += 1;
      if (isValidStoryPoints(node.story_points)) removedScopePoints += node.story_points;
      continue;
    }
    const done = node.state === "succeeded" && !node.unknown_outcome;
    if (!done) anyActiveUnsucceeded = true;
    const leafProgress = done
      ? 1
      : typeof node.progress === "number" && Number.isFinite(node.progress)
        ? Math.min(0.99, Math.max(0, node.progress))
        : 0;
    if (isValidStoryPoints(node.story_points)) {
      estimatedLeaves += 1;
      totalPoints += node.story_points;
      completedPointsRaw += node.story_points * leafProgress;
    } else {
      unestimatedLeaves += 1;
      if (done) completedUnestimatedLeaves += 1;
    }
  }

  const completedPoints = Math.round(completedPointsRaw * 100) / 100;
  const rawPercent = totalPoints === 0 ? null : Math.round((completedPointsRaw / totalPoints) * 1000) / 10;
  const weightedPercent = rawPercent === null
    ? null
    : anyActiveUnsucceeded
      ? (rawPercent >= 100 ? 99 : Math.max(0, rawPercent))
      : Math.min(100, Math.max(0, rawPercent));

  return {
    weighted_percent: weightedPercent,
    completed_points: completedPoints,
    total_points: totalPoints,
    estimated_leaves: estimatedLeaves,
    unestimated_leaves: unestimatedLeaves,
    completed_unestimated_leaves: completedUnestimatedLeaves,
    removed_scope_leaves: removedScopeLeaves,
    removed_scope_points: removedScopePoints,
  };
}

function isCommandWithUnknownOutcome(
  item: Pick<AgentToolActivity, "name" | "activity_kind" | "state" | "command_end">,
  runEnded: boolean,
): boolean {
  if (item.activity_kind !== "command") return false;
  if (item.state === "unknown") return true;
  if (runEnded && item.state === "started") return true;
  if (item.state !== "completed") return false;
  return item.command_end === undefined || item.command_end === "signal";
}

/**
 * Project command receipts with unknown outcomes onto the step board (BL-222):
 * any step during which a command has no verified numeric, cancelled or timed-out receipt
 * is marked `unknown_outcome: true` (unless reconciled afterward by `confirm-done`, or reset/rerun after `rerun`)
 * and excluded from step/point completion. Reconcile decisions are the reports' `decision`, which only the Host sets.
 */
export function applyUnknownCommandOutcomes(
  view: {
    readonly phase: string;
    readonly activity: ReadonlyArray<Pick<AgentToolActivity, "name" | "activity_kind" | "state" | "command_end"> & { readonly at?: string | null; readonly output?: string }>;
  },
  stepBoard: AgentStepBoard,
): AgentStepBoard {
  const runEnded = isTerminalOrReconcilingAgentPhase(view.phase);
  const unknownCmds = view.activity.filter(item => isCommandWithUnknownOutcome(item, runEnded));
  if (!unknownCmds.length && !stepBoard.nodes.some(node => node.unknown_outcome)) return stepBoard;

  const parentIds = new Set(stepBoard.nodes.flatMap(node => node.parent_id ? [node.parent_id] : []));
  const candidates = stepBoard.nodes.filter(node =>
    !parentIds.has(node.id)
    && !node.scope_removed
    && node.state !== "cancelled"
    && (!["not-started", "ready"].includes(node.state) || node.reports.length > 0));

  const flaggedIds = new Set<string>(stepBoard.nodes.filter(node => node.unknown_outcome).map(node => node.id));
  for (const cmd of unknownCmds) {
    if (!candidates.length) break;
    const cmdMs = cmd.at ? Date.parse(cmd.at) : Number.NaN;
    let target = candidates.find(node => node.state === "needs-reconciliation" || node.state === "running");
    if (Number.isFinite(cmdMs)) {
      const spanning = candidates.filter(node => {
        const times = node.reports.map(r => r.at_ms).filter(t => Number.isFinite(t));
        if (!times.length) return false;
        const first = Math.min(...times);
        const last = Math.max(...times);
        return cmdMs >= first - 50 && cmdMs <= last + 5_000;
      });
      if (spanning.length) target = spanning.at(-1);
      else {
        const startedBefore = candidates.filter(node => node.reports.some(r => r.at_ms <= cmdMs + 50));
        if (startedBefore.length) target = startedBefore.at(-1);
      }
    }
    target ??= candidates.filter(node => !["not-started", "ready", "cancelled"].includes(node.state)).at(-1) ?? candidates.at(-1);
    if (!target) continue;
    const afterCommand = (r: { readonly at_ms: number }) => !Number.isFinite(cmdMs) || r.at_ms >= cmdMs;
    const confirmed = target.reports.some(r => r.decision === "confirm-done" && afterCommand(r));
    let lastRerunIdx = -1;
    for (let i = target.reports.length - 1; i >= 0; i--) {
      const r = target.reports[i]!;
      if (r.decision === "rerun" && afterCommand(r)) {
        lastRerunIdx = i;
        break;
      }
    }
    const rerunAt = lastRerunIdx >= 0 ? target.reports[lastRerunIdx]!.at_ms : undefined;
    const hasPostRerunCompletion = rerunAt !== undefined && (lastRerunIdx < target.reports.length - 1
      || target.reports.some(r => r.decision !== "rerun" && r.at_ms > rerunAt));
    const rerunAccounted = rerunAt !== undefined && (target.state !== "succeeded" || hasPostRerunCompletion);
    if (!confirmed && !rerunAccounted) {
      flaggedIds.add(target.id);
    }
  }

  if (!flaggedIds.size) return stepBoard;
  const nextNodes = stepBoard.nodes.map(node => flaggedIds.has(node.id)
    ? {
      ...node,
      unknown_outcome: true as const,
      ...(node.progress === 1 ? { progress: undefined } : {}),
    }
    : node);
  return {
    ...stepBoard,
    terminal: false,
    progress_summary: computeWeightedStepBoardProgress(nextNodes),
    nodes: nextNodes,
  };
}

/**
 * The task board as a round starts on it (62-4B-1f): read once, frozen for the round, and given as one of its opening materials,
 * never in the system part, since task titles reach the model only as fenced data (S-13). The same board gives the same bytes:
 * only what a task is and where it stands is kept, never the board's version, a task's generation, its times or the ids of the
 * rounds, sessions, commands and checkpoints doing it. Finished tasks fold into one count, so a step finishing elsewhere changes
 * that count and nothing else.
 */
interface BoardFocusTask {
  readonly id: string;
  /** Whole, as the task was opened with it (decision 91). */
  readonly title: string;
  readonly state: AgentBoardTaskState;
  readonly parent?: string;
  readonly after?: readonly string[];
  /** Who holds it, relative to this conversation: its own session, a subtask, another conversation, a role, a person or another tool. */
  readonly holder?: "self" | "subtask" | "conversation" | "role" | "person" | "external" | "job";
  /** The task this round holds. */
  readonly focus?: true;
}

interface BoardFocus {
  readonly tasks: readonly BoardFocusTask[];
  readonly finished?: { readonly count: number };
}

const FINISHED: readonly AgentBoardTaskState[] = ["done", "skipped"];

const holderOf = (task: AgentBoardTask): BoardFocusTask["holder"] =>
  task.holder === undefined ? undefined : task.holder.kind === "session" ? task.holder.relation : task.holder.kind;

/**
 * The board as this round sees it at its start, or nothing for an empty board. `node` is the task the round stands on; without
 * one (or when it is not on this board), every unfinished task this conversation holds is marked.
 */
export function boardFocus(view: Pick<AgentConversationBoardView, "tasks">, node?: string): BoardFocus | undefined {
  if (!view.tasks.length) return undefined;
  const open = view.tasks.filter(task => !FINISHED.includes(task.state));
  const finished = view.tasks.length - open.length;
  const bound = node !== undefined && open.some(task => task.id === node);
  const tasks = open.map((task): BoardFocusTask => {
    const holder = holderOf(task);
    const focus = bound ? task.id === node : holder === "self";
    // Fixed key order, so the same board is the same JSON.
    return { id: task.id, title: task.title, state: task.state,
      ...(task.parent === undefined ? {} : { parent: task.parent }),
      ...(task.after?.length ? { after: [...task.after] } : {}),
      ...(holder === undefined ? {} : { holder }),
      ...(focus ? { focus: true as const } : {}) };
  });
  return { tasks, ...(finished ? { finished: { count: finished } } : {}) };
}

export const hasFollowed = (focus: BoardFocus) => focus.tasks.some(task => task.holder === "external");

/**
 * The snapshot as the model reads it: the registered note, then the board as fenced data. The note points to board-read only for
 * a round that holds it (`boardRead`). The fence is named by the digest of the board's own JSON, so the same board gives the same
 * bytes, and no title can close the fence early.
 */
export function boardFocusText(focus: BoardFocus, boardRead: boolean): string {
  const json = JSON.stringify(focus);
  return composePrompt(BOARD_FOCUS.body, ...(hasFollowed(focus) ? [BOARD_FOCUS_FOLLOWED.body] : []), ...(boardRead ? [BOARD_FOCUS_READ.body] : []),
    fencedMaterials(focus, "BOARD_" + createHash("sha256").update(json).digest("hex")));
}

export type ReportStep = (nodeId: string, note: string, to?: TaskNode["state"], atMs?: number) => Promise<void>;

export async function reconcileAmendedStep<P extends { readonly ref: ExactRef<"task-board"> }>(options: {
  runtime: Runtime;
  place: P;
  target: TaskNode;
  action: "confirm-done" | "rerun";
  note: string;
  facts: readonly StepFact[];
  person: { kind: "human"; id: string };
  roundSession?: ExactRef<"session">;
  dependents: (id: string) => string[];
  exactNode: (id: string) => TaskNode;
  replaced: (deps: readonly string[], from: string, to: readonly string[]) => string[];
  report: ReportStep;
  rewire: (nodeId: string, dependsOn: string[]) => Promise<void>;
  setBoard: (next: SdkBoard) => void;
  canonicalLocalId: (place: P, id: string) => string | undefined;
  stepChain: (board: SdkBoard, place: P, key: string) => readonly TaskNode[];
  fullId: (place: P, local: string) => string;
  title: (node: TaskNode, place: P) => string;
}): Promise<StepFact> {
  const { runtime, place, target, action, note, facts, person, roundSession, dependents, exactNode, replaced, report, rewire, setBoard, canonicalLocalId, stepChain, fullId, title } = options;
  const ref = place.ref;
  const stepKey = canonicalLocalId(place, target.id) ?? target.id;
  // Every report of this decision is made at one moment; the last of them is the one that records it.
  const nowMs = Math.max(Date.now(), (facts.at(-1)?.at_ms ?? 0) + 1);
  if (action === "confirm-done") {
    if (target.state === "cancelled" || target.state === "not-started") {
      throw agentErrors.plan_step_refused("Cannot confirm an unstarted or skipped step", { key: "workbench.agent-host.error.step-not-executed" });
    }
    if (target.state === "failed") {
      setBoard(await runtime.boards.retry({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: target.id, note: tryUiText("workbench.agent-host.plan.user-checking-start") ?? "User started reviewing", atMs: nowMs, human: person }));
    } else if (target.state === "needs-reconciliation" || target.state === "blocked" || target.state === "waiting") {
      await report(target.id, tryUiText("workbench.agent-host.plan.user-checking-start") ?? "User started reviewing", "ready", nowMs);
    }
    if (exactNode(target.id).state === "ready") await report(target.id, tryUiText("workbench.agent-host.plan.user-checking") ?? "User reviewing", "running", nowMs);
    const reported = exactNode(target.id).state === "running";
    if (reported) await report(target.id, tryUiText("workbench.agent-host.plan.user-confirmed", { note }) ?? `User confirmed complete: ${note}`, "succeeded", nowMs);
    return { kind: "confirm-done", at_ms: nowMs, note, reported };
  }
  if (target.state === "cancelled") throw agentErrors.plan_step_refused("Cannot directly rerun a skipped step", { key: "workbench.agent-host.error.step-skipped" });
  const rerunNote = tryUiText("workbench.agent-host.plan.user-rerun", { note }) ?? `User chose to rerun: ${note}`;
  if (target.state === "succeeded") {
    const seq = stepChain(runtime.boards.get(ref), place, stepKey).length;
    const rerunId = fullId(place, `rerun--${stepKey}--${seq}`);
    const after = dependents(target.id);
    const holder = target.assignee?.kind === "human" ? target.assignee : (roundSession ?? target.assignee);
    setBoard(await runtime.boards.add({
      ref,
      expectedVersion: runtime.boards.get(ref).version,
      nodes: [{
        id: rerunId,
        title: title(target, place),
        ...(target.parent ? { parent: target.parent } : {}),
        dependsOn: [target.id],
        onFailure: "block-for-human",
        ...(holder ? { assignee: holder } : {}),
      }],
    }));
    await report(rerunId, rerunNote, undefined, nowMs);
    for (const nextId of after) await rewire(nextId, replaced(exactNode(nextId).dependsOn, target.id, [rerunId]));
  } else if (target.state === "failed") {
    setBoard(await runtime.boards.retry({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: target.id, note: rerunNote, atMs: nowMs, human: person }));
  } else if (target.state === "running") {
    await report(target.id, tryUiText("workbench.agent-host.plan.marked-rerun") ?? "Marked for rerun", "needs-reconciliation", nowMs);
    await report(target.id, rerunNote, "ready", nowMs);
  } else if (target.state === "needs-reconciliation" || target.state === "blocked" || target.state === "waiting") {
    await report(target.id, rerunNote, "ready", nowMs);
  } else {
    await report(target.id, rerunNote, undefined, nowMs);
  }
  return { kind: "rerun", at_ms: nowMs, note, reported: true };
}

export async function removeStepFromScope(options: {
  runtime: Runtime;
  ref: ExactRef<"task-board">;
  target: TaskNode;
  reason: string;
  person: { kind: "human"; id: string };
  dependents: (id: string) => string[];
  node: (id: string) => TaskNode;
  replaced: (deps: readonly string[], from: string, to: readonly string[]) => string[];
  report: ReportStep;
  rewire: (nodeId: string, dependsOn: string[]) => Promise<void>;
  setBoard: (next: SdkBoard) => void;
}): Promise<void> {
  const { runtime, ref, target, reason, person, dependents, node, replaced, report, rewire, setBoard } = options;
  if (["running", "succeeded", "cancelled"].includes(target.state)) {
    throw target.state === "running"
      ? agentErrors.plan_step_refused("Cannot remove a running step", { key: "workbench.agent-host.error.step-running" })
      : agentErrors.plan_step_refused("Cannot remove a finished step", { key: "workbench.agent-host.error.step-ended" });
  }
  const after = dependents(target.id);
  if (target.state === "failed") {
    setBoard(await runtime.boards.retry({
      ref,
      expectedVersion: runtime.boards.get(ref).version,
      nodeId: target.id,
      note: reason
        ? tryUiText("workbench.agent-host.plan.removed-failed-reason", { reason }) ?? `User removed failed step from this turn's scope: ${reason}`
        : tryUiText("workbench.agent-host.plan.removed-failed") ?? "User removed failed step from this turn's scope",
      atMs: Date.now(),
      human: person,
    }));
  }
  await report(target.id, reason
    ? tryUiText("workbench.agent-host.plan.removed-reason", { reason }) ?? `User removed from this turn's scope: ${reason}`
    : tryUiText("workbench.agent-host.plan.removed") ?? "User removed from this turn's scope", "cancelled");
  for (const id of after) await rewire(id, replaced(node(id).dependsOn, target.id, target.dependsOn));
}
