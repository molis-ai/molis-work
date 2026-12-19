import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { SUBMIT_RESULT_TOOL, type AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import {
  isTerminalAgentPhase, planTextMaterial, STOPPED_ROUND_MATERIAL_PREFIX,
  type AgentCommandOutput, type AgentReviewReceipt, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionView,
  type AgentStartRequest, type AgentSubagentView, type AgentTextMaterial,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import type { AgentReviewQueue } from "./reviews.js";
import { agentTool } from "./tool-catalog.js";

/**
 * Going on from where a round stopped (`AgentStartInput.resume: "from-stop"`).
 *
 * The model is not trusted to reconstruct what happened from its own history: after an interruption it has misread closed
 * questions as open and old rounds as someone else's. The Host states its own records of the stopped round instead, as one
 * English data material of the new round: which writes landed or were refused, which commands ran and how they ended, what
 * was read, what never finished, the plan's steps with the person's decisions, the subtasks. Nothing is replayed; the new round
 * starts fresh and every new proposal is checked under current permissions. The caller's task (the person's words) stays as it is.
 */

/** At most this many entries per list; the rest are counted, never silently dropped. */
const LIMIT = 40;

const clip = (text: string, size: number) => cutWithEllipsis(text, size, { prefixLength: size });
const shell = (command: string, args: readonly string[]) => [command, ...args].join(" ");
const section = (items: readonly unknown[]) => ({ items: items.slice(0, LIMIT), omitted: Math.max(0, items.length - LIMIT) });

/** A file read, by the catalog's names for its read tool (the name roles use and the runtime's own). */
const READ_FILE = agentTool("read-file");
const readsFile = (name: string) => name === READ_FILE?.name || name === READ_FILE?.runtime_name;

export interface StoppedRoundSource {
  adapter: AgentRuntimeAdapter;
  reviews: Pick<AgentReviewQueue, "refresh" | "list" | "receipt">;
  /** The caller's own Agent block: which of its roles hand work to subtasks. */
  manifest: AgentManifest;
}

/** How a reviewed write or command ended, as its receipt says; a receipt that never said is `not_run`. */
function reviewed(receipt: AgentReviewReceipt | null): string {
  if (receipt?.effect_uncertain || receipt?.delivery_error) return "unknown";
  if (receipt?.effect_settled) return "applied";
  return receipt?.status === "rejected" ? "rejected" : receipt?.status === "approved" ? "unverified" : "not_run";
}

/**
 * The subtasks the round handed out, as the runtime lists them. A plan's subtasks count from every round of that plan, newest
 * first: one finished two rounds ago must not be sent again. Unreadable is null, never "none".
 */
async function subtasksOf(source: StoppedRoundSource, session: AgentSessionView, run: AgentRunView, planOpen: boolean): Promise<AgentSubagentView[] | null> {
  const { adapter, manifest } = source, board = run.step_board;
  const parents = new Set(manifest.subagents?.parent_role_ids ?? []);
  const rounds = planOpen && board
    ? (await Promise.all(session.runs.map(each => each.run_id === run.ref.run_id ? run : adapter.read(each))))
      .filter(each => each.step_board?.taskboard_id === board.taskboard_id && each.step_board.plan === board.plan).reverse()
    : [run];
  const parentsOf = rounds.filter(each => parents.has(each.frozen.role_id));
  if (!parentsOf.length) return [];
  const port = adapter.subagents;
  if (!port) return null;
  return (await Promise.all(parentsOf.map(each => port.list(each.ref)))).flat();
}

/**
 * The material a round resumed from a stop is given: the Host's record of the round it goes on from. Read before the round is
 * handed to the runtime; refused when there is no such round in this session or it has not ended.
 * `resultTool`: the new round submits its result with the result tool, so the record names it.
 */
export async function stoppedRoundMaterial(source: StoppedRoundSource, request: AgentStartRequest, session: AgentSessionView,
  resultTool: boolean): Promise<AgentTextMaterial> {
  const ref = request.continued_from, { adapter, reviews } = source;
  if (!ref || ref.session_id !== request.session.session_id) throw agentErrors.capability_unavailable("Resuming from a stop needs a round of this session", { key: "common.error.invalid" });
  const index = session.runs.findIndex(each => each.run_id === ref.run_id);
  if (index < 0) throw agentErrors.run_unknown("Continued round does not belong to this session", { key: "common.error.invalid" });
  const run = await adapter.read(ref);
  if (!isTerminalAgentPhase(run.phase)) throw agentErrors.session_busy("Continued round has not ended", { key: "workbench.prologue.error.session-busy" });

  // The round's own reviews, as readRunReviews lists them: this session's owner, this round.
  await reviews.refresh(request.project_id);
  const decided = reviews.list(request.project_id).filter(item => item.run?.session_id === ref.session_id && item.run.run_id === ref.run_id
    && item.plugin_id === session.owner.plugin_id && item.reference.owner.install_id === session.owner.install_id)
    .map(item => ({ document: item.document, receipt: reviews.receipt(item.review_id) }));
  // A receipt that cannot be read is said as such, never skipped: the record must not overstate what ran.
  const outputs = new Map<string, AgentCommandOutput | null>(await Promise.all((run.command_outputs ?? []).map(async output =>
    [output.call_id, await adapter.readCommandOutput(request.session, { run_id: ref.run_id, call_id: output.call_id }).catch(() => null)] as const)));

  const writes: object[] = [], commands: object[] = [];
  for (const { document, receipt } of decided) {
    const status = reviewed(receipt), note = status === "rejected" ? receipt?.note ?? undefined : undefined;
    if (document.kind === "text-edit") writes.push({ path: document.target_path, status, note });
    // A settled command appears only once, with its result below.
    if (document.kind === "command" && status !== "applied" && status !== "unverified") commands.push({ command: clip(shell(document.command, document.args), 200), status, note });
  }
  let lastEdit = -1, lastPassed = -1;
  run.activity.forEach((entry, at) => {
    if (entry.activity_kind === "file-change" && entry.state === "completed") lastEdit = at;
    if (entry.activity_kind !== "command") return;
    const output = outputs.get(entry.call_id);
    if (output) {
      const status = output.timed_out ? "timed_out" : output.cancelled ? "cancelled" : output.exit_code === null ? "unknown" : "exited";
      if (status === "exited" && output.exit_code === 0) lastPassed = at;
      commands.push({ command: clip(output.command, 200), status, exit_code: output.exit_code });
    } else if (output === null || entry.state === "completed") {
      const exit_code = output === null || typeof entry.command_end !== "number" ? null : entry.command_end;
      if (exit_code === 0) lastPassed = at;
      commands.push({ command: clip(entry.target, 200), status: exit_code === null ? "unknown" : "exited", exit_code });
    }
  });
  const reads = [...new Set(run.activity.filter(entry => readsFile(entry.name) && entry.state === "completed" && entry.target).map(entry => entry.target))];
  const unfinished = run.activity.filter(entry => entry.state === "started" || entry.state === "unknown").map(({ name, target }) => ({ name, target }));
  const board = run.step_board, planOpen = Boolean(board && !board.terminal);
  const nodes = board?.nodes ?? [], groups = new Set(nodes.map(node => node.parent_id).filter(Boolean));
  const steps = nodes.filter(node => !groups.has(node.id)).map(node => {
    // Only the board says a report is the person's; a note worded like a decision is not one.
    const report = [...node.reports ?? []].reverse().find(item => item.by?.kind === "person");
    return { id: node.id, title: node.title, state: node.unknown_outcome ? "unknown" : node.state, person_note: report?.note, decision: report?.decision };
  });
  const children = await subtasksOf(source, session, run, planOpen).catch(() => null);
  const subtasks = children && children.map(child => ({
    id: child.subagent_id, state: child.state, directory: child.workspace_path?.split("/").at(-1),
    // Only the owner's exact assignment is handed on; an opening of unknown source is not.
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
    changed: [...new Set((child.activity ?? []).filter(entry => entry.activity_kind === "file-change" && entry.state === "completed" && entry.target).map(entry => entry.target))],
    result: child.result ? clip(child.result, 240) : undefined, error: child.error ? clip(child.error, 200) : undefined,
  }));
  // A round that ended having only said what it would do next, without a tool call.
  const announced = run.phase === "completed" && !run.activity.some(entry => entry.name !== "reasoning")
    ? [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text.trim() : undefined;
  const record = {
    source: "stopped-round", round: index + 1, phase: run.phase, stop_category: run.stop_category,
    stop_reason: run.phase === "failed" ? run.stop_reason : undefined,
    writes: section(writes), commands: section(commands), reads: section(reads), unfinished: section(unfinished),
    edits_after_check: lastPassed >= 0 && lastEdit > lastPassed,
    steps: section(steps), plan_unfinished: planOpen, subtasks: subtasks && section(subtasks),
    announcement_without_tools: announced ? clip(announced, 120) : undefined,
    ...(resultTool ? { result_tool: SUBMIT_RESULT_TOOL } : {}),
  };
  return planTextMaterial({ material_id: STOPPED_ROUND_MATERIAL_PREFIX + ref.run_id, title: "Where the earlier round stopped", text: JSON.stringify(record) });
}
