import { attemptsOf, childWork, helpedSince, leavesUnseen, type AgentRunRef, type AgentRunView, type AgentSubagentView, type CommandEnd, type EndedRound, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A conversation's round as its record lists it. `by_itself`: the platform started it, going on with the one before; `telling`: to pass something on. */
export interface ListedRound { readonly run_id?: string | undefined; readonly by_itself?: true | undefined; readonly telling?: true | undefined; readonly refused?: unknown; readonly frozen?: { readonly goes_on?: "wait" | "answer" | undefined } }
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
  /** The commands a session's rounds left in the background. `going`: it still runs; gone without an `end`, how it ended is not known. */
  background(session: string): readonly { readonly id: string; readonly run_id?: string | undefined; readonly going: boolean; readonly end?: CommandEnd | undefined }[];
}
export type ReadRound = Omit<WorkRound, "run"> & { readonly run: AgentRunView; /** The person stopped a sub-task of it. */ readonly stopped?: true };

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
    return [{ session_id: of.session_id, run: { ...childWork({ ...child, activity }), ...(folder ? { frozen: { directory: folder } } : {}) }, attempts: attemptsOf({ ...child, activity }), ...(child.state === "running" ? { going: true as const } : {}) }];
  }))).flat();
  return { run, children, ...(stopped ? { stopped: true as const } : {}) };
}

/** Whether the round goes on with the work before it, as the page tells it (`goes_on`), also where the person had it go on sooner: they said nothing new to it. */
export const goesOn = (round: ListedRound) => Boolean(round.by_itself || round.telling || round.frozen?.goes_on === "wait");
/** Where the piece of work that the round at `at` belongs to begins: nothing of the person's stands between its rounds. */
export function pieceFrom(rounds: readonly ListedRound[], at: number): number {
  let from = at;
  while (from > 0 && goesOn(rounds[from]!)) from--;
  return from;
}
export const readPiece = (ports: WorkPorts, session_id: string, rounds: readonly ListedRound[]): Promise<ReadRound[]> =>
  Promise.all(rounds.flatMap(one => one.run_id ? [readWorkRound(ports, { session_id, run_id: one.run_id })] : []));

/** What sub-tasks of these rounds changed in this folder after that time (`helpedSince`). */
export async function helpedAfter(ports: WorkPorts, session_id: string, rounds: readonly ListedRound[], then: string, folder: string | undefined, by: "sent" | "worked"): Promise<NonNullable<WorkRound["children"]>> {
  const after = (at: string | undefined) => at !== undefined && Date.parse(at) > Date.parse(then);
  const sent = await Promise.all(rounds.map(async ({ run_id }) => run_id && (await ports.children({ session_id, run_id })).some(child => attemptsOf(child).some(({ started_at, ended_at }) => after(started_at) || after(ended_at))) ? [await readWorkRound(ports, { session_id, run_id })] : []));
  return helpedSince(sent.flat().filter(one => worksIn(one, folder)), then, by);
}
const worksIn = ({ run }: ReadRound, folder: string | undefined) => run.frozen.directory?.canonical_path === folder;
/** What another AI came to of a round's work, by the round: the rounds themselves need not have it (`LookPorts.looks`). */
export type SeenOf = (run_id: string) => EndedRound["run"]["second_look"];
/**
 * What stands before a piece of work and nobody has looked over (115-8): the rounds from the oldest one that was cut off on, up to where the piece begins at
 * `from`, and what sub-tasks of the rounds before those changed since. `asked`: the person asks for it, so what they stopped themselves counts too.
 */
export async function unseenBefore(ports: WorkPorts, session_id: string, rounds: readonly ListedRound[], from: number, began: string, folder: string, seen: SeenOf, asked: boolean): Promise<{ readonly before: readonly ReadRound[]; readonly helped: NonNullable<WorkRound["children"]> }> {
  let before: readonly ReadRound[] = [], start = from, read: readonly ReadRound[] = [];
  for (let at = from; at > 0;) {
    const first = pieceFrom(rounds, at - 1), piece = await readPiece(ports, session_id, rounds.slice(first, at));
    const left = !asked && piece.some(one => one.stopped) ? "stop" : leavesUnseen(piece.map(one => ({ ...one, run: { ...one.run, second_look: seen(one.run.ref.run_id) } })));
    if (left === "stop" || left === "take" && !piece.every(one => worksIn(one, folder))) break;
    read = [...piece, ...read];
    at = first;
    if (left === "take") { before = read; start = at; }
  }
  const earlier = rounds.slice(0, start), last = earlier.filter(one => one.run_id).at(-1)?.run_id, ended = last && (await ports.read({ session_id, run_id: last })).ended_at;
  return { before, helped: await helpedAfter(ports, session_id, earlier, ended || began, folder, "worked") };
}
