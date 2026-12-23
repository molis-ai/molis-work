import { randomUUID } from "node:crypto";
import type {
  MemoryBatchRequest, MemoryChangeRequest, MemoryForgettingDecision, MemoryLedgerPort, MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryOperations, OperationRow } from "./operations.js";
import { optSignal, type MemoryCaller } from "./support.js";
import { isMemorySessionClearPlan, placeTaskId, type BatchPlan, type MemoryClearPlan } from "./tasks.js";

/** What still could not be finished stays for the next start, the next upkeep or the person's own retry; `failures` says why, for the log. */
export interface MemoryResumeResult { finished: number; waiting: number; failures: unknown[] }

/**
 * Carries on with what the person already decided and a stop cut short: accepted deletions and the plans they belong to, a
 * started batch, and a move or an erase of theirs whose copy is saved. Each goes again as its own original request under its
 * original operation, exactly as the person's own retry does, so what was done stays done. A plan the person confirmed but
 * nothing accepted yet is left for them.
 */
export function createMemoryResume(ports: {
  ledger: MemoryLedgerPort; operations: MemoryOperations;
  change(caller: MemoryCaller, request: MemoryChangeRequest): Promise<unknown>;
  replaceAgain(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  replaceHalfDone(caller: MemoryCaller, memoryId: string): Promise<boolean>;
  undo(caller: MemoryCaller, changeId: string): Promise<unknown>;
  batch(caller: MemoryCaller, request: MemoryBatchRequest): Promise<{ complete: boolean }>;
  clearScope(caller: MemoryCaller, scope: MemoryScope): Promise<{ complete: boolean }>;
  clearSession(caller: MemoryCaller): Promise<{ complete: boolean }>;
  recordMissed(caller: MemoryCaller, where: { scope: MemoryScope; owner: string }): Promise<void>;
}) {
  const { ledger, operations } = ports;
  return async (caller: MemoryCaller, projects: readonly string[]): Promise<MemoryResumeResult> => {
    const result: MemoryResumeResult = { finished: 0, waiting: 0, failures: [] }, actor = caller.actor_id;
    const decisions = ledger.forgetting.read().decisions.filter(one => one.actor_id === actor), planned = new Set<string>();
    const accepted = (ids: readonly string[]) => { for (const id of ids) planned.add(id); return ids.some(id => decisions.some(one => one.operation_id === id)); };
    const person = (operation_id: string, project_id: string | null): MemoryCaller => ({ actor_id: actor, project_id, consumer: "ui", person: true, purpose: "management", operation_id, ...optSignal(caller.signal) });
    /** One item that cannot be finished, or even read, never keeps the others waiting. `null`: nothing to do for it. */
    const attempt = async (work: () => Promise<boolean | null>) => {
      caller.signal?.throwIfAborted();
      const done = await work().catch(error => { caller.signal?.throwIfAborted(); result.failures.push(error); return false; });
      if (done) result.finished += 1; else if (done === false) result.waiting += 1;
    };
    for (const row of ledger.tasks("batch", actor)) await attempt(async () => {
      const plan = row.body as BatchPlan, begun = accepted(plan.groups.map(group => group.preview.operation_id));
      if (!plan.started || plan.complete || plan.action === "remove" && !begun) return null;
      const [, project_id, consumer, current_scene, memory_session] = JSON.parse(plan.binding) as [string, string | null, MemoryCaller["consumer"], string, MemoryCaller["memory_session"]?];
      return (await ports.batch({ ...person(row.id, project_id), consumer, current_scene,
        ...(memory_session ? { memory_session, session_id: memory_session.session.session_id } : {}) }, { scope: plan.scope, action: plan.action, items: plan.selection })).complete;
    });
    for (const row of ledger.tasks("scope-clear", actor)) await attempt(async () => {
      const plan = row.body as MemoryClearPlan;
      if (!accepted(plan.parts.map(part => part.operation_id)) || plan.complete) return null;
      return (await ports.clearScope(person(row.id, plan.scope === "project" ? plan.owner : null), plan.scope)).complete;
    });
    for (const row of ledger.tasks("session-clear", actor)) await attempt(async () => {
      const plan = row.body;
      if (!isMemorySessionClearPlan(plan) || !accepted(plan.groups.map(group => group.operation_id)) || plan.complete) return null;
      return (await ports.clearSession({ ...person(row.id, plan.binding.target.project_id), current_scene: plan.binding.current_scene,
        session_id: plan.binding.session.session_id, memory_session: plan.binding })).complete;
    });
    const projectOf = (one: Pick<MemoryForgettingDecision, "scope" | "owner">) => one.scope === "project" ? one.owner
      : one.scope === "character" ? projects.find(id => ledger.owners(id).some(owner => owner.scope === "character" && owner.owner === one.owner)) ?? null : null;
    for (const decision of decisions) {
      const left = decision.memories.filter(one => !ledger.removed(one.memory_id));
      if (planned.has(decision.operation_id) || !left.length) continue;
      const holder = person(decision.operation_id, projectOf(decision));
      const asked = decision.memories.find(one => operations.find(holder, `change:${one.memory_id}`)), kind = asked && operations.find(holder, `change:${asked.memory_id}`)!.kind;
      const undoing = asked ? undefined : operations.undoing(holder);
      // A deleted project's own cleanup goes on with its project deletion.
      if (!asked && !undoing) continue;
      await attempt(async () => {
        if (undoing) await ports.undo(holder, undoing);
        else if (kind === "remove") await ports.change(holder, { action: "remove", memory_id: asked!.memory_id });
        else {
          const copy = operations.find(holder, `${kind}-create`);
          await ports.replaceAgain(copy?.scope === "project" ? { ...holder, project_id: copy.owner } : holder, asked!.memory_id);
        }
        return true;
      });
    }
    for (const row of ledger.tasks("operation", actor)) await attempt(async () => {
      const { steps } = row.body as OperationRow, asked = Object.entries(steps).find(([key, step]) => key.startsWith("change:") && (step.kind === "move" || step.kind === "erase"))?.[1];
      // Only the person's own: another asker's right to edit may have been taken back in between, so theirs waits to be asked again.
      if (asked?.by !== "person" || decisions.some(one => one.operation_id === row.id) || operations.underWay(row.at)) return null;
      const copy = steps[`${asked.kind}-create`], project = asked.scope === "project" || copy?.scope !== "project" ? projectOf(asked) : copy.owner;
      return await ports.replaceHalfDone(person(row.id, project), asked.memory_id!) || null;
    });
    // An edit Prologue took just before the stop has no line in the log yet.
    const places = new Map(ledger.tasks("operation", actor).flatMap(row => Object.values((row.body as OperationRow).steps))
      .filter(step => step.phase === "pending" && step.memory_id).map(step => [placeTaskId(step), { scope: step.scope, owner: step.owner }]));
    for (const where of places.values()) await attempt(async () => { await ports.recordMissed(person(randomUUID(), projectOf(where)), where); return null; });
    return result;
  };
}
