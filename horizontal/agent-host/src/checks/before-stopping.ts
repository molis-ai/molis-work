import type { AgentUnsettledItem } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { unsettledKey, unsettledWork, type AgentRoundChecks, type AgentRunRef, type AgentRunView, type AgentSubagentView, type CommandEnd, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * The look before a conversation's round ends (115-7): what the records still show of the files changed since the person last wrote. It is told to the
 * model once for each thing, and the model decides. Nobody is asked, nothing is run and no model judges it.
 */
interface StoppingPorts {
  /** The conversation's rounds, oldest first; `by_itself`: the platform started it, going on with the one before. */
  rounds(session: string): Promise<readonly { readonly run_id?: string | undefined; readonly by_itself?: true; readonly refused?: unknown }[]>;
  read(run: AgentRunRef): Promise<AgentRunView>;
  /** The sub-tasks a round handed out. */
  children(run: AgentRunRef): Promise<readonly AgentSubagentView[]>;
  /** A sub-task's own round as its record has it: what the person's checks came to there, and whether the person stopped it. */
  childRound(run: AgentRunRef): Promise<{ readonly checks?: AgentRoundChecks | undefined; readonly stopped_by_person?: true | undefined } | undefined>;
  /** How these commands of a round ended, by their own receipts: a sub-task's steps do not say. */
  ends(run: AgentRunRef, calls: Set<string>): Promise<Readonly<Record<string, CommandEnd>>>;
}

/** One that only answers with what was known before the change says nothing new: it goes along with the rest, and asks for no reply alone. */
const asksForOne = (item: AgentUnsettledItem) => item.what !== "command" || !item.failed_before;

/** What is to be said now, and none of what was said already in this piece of work. Empty: the round may end. */
export async function unsettledNow(ports: StoppingPorts, { session_id, run_id }: AgentRunRef): Promise<readonly AgentUnsettledItem[]> {
  const rounds = (await ports.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return [];
  let from = at;
  while (from > 0 && rounds[from]!.by_itself) from--;
  const refs = rounds.slice(from, at + 1).flatMap(one => one.run_id ? [{ session_id, run_id: one.run_id }] : []);
  const runs = await Promise.all(refs.map(ref => ports.read(ref)));
  let stopped = false;
  const work = await Promise.all(runs.map(async (run): Promise<WorkRound> => {
    const folder = run.frozen.directory;
    // What was done in another folder, a worktree or another plugin does not show that this folder's work holds together.
    const here = (await ports.children(run.ref)).filter(child => child.child_run && !child.works_in && child.workspace_path !== null && child.workspace_path === folder?.canonical_path);
    return { run, children: (await Promise.all(here.map(async (child): Promise<NonNullable<WorkRound["children"]>> => {
      const ref = child.child_run!, { checks, stopped_by_person } = await ports.childRound(ref) ?? {}, steps = child.activity ?? [];
      // What the person stopped is theirs to take up again: the round was told not to do it in its place, and is not asked to put right what it left.
      if (stopped_by_person && child.state === "cancelled") { stopped = true; return []; }
      const ends = await ports.ends(ref, new Set(steps.flatMap(step => step.activity_kind === "command" && step.command_end === undefined ? [step.call_id] : [])));
      const activity = steps.map(step => { const end = ends[step.call_id]; return end === undefined || end === "unknown" || step.command_end !== undefined ? step : { ...step, command_end: end }; });
      return [{ session_id: ref.session_id, run: { activity, ...(folder ? { frozen: { directory: folder } } : {}), ...(checks ? { checks } : {}) } }];
    }))).flat() };
  }));
  const told = new Set(runs.flatMap(run => run.turns.flatMap(turn => turn.reminder?.kind === "unsettled" ? turn.reminder.items.map(unsettledKey) : [])));
  // Looking at the changes may be what they stopped, so nothing is asked to be run after it, as after a command they declined.
  const items = unsettledWork(work).filter(item => !told.has(unsettledKey(item)) && !(stopped && item.what === "unchecked"));
  return items.some(asksForOne) ? items : [];
}
