import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import { queuedByPerson, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { type AgentSessionOwner, type AgentStartInput, agentRoundOver, nextRound } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import { withDefaults } from "./declaration.js";

const later = (code: string, again?: true): AgentContinuationStartAnswer => ({ later: { code, ...(again ? { again } : {}) } });

/**
 * Starts the next round of a session whose wait is over, for the plugin that owns it and starts none itself (S-continuation-start). It is
 * a round of that plugin's like any other: `authority` is what its installation holds now, asked again right up to the start.
 */
export async function goOn(host: AgentHost, { runtime_id, session_id, request_key, wait_id }: PluginContinuation, owner: AgentSessionOwner,
  authority: AgentStartAuthority): Promise<AgentContinuationStartAnswer> {
  const adapter = host.adapter(runtime_id), session = { runtime_id, session_id }, view = (await adapter.collaboration?.read(owner.project_id, session_id, wait_id))?.[0];
  // Taken up or given up since the runtime asked.
  if (!view?.wait || view.continuation?.request_key !== request_key) return later("agent.continuation_settled");
  // A round queued behind another conversation is known only to the plugin that queued it. The Host's other wait is for what was handed to roles.
  if (queuedByPerson(view.wait) || !view.wait.run_id) return { refused: { code: "agent.continuation_unknown" } };
  const { title, latest_run: last, recovery } = await adapter.readSession(session);
  if (recovery || last && !agentRoundOver(last)) return later("agent.session_busy", true);
  const waited = await adapter.read({ session_id, run_id: view.wait.run_id });
  // One call of the plugin's owned that round, and it is answered: what is left of it goes on for nobody.
  if (waited.frozen.one_call) return later("agent.continuation_not_own");
  // As the round that waited was, never as a role chosen since: with nobody there it gets nothing wider (S-continuation-start).
  const request = { ...nextRound(waited, view.wait, withDefaults(authority.manifest).conversation), ...owner, session, session_title: title } as AgentStartInput & AgentSessionOwner;
  const start = () => host.start(runtime_id, request, authority);
  try {
    const { ref } = await (adapter.withEffect
      ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: () => { authority.assertBeforeStart?.(); } }, start) : start());
    return { run: ref };
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    // The round it waited in may still be closing. Given up while this start was on its way, it is the person's own decision.
    if (code === "agent.session_busy") return later(code, true);
    if (code === "agent.queue_given_up") return later(code);
    throw error;
  }
}
