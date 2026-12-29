import type { AgentRunRef, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentHost, DispatchSlots } from "@molis-ai/molis-work-service-agent-host";
import { assistantErrors } from "./assistant-errors.js";
import { ownerOf, RUNTIME, sessionRef } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";

/** The work record binds the session. Its runtime owner must still match the
 * installation, account and project before either work or child events leave. */
export async function checkAssistantOwner(adapter: AgentRuntimeAdapter, work: StoredWork) {
  if (!work.session_id) throw assistantErrors.scope("The work has no Assistant session.", { key: "workbench.assistant.error.session-unreadable" });
  const owner = (await adapter.sessionLifecycle?.read(sessionRef(work)))?.owner;
  if (!owner || owner.actor_id !== work.actor_id || owner.project_id !== ownerOf(work)
    || owner.plugin_id !== ASSISTANT_PLUGIN_ID || owner.install_id !== ASSISTANT_INSTALL_ID) {
    throw assistantErrors.scope("The session does not belong to this Assistant work.", { key: "workbench.agent-host.error.handout-scope" });
  }
}

type Subagents = NonNullable<AgentRuntimeAdapter["subagents"]>;

export async function listChildren(port: Subagents, runs: readonly AgentRunRef[]) {
  return port.listForRuns ? port.listForRuns(runs) : (await Promise.all(runs.map(run => port.list(run)))).flat();
}

/** A background child can outlive the parent's last turn. Include all rounds, even when the parent already replied,
 * skipping recovered `reconcile-required` children without a queued reservation (they have no live process to cancel). */
export async function pendingChildren(host: AgentHost, members: readonly StoredWork[]) {
  const tasks = await Promise.all(members.map(async work => {
    if (!work.session_id || work.executor.kind !== "assistant" || work.archived || work.delegated_by?.taken_back_at) return [];
    const adapter = host.adapter(RUNTIME), port = adapter.subagents;
    if (!port) return [];
    await checkAssistantOwner(adapter, work);
    const session = await adapter.readSession(sessionRef(work));
    const children = await listChildren(port, session.runs);
    return children.filter(child => child.state === "running" || child.queued || child.queue_unconfirmed)
      .map(child => ({ work, child, port }));
  }));
  return tasks.flat();
}

/** Live runs release their own slot. A delayed stop receipt must never remove a newer attempt's callback. */
export function forgetStoppedChild(slots: DispatchSlots, port: Subagents, parent: AgentRunRef, id: string, child: AgentRunRef) {
  const key = "subagent:" + child.session_id;
  if (!slots.waiting(key) || !port.assertCurrent) return;
  try { port.assertCurrent(parent, id, child); }
  catch { return; }
  slots.forget(key);
}
