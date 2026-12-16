import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContinueInput } from "./action-schema.js";
import type { WorkflowContentPorts } from "./actions.js";
import { advanceInstance, handoffKey, isActionStation, nextUpdatedAt, type WorkflowArrival, type WorkflowHandoffFlags, type WorkflowInstance, type WorkflowStepItem, type WorkflowStation } from "./model.js";
import { recordStoppedDelivery, type WorkflowsStore, type WorkflowsStores } from "./store.js";
import { workflowRequestId } from "./content-client.js";
import { workflowsErrors } from "./error.js";
import type { PreparedHandoff } from "./handoff.js";
import { workflowStepFact, type WorkflowStepReport } from "./observation.js";

type Pending = NonNullable<WorkflowInstance["steps"][number]["pending"]>;
type Arrival = WorkflowArrival;
interface Dependencies<Reach> {
  projectId: string;
  read: WorkflowsStores["read"];
  write: WorkflowsStores["write"];
  commit<T>(caller: ActionExecutionContext, run: (store: WorkflowsStore) => T): Promise<T>;
  live(store: WorkflowsStore, id: string): WorkflowInstance;
  /** Tells open pages that a run of this workflow changed, for writes a failed call made (`announce` in actions.ts). */
  announce(caller: ActionExecutionContext, workflowId: string): void;
  report?: WorkflowStepReport;
  prepareHandoff(caller: ActionExecutionContext, content: WorkflowContentPorts, reach: Reach, current: WorkflowInstance, from: number, input: ContinueInput): Promise<PreparedHandoff>;
  runActionStep(caller: ActionExecutionContext, reach: Reach, current: WorkflowInstance, from: number, pending: Pending,
    target: WorkflowStation & { action: NonNullable<WorkflowStation["action"]> }, retry: boolean): Promise<{ instance: WorkflowInstance; arrived: WorkflowStepItem; arrival: Arrival }>;
}

/** Only this call's answer, even when a different handoff won the race or this is a redelivery. */
export function handoffFlags({ json_invalid, truncated }: WorkflowHandoffFlags): WorkflowHandoffFlags {
  return { ...(json_invalid ? { json_invalid } : {}), ...(truncated ? { truncated } : {}) };
}

/** One continuation owns its fixed handoff and attempt; the store's CAS, rather than a process queue, settles concurrent calls. */
export function createWorkflowContinuation<Reach>(d: Dependencies<Reach>) {
  return async (input: ContinueInput, content: WorkflowContentPorts, caller: ActionExecutionContext, reach: Reach, original: ActionExecutionContext) => {
    let current = d.read(store => { store.assertExecutableInstance(input.id); return d.live(store, input.id); });
    const readAt = current.updated_at;
    if (input.updated_at !== undefined && input.updated_at !== current.updated_at) throw workflowsErrors.conflict("Workflow run changed before continuation", { key: "workflows.error.run-changed" });
    const from = handoffIndex(current, input.from);
    let pending = current.steps[from]!.pending;
    if (!pending) {
      const prepared = await d.prepareHandoff(caller, content, reach, current, from, input);
      if ("stopped" in prepared) {
        const held = prepared.stopped.steps[from]?.held;
        await d.report?.(workflowStepFact(prepared.stopped, from, "refused", { kind: "judgment", actor: "judgment", key: handoffKey(current, from) }, held?.verdict ? { verdict: held.verdict } : {}));
        return { instance: prepared.stopped };
      }
      // Another call fixed this step's handoff while the model wrote: its delivery goes on, and this answer stays on the step.
      if ("kept" in prepared) return { instance: prepared.kept, ...handoffFlags(prepared.pending) };
      ({ instance: current, pending } = prepared);
    } else if (current.chain.links[from]!.kind === "manual" && input.body !== undefined
      && ((input.title ?? "").trim() !== pending.output.title || (input.body ?? "").trim() !== pending.output.body)) {
      throw workflowsErrors.conflict("A different manual handoff is pending", { key: "workflows.error.handoff-pending" });
    }
    await caller.beforeEffect();
    const target = current.chain.stations[from + 1]!;
    let arrived: WorkflowStepItem;
    let arrival: Arrival = {};
    const retry = input.retry_action === true;
    try {
      if (isActionStation(target)) ({ instance: current, arrived, arrival } = await d.runActionStep(caller, reach, current, from, pending, target, retry));
      else {
        current = await d.commit(caller, store => store.saveInstance(current, withPending(current, from, { ...pending, attempted_at: new Date().toISOString() })));
        arrived = await content.receive(target.plugin, pending.output, workflowRequestId(current.instance_id, from + 1), target.content);
      }
    } catch (error) {
      // Only a delivery that was sent is a failed step: one refused before it started (unconfirmed, a bad mapping) changed nothing. A call
      // that was stopped or lost its authority meanwhile reports nothing more (S-35): what it did is the exit's record of the call.
      const stored = storedRun(d, current.instance_id), attempted = stored?.steps[from]?.pending;
      if (attempted?.attempted_at !== undefined && attempted.attempted_at !== pending.attempted_at && stillCurrent(original)) await d.report?.(workflowStepFact(current, from, "failed", pending,
        { ...(pending.verdict ? { verdict: pending.verdict } : {}), ...(retry ? { retry } : {}), error: attempted.attempt_error ?? (error instanceof Error ? error.message : String(error)) }));
      // What this call wrote before failing (the fixed handoff, the attempt and its error) is not covered by a command's own refresh.
      if (stored && stored.updated_at !== readAt) d.announce(caller, stored.workflow_id);
      throw error;
    }
    // Stop cancels uncommitted work. Actual returned results may settle the original attempt, never revive the run.
    await original.beforeEffect();
    const stopped = await d.write(original, store => { original.assert_authority_current?.(); original.signal?.throwIfAborted(); return recordStoppedDelivery(store, current, from, arrived, arrival); });
    if (stopped) return { instance: stopped, ...handoffFlags(pending) };
    await caller.beforeEffect();
    const { attempted_at: _attempted, attempt_error: _error, ...recorded } = pending;
    try {
      const base = current;
      const advanced = await d.commit(caller, store => store.saveInstance(base, advanceInstance(base, from, recorded, arrived, nextUpdatedAt(base.updated_at), arrival)));
      await d.report?.(workflowStepFact(advanced, from, "succeeded", pending, { ...(recorded.verdict ? { verdict: recorded.verdict } : {}),
        ...(retry && isActionStation(target) ? { retry } : {}) }));
      return { instance: advanced, ...handoffFlags(pending) };
    } catch (error) {
      await original.beforeEffect(); original.assert_authority_current?.(); original.signal?.throwIfAborted();
      const latest = d.read(store => store.instance(current.instance_id));
      original.assert_authority_current?.(); original.signal?.throwIfAborted();
      if (latest.steps[from]?.handoff?.key === recorded.key) return { instance: latest, ...handoffFlags(recorded) };
      throw error;
    }
  };
}

/** The call has not been stopped and still holds the authority it started with. */
function stillCurrent(call: ActionExecutionContext): boolean {
  if (call.signal?.aborted) return false;
  try { call.assert_authority_current?.(); return true; }
  catch { return false; /* revoked or disabled meanwhile: not current, which is the answer */ }
}

/** The run as the store holds it now, or none when it is no longer there. */
function storedRun<Reach>(d: Dependencies<Reach>, instanceId: string): WorkflowInstance | undefined {
  try { return d.read(store => store.instance(instanceId)); }
  catch { return undefined; /* the run was deleted under the call: there is no attempt to report */ }
}

export const withPending = (instance: WorkflowInstance, from: number, pending: Pending): WorkflowInstance => ({ ...instance,
  steps: instance.steps.map((step, index) => index === from ? { ...step, pending } : step), updated_at: new Date().toISOString() });

export function handoffIndex(current: WorkflowInstance, raw: ContinueInput["from"]): number {
  const from = Number(raw ?? current.current);
  if (!Number.isInteger(from) || from < 0 || from >= current.chain.links.length) throw workflowsErrors.invalid("Step has no successor", { key: "workflows.error.no-next-step" });
  if (current.status !== "active") throw workflowsErrors.invalid("Workflow run is no longer active", { key: current.status === "done" ? "workflows.run.done" : "workflows.error.run-ended" });
  if (from !== current.current) throw workflowsErrors.conflict("Step already handed off", { key: "workflows.error.already-handed-off" });
  return from;
}
