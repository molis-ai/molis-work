import { createHash } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { BOARD_FOCUS, BOARD_FOCUS_READ } from "../coordination-prompts.js";

/**
 * The task board as a round starts on it (62-4B-1f): read once, frozen for the round, and given as one of its opening materials,
 * never in the system part, since task titles reach the model only as fenced data (S-13). The same board gives the same bytes:
 * only what a task is and where it stands is kept, never the board's version, a task's generation, its times or the ids of the
 * rounds, sessions, commands and checkpoints doing it. Finished tasks fold into one count, so a step finishing elsewhere changes
 * that count and nothing else.
 */
export interface BoardFocusTask {
  readonly id: string;
  /** Whole, as the task was opened with it (decision 91). */
  readonly title: string;
  readonly state: AgentBoardTaskState;
  readonly parent?: string;
  readonly after?: readonly string[];
  /** Who holds it, relative to this conversation: its own session, a subtask, another conversation, a role or a person. */
  readonly holder?: "self" | "subtask" | "conversation" | "role" | "person";
  /** The task this round holds. */
  readonly focus?: true;
}

export interface BoardFocus {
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

/**
 * The snapshot as the model reads it: the registered note, then the board as fenced data. The note points to board-read only for
 * a round that holds it (`boardRead`). The fence is named by the digest of the board's own JSON, so the same board gives the same
 * bytes, and no title can close the fence early.
 */
export function boardFocusText(focus: BoardFocus, boardRead: boolean): string {
  const json = JSON.stringify(focus);
  return composePrompt(BOARD_FOCUS.body, ...(boardRead ? [BOARD_FOCUS_READ.body] : []),
    fencedMaterials(focus, "BOARD_" + createHash("sha256").update(json).digest("hex")));
}
