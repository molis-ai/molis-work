import { randomUUID } from "node:crypto";
import type { AgentRunRef, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * What rounds leave going beside themselves ends with the work they were for, whoever ends it and in whichever place it is done: their sub-tasks,
 * and their commands in the background. (A reply that is stopped ends neither.) All of it is tried: one list that cannot be read, or one that
 * does not stop, leaves none of the others running, and what failed is answered.
 */
export async function endLeftGoing({ subagents, background }: Pick<AgentRuntimeAdapter, "subagents" | "background">, { project_id, actor_id }: { readonly project_id: string; readonly actor_id: string }, rounds: readonly AgentRunRef[]): Promise<readonly unknown[]> {
  const failures: unknown[] = [], attempt = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { failures.push(error); } };
  for (const run of rounds) await attempt(async () => {
    for (const { subagent_id, child_run, state, queue_unconfirmed } of await subagents?.list(run) ?? [])
      if (child_run && subagents?.command && (state === "running" || queue_unconfirmed)) await attempt(() => subagents.command!(run, subagent_id, { kind: "stop", child_run, request_id: randomUUID() }, { actor_id, execution: {} }));
  });
  const ended = new Set(rounds.map(run => run.run_id));
  for (const session of new Set(rounds.map(run => run.session_id))) await attempt(async () => {
    for (const { task_id, run_id, state } of await background?.read(project_id, session) ?? []) if (state === "running" && run_id && ended.has(run_id)) await attempt(() => background!.stop(project_id, task_id));
  });
  return failures;
}
