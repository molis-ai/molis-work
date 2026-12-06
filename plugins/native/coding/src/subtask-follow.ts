import { agentHostCapabilities as agent, isTerminalOrReconcilingAgentPhase, type AgentRunRef, type AgentSessionRef, type AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginJobControl, PluginKeptJob, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { tellSessionChanged } from "./session-notice.js";

interface Wanted { readonly sessionId: string; readonly session: AgentSessionRef; readonly run: AgentRunRef; readonly childId: string }

/**
 * A person set a subagent going again (a retry, more attempts, an answer or a follow-up): until that child settles, each change to it is
 * told to the parent session's pages. The followers run in the activation's `follow` job, kept when the activation starts (the platform
 * keeps a job only from `start()`, a command or a job; the subagent routes are none of these), as the installation (PG-038); they end
 * with the activation. A route only names the child; one follower per child, and one that sees nothing move after the child settled ends.
 */
export function codingSubtaskFollow(context: PluginStartContext) {
  const wanted = new Map<string, Wanted>();
  let job: PluginKeptJob | undefined, nudge: (() => void) | undefined;
  const followOne = async (control: PluginJobControl, { sessionId, session, run, childId }: Wanted) => {
    let since: string | null = null, first: string | null = null;
    for (;;) {
      const waited: { version: string; view: AgentSubagentConversation } = await context.services!.actions!.invoke(agent.waitSubagentConversation,
        [session, run, childId, since, 25_000], { signal: control.signal, beforeEffect: control.beforeEffect });
      control.signal.throwIfAborted();
      const moved = since !== null && waited.version !== since;
      if (moved) tellSessionChanged(context, sessionId);
      first ??= waited.version;
      // Settled since the command (it moved, or a whole wait passed with nothing moving): no more to tell.
      if (isTerminalOrReconcilingAgentPhase(waited.view.phase) && (waited.version !== first || since !== null && !moved)) return;
      since = waited.version;
    }
  };
  const supervise = async (control: PluginJobControl) => {
    const following = new Set<string>();
    while (!control.signal.aborted) {
      for (const [key, child] of wanted) {
        wanted.delete(key);
        if (following.has(key)) continue;
        following.add(key);
        void followOne(control, child).catch(() => undefined).finally(() => following.delete(key));
      }
      // Idle until a route names a child, or the job stops: the listener goes with the wait it ends.
      await new Promise<void>(resolve => {
        const done = () => { nudge = undefined; control.signal.removeEventListener("abort", done); resolve(); };
        nudge = done; control.signal.addEventListener("abort", done, { once: true });
      });
    }
  };
  /** Keeps the `follow` job that holds the followers, when none runs; where the platform refuses it, the next activation start keeps it. */
  const keep = () => {
    if (job || !context.services?.background || !context.services.actions) return;
    try {
      const kept = job = context.services.background.keep("follow", supervise);
      void kept.done.catch(() => undefined).finally(() => { if (job === kept) job = undefined; });
    } catch { /* Not kept from here. */ }
  };
  const follow = (sessionId: string, session: AgentSessionRef, run: AgentRunRef, childId: string) => {
    wanted.set(`${run.run_id}:${childId}`, { sessionId, session, run, childId });
    keep();
    nudge?.();
  };
  return { keep, follow };
}
