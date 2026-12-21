import { appliedSupplements, steerNotice } from "./prologue-supplements.js";
import { canonicalCallerOpening } from "./prologue-session-opening.js";
import { isTerminalEventType, type ExactRef, type Runtime } from "@prologue/sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentErrors } from "../errors.js";
import { childGrant, verifySubagentStart, type PrologueSubagentRoot } from "./prologue-subagents.js";
import type { PrologueStartInput } from "./prologue.js";
import { sameRef } from "./prologue-node-kit.js";
import { SESSION_INDEX_SCHEMA, type SessionIndex } from "./prologue-session-index.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import type { RunDeps, ChildRole, ChildMaterials, ChildDispatches } from "./prologue-run-deps.js";

/** Bind the real SDK run to the Home slot. A late event of the previous attempt cannot release its successor. */
export function observeChildSlot(state: RunDeps["state"], session: string, child: Pick<Awaited<ReturnType<Runtime["startAgentRun"]>>, "run" | "control">,
  slot: Awaited<ReturnType<NonNullable<PrologueStartInput["childSlot"]>>>, signal?: AbortSignal) {
  state.childSlots.set(session, slot);
  let done = false, offControl: (() => void) | undefined, offRun: (() => void) | undefined;
  const end = () => {
    if (done) return;
    done = true;
    signal?.removeEventListener("abort", revoke);
    if (state.childSlots.get(session) === slot) {
      state.childSlots.delete(session);
      slot.release();
    }
    queueMicrotask(() => { offControl?.(); offRun?.(); });
  };
  const revoke = () => { end(); void child.run.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", revoke, { once: true });
  offControl = child.control.subscribe(() => { if (child.control.state === "paused" && state.childSlots.get(session) === slot) slot.suspend(); });
  offRun = child.run.subscribe(event => {
    if ((event.type === "awaiting-input" || event.type === "awaiting-approval") && state.childSlots.get(session) === slot) slot.suspend();
    if (isTerminalEventType(event.type)) end();
  });
  if (signal?.aborted) revoke();
}

/**
 * A child the round dispatched, as the runtime starts it: checked against the round's fixed roles and directories, and
 * when it has operations to review, recorded under its own index and bridged to the Host's review queue.
 */
export function watchChild(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, attemptIndex: number, children: {
  readonly work?: PrologueWorkDelegation;
  readonly roles: Map<string, ChildRole>;
  readonly materials: ChildMaterials;
  readonly dispatches: ChildDispatches;
  readonly roots: PrologueSubagentRoot[];
  readonly root: { ref: ExactRef<"authorized-root"> } | undefined;
  readonly isRevoked: () => boolean;
}) {
  const { runtime, state } = deps;
  return async (observed: Parameters<NonNullable<NonNullable<Parameters<Runtime["startAgentRun"]>[0]["subagents"]>["onStarted"]>>[0]) => {
    verifySubagentStart(runtime, children.roles, children.roots)(observed);
    const registered = runtime.subagents.list().find(child => child.run.id === observed.run.ref.id && child.session.id === observed.childSession.ref.id)!;
    const role = childGrant(children.roles, registered.character)!;
    const dispatch = children.dispatches.prepared.get(observed.childSession.ref.id);
    children.dispatches.prepared.delete(observed.childSession.ref.id);
    if (dispatch) children.dispatches.runs.set(observed.run.ref.id, dispatch.sent);
    let subagentDone = false;
    let unsubSubagent: (() => void) | undefined;
    const outputs: ExactRef<"resource">[] = [];
    const observeSupplement = appliedSupplements(deps.index, input.session_id, dispatch?.select, () => observed.control.stop("cancelled"), [], dispatch?.replay);
    unsubSubagent = observed.run.subscribe(event => {
      observeSupplement(event);
      for (const changed of state.subagentListeners) changed(observed.parentRun.id, event.type === "text-delta" || event.type === "reasoning-delta" ? "delta" : undefined);
      if (event.type === "tool-result" && event.resourceRef) outputs.push(event.resourceRef);
      if (isTerminalEventType(event.type) && !subagentDone) {
        subagentDone = true;
        queueMicrotask(() => { unsubSubagent?.(); });
        void deps.roundResources.expire(outputs).catch(() => undefined);
      }
    });
    // Every child's run hears what its neighbours on the task graph send it (letters are handed over by the Host).
    state.sessionRuns.add(observed.run.ref.id); state.liveSessions.set(observed.childSession.ref.id, observed.run.ref.id);
    const parentWork = children.work;
    const assertAuthority = () => {
      if (children.isRevoked() || input.revocationSignal?.aborted) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
      requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
    };
    state.activeRuns.set(observed.run.ref.id, { selectPrompt: dispatch?.select, live: () => ["prepared", "running"].includes(observed.run.state), policy: observed.policy,
      ...(parentWork ? { work: parentWork, workSelection: parentWork.permission.mode !== "original" } : {}),
      assertAuthority, steer: steerNotice(deps.index, input.session_id, observed.control, assertAuthority) });
    let endedDone = false;
    let unsubEnded: (() => void) | undefined;
    unsubEnded = observed.run.subscribe(event => {
      if (!isTerminalEventType(event.type)) return;
      if (!endedDone) {
        endedDone = true;
        queueMicrotask(() => { unsubEnded?.(); });
      }
      state.activeRuns.delete(observed.run.ref.id);
      if (state.liveSessions.get(observed.childSession.ref.id) === observed.run.ref.id) state.liveSessions.delete(observed.childSession.ref.id);
      state.runRefs.delete(observed.run.ref.id);
      state.runRoots.delete(observed.run.ref.id);
    });
    // SDK493 invokes this observer only for this claim's newly created child. Its held driver has not started.
    // subscribe replays the initial opening synchronously; peer/carried input is never this canonical caller.
    const opening: import("@prologue/sdk").ModelEvent[] = [];
    let prefix = true;
    const stopOpening = observed.run.subscribe(event => { if (prefix && event.type === "prompt") opening.push(event); else prefix = false; });
    stopOpening();
    const caller = canonicalCallerOpening(opening);
    if (caller === undefined) throw new Error("Subtask has no unique caller opening");
    const childController = state.childActionControllers.get(observed.childSession.ref.id);
    if (childController) {
      state.childActionControllers.delete(observed.childSession.ref.id);
      state.actionControllers.set(observed.run.ref.id, childController);
      const scope = state.replyScopes.get(observed.childSession.ref.id);
      if (scope) scope.task = caller;
      watchReplyIds(state, observed.run);
      let controllerDone = false;
      let unsubController: (() => void) | undefined;
      unsubController = observed.run.subscribe(event => {
        if (!isTerminalEventType(event.type)) return;
        if (!controllerDone) {
          controllerDone = true;
          queueMicrotask(() => { unsubController?.(); });
        }
        childController.abort();
        state.actionControllers.delete(observed.run.ref.id);
      });
    }
    const slot = await input.childSlot?.(observed.childSession.ref.id);
    await deps.index.update(observed.parentSession.id, saved => {
      const attempt = saved.attempts[attemptIndex];
      if (saved.ref.id !== index.ref.id || observed.parentSession.id !== index.ref.id || !attempt || attempt.refused
        || attempt.task !== input.task || attempt.run_id && attempt.run_id !== observed.parentRun.id) throw new Error("Original subtask start identity mismatch");
      const fact = { parent_run: observed.parentRun.id, session: { ...observed.childSession.ref }, run: { ...observed.run.ref }, format: "caller-only-v2" as const };
      const held = attempt.child_openings ??= [];
      if (held.some(item => item.session.id === fact.session.id || item.run.id === fact.run.id)) throw new Error("Subtask creation already recorded");
      held.push({ ...fact, ...(slot && { reservation: slot.reservation }) });
    });
    if (slot) {
      observeChildSlot(state, observed.childSession.ref.id, observed, slot, input.revocationSignal);
      const permit = slot.enter();
      if (slot.waiting()) observed.defer(slot.reservation, permit);
      else (await permit)();
    }
    // A child with operations to review is tracked by the Host: one in its own directory, one in the main folder that may run
    // commands, and one that acts through the parent's gateway. A read-only child in the main folder has nothing to review.
    const operatesInMain = role.execution === "operate" && Boolean(children.root && input.root_path);
    if (!children.roots.length && !operatesInMain && !input.action_gateway) return;
    const granted = children.roots.length ? children.roots.find(root => root.id === observed.workspace!.id)! : operatesInMain ? { rootRef: children.root!.ref, path: input.root_path! } : undefined;
    const childRun = { session_id: observed.childSession.ref.id, run_id: observed.run.ref.id };
    await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: observed.childSession.ref, title: role.name, owner: index.owner,
      parent_run: { session_id: observed.parentSession.id, run_id: observed.parentRun.id },
      attempts: [{ started_at: new Date().toISOString(), task: caller, run_id: childRun.run_id, ...(granted ? { root_ref: granted.rootRef } : {}),
        frozen: { ...input.provenance.frozen, role_id: role.role_id, execution: role.execution,
          subagent_workspaces: undefined, character: undefined, compaction: undefined, execution_plan: undefined, execution_reminders: undefined,
          directory: granted ? { canonical_path: granted.path, realpath_verified: true } : undefined,
          host_tools: [...role.host_tools], text_materials: (children.materials.get(role)?.materials ?? []).map(
            ({ material_id, title, delivery }) => ({ material_id, title, delivery })), skills: [], mcp_tools: [], mcp_sources: [], budget: null,
          prompts: role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, ...(prompt.owner_id ? { owner_id: prompt.owner_id } : {}), hash: prompt.hash, ...(prompt.user_revision !== undefined ? { user_revision: prompt.user_revision } : {}), layer: prompt.layer ?? "role" })) } }] });
    state.runSessions.set(childRun.run_id, childRun.session_id); state.runRefs.set(childRun.run_id, observed.run.ref);
    if (granted) state.runRoots.set(childRun.run_id, granted.rootRef);
    const bridgeFailed = async () => {
      const reason = "Host review or ownership record of the subtask failed; it was stopped";
      const errors = state.subagentBridgeErrors.get(observed.parentRun.id) ?? {};
      errors[childRun.run_id] = reason;
      state.subagentBridgeErrors.set(observed.parentRun.id, errors);
      observed.control.stop("cancelled");
      try {
        await deps.index.update(observed.parentSession.id, saved => {
          const attempt = saved.attempts.find(attempt => attempt.run_id === observed.parentRun.id)!;
          attempt.subagent_errors = { ...attempt.subagent_errors, [childRun.run_id]: reason };
        });
      } catch { errors[childRun.run_id] = reason + " (this record could not be saved)"; }
    };
    let bridgeDone = false;
    let unsubBridge: (() => void) | undefined;
    unsubBridge = observed.run.subscribe(event => {
      if (event.type === "command-receipt") {
        const events = state.commandEvents.get(childRun.run_id) ?? [];
        if (!events.some(saved => sameRef(saved.receiptRef, event.receiptRef))) events.push(event);
        state.commandEvents.set(childRun.run_id, events);
      }
      if (event.type === "awaiting-approval") void deps.approvals!.mirrorPending({ pendingRef: event.pendingRef, owner: index.owner, run: childRun })
        .catch(bridgeFailed);
      if (isTerminalEventType(event.type)) {
        if (!bridgeDone) {
          bridgeDone = true;
          queueMicrotask(() => { unsubBridge?.(); });
        }
        state.runRefs.delete(childRun.run_id);
        state.runRoots.delete(childRun.run_id);
      }
    });
  };
}
