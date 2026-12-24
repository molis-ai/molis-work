import { randomUUID } from "node:crypto";
import type {
  MemoryChangeRequest, MemoryForgettingDecision, MemoryLedgerPort, MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import { mergedInto } from "./facts.js";
import type { MemoryForgettingApi } from "./forgetting.js";
import type { MemoryOperations, OperationRow } from "./operations.js";
import { optSignal, type MemoryCaller } from "./support.js";
import { isMemorySessionClearPlan, placeTaskId, saveTask, type BatchPlan, type MemoryClearPlan } from "./tasks.js";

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
  replaceAgain(caller: MemoryCaller, memoryId: string): Promise<unknown>;
  undo(caller: MemoryCaller, changeId: string): Promise<unknown>;
  clearScope(caller: MemoryCaller, scope: MemoryScope): Promise<{ complete: boolean }>;
  recordPaused(caller: MemoryCaller, operationId: string): Promise<{ complete: boolean }>;
  finishDecision: MemoryForgettingApi["finish"];
  recordRemoved(caller: MemoryCaller, target: { scope: MemoryScope; owner: string; id: string }): void;
  recordClear(caller: MemoryCaller, scope: MemoryScope, owner: string, removed: number, complete: boolean): void;
  /** `false` when nothing can be asked from it now: it is deleted, or in the trash. */
  projectExists?(projectId: string): Promise<boolean | null>;
  recordMissed(caller: MemoryCaller, where: { scope: MemoryScope; owner: string }): Promise<void>;
}) {
  const { ledger, operations } = ports;
  return async (caller: MemoryCaller, projects: readonly string[]): Promise<MemoryResumeResult> => {
    const result: MemoryResumeResult = { finished: 0, waiting: 0, failures: [] }, actor = caller.actor_id;
    const decisions = ledger.forgetting.read().decisions.filter(one => one.actor_id === actor), planned = new Set<string>();
    const decided = (id: string) => decisions.find(one => one.operation_id === id);
    /** The decisions of a plan are its own to finish; `all` or `some` of them were accepted. */
    const accepted = (ids: readonly string[]) => { for (const id of ids) planned.add(id); return { all: ids.every(decided), some: ids.some(decided) }; };
    const unusable = async (project_id: string | null) => project_id !== null && await ports.projectExists?.(project_id) === false;
    /** Deleted for good since the plan was made, and its memories with it: nobody can ask for the rest of it there again. One in the trash may come back. */
    const deleted = (project_id: string | null, since: string) => ledger.tasks("project-clear", actor).some(row => {
      const plan = row.body as { complete?: boolean; scopes?: Array<{ scope: MemoryScope; owner: string }> };
      return plan.complete === true && row.at >= since && !!plan.scopes?.some(one => one.scope === "project" && one.owner === project_id);
    });
    const person = (operation_id: string, project_id: string | null): MemoryCaller => ({ actor_id: actor, project_id, consumer: "ui", person: true, purpose: "management", operation_id, ...optSignal(caller.signal) });
    /** One item that cannot be finished, or even read, never keeps the others waiting. `null`: nothing to do for it. */
    const attempt = async (work: () => Promise<boolean | null>) => {
      caller.signal?.throwIfAborted();
      const done = await work().catch(error => { caller.signal?.throwIfAborted(); result.failures.push(error); return false; });
      if (done) result.finished += 1; else if (done === false) result.waiting += 1;
    };
    const whereIs = async (project_id: string | null, since: string) => !await unusable(project_id) ? undefined : deleted(project_id, since) ? "deleted" : "trash";
    /**
     * What was accepted of a plan that does not go again as a whole; `line` says in the log what went with each memory. One part that
     * fails never keeps the others: `false` when something accepted is still there, in a project that cannot be used now.
     */
    const finishAccepted = async (project_id: string | null, away: "trash" | "deleted" | undefined, parts: ReadonlyArray<{ operation_id: string; ask(id: string): string; line(id: string): void }>): Promise<boolean | null> => {
      const failures: unknown[] = [];
      let removed = false, waiting = false;
      for (const part of parts) {
        const decision = decided(part.operation_id), left = decision?.memories.some(one => !ledger.removed(one.memory_id));
        if (!decision || !left && decision.selection_mode === "related") continue;
        // What the project held went with it; from the trash it cannot be told whether the suggestions named are still there.
        if (away && decision.scope !== "personal") { waiting ||= !!left || away === "trash" && decision.selection_mode === "exact-identities" && decision.candidates.length > 0; continue; }
        await ports.finishDecision(person(part.operation_id, project_id), decision, part.ask, part.line)
          .then(did => { removed ||= did; }, error => { caller.signal?.throwIfAborted(); failures.push(error); });
      }
      if (failures.length) throw failures[0];
      return waiting ? false : removed || null;
    };
    for (const row of ledger.tasks("batch", actor)) await attempt(async () => {
      const plan = row.body as BatchPlan, begun = accepted(plan.groups.map(group => group.preview.operation_id));
      if (!plan.started || plan.complete) return null;
      const [, project_id, consumer, current_scene, memory_session] = JSON.parse(plan.binding) as [string, string | null, MemoryCaller["consumer"], string, MemoryCaller["memory_session"]?];
      const away = await whereIs(project_id, row.at);
      const holder: MemoryCaller = { ...person(row.id, away ? null : project_id), consumer, current_scene,
        ...(memory_session && !away ? { memory_session, session_id: memory_session.session.session_id } : {}) };
      const done = plan.action === "disable" ? away && plan.scope !== "personal" ? null : (await ports.recordPaused(holder, row.id)).complete || null
        : await finishAccepted(holder.project_id, away, plan.groups.map(({ scope, owner, preview: { operation_id, items } }) => ({ operation_id, ask: id => `${operation_id}:${id}`,
          line: id => { if (items.some(item => item.memory_id === id)) ports.recordRemoved({ ...holder, operation_id }, { scope, owner, id }); } })));
      if (done !== false && (away === "deleted" || plan.action === "remove" && begun.all)) saveTask(ledger, "batch", actor, row.id, { ...plan, complete: true, groups: plan.action === "disable" ? plan.groups
        : plan.groups.map(group => ({ ...group, results: !decided(group.preview.operation_id) ? group.results
          : group.preview.items.map(({ memory_id }) => ({ memory_id, outcome: "completed" as const, forgetting: "accepted" as const, cleanup: "complete" as const })) })) }, row.at);
      return done;
    });
    for (const row of ledger.tasks("scope-clear", actor)) await attempt(async () => {
      // A space that held nothing has nothing to decide on.
      const plan = row.body as MemoryClearPlan, begun = accepted(plan.parts.filter(part => part.items.length).map(part => part.operation_id));
      if (!begun.some || plan.complete) return null;
      if (plan.scope === "project" && await unusable(plan.owner)) return false;
      const holder = person(row.id, plan.scope === "project" ? plan.owner : null);
      if (begun.all) return (await ports.clearScope(holder, plan.scope)).complete;
      const ids = plan.parts.flatMap(part => part.items.map(item => item.memory_id)), twins = mergedInto(ledger, actor, ids);
      return finishAccepted(holder.project_id, undefined, plan.parts.map(({ operation_id }) => ({ operation_id, ask: id => `${operation_id}:${id}`,
        line: () => ports.recordClear(holder, plan.scope, plan.owner, ids.filter(id => !twins.has(id) && ledger.removed(id)).length, false) })));
    });
    for (const row of ledger.tasks("session-clear", actor)) await attempt(async () => {
      const plan = row.body;
      if (!isMemorySessionClearPlan(plan)) return null;
      const begun = accepted(plan.groups.map(group => group.operation_id)), { project_id } = plan.binding.target;
      if (plan.complete) return null;
      const away = await whereIs(project_id, row.at), holder = person(row.id, away ? null : project_id);
      const twins = mergedInto(ledger, actor, plan.targets.filter(target => target.kind === "memory").map(target => target.id));
      // As the person's own, not the session's: the session may be gone too.
      const done = await finishAccepted(holder.project_id, away, plan.groups.map(group => {
        const target = (id: string) => plan.targets.find(one => one.scope === group.scope && one.owner === group.owner && one.id === id)!;
        return { operation_id: group.operation_id, ask: id => target(id).operation_id,
          line: id => { if (target(id).learned && !twins.has(id)) ports.recordRemoved(holder, target(id)); } };
      }));
      if (done !== false && (begun.all || away === "deleted")) saveTask(ledger, "session-clear", actor, row.id, { ...plan, done: plan.targets.length, complete: true }, row.at);
      return done;
    });
    const projectOf = (one: Pick<MemoryForgettingDecision, "scope" | "owner">) => one.scope === "project" ? one.owner
      : one.scope === "character" ? projects.find(id => ledger.owners(id).some(owner => owner.scope === "character" && owner.owner === one.owner)) ?? null : null;
    for (const decision of decisions) {
      const left = decision.memories.some(one => !ledger.removed(one.memory_id));
      if (planned.has(decision.operation_id) || !left && !ledger.task("operation", actor, decision.operation_id)) continue;
      const holder = person(decision.operation_id, projectOf(decision));
      const asked = decision.memories.find(one => operations.find(holder, `change:${one.memory_id}`)), kind = asked && operations.find(holder, `change:${asked.memory_id}`)!.kind;
      const undoing = asked ? undefined : operations.undoing(holder);
      // A deleted project's own cleanup goes on with its project deletion.
      if (!asked && !undoing) continue;
      // The original is gone, and what a move or an erase says of it in the log was still to be written.
      if (!left && kind !== "move" && kind !== "erase") continue;
      await attempt(async () => {
        if (undoing) await ports.undo(holder, undoing);
        else if (kind === "remove") await ports.change(holder, { action: "remove", memory_id: asked!.memory_id });
        else {
          const copy = operations.find(holder, `${kind}-create`), into = copy?.scope === "project" ? copy.owner : holder.project_id;
          // Where it was moved to cannot be used any more; the original still goes.
          if (!left && await unusable(into)) return null;
          if (decision.scope === "personal" && await unusable(into)) await ports.finishDecision(holder, decision, id => `${decision.operation_id}:${id}`, id => { if (id === asked!.memory_id) ports.recordRemoved(holder, { scope: decision.scope, owner: decision.owner, id }); });
          else await ports.replaceAgain({ ...holder, project_id: into }, asked!.memory_id);
        }
        return true;
      });
    }
    // An edit Prologue took just before the stop has no line in the log yet.
    const places = new Map(ledger.tasks("operation", actor).flatMap(row => Object.values((row.body as OperationRow).steps))
      .filter(step => step.phase === "pending" && step.memory_id).map(step => [placeTaskId(step), { scope: step.scope, owner: step.owner }]));
    for (const where of places.values()) await attempt(async () => { await ports.recordMissed(person(randomUUID(), projectOf(where)), where); return null; });
    return result;
  };
}
