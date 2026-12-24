import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { queuedByPerson, type AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunRef, AgentRuntimeAdapter, AgentSessionOwner, AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginDispatches } from "@molis-ai/molis-work-service-agent-host";
import { stopOriginalRun } from "./assistant-work-permissions.js";
import { RUNTIME } from "./assistant-service-shared.js";

type ConversationRuntime = Pick<AgentRuntimeAdapter, "background" | "collaboration" | "control" | "observe" | "read" | "readSession" | "readSessionStatus" | "sessionTransitionPending" | "subagents" | "withEffect">;

/** What the platform itself holds of a conversation a plugin's rounds run in, whichever plugin that is (S-continuation-start). */
export interface HandedConversation {
  /** Its latest round is not the end of it: it goes on by itself once what it waits for is there (`running`), or once the person says so (`waiting`). */
  readonly next: "running" | "waiting" | null;
  /** Which of its waits that is, another each time. */
  readonly wait: string | undefined;
  /** The round somebody last started there; those after it, up to the latest, came by themselves. */
  readonly started: string | undefined;
  readonly latest: string | undefined;
  /** A role that what was handed over gave work to has not ended it yet. */
  readonly busy: boolean;
  /** Whether a round came of the one handed over: it is that one, or the conversation went on in it by itself. */
  came(runId: string): Promise<boolean>;
  /** What the roles these rounds handed work to wrote in the same folder, here or in another plugin. */
  wrote(rounds: readonly AgentRunRef[]): Promise<readonly AgentTurnChanges[]>;
  /** Ends these rounds with all they left going: what they wait for, what they handed to roles, their sub-tasks and their commands. */
  end(rounds: readonly AgentRunRef[]): Promise<void>;
}

/** Over, or never to go on without the person: it failed, was refused, or is not allowed to by itself. */
const held = ({ continuation }: AgentCollaborationSessionView): boolean => !!continuation && (["blocked", "needs-reconciliation"].includes(continuation.state)
  || continuation.state === "eligible" && (!!continuation.reason || !continuation.auto));
/** How a role's work stands once it is over, whichever way (`PluginDispatches.parts`). */
const PART_ENDED: readonly string[] = ["completed", "failed", "stopped", "cancelled", "withdrawn", "not-started"];
/** The person took it back or stopped it: nobody else is asked. */
const DECIDED = { beforeEffect: async () => {}, assertCurrent: () => {} };

/** None when the platform holds no such conversation of that plugin's: its rounds are its own to stop, and it can name nobody else's. */
export async function handedConversation(runtime: ConversationRuntime, projectId: string, pluginId: string, sessionId: string, handedRun: string, actorId: string,
  dispatches: (owner: AgentSessionOwner) => Pick<PluginDispatches, "parts" | "end"> | undefined): Promise<HandedConversation | undefined> {
  const { collaboration: graphs, subagents, background } = runtime;
  const read = async () => (await graphs?.read(projectId, sessionId))?.[0], first = await read();
  const at = { runtime_id: RUNTIME, session_id: sessionId };
  const owner = first && (await (runtime.readSessionStatus?.(at) ?? runtime.readSession(at))).owner;
  if (!first || owner?.plugin_id !== pluginId) return undefined;
  // A round the person queued there themselves is theirs.
  const own = (view: AgentCollaborationSessionView | undefined) => view?.wait && !queuedByPerson(view.wait) ? { ...view, wait: view.wait } : undefined, waiting = async () => own(await read());
  // In this order: a round that begins meanwhile has let go of the wait, and then is still being started or is the latest.
  const view = own(first), starting = runtime.sessionTransitionPending?.(at) === true, rounds = await graphs?.lastStarted(sessionId);
  const came = async (runId: string) => (await graphs?.lastStarted(sessionId, runId))?.started === handedRun;
  const dispatched = async () => await dispatches(owner)?.parts(sessionId) ?? [];
  const busy = (await Promise.all((await dispatched()).map(async ({ works_for, state }) => works_for !== undefined && !PART_ENDED.includes(state) && await came(works_for)))).includes(true);
  /** The rounds of what these handed to roles: each a conversation of its own, here or in another plugin. `at_it`: only what still works for them. */
  const handedOn = async (rounds: readonly AgentRunRef[], at_it?: true): Promise<AgentRunRef[]> => {
    const parts = (await dispatched()).filter(({ handout, works_for }) => rounds.some(({ run_id }) => run_id === works_for || !at_it && [handout.instruction_run, handout.called_by?.run_id].includes(run_id)));
    return (await Promise.all(parts.map(async ({ part }) => (await runtime.readSession({ runtime_id: RUNTIME, session_id: part.id })).runs))).flat();
  };
  return {
    // One wait of a conversation is seen at a time, and a round the person queued there can stand before what a role is still at.
    next: starting || busy && !view ? "running" : !view ? null : held(view) ? "waiting" : "running", busy, came, wait: view?.wait.wait_id, started: rounds?.started, latest: rounds?.latest,
    async wrote(rounds) {
      const [first] = rounds, folder = async (run: AgentRunRef) => (await runtime.read(run)).frozen.directories?.execution, here = first && await folder(first);
      // A part another plugin took can be done in another folder: what it wrote there is no file of this one.
      return (await Promise.all((await handedOn(rounds)).map(run => runtime.read(run)))).filter(round => isDeepStrictEqual(round.frozen.directories?.execution, here)).flatMap(round => round.turn_changes ?? []);
    },
    async end(rounds) {
      const failures: unknown[] = [], attempt = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { failures.push(error); } };
      // One that is stopped is waited for: only then is it known what it leaves.
      for (const run of rounds) await attempt(() => stopOriginalRun(runtime as AgentRuntimeAdapter, run, DECIDED));
      // What it waits for goes first: a sub-task or a command that is stopped would be an answer to it, and begin a round.
      const given = new Set<string>(), ids = new Set(rounds.map(round => round.run_id));
      for (let open = await waiting(); open && ids.has(open.wait.run_id!) && !given.has(open.wait.wait_id); open = await waiting()) {
        const { wait_id } = open.wait;
        given.add(wait_id);
        await attempt(() => graphs!.control(projectId, { kind: "cancel-wait", wait_id }, actorId));
      }
      await attempt(async () => dispatches(owner)?.end(sessionId, DECIDED, rounds));
      const all = [...rounds];
      await attempt(async () => { all.push(...await handedOn(rounds, true)); });
      for (const run of all) for (const { subagent_id, child_run, state, queue_unconfirmed } of await subagents?.list(run) ?? [])
        if (child_run && subagents?.command && (state === "running" || queue_unconfirmed)) await attempt(() => subagents.command!(run, subagent_id, { kind: "stop", child_run, request_id: randomUUID() }, { actor_id: actorId, execution: {} }));
      const ended = new Set(all.map(run => run.run_id));
      for (const session of new Set([sessionId, ...all.map(run => run.session_id)])) for (const { task_id, run_id, state } of await background?.read(projectId, session) ?? []) if (state === "running" && run_id && ended.has(run_id)) await attempt(() => background!.stop(projectId, task_id));
      if (failures.length) throw failures[0];
    },
  };
}
