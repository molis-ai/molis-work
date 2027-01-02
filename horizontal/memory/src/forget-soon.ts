import type { MemoryForgetting, MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { accountsOf } from "./matters.js";
import type { MemoryOperations } from "./operations.js";
import { patternsOn, type PatternBasisApi } from "./pattern-basis.js";
import { reachedFrom, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { isErrorCode, memoryErrors, personOnly, type MemoryCaller } from "./support.js";
import { readTask, saveTask } from "./tasks.js";
import { isMemoryForgotten } from "./upkeep-steps.js";

/** How long the person can take a forgetting back (decision 122 ④). */
export const TAKE_BACK_MS = 60_000;

/**
 * What they forgot, on the disk from the moment they said so. `begun`: it is being removed, and nothing can be taken back. `erased`: they only go
 * with what is erased from that memory, and stay if in the end nothing was. `taken_back`: the person took back that they were kept, where that was told.
 */
export interface ForgetSoonPlan { memory_ids: string[]; until: string; begun?: true; erased?: string; taken_back?: true }

/**
 * Forgetting that can be taken back for a minute (MR-31). From the first moment nobody reads the memories (`leaving` in the ledger's forgetting
 * facts); nothing is removed yet, so taking it back is only dropping the row. After that, or as soon as the memory service starts again,
 * they are removed as any deletion is.
 */
export function createMemoryForgetSoon(ports: {
  ledger: MemoryLedgerPort; operations: MemoryOperations; scopes: Pick<MemoryScopeCommandsApi, "find" | "located">;
  basis: Pick<PatternBasisApi, "restingOn">;
  lastKnown(memoryId: string): { spaces: readonly string[] };
  remove(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  /** One that was kept is gone because the person took that back. */
  takenBack(caller: MemoryCaller, memoryId: string): Promise<void>;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  startedAt: string; now(): Date;
}) {
  const running = new Set<string>();
  return {
    /** `erased`: these are the accounts beside a memory something is about to be erased from, found for it already. */
    forget: async (caller: MemoryCaller, memoryIds: readonly string[], { erased, taken_back }: Pick<ForgetSoonPlan, "erased" | "taken_back"> = {}): Promise<MemoryForgetting> => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can forget memories");
      const ids = [...new Set(memoryIds)], forget_id = caller.operation_id!, earlier = readTask(ports.ledger, "forget-soon", caller.actor_id, forget_id);
      // Sent again, it answers what it was answered, only within the caller's scope.
      if (earlier) {
        if (earlier.memory_ids.some(id => !reachedFrom(caller, ports.lastKnown(id).spaces)))
          throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
        return { forget_id, memory_ids: earlier.memory_ids, until: earlier.until };
      }
      if (!ids.length) throw memoryErrors.invalid("Forgetting names its memories", { key: "common.error.invalid" });
      ports.bindEditTargets?.(ids);
      if (!erased) for (const id of ids) await ports.scopes.find(caller, id);
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      // The account of a matter that tells the same message goes with it, as does what was summed up from it, and they come back with it: one on its way out with something else too, so
      // that it stays away when only that comes back.
      const entries = ids.some(id => ports.ledger.sources(caller.actor_id, id).length) || ports.basis.restingOn(caller.actor_id, ids).length ? (await ports.scopes.located(caller, { leaving: true })).map(one => one.entry) : [];
      ids.push(...accountsOf(ports.ledger, caller.actor_id, ids, entries).accounts);
      ids.push(...patternsOn(ports.basis, caller.actor_id, ids, entries).patterns);
      caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      const at = ports.now(), until = new Date(at.getTime() + TAKE_BACK_MS).toISOString();
      saveTask(ports.ledger, "forget-soon", caller.actor_id, forget_id, { memory_ids: ids, until, ...(erased ? { erased } : {}), ...(taken_back ? { taken_back } : {}) }, at.toISOString());
      return { forget_id, memory_ids: ids, until };
    },
    takeBack: (caller: MemoryCaller, forgetId: string): { memory_ids: string[] } => {
      personOnly(caller, "Only the person can take a forgetting back");
      return ports.ledger.transaction(() => {
        const plan = readTask(ports.ledger, "forget-soon", caller.actor_id, forgetId);
        if (!plan || plan.begun) throw memoryErrors.conflict("This memory is already forgotten", { key: "workbench.memory.error.forgotten-for-good" });
        if (plan.memory_ids.some(id => !reachedFrom(caller, ports.lastKnown(id).spaces)))
          throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
        ports.ledger.dropTask("forget-soon", caller.actor_id, forgetId);
        return { memory_ids: plan.memory_ids };
      });
    },
    /** Those whose minute is over, or that were forgotten before the service last started. */
    due: (actorId: string): string[] => {
      const now = ports.now().toISOString();
      return ports.ledger.tasks("forget-soon", actorId).filter(row => row.at < ports.startedAt || (row.body as ForgetSoonPlan).until <= now).map(row => row.id);
    },
    /** Removes them for good. Stopped halfway, the row is still there and the rest goes on at the next start. */
    carryOut: async (caller: MemoryCaller, forgetId: string): Promise<boolean | null> => {
      const { ledger } = ports, plan = readTask(ledger, "forget-soon", caller.actor_id, forgetId);
      if (!plan || running.has(forgetId)) return null;
      // The erase it went with never came to be: nothing was forgotten.
      if (plan.erased && !plan.begun && !isMemoryForgotten(ledger, plan.erased)) { ledger.dropTask("forget-soon", caller.actor_id, forgetId); return null; }
      running.add(forgetId);
      try {
        const row = ledger.task("forget-soon", caller.actor_id, forgetId)!;
        if (!plan.begun) saveTask(ledger, "forget-soon", caller.actor_id, forgetId, { ...plan, begun: true }, row.at);
        for (const memory_id of plan.memory_ids) {
          if (ledger.removed(memory_id)) continue;
          await ports.remove({ ...caller, operation_id: `${forgetId}:${memory_id}`, leaving: memory_id }, memory_id)
            // Gone by itself since, with its project.
            .catch(error => { if (!isErrorCode(error, "memory.not_found")) throw error; });
        }
        if (plan.taken_back) for (const id of plan.memory_ids) await ports.takenBack({ ...caller, operation_id: `${forgetId}:${id}` }, id);
        ledger.dropTask("forget-soon", caller.actor_id, forgetId);
        return true;
      } finally { running.delete(forgetId); }
    },
  };
}
export type MemoryForgetSoonApi = ReturnType<typeof createMemoryForgetSoon>;
