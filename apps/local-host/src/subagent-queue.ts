import type { AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { DispatchSlots } from "@molis-ai/molis-work-service-agent-host";

type Subagents = NonNullable<AgentRuntimeAdapter["subagents"]>;
type Candidate = ReturnType<NonNullable<Subagents["queueCandidates"]>>[number];

/** A sealed attempt has no live Run to release its place. Withdraw only this reservation, never a retry of the same session. */
export async function waitForSubagent(port: Subagents, capacity: DispatchSlots, item: Candidate, signal: AbortSignal | undefined, grant: () => void) {
  const { parent_run, child_run, subagent_id, reservation } = item;
  const key = "subagent:" + child_run.session_id;
  const busy = () => signal?.aborted || capacity.closed || capacity.waiting(key) || capacity.reserved(key);
  if (busy()) return;
  const parents = new Set([parent_run.session_id]);
  const current = () => port.queueCandidates?.(parents).some(candidate =>
    candidate.subagent_id === subagent_id && candidate.child_run.run_id === child_run.run_id && candidate.reservation === reservation);
  const owner = {};
  const withdraw = () => {
    detach();
    capacity.detach(owner);
  };
  function detach() {
    unsubscribe?.();
    signal?.removeEventListener("abort", withdraw);
  }
  let unsubscribe: (() => void) | undefined;
  unsubscribe = await port.subscribe?.(parent_run, kind => { if (kind !== "delta" && !current()) withdraw(); });
  if (busy() || !current()) { detach(); return; }
  signal?.addEventListener("abort", withdraw, { once: true });
  capacity.wait(key, { owner, accepted: item.accepted_at, withdraw: detach, grant() { detach(); grant(); } });
}
