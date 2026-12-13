import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData, taskFields, type CodingTask } from "./model-data.js";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentCommandOutput, AgentReviewReceipt, AgentReviewRequest, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeLeafSteps } from "./recovery-parts.js";
import { codingLocalFailure } from "./words.js";
import { roundTaskText, type CodingRunView } from "./rounds.js";

/**
 * Continuing an unfinished round from where it stopped.
 *
 * The model is not trusted to reconstruct what happened from its own history —
 * after an interruption it has misread closed questions as open and old rounds
 * as someone else's. The continuation states the Host's own facts instead:
 * which writes landed, which were refused, which commands ran and how they
 * exited, what never finished. Nothing is replayed; the next round starts
 * fresh and the host checks current permissions for every new proposal.
 */

export const CONTINUATION_MARKER = "[resume]\n";
const LIMIT = 40;

/** The intent a role was started with; parallel rounds carry assignments a continuation cannot re-derive. */
const INTENT_BY_ROLE: Record<string, string> = {
  builder: "execute", writer: "edit", reader: "discuss", planner: "plan", reviewer: "review",
  // A coordinator or parallel round goes on with its own subtasks; finished ones are listed so they are not sent again.
  coordinator: "collaborate", writers: "parallel",
};

interface ContinuationInput {
  /** 1-based position of the round in its session. */
  number: number;
  run: CodingRunView;
  reviews: ReadonlyArray<{ request: AgentReviewRequest; receipt: AgentReviewReceipt | null }>;
  commands: ReadonlyArray<{ call_id: string; output: AgentCommandOutput | null }>;
  /** The round ran a confirmed plan whose graph still has steps to do; it continues on that same graph. */
  plan_unfinished?: boolean;
  /** Subtasks the round dispatched, as the Host read them; null when they could not be read. */
  subagents?: ReadonlyArray<AgentSubagentView> | null;
}

const shell = (command: string, args: readonly string[]) => [command, ...args].join(" ");
const clip = (text: string, size: number) => cutWithEllipsis(text, size, { prefixLength: size });

/**
 * A round that started from the digest of earlier rounds carries it ahead of its own request. These headings are for
 * the model to read; what each part is, Coding keeps in the round's record (rounds.ts), never by finding them again.
 */
export const HISTORY_DIGEST_MARKER = "【前面的对话摘要】";
export const HISTORY_DIGEST_TASK_HEAD = "\n\n【本轮任务】\n";

/** Files a person named with @ travel after their words, as they were when sent. */
export const MENTIONS_MARKER = "\n\n[workspace_mentions]\n";

/** A live parent gets only the Host's verified assignment. The historical opening remains display-only. */
type RetryChild = Pick<AgentSubagentView, "subagent_id" | "role_id" | "continuation_task" | "error"> & { state: string };
export function codingRetryRequest(child: RetryChild): MaterialText {
  return codingData("retry_subagent", {
    subagent_id: child.subagent_id, role_id: child.role_id, state: child.state, error: child.error,
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
  });
}

export function codingContinuation(input: ContinuationInput): CodingTask & { intent: string; line: string } {
  const { run } = input;
  const left = activeLeafSteps(run.step_board?.nodes ?? []).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length;
  if (!(["failed", "stopped", "cancelled"].includes(run.phase) || run.phase === "completed" && input.plan_unfinished && left)) {
    throw run.phase === "completed"
      ? codingLocalFailure("coding.server.continue-already-done", "这一轮已经完成；需要继续时请直接写下一步要求")
      : codingLocalFailure("coding.server.continue-not-ended", "这一轮还没有结束，不能从断点继续");
  }
  const intent = INTENT_BY_ROLE[run.frozen.role_id];
  if (!intent) throw codingLocalFailure("coding.server.continue-unsupported-mode", "这一轮的方式不支持从断点继续，请在输入框写明要继续的部分再发送");
  const task = roundTaskText(run);
  if (!task.text.trim()) throw codingLocalFailure("coding.server.continue-missing-task", "读不到这一轮的原任务，不能拼出继续说明");

  const writes: object[] = [], commands: object[] = [];
  const outputs = new Map(input.commands.map(entry => [entry.call_id, entry.output]));
  for (const { request: { document }, receipt } of input.reviews) {
    const status = receipt?.effect_uncertain || receipt?.delivery_error ? "unknown" : receipt?.effect_settled ? "applied"
      : receipt?.status === "rejected" ? "rejected" : receipt?.status === "approved" ? "unverified" : "not_run";
    const note = status === "rejected" ? receipt?.note : undefined;
    if (document.kind === "text-edit") writes.push({ path: document.target_path, status, note });
    // A settled command appears only once, with the result below.
    if (document.kind === "command" && status !== "applied" && status !== "unverified") {
      commands.push({ command: clip(shell(document.command, document.args), 200), status, note });
    }
  }
  let lastEditIndex = -1, lastPassedCommandIndex = -1;
  run.activity.forEach((entry, idx) => {
    if (["edit", "write", "edit-file"].includes(entry.name) && entry.state === "completed") lastEditIndex = idx;
    if (entry.name !== "run-command" && entry.name !== "start-command") return;
    const output = outputs.get(entry.call_id);
    if (output) {
      const status = output.timed_out ? "timed_out" : output.cancelled ? "cancelled" : output.exit_code === null ? "unknown" : "exited";
      if (status === "exited" && output.exit_code === 0) lastPassedCommandIndex = idx;
      commands.push({ command: clip(output.command, 200), status, exit_code: output.exit_code });
    } else if (output === null || entry.state === "completed") {
      const exit_code = output === null || typeof entry.command_end !== "number" ? null : entry.command_end;
      if (exit_code === 0) lastPassedCommandIndex = idx;
      commands.push({ command: clip(entry.target, 200), status: exit_code === null ? "unknown" : "exited", exit_code });
    }
  });
  const reads = [...new Set(run.activity.filter(entry => ["read", "read-file"].includes(entry.name) && entry.state === "completed" && entry.target).map(entry => entry.target))];
  const unfinished = run.activity.filter(entry => entry.state === "started" || entry.state === "unknown")
    .map(({ name, target }) => ({ name, target }));
  const nodes = run.step_board?.nodes ?? [];
  const parents = new Set(nodes.map(node => node.parent_id).filter(Boolean));
  const steps = nodes.filter(node => !parents.has(node.id)).map(node => {
    // Only the board can identify a personal decision. A session note with the same wording has no such status.
    const report = [...(node.reports ?? [])].reverse().find(item => item.by?.kind === "person");
    return { id: node.id, title: node.title, state: node.unknown_outcome ? "unknown" : node.state,
      person_note: report?.note, decision: report?.decision };
  });
  const subtasks = input.subagents === null ? null : (input.subagents ?? []).map(child => ({
    id: child.subagent_id, state: child.state, directory: child.workspace_path?.split("/").at(-1),
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
    changed: [...new Set((child.activity ?? []).filter(entry => ["edit", "write", "edit-file"].includes(entry.name)
      && entry.state === "completed" && entry.target).map(entry => entry.target))],
    result: child.result ? clip(child.result, 240) : undefined, error: child.error ? clip(child.error, 200) : undefined,
  }));
  const announced = run.phase === "completed" && !run.activity.some(entry => entry.name !== "reasoning")
    ? [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text.trim() : undefined;
  const section = (items: readonly unknown[]) => ({ items: items.slice(0, LIMIT), omitted: Math.max(0, items.length - LIMIT) });
  const facts = codingData("continuation", {
    round: input.number, phase: run.phase, stop_category: run.stop_category, stop_reason: run.phase === "failed" ? run.stop_reason : undefined,
    writes: section(writes), commands: section(commands), reads: section(reads), unfinished: section(unfinished),
    edits_after_check: lastPassedCommandIndex >= 0 && lastEditIndex > lastPassedCommandIndex,
    steps: section(steps), plan_unfinished: Boolean(input.plan_unfinished), subtasks: subtasks && section(subtasks),
    announcement_without_tools: announced ? clip(announced, 120) : undefined,
    ...(run.frozen.role_id === "planner" ? { result_tool: "submit-result" } : {}),
  });
  const state = run.phase === "completed" ? tryUiText("coding.round.plan-left", { count: left })
    : run.phase === "stopped" ? tryUiText("coding.round.stopped") : run.phase === "cancelled" ? tryUiText("coding.resume.cancelled")
    : run.stop_category === "interrupted" ? tryUiText("coding.resume.interrupted") : tryUiText("coding.round.failed");
  const line = tryUiText("coding.resume.line", { number: input.number, state: state ?? run.phase }) ?? `#${input.number} · ${run.phase}`;
  return { intent, line, ...taskFields(joinMaterialText(CONTINUATION_MARKER, task, "\n\n", facts)) };
}
