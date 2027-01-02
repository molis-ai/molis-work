import { createHash } from "node:crypto";
import { isTerminalAgentPhase, leftRunning, stepsInOrder, WorkStanding, type AgentRunRef, type AgentRunView, type CommandEnd, type CommandStand, type WorkBefore, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SessionIndex, SessionIndexStore } from "../adapters/prologue-session-index.js";
import { readWorkRound, type WorkPorts } from "./work-rounds.js";

/**
 * How the commands of a conversation stand with what its work has changed (115-7): kept beside its rounds, so whose a failure is can be said of any of
 * them without reading the ones before it again. Each round is taken in once, when something after it asks. A command is kept by a mark of its line.
 */

/** In one folder, after the rounds taken in. `failing`: since which round it has not passed (its place among the conversation's), and whether that is the work's own (1). `open`: left in the background, its end still to come. */
interface KeptStanding { readonly changed?: true; readonly failing: readonly (readonly [command: string, own: 0 | 1, since: number])[]; readonly passed: readonly string[]; readonly open?: readonly Open[] }
interface Open { readonly task: string; readonly command: string; readonly at: number }
/** `through`: how many of the session's rounds are in it. */
export interface KeptWork { readonly through: number; readonly folders: Readonly<Record<string, KeptStanding>> }

/** The newest of each that are kept; one that is let go counts as never run. */
const COMMANDS_KEPT = 300;
/** A conversation from before this was kept is taken up from its newest rounds on. */
const ROUNDS_AT_ONCE = 8;

const marks = new Map<string, string>();
function markOf(command: string): string {
  let mark = marks.get(command);
  if (mark === undefined) {
    if (marks.size > 2_000) marks.clear();
    marks.set(command, mark = createHash("sha256").update(command).digest("base64url").slice(0, 16));
  }
  return mark;
}

/** In the order its steps were done. */
class Standing extends WorkStanding {
  open: readonly Open[] = [];
  static from(kept: KeptStanding | undefined): Standing {
    const standing = new Standing(kept?.changed ? { changed: true } : {});
    for (const [command, own, since] of kept?.failing ?? []) standing.failing.set(command, { own: own === 1, since });
    for (const command of kept?.passed ?? []) standing.passed.add(command);
    standing.open = kept?.open ?? [];
    return standing;
  }
  kept(): KeptStanding {
    return { ...(this.changed ? { changed: true as const } : {}), failing: [...this.failing].slice(-COMMANDS_KEPT).map(([command, { own, since }]) => [command, own ? 1 : 0, since]), passed: [...this.passed].slice(-COMMANDS_KEPT), ...(this.open.length ? { open: this.open } : {}) };
  }
  take(round: WorkRound, at: number): void {
    for (const { step } of stepsInOrder(round)) if (step.kind === "change") this.change(); else if (step.kind === "command" && step.command) this.ran(markOf(step.command), step.end, at);
  }
}
const pick = (standing: WorkStanding, commands: Iterable<string>, named: (command: string) => string): WorkBefore => {
  const stood = [...new Set(commands)].flatMap((command): [string, CommandStand][] => { const stand = standing.of(markOf(command)); return stand ? [[named(command), stand]] : []; });
  return { ...(standing.changed ? { changed: true as const } : {}), ...(stood.length ? { commands: Object.fromEntries(stood) } : {}) };
};
export const commandsOf = ({ run, children = [] }: WorkRound): string[] => [run, ...children.map(child => child.run)].flatMap(({ activity }) => activity.flatMap(item => item.activity_kind === "command" && item.target ? [item.target] : []));

export type WorkStandings = ReturnType<typeof createWorkStandings>;
export function createWorkStandings(index: Pick<SessionIndexStore, "read" | "update">, ports: WorkPorts) {
  const turns = new Map<string, Promise<unknown>>();
  /** One at a time in a session: two that ask at once take the same rounds in. */
  const inTurn = <T>(session: string, work: () => Promise<T>): Promise<T> => {
    const next = (turns.get(session) ?? Promise.resolve()).then(work, work), held = next.catch(() => undefined);
    turns.set(session, held);
    void held.then(() => { if (turns.get(session) === held) turns.delete(session); });
    return next;
  };
  const folderOf = ({ frozen }: SessionIndex["attempts"][number]) => frozen.directory?.canonical_path ?? "";

  /** How everything stood before the session's round at this place, or after all of them, one that goes on among them. */
  const upTo = (session_id: string, place?: number) => inTurn(session_id, async () => {
    const saved = await index.read(session_id);
    if (!saved) return undefined;
    const { attempts, work } = saved, to = place ?? attempts.length, was = JSON.stringify(work ?? null), tasks = ports.background(session_id);
    if (work && work.through > to) return undefined;
    const standings = new Map(Object.entries(work?.folders ?? {}).map(([folder, kept]) => [folder, Standing.from(kept)]));
    for (const standing of standings.values()) standing.open = standing.open.filter(({ task, command, at }) => {
      const now = tasks.find(one => one.id === task);
      if (now?.going) return true;
      // Its result came after everything taken in by now.
      if (now?.end !== undefined) standing.ran(command, now.end, at);
      return false;
    });
    const keep = (through: number): KeptWork => ({ through, folders: Object.fromEntries([...standings].map(([folder, standing]) => [folder, standing.kept()])) });
    const from = Math.max(work?.through ?? 0, to - ROUNDS_AT_ONCE), stood = new Map<number, WorkBefore>();
    let kept = keep(from), settled = true;
    for (let at = from; at < to; at++) {
      const attempt = attempts[at]!, round = attempt.refused || !attempt.run_id ? undefined : await readWorkRound(ports, { session_id, run_id: attempt.run_id }).catch(() => undefined);
      if (round) {
        const standing = standings.get(folderOf(attempt)) ?? new Standing(), lines = commandsOf(round), activity: AgentRunView["activity"] = round.run.activity;
        standings.set(folderOf(attempt), standing);
        if (at === attempts.length - 1 && !isTerminalAgentPhase(round.run.phase) || round.children?.some(child => child.going)) settled = false;
        if (settled) stood.set(at, pick(standing, lines, markOf));
        standing.take(round, at);
        const again = new Set(lines.map(markOf));
        standing.open = [...standing.open.filter(one => !again.has(one.command)), ...activity.flatMap((item, place): Open[] => {
          const task = leftRunning(item) && !item.cut_off ? tasks.find(one => one.run_id === attempt.run_id && item.output?.includes(one.id)) : undefined;
          return task && !activity.slice(place + 1).some(later => later.activity_kind === "command" && later.target === item.target) ? [{ task: task.id, command: markOf(item.target), at }] : [];
        })];
      }
      if (settled) kept = keep(at + 1);
    }
    if (JSON.stringify(kept) !== was) await index.update(session_id, now => {
      if ((now.work?.through ?? 0) > kept.through) return;
      now.work = kept;
      for (const [at, before] of stood) { const attempt = now.attempts[at]; if (attempt) attempt.work_before ??= before; }
    });
    return { attempts, standings };
  });

  return {
    /** What the work had come to before this round, as far as it bears on these commands. Undefined: not known. */
    async before({ session_id, run_id }: AgentRunRef, commands: readonly string[]): Promise<WorkBefore | undefined> {
      const saved = await index.read(session_id), at = saved?.attempts.findIndex(one => one.run_id === run_id) ?? -1, attempt = saved?.attempts[at];
      if (!attempt) return undefined;
      if (attempt.work_before) {
        const { changed, commands: stood = {} } = attempt.work_before;
        const named = [...new Set(commands)].flatMap((command): [string, CommandStand][] => { const stand = stood[markOf(command)]; return stand ? [[command, stand]] : []; });
        return { ...(changed ? { changed } : {}), ...(named.length ? { commands: Object.fromEntries(named) } : {}) };
      }
      const then = await upTo(session_id, at);
      return then && pick(then.standings.get(folderOf(attempt)) ?? new WorkStanding(), commands, command => command);
    },
    /**
     * Whether what this command came to in a round is still left: the work had brought it about by then, and it has not passed since. `by`: the sub-task
     * that ran it; `until`: no run after that time is meant.
     */
    async left(ref: AgentRunRef, command: string, { by, until = Infinity }: { readonly by?: string; readonly until?: number | undefined } = {}): Promise<boolean> {
      const round = await readWorkRound(ports, ref), steps = stepsInOrder(round), same = ({ step }: typeof steps[number]) => step.kind === "command" && step.command === command ? step.end : undefined;
      const counts = (end: CommandEnd | undefined) => end !== undefined && end !== "unknown" && end !== "cancelled";
      const last = steps.map(one => counts(same(one)) && one.by === by && (by !== undefined || !(Date.parse(round.run.activity[one.index]?.at ?? "") > until))).lastIndexOf(true);
      // Not among what the round has on record: its own receipt stands.
      if (last < 0) return true;
      const standing = new WorkStanding(await this.before(ref, [command])), done = steps.slice(0, last + 1), first = done.findIndex(({ step }) => step.kind === "change");
      done.forEach(({ step }, place) => { if (step.kind === "change") standing.change(); else if (step.kind === "command") standing.ran(step.command, step.end, place); });
      if (standing.stoodSo(command, first < 0 ? Infinity : first) || steps.slice(last + 1).some(one => same(one) === 0)) return false;
      const now = await upTo(ref.session_id), at = now?.attempts.findIndex(one => one.run_id === ref.run_id) ?? -1;
      if (!now || at < 0) return true;
      const failing = now.standings.get(folderOf(now.attempts[at]!))?.failing.get(markOf(command));
      return failing !== undefined && failing.since <= at;
    },
  };
}
