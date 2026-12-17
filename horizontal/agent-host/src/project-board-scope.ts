import { agentErrors } from "./errors.js";
import type { AgentProjectConversation, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Whose conversations a plugin may see and whose waits it may give up: the sessions its installation started for this person. */
export interface ProjectBoardCaller { readonly plugin_id: string; readonly install_id: string; readonly actor_id: string }

/**
 * The project's board as one plugin caller may use it (R8 rules 3 and 4, coordinator 10-23): only the caller's own conversations.
 * Another plugin's conversations are neither read nor released by a plugin; giving up someone else's queued round would be the person's or the
 * platform's action. Each session's owner is read once per call.
 */
export function projectBoardScope(adapter: AgentRuntimeAdapter, runtimeId: string, project: string, caller: ProjectBoardCaller) {
  const owners = new Map<string, Promise<boolean>>();
  const owns = (session_id: string) => {
    let found = owners.get(session_id);
    if (!found) {
      const session = { runtime_id: runtimeId, session_id };
      found = (adapter.readSessionStatus ? adapter.readSessionStatus(session) : adapter.readSession(session)).then(({ owner }) => owner?.project_id === project
        && owner.plugin_id === caller.plugin_id && owner.install_id === caller.install_id && owner.actor_id === caller.actor_id, () => false);
      owners.set(session_id, found);
    }
    return found;
  };
  const mine = async <T>(entries: readonly T[], conversation: (entry: T) => AgentProjectConversation) => {
    const kept = await Promise.all(entries.map(entry => owns(conversation(entry).session_id)));
    return entries.filter((_, index) => kept[index]);
  };
  return {
    /** The caller's own conversations, and which overlap a round the caller is about to start in one of its own sessions. */
    async read(probe?: { session_id?: string; directory: string; text: string }) {
      if (probe?.session_id && !(await owns(probe.session_id))) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      const { items, overlaps } = await adapter.projectBoard!.read(project, probe);
      return { items: await mine(items, item => item), overlaps: await mine(overlaps, overlap => overlap.conversation) };
    },
    /** Refuses, as not found, a wait that is not there or that is someone else's conversation's. */
    async requireOwn(waitId: string) {
      const { items } = await adapter.projectBoard!.read(project);
      const waiting = items.find(item => item.wait_id === waitId);
      if (!waiting || !(await owns(waiting.session_id))) throw agentErrors.session_unknown("Wait not found in this project", { key: "workbench.agent-host.error.wait-missing" });
    },
  };
}
