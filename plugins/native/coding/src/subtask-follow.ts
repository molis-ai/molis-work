import { agentHostCapabilities as agent, type AgentRunPhase, type AgentRunRef, type AgentSessionRef, type AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginJobControl, PluginKeptJob, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { tellSessionChanged } from "./session-notice.js";

interface Wanted { readonly sessionId: string; readonly session: AgentSessionRef; readonly run: AgentRunRef; readonly childId: string }

/** The phases in which a child works on by itself; in any other it has ended or parks until the person acts (C-12). */
const WORKING: ReadonlySet<AgentRunPhase> = new Set(["starting", "running", "compacting"]);
/**
 * How many children are followed at once. Each follower holds one of the installation's Agent Host waits, which a round's own
 * follower and the pages' live reads also need; the rest wait their turn here.
 */
export const SUBTASK_FOLLOWERS = 2;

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
    while (!control.signal.aborted) {
      const waited: { version: string; view: AgentSubagentConversation } = await context.services!.actions!.invoke(agent.waitSubagentConversation,
        [session, run, childId, since, 25_000], { signal: control.signal, beforeEffect: control.beforeEffect, assert_authority_current: control.assert_authority_current });
      control.signal.throwIfAborted();
      const moved = since !== null && waited.version !== since;
      if (moved) tellSessionChanged(context, sessionId);
      first ??= waited.version;
      // Stopped working since the command (it moved, or a whole wait passed with nothing moving): ended, or parked on a question,
      // a review or a pause that only the person's next command sets going again (which follows it anew).
      if (!WORKING.has(waited.view.phase) && (waited.version !== first || since !== null && !moved)) return;
      since = waited.version;
    }
  };
  const supervise = async (control: PluginJobControl) => {
    const following = new Map<string, Promise<void>>();
    try {
      while (!control.signal.aborted) {
        // A child already followed keeps its request until that follower ends, so one that ends just as the child is set going
        // again is followed anew; past the limit, requests wait for a follower to end.
        for (const [key, child] of wanted) {
          if (following.has(key) || following.size >= SUBTASK_FOLLOWERS) continue;
          wanted.delete(key);
          const task: Promise<void> = followOne(control, child)
            .catch(() => undefined)
            .finally(() => { if (following.get(key) === task) following.delete(key); nudge?.(); });
          following.set(key, task);
        }
        if (control.signal.aborted) break;
        // Idle until a route names a child, or the job stops: the listener goes with the wait it ends.
        await new Promise<void>(resolve => {
          if (control.signal.aborted) { resolve(); return; }
          const done = () => { nudge = undefined; control.signal.removeEventListener("abort", done); resolve(); };
          nudge = done; control.signal.addEventListener("abort", done, { once: true });
        });
      }
    } finally {
      await Promise.allSettled([...following.values()]);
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
