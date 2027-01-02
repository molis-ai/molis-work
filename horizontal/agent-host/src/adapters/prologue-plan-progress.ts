import { isTerminalOrReconcilingAgentPhase, type AgentStepBoard, type AgentToolActivity, type AgentBoardTask, type AgentBoardTaskState, type AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createHash } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { BOARD_FOCUS, BOARD_FOCUS_FOLLOWED, BOARD_FOCUS_READ } from "../run-prompts.js";

/**
 * What the person changed of a plan's steps, recorded by the Host. What a step is (added, skipped, taken off) and how an unknown
 * outcome was settled are read from these facts. Report notes are for reading.
 * `reported`: a board report at `at_ms` records a reconcile decision (otherwise the projection shows one for it).
 * `resolve`: the result the person reported of a step of theirs, for the words they gave with it.
 */
export type StepFact =
  | { kind: "insert"; at_ms: number; insertion: NonNullable<AgentStepBoard["nodes"][number]["inserted"]> }
  | { kind: "confirm-done" | "rerun"; at_ms: number; note: string; reported: boolean }
  | { kind: "unblock" | "resolve"; at_ms: number; note: string; reported: true }
  | { kind: "skip" | "remove-scope"; at_ms: number };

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
 * and does not count as done. Reconcile decisions are the reports' `decision`, which only the Host sets.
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

  const candidates = stepBoard.nodes.filter(node =>
    !node.scope_removed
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
  return {
    ...stepBoard,
    terminal: false,
    nodes: stepBoard.nodes.map(node => flaggedIds.has(node.id) ? { ...node, unknown_outcome: true as const } : node),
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
