import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { heldForPerson, openWaits, queuedByPerson, type AgentCollaborationSessionView, type AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionReviewControl, AgentRunRef, AgentRuntimeAdapter, AgentSessionOwner, AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cameOf, type DispatchConversation } from "@molis-ai/molis-work-service-agent-host";
import { stopOriginalRun } from "./assistant-work-permissions.js";
import { RUNTIME } from "./assistant-service-shared.js";

type ConversationRuntime = Pick<AgentRuntimeAdapter, "background" | "collaboration" | "control" | "observe" | "read" | "readSession" | "readSessionStatus" | "recovery" | "sessionTransitionPending" | "subagents" | "withEffect">;

/** What the platform itself holds of a conversation a plugin's rounds run in, whichever plugin that is (S-continuation-start). */
export interface HandedConversation {
  /** Its latest round is not the end of it: it goes on by itself once what it waits for is there (`running`), or once the person says so (`waiting`). */
  readonly next: "running" | "waiting" | null;
  /** The round somebody last started there; those after it, up to the latest, came by themselves. */
  readonly started: string | undefined;
  readonly latest: string | undefined;
  /** A role that what was handed over gave work to has not ended it yet. */
  readonly busy: boolean;
  /** Whether a round came of the one handed over: it is that one, or the conversation went on in it by itself. */
  came(runId: string): Promise<boolean>;
  /** What the roles these rounds handed work to wrote in the same folder, here or in another plugin. */
  wrote(rounds: readonly AgentRunRef[]): Promise<readonly AgentTurnChanges[]>;
  /** `endRounds`. */
  end(rounds: readonly AgentRunRef[]): Promise<void>;
}

/** How a role's work stands once it is over, whichever way (`PluginDispatches.parts`). */
export const PART_ENDED: readonly string[] = ["completed", "failed", "stopped", "cancelled", "withdrawn", "not-started"];
/** The person took it back or stopped it: nobody else is asked. */
const DECIDED = { beforeEffect: async () => {}, assertCurrent: () => {} };

/** Whoever keeps a conversation, as far as ending rounds of it asks: its plugin (`PluginDispatches`), or the Assistant (`HostedPlace.keeper`). */
export interface RoundsKeeper {
  /** What it handed out. `works_for`: the round a part is at work for, if not for the person. */
  parts(session: string): Promise<ReadonlyArray<{ readonly part: Pick<DispatchConversation, "id" | "session_id">; readonly handout: AgentHandout; readonly state: string; readonly works_for?: string | undefined }>>;
  /** Before any of it ends: these rounds are stopped, so what is left of them is not told as done. For a plugin's conversation the runtime's record says that. */
  stopping?(rounds: readonly AgentRunRef[]): Promise<void>;
  /** Ends the parts at work for these rounds. */
  end(session: string, control: AgentActionReviewControl, rounds: readonly AgentRunRef[]): Promise<void>;
}
interface At { readonly project_id: string; readonly session_id: string; readonly actor_id: string }

// A round the person queued there themselves is theirs.
const ownWaits = (view: AgentCollaborationSessionView | undefined) => openWaits(view).filter(({ wait }) => !queuedByPerson(wait));
/** The rounds of what these handed to roles: each a conversation of its own, here or in another plugin. `at_it`: only what still works for them. */
async function handedOn(runtime: ConversationRuntime, { session_id }: Pick<At, "session_id">, rounds: readonly AgentRunRef[], keeper: Pick<RoundsKeeper, "parts"> | undefined, at_it?: true): Promise<AgentRunRef[]> {
  const parts = (await keeper?.parts(session_id) ?? []).filter(({ part, handout, works_for }) => part.session_id && rounds.some(({ run_id }) => run_id === works_for || !at_it && [handout.instruction_run, handout.called_by?.run_id].includes(run_id)));
  return (await Promise.all(parts.map(async ({ part }) => (await runtime.readSession({ runtime_id: RUNTIME, session_id: part.session_id! })).runs))).flat();
}

/** One that was cut off as the computer was restarted has nothing going to be stopped: it is closed, and the question it waited on with it. A write of it that nobody can vouch for keeps its card there. */
async function stopRound(runtime: ConversationRuntime, run: AgentRunRef): Promise<void> {
  try { await stopOriginalRun(runtime as AgentRuntimeAdapter, run, DECIDED); } catch (error) {
    const at = { runtime_id: RUNTIME, session_id: run.session_id }, cut = (await runtime.recovery?.inspect(at))?.runs.find(({ run_id, live }) => run_id === run.run_id && !live);
    if (!cut) throw error;
    if (cut.can_close) await runtime.recovery!.close(at, run.run_id, cut.version);
  }
}

/**
 * Ends these rounds of a conversation with all they left going: what they wait for, what they handed to roles, their sub-tasks and their commands.
 * The one way a piece of work is ended, in whichever place it is done.
 */
export async function endRounds(runtime: ConversationRuntime, at: At, rounds: readonly AgentRunRef[], keeper: RoundsKeeper | undefined): Promise<void> {
  const { collaboration: graphs, subagents, background } = runtime, { project_id, session_id, actor_id } = at;
  const failures: unknown[] = [], attempt = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { failures.push(error); } };
  await attempt(async () => keeper?.stopping?.(rounds));
  // One that is stopped is waited for: only then is it known what it leaves.
  const stopped = async (all: readonly AgentRunRef[]) => { for (const run of all) await attempt(() => stopRound(runtime, run)); };
  await stopped(rounds);
  // What it waits for goes first: a sub-task or a command that is stopped would be an answer to it, and begin a round.
  const given = new Set<string>(), ids = new Set(rounds.map(round => round.run_id));
  const next = async () => ownWaits((await graphs?.read(project_id, session_id))?.[0]).find(({ wait: { wait_id, for_rounds } }) => !given.has(wait_id) && for_rounds.length && for_rounds.every(run => ids.has(run)));
  await attempt(async () => {
    for (let open = await next(); open; open = await next()) {
      const { wait_id } = open.wait;
      given.add(wait_id);
      await attempt(() => graphs!.control(project_id, { kind: "cancel-wait", wait_id }, actor_id));
    }
  });
  await attempt(async () => keeper?.end(session_id, DECIDED, rounds));
  const all = [...rounds];
  await attempt(async () => { const parts = await handedOn(runtime, at, rounds, keeper, true); await stopped(parts); all.push(...parts); });
  // One list that cannot be read leaves none of the others running.
  for (const run of all) await attempt(async () => {
    for (const { subagent_id, child_run, state, queue_unconfirmed } of await subagents?.list(run) ?? [])
      if (child_run && subagents?.command && (state === "running" || queue_unconfirmed)) await attempt(() => subagents.command!(run, subagent_id, { kind: "stop", child_run, request_id: randomUUID() }, { actor_id, execution: {} }));
  });
  const ended = new Set(all.map(run => run.run_id));
  for (const session of new Set([session_id, ...all.map(run => run.session_id)])) await attempt(async () => {
    for (const { task_id, run_id, state } of await background?.read(project_id, session) ?? []) if (state === "running" && run_id && ended.has(run_id)) await attempt(() => background!.stop(project_id, task_id));
  });
  if (failures.length) throw failures[0];
}

/** `latest`: the last of them is the last round there. */
interface CameThere { readonly came: ReadonlyArray<{ readonly run_id: string; readonly said?: true }>; readonly latest: boolean; readonly next: HandedConversation["next"] }
/**
 * What came of a round of a conversation (`cameOf`), and whether that is not the end of it: it goes on by itself once what one of these waits for is there
 * (`running`), or once the person says so (`waiting`). A round somebody began in words of their own while something was open may have taken that up, so the
 * work goes on with that one until it goes on by itself again.
 */
export async function cameThere(runtime: ConversationRuntime, { project_id, session_id }: Omit<At, "actor_id">, first: string, keeper: Pick<RoundsKeeper, "parts"> | undefined): Promise<CameThere> {
  const { collaboration } = runtime, handouts = collaboration?.boards?.handouts;
  // In this order: a round that begins meanwhile has let go of the wait, and then is still being started or is the latest.
  const [view] = await collaboration?.read(project_id, session_id) ?? [], parts = await keeper?.parts(session_id) ?? [], starting = runtime.sessionTransitionPending?.({ runtime_id: RUNTIME, session_id }) === true;
  await handouts?.load(session_id);
  const rounds = handouts?.session(session_id)?.rounds ?? [], came = cameOf(rounds, first), of = (run: string | undefined) => came.some(({ run_id }) => run_id === run);
  const last = came.at(-1), latest = last?.run_id === rounds.at(-1)?.run_id, waits = ownWaits(view).filter(({ wait }) => wait.for_rounds.some(of));
  const busy = parts.some(({ works_for, state }) => of(works_for) && !PART_ENDED.includes(state));
  return { came, latest, next: starting && latest ? "running" : waits.some(heldForPerson) ? "waiting" : waits.length || busy ? "running" : null };
}

/** None when the platform holds no such conversation of that plugin's: its rounds are its own to stop, and it can name nobody else's. */
export async function handedConversation(runtime: ConversationRuntime, projectId: string, pluginId: string, sessionId: string, handedRun: string, actorId: string,
  dispatches: (owner: AgentSessionOwner) => RoundsKeeper | undefined): Promise<HandedConversation | undefined> {
  const { collaboration: graphs } = runtime, [first] = await graphs?.read(projectId, sessionId) ?? [];
  const at = { runtime_id: RUNTIME, session_id: sessionId };
  const owner = first && (await (runtime.readSessionStatus?.(at) ?? runtime.readSession(at))).owner;
  if (!first || owner?.plugin_id !== pluginId) return undefined;
  // In this order: a round that begins meanwhile has let go of the wait, and then is still being started or is the latest.
  const [view] = ownWaits(first), keeper = dispatches(owner), starting = runtime.sessionTransitionPending?.(at) === true, rounds = await graphs?.lastStarted(sessionId);
  const came = async (runId: string) => (await graphs?.lastStarted(sessionId, runId))?.started === handedRun;
  const busy = (await Promise.all((await keeper?.parts(sessionId) ?? []).map(async ({ works_for, state }) => works_for !== undefined && !PART_ENDED.includes(state) && await came(works_for)))).includes(true);
  return {
    next: starting || busy && !view ? "running" : !view ? null : heldForPerson(view) ? "waiting" : "running", busy, came, started: rounds?.started, latest: rounds?.latest,
    async wrote(rounds) {
      const [first] = rounds, folder = async (run: AgentRunRef) => (await runtime.read(run)).frozen.directories?.execution, here = first && await folder(first);
      // A part another plugin took can be done in another folder: what it wrote there is no file of this one.
      return (await Promise.all((await handedOn(runtime, { session_id: sessionId }, rounds, keeper)).map(run => runtime.read(run)))).filter(round => isDeepStrictEqual(round.frozen.directories?.execution, here)).flatMap(round => round.turn_changes ?? []);
    },
    end: rounds => endRounds(runtime, { project_id: projectId, session_id: sessionId, actor_id: actorId }, rounds, keeper),
  };
}
