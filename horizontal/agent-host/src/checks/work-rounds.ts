import { leftBroken, type AgentRunRef, type AgentRunView, type AgentSubagentView, type CommandEnd, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A conversation's round as its record lists it. `by_itself`: the platform started it, going on with the one before; `telling`: to pass something on. */
export interface ListedRound { readonly run_id?: string | undefined; readonly by_itself?: true | undefined; readonly telling?: true | undefined; readonly refused?: unknown }
/** What a conversation's rounds did is read from (115-7). */
export interface WorkPorts {
  /** The conversation's rounds, oldest first. */
  rounds(session: string): Promise<readonly ListedRound[]>;
  read(run: AgentRunRef): Promise<AgentRunView>;
  /** The sub-tasks a round handed out. */
  children(run: AgentRunRef): Promise<readonly AgentSubagentView[]>;
  /** Whether the person stopped a sub-task, by its own record. */
  stopped(run: AgentRunRef): Promise<boolean>;
  /** How these commands of a round ended, by their own receipts: the steps of a sub-task that goes on do not say. */
  ends(run: AgentRunRef, calls: Set<string>): Promise<Readonly<Record<string, CommandEnd>>>;
}
export type ReadRound = WorkRound & { readonly run: AgentRunView; /** The person stopped a sub-task of it. */ readonly stopped?: true };

/** One round with what its sub-tasks did in its folder. What was done in another one, a worktree or another plugin says nothing of this folder's work. */
export async function readWorkRound(ports: Omit<WorkPorts, "rounds">, ref: AgentRunRef): Promise<ReadRound> {
  const run = await ports.read(ref), folder = run.frozen.directory;
  let stopped = false;
  const here = (await ports.children(run.ref)).filter(child => child.child_run && !child.works_in && child.workspace_path !== null && child.workspace_path === folder?.canonical_path);
  const children = (await Promise.all(here.map(async (child): Promise<NonNullable<WorkRound["children"]>> => {
    const of = child.child_run!, steps = child.activity ?? [];
    // What the person stopped is theirs to take up again: the round was told not to do it in its place, and is not asked to put right what it left.
    if (child.state === "cancelled" && await ports.stopped(of)) { stopped = true; return []; }
    const ends = await ports.ends(of, new Set(steps.flatMap(step => step.activity_kind === "command" && step.command_end === undefined ? [step.call_id] : [])));
    const activity = steps.map(step => { const end = ends[step.call_id]; return end === undefined || end === "unknown" || step.command_end !== undefined ? step : { ...step, command_end: end }; });
    return [{ session_id: of.session_id, run: { activity, ...(folder ? { frozen: { directory: folder } } : {}), ...(child.checks ? { checks: child.checks } : {}) } }];
  }))).flat();
  return { run, children, ...(stopped ? { stopped: true as const } : {}) };
}

/** Where the piece of work that the round at `at` belongs to begins: nothing of the person's stands between its rounds. */
export function pieceFrom(rounds: readonly ListedRound[], at: number): number {
  let from = at;
  while (from > 0 && (rounds[from]!.by_itself || rounds[from]!.telling)) from--;
  return from;
}
export const readPiece = (ports: WorkPorts, session_id: string, rounds: readonly ListedRound[]): Promise<ReadRound[]> =>
  Promise.all(rounds.flatMap(one => one.run_id ? [readWorkRound(ports, { session_id, run_id: one.run_id })] : []));

/** Which of these commands the work before `to` left not passing. Read back from there one piece of work at a time, only as far as it takes to know. */
export async function brokenBefore(ports: WorkPorts, session_id: string, rounds: readonly ListedRound[], to: number, commands: readonly string[], folder: string | undefined): Promise<ReadonlySet<string>> {
  const broken = new Set<string>(), asked = new Map(commands.map(command => [command, leftBroken(command)]));
  for (let end = to; end > 0 && asked.size;) {
    const from = pieceFrom(rounds, end - 1), piece = (await readPiece(ports, session_id, rounds.slice(from, end))).filter(({ run }) => run.frozen.directory?.canonical_path === folder);
    for (const [command, ask] of asked) {
      const known = ask(piece);
      if (known !== undefined) asked.delete(command);
      if (known) broken.add(command);
    }
    end = from;
  }
  return broken;
}
