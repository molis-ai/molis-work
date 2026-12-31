import { randomUUID } from "node:crypto";
import type {
  MemoryChangeRequest, MemoryLedgerPort, MemorySpaces,
} from "@molis-ai/molis-work-contracts/services/memory";
import { mergedInto } from "./facts.js";
import type { MemoryForgetSoonApi } from "./forget-soon.js";
import type { MemoryForgettingApi } from "./forgetting.js";
import { careForEditedAccounts } from "./matters.js";
import type { MemoryOperations, OperationRow } from "./operations.js";
import { optSignal, type MemoryCaller } from "./support.js";
import { isMemorySessionClearPlan, isSpaceClearPlan, saveTask, type BatchPlan } from "./tasks.js";

/** What still could not be finished stays for the next start, the next upkeep or the person's own retry; `failures` says why, for the log. */
export interface MemoryResumeResult { finished: number; waiting: number; failures: unknown[] }

/**
 * Carries on with the deletions the person already decided and a stop cut short. From here a cancel looks exactly like a stop, and
 * after a cancel nothing more is decided or changed (C-09): of a plan only what was accepted is removed, a pause is not carried
 * on, and the rest stays listed for the person. A clear accepted whole goes again as its own original request, exactly as the
 * person's own retry does; the decisions of any other plan are finished one by one, as the person's own: the session or the
 * plugin scene it was asked in may be gone.
 */
export function createMemoryResume(ports: {
  ledger: MemoryLedgerPort; operations: MemoryOperations;
  change(caller: MemoryCaller, request: MemoryChangeRequest): Promise<unknown>;
  eraseAgain(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  eraseMessages(caller: MemoryCaller, memoryId: string, messages: ReadonlySet<string>): Promise<unknown>;
  undo(caller: MemoryCaller, changeId: string): Promise<unknown>;
  clear(caller: MemoryCaller, spaces: MemorySpaces): Promise<{ complete: boolean }>;
  recordPaused(caller: MemoryCaller, operationId: string): Promise<{ complete: boolean }>;
  finishDecision: MemoryForgettingApi["finish"];
  /** What the person forgot and can no longer take back: their minute is over, or this service has started since. */
  soon: Pick<MemoryForgetSoonApi, "due" | "carryOut">;
  recordRemoved(caller: MemoryCaller, memoryId: string): void;
  /** `false` when nothing can be asked from it now: it is deleted, or in the trash. */
  projectExists?(projectId: string): Promise<boolean | null>;
  recordMissed(caller: MemoryCaller): Promise<void>;
}) {
  const { ledger, operations } = ports;
  return async (caller: MemoryCaller): Promise<MemoryResumeResult> => {
    const result: MemoryResumeResult = { finished: 0, waiting: 0, failures: [] }, actor = caller.actor_id;
    const decisions = ledger.forgetting.read().decisions.filter(one => one.actor_id === actor), planned = new Set<string>();
    const decided = (id: string) => decisions.find(one => one.operation_id === id);
    /** The decision of a plan is its own to finish. */
    const accepted = (id: string) => { planned.add(id); return !!decided(id); };
    /** Nothing can be asked from a project that is deleted or in the trash; the person's deletion still goes on, as their own. */
    const usable = async (project_id: string | null) => project_id !== null && await ports.projectExists?.(project_id) === false ? null : project_id;
    const person = (operation_id: string, project_id: string | null): MemoryCaller => ({ actor_id: actor, project_id, consumer: "ui", person: true, purpose: "management", operation_id, ...optSignal(caller.signal) });
    /** One item that cannot be finished, or even read, never keeps the others waiting. `null`: nothing to do for it. */
    const attempt = async (work: () => Promise<boolean | null>) => {
      caller.signal?.throwIfAborted();
      const done = await work().catch(error => { caller.signal?.throwIfAborted(); result.failures.push(error); return false; });
      if (done) result.finished += 1; else if (done === false) result.waiting += 1;
    };
    /** What was accepted of a plan that does not go again as a whole; `line` says in the log what went with each memory. */
    const finishAccepted = async (project_id: string | null, operation_id: string, ask: (id: string) => string, line: (id: string) => void): Promise<boolean | null> => {
      const decision = decided(operation_id);
      if (!decision || decision.selection_mode === "related" && decision.memories.every(one => ledger.removed(one.memory_id))) return null;
      return await ports.finishDecision(person(operation_id, project_id), decision, ask, line) || null;
    };
    for (const id of ports.soon.due(actor)) await attempt(() => ports.soon.carryOut(person(id, null), id));
    for (const row of ledger.tasks("batch", actor)) await attempt(async () => {
      const plan = row.body as BatchPlan, operation_id = plan.preview.operation_id, begun = accepted(operation_id);
      if (!plan.started || plan.complete) return null;
      const [, project_id, consumer, current_scene, memory_session] = JSON.parse(plan.binding) as [string, string | null, MemoryCaller["consumer"], string, MemoryCaller["memory_session"]?];
      const here = await usable(project_id);
      const holder: MemoryCaller = { ...person(row.id, here), consumer, current_scene,
        ...(memory_session && here === project_id ? { memory_session, session_id: memory_session.session.session_id } : {}) };
      if (plan.action === "disable" && plan.preview.items.every(item => ledger.removed(item.memory_id))) {
        // Gone since, with their project or by themselves: nothing is left to pause.
        saveTask(ledger, "batch", actor, row.id, { ...plan, complete: true }, row.at);
        return null;
      }
      if (plan.action === "disable") return (await ports.recordPaused(holder, row.id)).complete || null;
      const done = await finishAccepted(here, operation_id, id => `${operation_id}:${id}`,
        id => { if (plan.preview.items.some(item => item.memory_id === id)) ports.recordRemoved({ ...holder, operation_id }, id); });
      if (begun) saveTask(ledger, "batch", actor, row.id, { ...plan, complete: true,
        results: plan.preview.items.map(({ memory_id }) => ({ memory_id, outcome: "completed" as const, forgetting: "accepted" as const, cleanup: "complete" as const })) }, row.at);
      return done;
    });
    for (const row of ledger.tasks("scope-clear", actor)) await attempt(async () => {
      const plan = row.body;
      // One that only takes a space out of memories used elsewhere too has nothing to decide on, and is asked for again by the person.
      if (!accepted(row.id) || !isSpaceClearPlan(plan) || plan.complete) return null;
      return (await ports.clear(person(row.id, null), plan.spaces)).complete;
    });
    // A deleted project's own cleanup goes on with its project deletion.
    for (const row of ledger.tasks("project-clear", actor)) accepted(row.id);
    for (const row of ledger.tasks("session-clear", actor)) await attempt(async () => {
      const plan = row.body;
      if (!isMemorySessionClearPlan(plan)) return null;
      const begun = accepted(plan.selection.operation_id);
      if (plan.complete) return null;
      const here = await usable(plan.binding.target.project_id), holder = person(row.id, here), target = (id: string) => plan.targets.find(one => one.id === id)!;
      const twins = mergedInto(ledger, actor, plan.targets.filter(one => one.kind === "memory").map(one => one.id));
      // As the person's own, not the session's: the session may be gone too.
      const done = await finishAccepted(here, plan.selection.operation_id, id => target(id).operation_id, id => { if (target(id).learned && !twins.has(id)) ports.recordRemoved(holder, id); });
      if (begun) saveTask(ledger, "session-clear", actor, row.id, { ...plan, done: plan.targets.length, complete: true }, row.at);
      return done;
    });
    for (const decision of decisions) {
      const left = decision.memories.some(one => !ledger.removed(one.memory_id));
      if (planned.has(decision.operation_id) || !left && !ledger.task("operation", actor, decision.operation_id)) continue;
      const holder = person(decision.operation_id, null);
      const asked = decision.memories.find(one => operations.find(holder, `change:${one.memory_id}`)), kind = asked && operations.find(holder, `change:${asked.memory_id}`)!.kind;
      const undoing = asked ? undefined : operations.undoing(holder);
      if (!asked && !undoing) continue;
      // The original is gone, and what an erase says of it in the log was still to be written.
      if (!left && kind !== "erase") continue;
      await attempt(async () => {
        if (undoing) await ports.undo(holder, undoing);
        else if (kind === "remove") await ports.change(holder, { action: "remove", memory_id: asked!.memory_id });
        else await ports.eraseAgain(holder, asked!.memory_id);
        return true;
      });
    }
    // What the person changed of an account stays theirs, without the message they forgot.
    result.failures.push(...await careForEditedAccounts(ledger, actor, (memory_id, messages) => { caller.signal?.throwIfAborted(); return ports.eraseMessages(person(randomUUID(), null), memory_id, messages); }));
    // An edit Prologue took just before the stop has no line in the log yet.
    if (ledger.tasks("operation", actor).some(row => Object.values((row.body as OperationRow).steps).some(step => step.phase === "pending" && step.memory_id)))
      await attempt(async () => { await ports.recordMissed(person(randomUUID(), null)); return null; });
    return result;
  };
}
