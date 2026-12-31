import { subtaskOver } from "./prologue-round-over.js";
import { pushUniqueReceipt, sayStopping, stopControl, stopSdkRun } from "./prologue-common.js";
import { appliedSupplements, steerNotice, childGrant, verifySubagentStart } from "./prologue-subagents.js";
import { canonicalCallerOpening, SESSION_INDEX_SCHEMA, type SessionIndex } from "./prologue-session-index.js";
import { isTerminalEventType, type ExactRef, type Runtime, type DynamicTool, type SubagentHandle } from "@prologue/sdk";
import { requireSynchronous, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentErrors } from "../errors.js";
import type { PrologueStartInput } from "./prologue.js";
import { RESULT_READERS } from "@molis-ai/molis-work-contracts/text-range";
import { sameRef, prologueToolName, stageInstructions, type RoundState } from "./prologue-node-kit.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { watchSourceLinks } from "./prologue-source-links.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import type { RunDeps, ChildMaterials, ChildDispatches } from "./prologue-node-port.js";
import type { SelectPrompt } from "../model-dispatch.js";
import { feedbackFor, GATEWAY_TOOLS, MEMORY_TOOLS, TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { READ_ROLE_PROMPT, promptInstruction, rolePromptDelivery } from "./prologue-model-switch.js";
import { HELPER_ROLE_ID } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { createHash } from "node:crypto";
import { AGENT_TOOLS, assertChildRoleTools, resultReaders, worksInFolder } from "../tool-catalog.js";
import { childGatewayTools } from "./prologue-action-gateway.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { roundTextReader } from "./prologue-common.js";
import { earlierStepReader } from "./prologue-earlier-steps.js";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { roundGateway } from "./prologue-round-gateway.js";
import { bindRoundTools } from "./prologue-action-tools.js";
import { TASKBOARD_PROMPT, CHILD_LEAD, CHILD_MEMORY, CHILD_NO_FOLDER, CHILD_SHARED, CHILD_ROLES, DUTIES, hostNote, modelPersona } from "../run-prompts.js";
import { composePrompt, fillPrompt, instructionBudgetText } from "@molis-ai/molis-work-service-prompts";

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
  const revoke = () => { end(); sayStopping(child.run.ref.id); void child.run.cancel().catch(() => undefined); };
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
  readonly root: { ref: ExactRef<"authorized-root"> } | undefined;
  readonly isRevoked: () => boolean;
  readonly revocationSignal?: AbortSignal;
  /** What the round's sends are checked by stays for as long as this run does. */
  readonly holds: (run: Awaited<ReturnType<Runtime["startAgentRun"]>>["run"]) => void;
  /** Holds a rule the child used on the round itself: every later dispatch of either checks it. */
  readonly usePolicy: (id: string, assertCurrent: () => void) => void;
}) {
  const { runtime, state } = deps;
  return async (observed: Parameters<NonNullable<NonNullable<Parameters<Runtime["startAgentRun"]>[0]["subagents"]>["onStarted"]>>[0]) => {
    verifySubagentStart(runtime, children.roles)(observed);
    const registered = runtime.subagents.list().find(child => child.run.id === observed.run.ref.id && child.session.id === observed.childSession.ref.id)!;
    const role = childGrant(children.roles, registered.character)!;
    const dispatch = children.dispatches.prepared.get(observed.childSession.ref.id);
    children.dispatches.prepared.delete(observed.childSession.ref.id);
    if (dispatch) children.dispatches.runs.set(observed.run.ref.id, dispatch.sent);
    children.holds(observed.run);
    let subagentDone = false;
    let unsubSubagent: (() => void) | undefined;
    const outputs: ExactRef<"resource">[] = [];
    const observeSupplement = appliedSupplements(deps.index, input.session_id, dispatch?.select, () => stopControl(observed.run, observed.control, "cancelled"), [], dispatch?.replay);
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
      if (children.isRevoked() || children.revocationSignal?.aborted || input.revocationSignal?.aborted) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
      requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
    };
    // What the person allowed answers a sub-task as it answers its conversation (user 2026-12-21): the parent's checks hold every rule it uses, and
    // withdrawing one stops it.
    state.activeRuns.set(observed.run.ref.id, { selectPrompt: dispatch?.select, live: () => ["prepared", "running"].includes(observed.run.state), policy: observed.policy,
      stop: () => stopSdkRun(observed.run), usePolicy: children.usePolicy,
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
      deps.options.reviewQueue?.releaseRun(observed.run.ref.id);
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
      if (children.isRevoked() || children.revocationSignal?.aborted) childController.abort();
      const scope = state.replyScopes.get(observed.childSession.ref.id);
      if (scope) scope.task = caller;
      watchReplyIds(state, observed.run);
      watchSourceLinks(state, observed.childSession.ref.id, observed.run);
      let controllerDone = false;
      let unsubController: (() => void) | undefined;
      unsubController = observed.run.subscribe(event => {
        if (!isTerminalEventType(event.type)) return;
        if (!controllerDone) {
          controllerDone = true;
          queueMicrotask(() => { unsubController?.(); });
        }
        childController.abort(subtaskOver(event.type === "completed" || event.type === "failed", assertAuthority, state.actionControllers.get(observed.parentRun.id)?.signal));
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
      observeChildSlot(state, observed.childSession.ref.id, observed, slot, children.revocationSignal ?? input.revocationSignal);
      const permit = slot.enter();
      if (slot.waiting()) {
        // Track the child under work-delegation selection changes only once admitted to run, so a deferred/queued
        // helper preserves its restart/reconcile-required contract while still fenced synchronously by `fence()`.
        // The SDK invokes the deferred check twice around clearing the queued mark, so guard against double-follow.
        let followed = false;
        observed.defer(slot.reservation, permit.then(fence => () => {
          fence();
          if (!followed) {
            followed = true;
            children.work?.follow(observed.run);
          }
        }));
      } else {
        (await permit)();
        children.work?.follow(observed.run);
      }
    } else {
      children.work?.follow(observed.run);
    }
    // A child with operations to review is tracked by the Host: one that may operate in the round's folder, and one that acts through the
    // parent's gateway. A read-only child has nothing to review.
    const main = children.root && input.root_path && registered.root ? { rootRef: children.root.ref, path: input.root_path } : undefined;
    if (!(role.execution === "operate" && main) && !input.action_gateway) return;
    // Its folder is recorded whichever it is, reading ones included: a later attempt is held to the folder the first one had.
    const childRun = { session_id: observed.childSession.ref.id, run_id: observed.run.ref.id };
    await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: observed.childSession.ref, title: role.name, owner: index.owner,
      parent_run: { session_id: observed.parentSession.id, run_id: observed.parentRun.id },
      attempts: [{ started_at: new Date().toISOString(), task: caller, run_id: childRun.run_id, ...(main ? { root_ref: main.rootRef } : {}),
        frozen: { ...input.provenance.frozen, role_id: role.role_id, execution: role.execution,
          character: undefined, compaction: undefined, execution_plan: undefined, execution_reminders: undefined,
          directory: main ? { canonical_path: main.path, realpath_verified: true } : undefined,
          host_tools: [...role.host_tools], text_materials: (children.materials.get(role)?.materials ?? []).map(
            ({ material_id, title, delivery }) => ({ material_id, title, delivery })), skills: [], mcp_tools: [], mcp_sources: [], budget: null,
          prompts: role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, ...(prompt.owner_id ? { owner_id: prompt.owner_id } : {}), hash: prompt.hash, ...(prompt.user_revision !== undefined ? { user_revision: prompt.user_revision } : {}), layer: prompt.layer ?? "role" })) } }] });
    state.runSessions.set(childRun.run_id, childRun.session_id); state.runRefs.set(childRun.run_id, observed.run.ref);
    if (main) {
      state.runRoots.set(childRun.run_id, main.rootRef);
      await deps.folderChecks?.roundStarted(childRun.session_id, childRun.run_id).catch(() => undefined);
    }
    const bridgeFailed = async () => {
      const reason = "Host review or ownership record of the subtask failed; it was stopped";
      const errors = state.subagentBridgeErrors.get(observed.parentRun.id) ?? {};
      errors[childRun.run_id] = reason;
      state.subagentBridgeErrors.set(observed.parentRun.id, errors);
      stopControl(observed.run, observed.control, "cancelled");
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
      deps.folderChecks?.observe(childRun.session_id, childRun.run_id, event);
      if (event.type === "command-receipt") {
        const events = state.commandEvents.get(childRun.run_id) ?? [];
        pushUniqueReceipt(events, event, sameRef);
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
        void deps.folderChecks?.roundEnded(childRun.run_id).catch(() => undefined);
      }
    });
  };
}

type ChildRole = NonNullable<PrologueStartInput["subagents"]>[number];

const isChildTailPrompt = (prompt: ChildRole["prompts"][number]): boolean =>
  ("position" in prompt && prompt.position === "round_tail") || prompt.prompt_id === "reply-language";

/**
 * Static child role instructions (for the cached prefix) and per-round dynamic tail (e.g. `reply-language`, Decision 92 ⑤).
 * Keeping `reply-language` out of the static character instructions keeps the child's cached prefix invariant across language changes.
 */
export function childPromptDelivery(role: ChildRole, windowTokens?: number, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const instructions = role.prompts.filter(prompt => !isChildTailPrompt(prompt)).map(promptInstruction);
  const tail = role.prompts.filter(isChildTailPrompt);
  return rolePromptDelivery([...instructions, TASKBOARD_PROMPT], windowTokens, tail.map(instructionBudgetText), false, budgets);
}

/**
 * Deterministic content-addressed Character id for a frozen child role: stays byte-identical across rounds
 * (preserving the parent's static KV-cache prefix) while remaining collision-free across distinct role prompts or tool sets.
 */
function childRoleId(role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([role.role_id, role.name, role.execution, tools, delivery.instructions, delivery.materials.length > 0]))
    .digest("hex");
  return `molis-child-${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

export function childTail(role: ChildRole, instructions?: string, tools: readonly string[] = []) {
  // Without a Character the SDK has no instructionsRef. Supply the same frozen instructions directly.
  return [...(instructions ? [{ role: "system" as const, zone: "static" as const, text: instructions }] : []),
    // Which cards there are it asks itself: what it opens with is what it was handed, and nothing else (`canonicalCallerOpening`).
    ...(tools.includes(MEMORY_TOOLS.list) ? [{ role: "system" as const, zone: "dynamic" as const, text: CHILD_MEMORY.body }] : []),
    ...role.prompts.filter(isChildTailPrompt).filter(prompt => prompt.body).map(prompt => ({ role: "system" as const, zone: "dynamic" as const, text: prompt.body }))];
}

/** The SDK builds a first child's messages itself. Add only this admitted session's frozen tail at its public submit hook.
 * A continuation submits its own messages directly. No parent messages or user text are inspected. */
export function attachChildTail(runtime: Runtime, session: string, role: ChildRole, done: AbortSignal, select?: SelectPrompt, instructions?: string, tools?: readonly string[]): void {
  const tail = childTail(role, instructions, tools);
  if (!tail.length) return;
  done.throwIfAborted();
  const id = `molis-child-tail-${session}`;
  const release = () => { runtime.hooks.unregister(id); done.removeEventListener("abort", release); };
  runtime.hooks.register({ id, event: "prompt-submit", blocking: true, forSession: session, handler: ({ input }) => {
    release();
    const original = (input as { messages?: unknown })?.messages;
    if (!Array.isArray(original)) return { kind: "deny", why: toolReply(TOOL_PROMPTS.childMessages, select) };
    return { kind: "rewrite", input: [...original.filter(m => m.role === "system"), ...tail, ...original.filter(m => m.role !== "system")] };
  } }, { replace: true });
  done.addEventListener("abort", release, { once: true });
}

/** Child roles being published, per Runtime: rounds and restores asking for the same role at once share one publication. */
const publishing = new WeakMap<Runtime, Map<string, ReturnType<typeof publishChildRole>>>();

function ensurePublishedChildRole(runtime: Runtime, id: string, role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const inFlight = publishing.get(runtime) ?? new Map<string, ReturnType<typeof publishChildRole>>();
  publishing.set(runtime, inFlight);
  const pending = inFlight.get(id);
  if (pending) return pending;
  const publication = publishChildRole(runtime, id, role, tools, delivery, budgets).finally(() => inFlight.delete(id));
  inFlight.set(id, publication);
  return publication;
}

async function publishChildRole(runtime: Runtime, id: string, role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>, budgets: typeof DEFAULT_ASSISTANT_BUDGETS) {
  if (delivery.instructions.length > budgets.instructionChars) {
    throw agentErrors.capability_unavailable("Round instructions exceed the configured character limit", { key: "workbench.agent-host.error.instruction-limit", args: { limit: budgets.instructionChars } });
  }
  const expected = modelPersona(role.execution);
  try {
    const existing = runtime.characters.resolve({ kind: "character", id, revision: 1 });
    if (existing.input.name === expected.name && existing.input.role === expected.role
      && existing.input.instructionsRef && runtime.resources.inspect(existing.input.instructionsRef)) {
      return existing;
    }
  } catch (error) {
    if (errorCode(error) !== "CHARACTER_NOT_FOUND") throw error;
  }
  // Every sub-task holds a step on the board, so it is told once how the board is used.
  const instructionsRef = await stageInstructions(runtime, delivery.instructions, budgets.instructionChars);
  // Named Characters never recall. An omitted Character uses the SDK's read-only parent recipe.
  return runtime.characters.create({ id, ...expected,
    ...(instructionsRef ? { instructionsRef } : {}), tools: delivery.materials.length ? [...tools, READ_ROLE_PROMPT] : tools, memoryPolicy: { recall: false, write: false } });
}

/** The Host can re-register only the frozen role it originally registered for this exact child. */
export function childRoleRestorer(runtime: Runtime, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  return async (ref: ExactRef<"character">, role: ChildRole, child: SubagentHandle, gateway: boolean, delivery: ReturnType<typeof childPromptDelivery>): Promise<void> => {
    if (ref.revision !== 1 || !ref.id.startsWith("molis-child-")) throw agentErrors.role_not_declared("Cannot verify the original child role", { key: "common.error.invalid" });
    try {
      const one = runtime.characters.resolve(ref);
      const expected = modelPersona(role.execution);
      if (!sameRef(one.ref, ref) || one.input.name !== expected.name || one.input.role !== expected.role) throw agentErrors.role_not_declared("Child role registration does not match the original", { key: "common.error.invalid" });
      if (one.input.instructionsRef && runtime.resources.inspect(one.input.instructionsRef)) return;
    } catch (error) {
      if (errorCode(error) !== "CHARACTER_NOT_FOUND") throw error;
    }
    const tools = [...role.host_tools.map(prologueToolName), ...resultReaders(role.host_tools), ...(gateway ? childGatewayTools(child.tools ?? [], role.execution) : [])];
    const one = await ensurePublishedChildRole(runtime, ref.id, role, tools, delivery, budgets);
    if (!sameRef(one.ref, ref)) throw agentErrors.role_not_declared("Unexpected child role reference", { key: "common.error.invalid" });
  };
}

/** The round's fixed child roles, each a registered Character, and what the round is told of them. */
export async function childSetup(deps: RunDeps, input: PrologueStartInput, actionNames: readonly string[], work?: PrologueWorkDelegation) {
  const { runtime } = deps;
  const childRoles = new Map<string, ChildRole>();
  const childMaterials = new Map<ChildRole, ReturnType<typeof childPromptDelivery>>();
  let helper: { tools: readonly string[]; instructions: string } | undefined;
  const prepared = await Promise.all((input.subagents ?? []).map(async role => {
    if (work && work.permission.mode !== "original" && (role.execution !== "read-only" || role.host_tools.some(tool => AGENT_TOOLS.some(entry => entry.name === tool && entry.writes)))) return;
    assertChildRoleTools(role.execution, role.host_tools, { tools: input.character.tools, execution: input.provenance.frozen.execution, folder: input.root_path !== undefined });
    // Through the gateway a child changes nothing its parent may not change (C-11). What it suggests is shown only
    // where the caller keeps suggestions (`offer`): the ones a run keeps itself are read from the parent's run alone.
    const names = input.action_gateway?.client.offer ? actionNames : actionNames.filter(name => name !== GATEWAY_TOOLS.suggest);
    const tools = [...role.host_tools.map(prologueToolName), ...resultReaders(role.host_tools), ...(input.action_gateway ? childGatewayTools(names, input.provenance.frozen.execution === "operate" ? role.execution : "read-only") : [])];
    const delivery = childPromptDelivery(role, input.provenance.frozen.model_context?.window_tokens, deps.options.budgets);
    const id = childRoleId(role, tools, delivery);
    return { role, delivery, registered: await ensurePublishedChildRole(runtime, id, role, tools, delivery, deps.options.budgets) };
  }));
  for (const entry of prepared) {
    if (!entry) continue;
    const { role, delivery, registered } = entry;
    if (delivery.materials.length) childMaterials.set(role, delivery);
    if (role.role_id === HELPER_ROLE_ID) helper = { tools: registered.input.tools!, instructions: delivery.instructions };
    childRoles.set(registered.ref.id, role);
  }
  deps.state.childRoles.set(input.session_id, { characters: [...childRoles].flatMap(([character, role]) => role.role_id === HELPER_ROLE_ID ? [] : [character]), ...(helper ? { helper: helper.tools } : {}) });
  let childInstructions = "";
  if (childRoles.size) {
    const scope = input.root_path !== undefined && [...childRoles.values()].some(role => role.host_tools.some(worksInFolder)) ? CHILD_SHARED : CHILD_NO_FOLDER;
    input.selectPrompt?.(CHILD_LEAD);
    input.selectPrompt?.(scope);
    input.selectPrompt?.(CHILD_ROLES);
    const roles = [...childRoles].map(([character, role]) => {
      const duty = DUTIES[role.execution];
      input.selectPrompt?.(duty);
      return { ...(role.role_id === HELPER_ROLE_ID ? { helper: true } : { character }), duty: duty.body, tools: [...role.host_tools.map(prologueToolName), ...resultReaders(role.host_tools)] };
    });
    childInstructions = composePrompt(CHILD_LEAD.body, scope.body, fillPrompt(CHILD_ROLES.body, {
      turns: (deps.options.budgets ?? DEFAULT_ASSISTANT_BUDGETS).childTurns,
    }), JSON.stringify({ roles }));
  }
  return { childRoles, childInstructions, childMaterials, helper };
}

/** Before the SDK computes the envelope, narrow an omitted Character's default (all parent tools) to the helper's. */
export function limitHelperTools(runtime: Runtime, session: string, tools: readonly string[], done: AbortSignal) {
  const id = `molis-child-tools-${session}`;
  runtime.hooks.register({ id, event: "tool-before", blocking: true, forSession: session, handler: context => {
    const args = context.input as { character?: unknown; tools?: unknown };
    if (context.toolName !== "dispatch-subagent" || args.character !== undefined) return { kind: "allow" };
    const requested = args.tools;
    if (requested !== undefined && !Array.isArray(requested)) return { kind: "allow" }; // The SDK rejects malformed requests.
    return { kind: "rewrite", input: { ...args, tools: requested ? tools.filter(name => requested.includes(name) || RESULT_READERS.includes(name)) : tools } };
  } });
  done.addEventListener("abort", () => runtime.hooks.unregister(id), { once: true });
}

/** What the runtime gives every sub-task for its step, whether it was asked for or not. */
const STEP_TOOLS: readonly unknown[] = ["board-read", "board-report"];

/**
 * What a round is told of a sub-task it sends off otherwise than its sub-tasks go. A Character that is none of them is refused with the way
 * that works: the runtime would name every Character it has registered, the round's own among them. A helper asked for with tools it does
 * not get starts (`limitHelperTools`), and the round hears which it goes without.
 */
export function registerChildDispatch({ runtime, state }: Pick<RunDeps, "runtime"> & { readonly state: Pick<RoundState, "childRoles" | "activeRuns"> }): void {
  runtime.hooks.register({ id: "molis-child-dispatch", event: "tool-before", blocking: true, toolFilter: ["dispatch-subagent"], handler: async ({ input, origin }) => {
    const round = origin?.session === undefined ? undefined : state.childRoles.get(origin.session), run = origin?.run === undefined ? undefined : state.activeRuns.get(origin.run);
    if (!round) return { kind: "allow" };
    const { character, tools } = input as { character?: unknown; tools?: unknown };
    if (character !== undefined) {
      if (typeof character !== "string" || round.characters.includes(character)) return { kind: "allow" };
      const listed = [round.characters.map(name => `"${name}"`).join(", ") || "there are none", ...(round.helper ? ["leave character out for a helper"] : [])].join("; ");
      return { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.childCharacter, run?.selectPrompt), { listed }) };
    }
    const without = round.helper && Array.isArray(tools) ? tools.filter(name => !round.helper!.includes(name) && !STEP_TOOLS.includes(name)) : [];
    if (without.length) await run?.steer(hostNote(TOOL_PROMPTS.helperTools, { source: "helper-tools", without }), TOOL_PROMPTS.helperTools, { note: { notice: "host-note" } }).catch(() => undefined);
    return { kind: "allow" };
  } });
}

/** A round of one call ends with it (`frozen.one_call`): it may wait for its commands while it runs, never leave its step waiting for them (S-15). */
export function keepWithinCall(runtime: Runtime, session: string, why: string, done: AbortSignal) {
  const id = `molis-one-call-${session}`;
  runtime.hooks.register({ id, event: "tool-before", blocking: true, forSession: session, handler: context =>
    context.toolName === "await-commands" && (context.input as { park?: unknown } | undefined)?.park ? { kind: "deny", why } : { kind: "allow" } });
  done.addEventListener("abort", () => runtime.hooks.unregister(id), { once: true });
}

/**
 * A helper sent off in the background is waited for by the step its round holds, which goes on with what it brings though the round is over; so a round that
 * holds none takes one up first, as it does to hand a part to a role. One sent on a step the board has already (`node`) stands on that one.
 */
export function keepHelpersOnStep(runtime: Runtime, session: string, why: () => string, done: AbortSignal) {
  const id = `molis-helper-step-${session}`;
  runtime.hooks.register({ id, event: "tool-before", blocking: true, forSession: session, toolFilter: ["dispatch-subagent"], handler: ({ origin, input }) => {
    const { background, node } = input as { background?: unknown; node?: unknown };
    if (background !== true || node !== undefined || !origin?.run) return { kind: "allow" };
    const at = runtime.boards.attemptOf({ kind: "run", id: origin.run, revision: 1 });
    const held = at && runtime.boards.get(at.board).nodes.find(one => one.id === at.node);
    return held?.state === "running" && held.generation === at!.generation ? { kind: "allow" } : { kind: "deny", why: why() };
  } });
  done.addEventListener("abort", () => runtime.hooks.unregister(id), { once: true });
}

/** Bind a gateway round's child Session to a gateway of its own before its first model dispatch. */
export async function bindChildGateway(deps: Pick<RunDeps, "runtime" | "state" | "options" | "index" | "network" | "heldByGroup">, ref: ExactRef<"session">,
  role: NonNullable<PrologueStartInput["subagents"]>[number], gateway: NonNullable<PrologueStartInput["action_gateway"]>, requested: readonly string[], authority: { assertCurrent(): void; stopping(): boolean; parentRun: string; work?: PrologueWorkDelegation; windowTokens?: number; selectPrompt?: PrologueStartInput["selectPrompt"] }, promptReader?: DynamicTool) {
  // The child is a round of its own on the parent's model: it gets that window's text budget for the Skills it picks (D-15), counted
  // apart from the parent's. Without a known window there is no budget, and the child reads no Skill of its own choice.
  if (authority.windowTokens) gateway.client.budgetSkills?.(skillAutoChars(authority.windowTokens));
  const parts = roundGateway(deps, { session_id: ref.id, action_gateway: gateway, selectPrompt: authority.selectPrompt,
    assertBeforeDispatch: authority.assertCurrent, character: { tools: role.host_tools } }, false, authority.stopping, authority.work, undefined, undefined, authority.parentRun);
  const tools = parts.actionTools;
  if (!tools) throw agentErrors.capability_unavailable("Subtask has no bound gateway tools", { key: "common.error.invalid" });
  // The SDK grants these two for the child's assigned step, independently of the Character's own tool declaration.
  const allowed = [...role.host_tools.map(prologueToolName), ...resultReaders(role.host_tools), ...childGatewayTools(tools.names, role.execution), "board-read", "board-report", ...(promptReader ? [promptReader.registration.name] : [])];
  if (requested.some(tool => !allowed.includes(tool))) throw agentErrors.role_execution_exceeded("Subtask requested unauthorized action tools", { key: "workbench.agent-host.error.subtask-tools" });
  // Never bind the parent's original-text reader. Each child reads the results of its own grants, and its own earlier rounds and steps.
  const readers = promptReader ? [promptReader] : [];
  const ownReader = requested.includes(ROUND_TEXT_READER) ? roundTextReader(async (id, offset, length, runId) => {
    authority.assertCurrent();
    const page = await parts.results.read(id, offset, length);
    authority.assertCurrent();
    if (page) return page;
    const earlier = await earlierStepReader(deps, session!, gateway.client, feedbackFor(authority.selectPrompt), parts.actionController.signal)(id, runId);
    authority.assertCurrent();
    return parts.results.page(earlier.text, offset, length, earlier.kind === "step" ? { source: "untrusted-earlier-result" } : {});
  }, ref.id, authority.selectPrompt) : undefined;
  if (ownReader) readers.push(ownReader);
  const session = await deps.runtime.sessions.open(ref, { tools: [...bindRoundTools(tools.tools, tools.executors, parts.parameterBranches, deps.network.attempt), ...readers] });
  if (!session) throw agentErrors.session_unknown("Child session not found", { key: "workbench.agent-host.error.session-missing" });
  if (ownReader) {
    deps.state.childReaders.set(ref.id, ownReader);
    parts.actionController.signal.addEventListener("abort", () => { if (deps.state.childReaders.get(ref.id) === ownReader) deps.state.childReaders.delete(ref.id); }, { once: true });
  }
  deps.state.sessions.set(ref.id, ref);
  deps.state.actionToolSessions.add(ref.id);
  deps.state.childActionControllers.get(ref.id)?.abort();
  deps.state.childActionControllers.set(ref.id, parts.actionController);
  deps.state.replyScopes.set(ref.id, { actions: true, reader: "work", task: "" });
  return tools.effects;
}
