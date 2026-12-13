import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantUsage, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { assistantTokenUsage, startOfToday } from "./assistant-usage-ledger.js";
import { RUNTIME, type AssistantServicePorts } from "./assistant-service-shared.js";

/** Usage of the Assistant's finished rounds, from the runtime's receipts. */
export class AssistantUsageStats {
  constructor(private readonly store: Pick<AssistantStore, "usage">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly delegations: Pick<AssistantDelegations, "parentOf">) {}

  async today(): Promise<AssistantUsage["today"]> {
    const since = startOfToday(this.now(), this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    await this.collect();
    return this.store.usage.since(this.actorId, since);
  }

  /** A sub-task shares the total of the work that delegated it, including its other sub-tasks. */
  async forWork(work: StoredWork): Promise<NonNullable<AssistantWorkView["usage"]>> {
    const owner = this.delegations.parentOf(work) ?? work;
    const ids = this.store.usage.workIds(this.actorId, owner);
    await this.collect(ids);
    const used = this.store.usage.of(this.actorId, ids);
    return { ...used, tokens: used.input + used.output };
  }

  private async collect(workIds?: readonly string[]): Promise<void> {
    const pending = this.store.usage.unrecorded(this.actorId, workIds);
    if (!pending.length) return;
    const host = await this.ports.host().catch(() => null);
    if (!host) return;
    const adapter = host.adapter(RUNTIME);
    for (const { work_id, session_id, run_id } of pending) {
      const view = await adapter.read({ session_id, run_id }).catch(() => null);
      if (!view || !isTerminalAgentPhase(view.phase)) continue;
      this.store.usage.record(this.actorId, { work_id, run_id, ended_at: view.ended_at ?? this.now().toISOString(), ...assistantTokenUsage(view.usage) });
    }
  }
}
