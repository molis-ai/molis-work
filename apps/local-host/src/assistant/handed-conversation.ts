import { randomUUID } from "node:crypto";
import type { AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunRef, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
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
  /** Ends these rounds with all they left going: what they wait for, their sub-tasks and their commands. */
  end(rounds: readonly AgentRunRef[]): Promise<void>;
}

/** Over, or never to go on without the person: it failed, was refused, or is not allowed to by itself. */
const held = ({ continuation }: AgentCollaborationSessionView): boolean => !!continuation && (["blocked", "needs-reconciliation"].includes(continuation.state)
  || continuation.state === "eligible" && (!!continuation.reason || !continuation.auto));
/** The person took it back or stopped it: nobody else is asked. */
const DECIDED = { beforeEffect: async () => {}, assertCurrent: () => {} };

/** None when the platform holds no such conversation of that plugin's: its rounds are its own to stop, and it can name nobody else's. */
export async function handedConversation(runtime: ConversationRuntime, projectId: string, pluginId: string, sessionId: string, actorId: string): Promise<HandedConversation | undefined> {
  const { collaboration: graphs, subagents, background } = runtime;
  const read = async () => (await graphs?.read(projectId, sessionId))?.[0], first = await read();
  const at = { runtime_id: RUNTIME, session_id: sessionId };
  if (!first || (await (runtime.readSessionStatus?.(at) ?? runtime.readSession(at))).owner.plugin_id !== pluginId) return undefined;
  // A round the person queued there themselves (`app`) is theirs.
  const own = (view: AgentCollaborationSessionView | undefined) => view?.wait?.by === "agent" ? { ...view, wait: view.wait } : undefined, waiting = async () => own(await read());
  // In this order: a round that begins meanwhile has let go of the wait, and then is still being started or is the latest.
  const view = own(first), starting = runtime.sessionTransitionPending?.(at) === true, rounds = await graphs?.lastStarted(sessionId);
  return {
    next: starting ? "running" : !view ? null : held(view) ? "waiting" : "running", wait: view?.wait.wait_id, started: rounds?.started, latest: rounds?.latest,
    async end(rounds) {
      const failures: unknown[] = [], attempt = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { failures.push(error); } };
      // One that is stopped is waited for: only then is it known what it leaves.
      for (const run of rounds) await attempt(() => stopOriginalRun(runtime as AgentRuntimeAdapter, run, DECIDED));
      // What it waits for goes first: a sub-task or a command that is stopped would be an answer to it, and begin a round.
      const given = new Set<string>();
      for (let open = await waiting(); open && !given.has(open.wait.wait_id); open = await waiting()) {
        const { wait_id } = open.wait;
        given.add(wait_id);
        await attempt(() => graphs!.control(projectId, { kind: "cancel-wait", wait_id }, actorId));
      }
      for (const run of rounds) for (const { subagent_id, child_run, state, queue_unconfirmed } of await subagents?.list(run) ?? [])
        if (child_run && subagents?.command && (state === "running" || queue_unconfirmed)) await attempt(() => subagents.command!(run, subagent_id, { kind: "stop", child_run, request_id: randomUUID() }, { actor_id: actorId, execution: {} }));
      const ended = new Set(rounds.map(run => run.run_id));
      for (const { task_id, run_id, state } of await background?.read(projectId, sessionId) ?? []) if (state === "running" && run_id && ended.has(run_id)) await attempt(() => background!.stop(projectId, task_id));
      if (failures.length) throw failures[0];
    },
  };
}
