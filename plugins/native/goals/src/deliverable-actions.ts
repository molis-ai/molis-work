import { ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { goalPage, type GoalPageRequest } from "./action-schema.js";
import { pageByKey, pageSchema } from "./pagination.js";
import { ARTIFACT_REFERENCE_SCHEMA as reference, artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ContextAccess, ContextEdge, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ARTIFACTS_READ_PERMISSION, CONTEXT_LEDGER_WRITE_PERMISSION, goalAction, goalActor, isDirectGoalHuman, usingServices } from "./action-contract.js";
import { nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, identifier, boolean, object } from "./contract/goal-actions.js";
import { goalRef, isGoalRef } from "./ledger-refs.js";

/**
 * A version in the 成果库 a Goal hands in (specs/artifact-positioning A5), as callers see it. `proposed`: an assistant,
 * Coding, a workflow or MCP suggested it and the person has not confirmed it yet; it is not a deliverable until they do.
 */
export interface GoalDeliverable {
  goal_id: string;
  reference: ArtifactReference;
  version: number | null;
  /** As the 成果库 lists it; null when the version is not in this project's 成果库 now. */
  title: string | null;
  artifact_type_id: string;
  recorded_at: string;
  proposed: boolean;
  /** Why it was proposed, in the proposer's words; null for confirmed deliverables. */
  reason: string | null;
}
/**
 * The two ways a Goal links an exact version in the 成果库: handing it in (`goal.output`) and taking it as an input
 * (`goal.input`, A4b). Both follow the same rules; each has its own proposal edge and error codes.
 */
interface LinkRole { readonly type: string; readonly proposal: string; readonly code: string }
const OUTPUT_ROLE: LinkRole = { type: "goal.output", proposal: "goal.output.proposal", code: "goals.deliverable" };
const INPUT_ROLE: LinkRole = { type: "goal.input", proposal: "goal.input.proposal", code: "goals.artifact_input" };
const subject = object({ kind: identifier, id: identifier });
/** A link is written to the ledger and the version is read from its owner as the caller: both are asked of the caller's grants (see `usingServices`). */
const linking = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  usingServices({ ...definition, action: { ...definition.action, invalidates: [] } }, [CONTEXT_LEDGER_WRITE_PERMISSION, ARTIFACTS_READ_PERMISSION]);
// Pinning delegates to a live object owner whose current association is not fixed by this input.
const pinning = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  linking({ ...definition, action: { ...definition.action, delegation: "confirmation-only" } });
const reading = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  usingServices(definition, [ARTIFACTS_READ_PERMISSION]);
const deliverable = object({ goal_id: text, reference, version: nullable({ type: "integer", minimum: 1 }), title: nullable(text), artifact_type_id: text, recorded_at: text, proposed: boolean, reason: nullable(text) });
type PinCandidate = { subject: { kind: string; id: string }; title: string };
const reason = { type: "string", minLength: 1, maxLength: 300 } as const;
const addInput = object({ goal_id: identifier, reference, reason }, ["goal_id", "reference"]);
const removeInput = object({ goal_id: identifier, reference });
const pinInput = object({ goal_id: identifier, subject, reason }, ["goal_id", "subject"]);

/**
 * A Goal's deliverables are `goal.output` links in the context ledger, from the Goal to exact versions in the 成果库
 * (specs/artifact-positioning A5). Recording one neither copies nor changes the version; removing keeps it as history.
 * Only the person records deliverables; anyone else's call records a `goal.output.proposal` they confirm or turn down.
 */
export const goalsDeliverableActions = {
  add: linking(goalAction<{ deliverable: GoalDeliverable; replayed: boolean }>()("goals.deliverables.add", "记下目标的交付物", "Link an artifact version as a deliverable without copying or editing it. The person can confirm a proposal or link the version directly. Other callers can propose the link with an optional reason. Repeating a proposal returns the existing record.", "local_write",
    addInput, object({ deliverable, replayed: boolean }))),
  remove: linking(goalAction<{ removed: boolean }>()("goals.deliverables.remove", "移除目标的交付物", "Only the person can unlink a confirmed deliverable or decline a proposal. Other callers may only withdraw a pending proposal. The artifact is kept.", "local_write",
    removeInput, object({ removed: boolean }))),
  list: reading(goalAction<Page<GoalDeliverable>>()("goals.deliverables.list", "目标的交付物", "Lists confirmed artifact deliverables and pending proposals for a goal.", "query", goalPage, pageSchema(deliverable))),
  pin: pinning(goalAction<{ deliverable: GoalDeliverable; replayed: boolean }>()("goals.deliverables.pin", "固定并交付", "Ask the owner to pin the current material and link the returned version as a goal deliverable. The owner may reuse a matching version. The source stays editable. Other callers propose the link for the person's confirmation.", "local_write",
    pinInput, object({ deliverable, replayed: boolean }))),
  candidates: goalAction<Page<PinCandidate>>()("goals.deliverables.candidates", "可以当场固定的资料", "Lists bound goal materials that can be pinned directly into the artifact library.", "query", goalPage, pageSchema(object({ subject, title: text }))),
} as const;

/** The versions the person confirmed as the Goal's deliverables (never proposals). Synchronous: read inside a window. */
export function confirmedGoalDeliverables(ledger: ContextLedgerApi, projectId: string, goalId: string): ArtifactReference[] {
  const scope = { kind: "personal" as const, id: projectId };
  return ledger.query.list({ actor_id: "", scope }, { type: OUTPUT_ROLE.type, source: goalRef(goalId, scope) })
    .filter(edge => edge.state === "active" && isGoalRef(edge.source, goalId) && edge.target.module === "artifacts" && edge.target.version === null)
    .map(edge => ({ version_uuid: edge.target.id }));
}

/** A version in the 成果库 a Goal takes as an input (A4b, 「作为 Goal 的输入」); same rules as deliverables. */
export const goalsArtifactInputActions = {
  add: linking(goalAction<{ input: GoalDeliverable; replayed: boolean }>()("goals.artifact_inputs.add", "把成果作为目标的输入", "Link an artifact version as input without copying or editing it. The person can confirm a proposal or link the version directly. Other callers can propose the link with an optional reason. Repeating a proposal returns the existing record.", "local_write",
    addInput, object({ input: deliverable, replayed: boolean }))),
  remove: linking(goalAction<{ removed: boolean }>()("goals.artifact_inputs.remove", "移除目标的成果输入", "Only the person can unlink a confirmed artifact input or decline a proposal. Other callers may only withdraw a pending proposal. The artifact is kept.", "local_write",
    removeInput, object({ removed: boolean }))),
  list: reading(goalAction<Page<GoalDeliverable>>()("goals.artifact_inputs.list", "目标的成果输入", "Lists confirmed artifact inputs and pending proposals for a goal.", "query", goalPage, pageSchema(deliverable))),
  /** 「固定这一版」 when a Goal takes an object as input (one entry for both kinds, artifact-positioning 五.1). */
  pin: pinning(goalAction<{ input: GoalDeliverable; replayed: boolean }>()("goals.artifact_inputs.pin", "固定这一版作为输入", "Ask the owner to pin the current material and link the returned version as a goal input. The owner may reuse a matching version. The source stays editable. Other callers propose the link for the person's confirmation.", "local_write",
    pinInput, object({ input: deliverable, replayed: boolean }))),
} as const;

/** What the 成果库 says of one version, as far as a deliverable shows it. */
export interface GoalArtifactHeader { version: number; title: string; artifact_type_id: string; availability: string; lifecycle_state: string }

export interface GoalDeliverablePorts {
  invalidate(target: InvalidateTarget): void;
  readonly projectId: string;
  /** Current directory membership; archived or trashed Goals are unavailable. */
  goalExists(goalId: string): boolean;
  /** A version in the 成果库 (never a process item); null when it is not there. Asked outside any database window: it may wait. */
  readArtifact(caller: ActionExecutionContext, reference: ArtifactReference): Promise<GoalArtifactHeader | null>;
  readonly ledger: ContextLedgerApi;
  /** Runs a synchronous body that only reads Goals' own rows and the ledger. */
  read<T>(body: () => T): T;
  /** Runs a synchronous body that writes, in the one transaction the caller's authority is asked for first (`beforeEffect`). */
  write<T>(caller: ActionExecutionContext, body: () => T): Promise<T>;
  /** Fixes the object's current revision through its owner, as a new version in the 成果库. */
  pin(caller: ActionExecutionContext, subject: { kind: string; id: string }): Promise<ArtifactReference>;
  /** The kinds of object some owner can pin for this caller. */
  pinnableKinds(caller: ActionExecutionContext): Promise<readonly string[]>;
  /** The Goal's confirmed bound materials (its input bindings). */
  boundObjects(request: GoalPageRequest, kinds: ReadonlySet<string>, signal?: AbortSignal): Promise<Page<PinCandidate>>;
}

export function createGoalsDeliverableActionHandlers(ports: GoalDeliverablePorts): ActionHandlerBinding[] {
  const access = (caller: ActionCallContext): ContextAccess => ({ actor_id: goalActor(caller).actor_id, scope: { kind: "personal", id: ports.projectId } });
  const active = (at: ContextAccess, key: string) => { const edge = ports.ledger.query.get(at, key); return edge?.state === "active" ? edge : null; };
  const requireGoal = (goalId: string) => { if (!ports.goalExists(goalId)) throw new ActionError("goals.not_found", "Goal not found", { text_key: "goals.error.not-found" }); };
  type Headers = ReadonlyMap<string, GoalArtifactHeader | null>;
  const headersOf = async (caller: ActionExecutionContext, references: readonly ArtifactReference[]): Promise<Headers> => new Map(await Promise.all(
    [...new Map(references.map(reference => [artifactSubjectId(reference), reference])).values()].map(async reference => [artifactSubjectId(reference), await ports.readArtifact(caller, reference)] as const)));
  const changed = (caller: ActionExecutionContext, goalId: string) => {
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    ports.invalidate({ topics: ["view:stage"], subjects: [{ kind: "goal", id: goalId }] });
  };
  const links = <R>(role: LinkRole, result: (item: GoalDeliverable, replayed: boolean) => R) => {
    const keyOf = (goalId: string, ref: ArtifactReference, type = role.type) => `${type}:${goalId}:${artifactSubjectId(ref)}`;
    const refOf = (edge: ContextEdge): ArtifactReference => ({ version_uuid: edge.target.id });
    const shown = (edge: ContextEdge) => (edge.type === role.type || edge.type === role.proposal) && isGoalRef(edge.source) && edge.target.module === "artifacts" && edge.target.version === null;
    const view = (edge: ContextEdge, headers: Headers): GoalDeliverable | null => {
      if (!shown(edge)) return null;
      const ref = refOf(edge), artifact = headers.get(artifactSubjectId(ref)) ?? null, proposed = edge.type === role.proposal;
      return { goal_id: edge.source.id, reference: ref, version: artifact?.version ?? null, title: artifact?.title ?? null, artifact_type_id: artifact?.artifact_type_id ?? "", recorded_at: edge.recorded_at,
        proposed, reason: proposed && edge.cause !== `${role.code}_proposed` ? edge.cause : null };
    };
    const record = (caller: ActionCallContext, goalId: string, ref: ArtifactReference, reason: string | undefined, headers: Headers) => {
      const artifact = headers.get(artifactSubjectId(ref)) ?? null;
      if (!artifact) throw new ActionError(`${role.code}_missing`, "Artifact version not found", { text_key: "goals.inputs.version-can-t-be-found" });
      if (artifact.availability !== "available" || artifact.lifecycle_state !== "active") throw new ActionError(`${role.code}_unavailable`, "Artifact version is archived or unavailable",
        { text_key: role === OUTPUT_ROLE ? "goals.error.deliverable-unavailable" : "goals.error.input-unavailable" });
      const at = access(caller), linked = active(at, keyOf(goalId, ref));
      if (linked) return result(view(linked, headers)!, true);
      // The person decides what a Goal used and delivered; everyone else proposes, and confirming retires the proposal.
      const type = isDirectGoalHuman(caller) ? role.type : role.proposal, proposal = active(at, keyOf(goalId, ref, role.proposal));
      if (type === role.proposal && proposal) return result(view(proposal, headers)!, true);
      const edge = ports.ledger.commands.put(at, { key: keyOf(goalId, ref, type), type, cause: type === role.type ? role.code : reason?.trim() || `${role.code}_proposed`,
        source: goalRef(goalId, at.scope),
        target: { module: "artifacts", id: ref.version_uuid, version: null, scope: at.scope } });
      if (type === role.type && proposal) ports.ledger.commands.remove(at, proposal.key, `${role.code}_confirmed`);
      return result(view(edge, headers)!, false);
    };
    const remove = (caller: ActionCallContext, goalId: string, ref: ArtifactReference) => {
      const at = access(caller), linked = active(at, keyOf(goalId, ref)), proposal = active(at, keyOf(goalId, ref, role.proposal));
      // Others withdraw their proposals; only the person takes back a confirmed link or turns a proposal down.
      if (!isDirectGoalHuman(caller) && linked && !proposal) throw new ActionError(`${role.code}_confirmed`, "Only a direct user action may remove a confirmed artifact link",
        { text_key: role === OUTPUT_ROLE ? "goals.error.deliverable-confirmed" : "goals.error.input-confirmed" });
      const removed = [isDirectGoalHuman(caller) ? linked : null, proposal].filter((edge): edge is ContextEdge => edge !== null)
        .map(edge => ports.ledger.commands.remove(at, edge.key, edge.type === role.type ? `${role.code}_removed` : `${role.code}_declined`));
      return { removed: removed.some(Boolean) };
    };
    const list = async (caller: ActionExecutionContext, request: GoalPageRequest): Promise<Page<GoalDeliverable>> => {
      const page = ports.read(() => {
        requireGoal(request.goal_id);
        const at = access(caller);
        const edges = [role.type, role.proposal].flatMap(type => ports.ledger.query.list(at, { type, source: goalRef(request.goal_id, at.scope) }));
        return pageByKey(edges.filter(edge => edge.state === "active" && shown(edge)), request, edge => JSON.stringify([edge.type === role.type ? 0 : 1, edge.key]));
      });
      const headers = await headersOf(caller, page.items.map(refOf));
      return { items: page.items.map(edge => view(edge, headers)!), next_cursor: page.next_cursor };
    };
    return { record, remove, list };
  };
  const outputs = links(OUTPUT_ROLE, (deliverable, replayed) => ({ deliverable, replayed }));
  const inputs = links(INPUT_ROLE, (input, replayed) => ({ input, replayed }));
  const bindLinks = <R extends { replayed: boolean }>(
    actions: Pick<typeof goalsDeliverableActions, "remove" | "list"> & { add: ActionDefinition<InferActionInput<typeof addInput>, R> },
    role: ReturnType<typeof links<R>>,
  ): ActionHandlerBinding[] => [
    bindActionHandler(actions.add, async (value, caller) => {
      ports.read(() => requireGoal(value.goal_id));
      const headers = await headersOf(caller, [value.reference]);
      const result = await ports.write(caller, () => { requireGoal(value.goal_id); return role.record(caller, value.goal_id, value.reference, value.reason, headers); });
      if (!result.replayed) changed(caller, value.goal_id);
      return result;
    }),
    bindActionHandler(actions.remove, async (value, caller) => {
      const result = await ports.write(caller, () => { requireGoal(value.goal_id); return role.remove(caller, value.goal_id, value.reference); });
      if (result.removed) changed(caller, value.goal_id);
      return result;
    }),
    bindActionHandler(actions.list, (input, caller) => role.list(caller, input)),
  ];
  /** Fixing goes through the owner of the object (it may wait), and the link is written after, once the caller is still allowed to. */
  const bindPin = <R extends { replayed: boolean }>(action: ActionDefinition<InferActionInput<typeof pinInput>, R>,
    role: ReturnType<typeof links<R>>): ActionHandlerBinding => bindActionHandler(action, async (value, caller) => {
    ports.read(() => requireGoal(value.goal_id));
    const reference = await ports.pin(caller, value.subject);
    const headers = await headersOf(caller, [reference]);
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    const result = await ports.write(caller, () => { requireGoal(value.goal_id); return role.record(caller, value.goal_id, reference, value.reason, headers); });
    if (!result.replayed) changed(caller, value.goal_id);
    return result;
  });
  return [
    ...bindLinks(goalsDeliverableActions, outputs),
    ...bindLinks(goalsArtifactInputActions, inputs),
    bindPin(goalsDeliverableActions.pin, outputs),
    bindPin(goalsArtifactInputActions.pin, inputs),
    bindActionHandler(goalsDeliverableActions.candidates, async (value, caller) => {
      ports.read(() => requireGoal(value.goal_id));
      const kinds = await ports.pinnableKinds(caller);
      return ports.boundObjects(value, new Set(kinds), caller.signal);
    }),
  ];
}
