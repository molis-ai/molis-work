import { actionErrorKind, pageCaller, pageByKey as sdkPageByKey, nullableSchema as nullable, sha256Json, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginInvalidateTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { affectsGoalSlices, goalEntryActions, text, identifier, boolean, object , goalAction } from "./contract/goal-actions.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parseArtifactSubjectId, ARTIFACT_REFERENCE_SCHEMA as reference, artifactSubjectId, type ArtifactReference, isUsableVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, bindActionHandler, definePlacementRelationAction, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSubject, type PlacementRelationResult, type ActionCallContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACTS_READ_PERMISSION, CONTEXT_LEDGER_WRITE_PERMISSION, usingServices, goalActor, isDirectGoalHuman, isSourcePromotion, personAsked } from "./action-schema.js";
import { OBJECT_INTENT, type GoalObjectIntent } from "./goal-event-application.js";
import type { CreateGoalIntentResult } from "./contract/goals.js";
import { goalsInputActions, undoChanged, type GoalBoundObject } from "./input-actions.js";
import { goalPage, type GoalPageRequest } from "./action-schema.js";
import { pageByKey, pageSchema } from "./pagination.js";
import type { ContextAccess, ContextEdge, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { goalRef, isGoalRef } from "./action-schema.js";

/** The relation placement keeps for the person between any object and a Goal (「挂到…」, PG-032). */
export const GOALS_ATTACH_RELATION = "goal";
const GOAL = "goal";

/** Every Goals write is authored by a Session when a Runtime makes it, as `goalAction` says for Goals' own commands. */
const authored = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, authorship: "session" } });
/** Beside the relation's own answer it says which goal it newly made, and with which input, so exactly that can be taken back. */
const newGoalUndo = <Input>(definition: ActionDefinition<Input, PlacementRelationResult>): ActionDefinition<Input, PlacementRelationResult & { made?: { goal_id: string; binding_ids: string[] } }> => {
  const { output_schema, ...action } = definition.action, { properties } = output_schema as { properties: object };
  return { ...definition, action: { ...action, output_schema: { ...output_schema as object, properties: { ...properties, made: object({ goal_id: identifier, binding_ids: { type: "array", items: identifier } }) } },
    undo: { capability_id: "goals.discard", input: { goal_id: "made.goal_id", binding_ids: "made.binding_ids" } } } };
};
/** The person attaches; agents use Goals' own actions. Any object the person can read may be attached (no kinds). */
const part = (title: string, description: string, permission: "goals:read" | "goals:write") =>
  ({ kinds: [], title, description, permissions: [permission], audiences: ["user"] as readonly ("user" | "agent" | "workflow" | "mcp")[] });

/**
 * Goals' 「挂到…」 relation (batch 44 C1): others attach their objects to a Goal, which keeps them among its inputs. Each part is in the
 * platform's shape (`definePlacementRelationAction`) and declares its role with `placement_relation`; underneath are Goals' own actions:
 * listing, binding and releasing a Goal's inputs, its directory, and creating a Goal.
 */
export const goalsAttachActions = {
  list: definePlacementRelationAction(GOALS_ATTACH_RELATION, "list", "goals.attach.list", 
    { ...part("资料挂在哪些目标上", "Lists which goals an item is currently attached to. Read-only.", "goals:read"), target: { kind: GOAL, noun: "Goal", noun_text: { key: "goals.attach.noun" }, open_view: "work" } }),
  bind: usingServices(authored(definePlacementRelationAction(GOALS_ATTACH_RELATION, "bind", "goals.attach.bind", 
    part("挂到目标", "Attaches an item to a goal as an input without copying or moving it. Already attached items aren’t duplicated.", "goals:write"))), [CONTEXT_LEDGER_WRITE_PERMISSION, ARTIFACTS_READ_PERMISSION]),
  release: authored(definePlacementRelationAction(GOALS_ATTACH_RELATION, "release", "goals.attach.release", 
    part("从目标取下", "Detaches an item from a goal’s inputs while leaving the original untouched.", "goals:write"))),
  candidates: definePlacementRelationAction(GOALS_ATTACH_RELATION, "candidates", "goals.attach.candidates", 
    part("可以挂接的目标", "Lists goals you can attach this item to, with already attached ones first. Read-only.", "goals:read")),
  /** The one way an object becomes a Goal: the platform's conversion calls it for the person, and an object's own plugin for anyone else. */
  create: affectsGoalSlices(authored(newGoalUndo(definePlacementRelationAction(GOALS_ATTACH_RELATION, "create", "goals.attach.create",
    { ...part("用这份资料新建目标", "Create a goal from an item and attach the item as its input. Text passed in read.excerpt becomes the initial outcome, so leave out text written by others. Only the person's own request confirms the input. Others propose it for them to accept. Repeat request_id on retry. A goal it made that was since archived or trashed is not reused.", "goals:write"),
      audiences: ["user", "agent", "workflow", "mcp"] }))), "home", "search", "mainline"),
} as const;

const asGoal = (goalId: string): ActionSubject => ({ kind: GOAL, id: goalId });
const goalOf = (target: ActionSubject) => {
  if (target.kind !== GOAL) throw new ActionError("actions.input_invalid", "Attachment target must be a goal", { text_key: "goals.error.attach-to-goal" });
  return target.id;
};

/**
 * The parts' handlers, over Goals' own handlers as the platform runs them (`windowed`: each in the window Goals opens for it), so a part
 * may ask several of them in turn and wait between them. The parts open no window of their own.
 */
export function createGoalsAttachActionHandlers(windowed: readonly ActionHandlerBinding[], readGoalIds: () => string[]): ActionHandlerBinding[] {
  // Looked up when a part asks: a part over a handler that is not there is refused, the others still answer.
  const of = <I>(definition: ActionDefinition<I>) => (caller: ActionExecutionContext, input: I) => {
    const found = windowed.find(handler => handler.capability_id === definition.capability_id);
    if (!found) throw new ActionError("actions.definition_invalid", `Missing Goals handler for ${definition.capability_id}`, { text_key: "common.error.invalid" });
    return found.handle(caller, input);
  };
  const list = of(goalsInputActions.list), bind = of(goalsInputActions.bind), release = of(goalsInputActions.release);
  const artifactAdd = of(goalsArtifactInputActions.add), artifactPin = of(goalsArtifactInputActions.pin);
  const create = of(goalEntryActions.create), directoryItem = of(goalEntryActions.directoryItem);
  // The object itself as it follows its original; a fixed version of it (`ref`) is bound and taken off on the Goal's page, not here.
  const bindings = async (caller: ActionExecutionContext, subject: ActionSubject) => {
    const live: GoalBoundObject[] = [];
    let cursor: string | null = null;
    do {
      caller.signal?.throwIfAborted();
      const page = await list(caller, { subject, cursor }) as Page<GoalBoundObject>;
      for (const binding of page.items) if (!binding.ref) live.push(binding);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return live;
  };
  const targets = async (caller: ActionExecutionContext, subject: ActionSubject, first?: string): Promise<PlacementRelationResult> => {
    const ids = [...new Set((await bindings(caller, subject)).map(binding => binding.goal_id))];
    return { targets: (first ? [first, ...ids.filter(id => id !== first)] : ids).map(asGoal) };
  };
  return [
    bindActionHandler(goalsAttachActions.list, (input, caller) => targets(caller, input.subject)),
    bindActionHandler(goalsAttachActions.bind, async (input, caller) => {
      const goalId = goalOf(input.target);
      if (input.material_ref) {
        const title = input.read?.title.trim();
        await bind(caller, { goal_id: goalId, ref: input.material_ref, ...(title ? { title } : {}) });
        return { targets: [asGoal(goalId)] };
      }
      if (input.subject.kind === "artifact") {
        const reference = parseArtifactSubjectId(input.subject.id);
        if (!reference) throw new ActionError("actions.input_invalid", "Invalid artifact reference", { text_key: "common.error.invalid" });
        await artifactAdd(caller, { goal_id: goalId, reference });
        return { targets: [asGoal(goalId)] };
      }
      if (input.mode === "fixed") {
        await artifactPin(caller, { goal_id: goalId, subject: input.subject });
        return { targets: [asGoal(goalId)] };
      }
      // What the person read goes with it: its title names the input, its revision tells later whether the original changed.
      await bind(caller, { goal_id: goalId, subject: input.subject, title: input.read?.title.trim() || input.subject.id,
        ...(input.read?.revision ? { read_revision: input.read.revision } : {}) });
      return targets(caller, input.subject);
    }),
    bindActionHandler(goalsAttachActions.release, async (input, caller) => {
      const goalId = goalOf(input.target);
      for (const binding of (await bindings(caller, input.subject)).filter(one => one.goal_id === goalId)) {
        await release(caller, { goal_id: goalId, binding_id: binding.binding_id });
      }
      return targets(caller, input.subject);
    }),
    bindActionHandler(goalsAttachActions.candidates, async (input, caller) => {
      const current = new Set((await bindings(caller, input.subject)).map(binding => binding.goal_id));
      const goals = readGoalIds();
      return sdkPageByKey(goals.map(id => ({ subject: asGoal(id), current: current.has(id) })), input, 100,
        target => (target.current ? "0" : "1") + target.subject.id, pageCaller(caller), ["placement.candidates", input.subject.kind, input.subject.id]);
    }),
    bindActionHandler(goalsAttachActions.create, async (input, caller) => {
      // A promotion supplies a localized name for an untitled item. Every other name is the caller's, even with an empty source title.
      const { kind, id } = input.subject;
      const untitled = input.read !== undefined && input.read.title.trim() === "" && isSourcePromotion(caller, kind);
      const title = input.read?.title.trim() ?? "", excerpt = input.read?.excerpt?.trim() ?? "";
      const source = untitled ? input.name : title;
      // Compare the source and the requested words on retry, independent of translated labels and the reading revision.
      const intent: GoalObjectIntent = { subject: { kind, id }, name: untitled ? null : input.name, title, excerpt };
      const request = input.request_id === undefined ? [kind, id, intent.name] : [input.request_id];
      const goal = { [OBJECT_INTENT]: intent, title: input.name, outcome: excerpt || input.name, ...(source ? { why: uiText.text("goals.attach.source", { source }) } : {}),
        ...(personAsked(caller, kind) ? { source_kind: "web" as const } : {}) };
      // The same request makes the same Goal, unless the person has put that one away since: each key that answers with such a Goal is one earlier attempt.
      let made: CreateGoalIntentResult;
      for (let attempt = 1; ; attempt++) {
        made = await create(caller, { ...goal, idempotency_key: sha256Json(attempt > 1 ? [...request, attempt] : request) }) as CreateGoalIntentResult;
        if (!made.replayed || await directoryItem(caller, { goal_id: made.goal.goal_id })) break;
      }
      // The first call may have stopped before binding its input. Keep the label that named the original Goal.
      const goalId = made.goal.goal_id;
      const { binding } = await bind(caller, { goal_id: goalId, subject: input.subject, title: untitled ? made.goal.title : source || input.subject.id,
        ...(input.read?.revision ? { read_revision: input.read.revision } : {}) }) as { binding: GoalBoundObject };
      return { ...await targets(caller, input.subject, goalId), ...(made.replayed ? {} : { made: { goal_id: goalId, binding_ids: [binding.binding_id] } }) };
    }),
  ];
}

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
const takenBack = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, audiences: ["user", "agent"], plugin: false, result_subject: false } });
/** A link is written to the ledger and the version is read from its owner as the caller: both are asked of the caller's grants (see `usingServices`). */
const linking = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  usingServices({ ...definition, action: { ...definition.action, invalidates: [] } }, [CONTEXT_LEDGER_WRITE_PERMISSION, ARTIFACTS_READ_PERMISSION]);
const reading = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  usingServices(definition, [ARTIFACTS_READ_PERMISSION]);
const deliverable = object({ goal_id: text, reference, version: nullable({ type: "integer", minimum: 1 }), title: nullable(text), artifact_type_id: text, recorded_at: text, proposed: boolean, reason: nullable(text) });
/** One version can be linked to several Goals. */
const handedOver = { list: "items", id: ["goal_id", "reference.version_uuid"], title: "title" } as const;
type PinCandidate = { subject: { kind: string; id: string }; title: string };
const reason = { type: "string", minLength: 1, maxLength: 300 } as const;
const addInput = object({ goal_id: identifier, reference, reason }, ["goal_id", "reference"]);
const linkMade = object({ goal_id: identifier, reference, recorded_at: identifier });
type LinkMade = InferActionInput<typeof linkMade>;
const removeInput = object(linkMade.properties, ["goal_id", "reference"]);
/** Links taken off a goal, as the ledger held them: `cause` is its own word for why each was there. */
const linksEnded = object({ goal_id: identifier, links: { type: "array", minItems: 1, items: object({ role: { enum: ["output", "input"] }, proposed: boolean, reference, cause: identifier, recorded_at: identifier }) } });
type LinksEnded = InferActionInput<typeof linksEnded>;
const madeUndo = <Input, Output>(definition: ActionDefinition<Input, Output>, capability_id: string): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, undo: { capability_id, input: { goal_id: "made.goal_id", reference: "made.reference", recorded_at: "made.recorded_at" } } } });
const endedUndo = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, undo: { capability_id: "goals.links.restore", input: { goal_id: "ended.goal_id", links: "ended.links" } } } });
const pinInput = object({ goal_id: identifier, subject, reason }, ["goal_id", "subject"]);

/**
 * A Goal's deliverables are `goal.output` links in the context ledger, from the Goal to exact versions in the 成果库
 * (specs/artifact-positioning A5). Recording one neither copies nor changes the version; removing keeps it as history.
 * Only the person records deliverables; anyone else's call records a `goal.output.proposal` they confirm or turn down.
 */
export const goalsDeliverableActions = {
  add: madeUndo(linking(goalAction<{ deliverable: GoalDeliverable; replayed: boolean; made?: LinkMade }>()("goals.deliverables.add", "记下目标的交付物", "Link an artifact version as a deliverable without copying or editing it. The person can confirm a proposal or link the version directly. Other callers can propose the link with an optional reason. Repeating a proposal returns the existing record.", "local_write",
    addInput, object({ deliverable, replayed: boolean, made: linkMade }, ["deliverable", "replayed"]))), "goals.deliverables.remove"),
  remove: endedUndo(linking(goalAction<{ removed: boolean; ended?: LinksEnded }>()("goals.deliverables.remove", "移除目标的交付物", "Only the person can unlink a confirmed deliverable or decline a proposal. Other callers may only withdraw their own pending proposals. The artifact is kept.", "local_write",
    removeInput, object({ removed: boolean, ended: linksEnded }, ["removed"])))),
  /** Takes back a removal of either kind of link. */
  restore: takenBack(linking(goalAction<{ restored: number }>()("goals.links.restore", "撤销移除目标的成果关联", "Put back artifact links that goals.deliverables.remove or goals.artifact_inputs.remove took off, using the ended value it returned. Refused when any was linked again since.", "local_write",
    linksEnded, object({ restored: { type: "integer", minimum: 0 } })))),
  list: reading(withResultItems(goalAction<Page<GoalDeliverable>>()("goals.deliverables.list", "目标的交付物", "Lists confirmed artifact deliverables and pending proposals for a goal.", "query", goalPage, pageSchema(deliverable)), handedOver)),
  pin: linking(goalAction<{ deliverable: GoalDeliverable; replayed: boolean }>()("goals.deliverables.pin", "固定并交付", "Ask the owner to pin the current material and link the returned version as a goal deliverable. The owner may reuse a matching version. The source stays editable. Other callers propose the link for the person's confirmation.", "local_write",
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
  add: madeUndo(linking(goalAction<{ input: GoalDeliverable; replayed: boolean; made?: LinkMade }>()("goals.artifact_inputs.add", "把成果作为目标的输入", "Link an artifact version as input without copying or editing it. The person can confirm a proposal or link the version directly. Other callers can propose the link with an optional reason. Repeating a proposal returns the existing record.", "local_write",
    addInput, object({ input: deliverable, replayed: boolean, made: linkMade }, ["input", "replayed"]))), "goals.artifact_inputs.remove"),
  remove: endedUndo(linking(goalAction<{ removed: boolean; ended?: LinksEnded }>()("goals.artifact_inputs.remove", "移除目标的成果输入", "Only the person can unlink a confirmed artifact input or decline a proposal. Other callers may only withdraw their own pending proposals. The artifact is kept.", "local_write",
    removeInput, object({ removed: boolean, ended: linksEnded }, ["removed"])))),
  list: reading(withResultItems(goalAction<Page<GoalDeliverable>>()("goals.artifact_inputs.list", "目标的成果输入", "Lists confirmed artifact inputs and pending proposals for a goal.", "query", goalPage, pageSchema(deliverable)), handedOver)),
  /** 「固定这一版」 when a Goal takes an object as input (one entry for both kinds, artifact-positioning 五.1). */
  pin: linking(goalAction<{ input: GoalDeliverable; replayed: boolean }>()("goals.artifact_inputs.pin", "固定这一版作为输入", "Ask the owner to pin the current material and link the returned version as a goal input. The owner may reuse a matching version. The source stays editable. Other callers propose the link for the person's confirmation.", "local_write",
    pinInput, object({ input: deliverable, replayed: boolean }))),
} as const;

/** What the 成果库 says of one version, as far as a deliverable shows it. */
export interface GoalArtifactHeader { version: number; title: string; artifact_type_id: string; availability: string; lifecycle_state: string }

export interface GoalDeliverablePorts {
  invalidate(target: PluginInvalidateTarget): void;
  /** Inside a write window: what a goal takes or delivers changed, which is in no journal (`GoalChanges`). */
  changed(goalId: string): void;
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
  /** The titles of a list. One the caller may not read stands in it without its title, and the rest is as it is. */
  const listed = async (caller: ActionExecutionContext, references: readonly ArtifactReference[]): Promise<Headers> => headersOf(caller, references, error => {
    if (actionErrorKind(error) !== "forbidden") throw error;
    return null;
  });
  const headersOf = async (caller: ActionExecutionContext, references: readonly ArtifactReference[], refused: (error: unknown) => null = error => { throw error; }): Promise<Headers> => new Map(await Promise.all(
    [...new Map(references.map(reference => [artifactSubjectId(reference), reference])).values()].map(async reference => [artifactSubjectId(reference), await ports.readArtifact(caller, reference).catch(refused)] as const)));
  /** Writes links of one goal in one window. Where that changed something, the goal is told with the write, and the page reads it again. */
  const writeLinks = async <T>(caller: ActionExecutionContext, goalId: string, body: () => T, did: (value: T) => boolean): Promise<T> => {
    const value = await ports.write(caller, () => { requireGoal(goalId); const done = body(); if (did(done)) ports.changed(goalId); return done; });
    if (!did(value)) return value;
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    ports.invalidate({ topics: ["view:stage"], subjects: [{ kind: "goal", id: goalId }], objects: "same" });
    return value;
  };
  const refOf = (edge: ContextEdge): ArtifactReference => ({ version_uuid: edge.target.id });
  const edgeKey = (type: string, goalId: string, ref: ArtifactReference) => `${type}:${goalId}:${artifactSubjectId(ref)}`;
  const links = <R>(role: LinkRole, result: (item: GoalDeliverable, replayed: boolean, made?: LinkMade) => R) => {
    const keyOf = (goalId: string, ref: ArtifactReference, type = role.type) => edgeKey(type, goalId, ref);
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
      if (!isUsableVersion(artifact)) throw new ActionError(`${role.code}_unavailable`, "Artifact version is archived or unavailable",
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
      // Confirming a proposal settles what someone asked, and is not offered back.
      return result(view(edge, headers)!, false, type === role.type && proposal ? undefined : { goal_id: goalId, reference: ref, recorded_at: edge.recorded_at });
    };
    /** `recordedAt` takes back one link: what stands there now under another time was made or confirmed since, and stays. */
    const remove = (caller: ActionCallContext, goalId: string, ref: ArtifactReference, recordedAt?: string) => {
      const at = access(caller), linked = active(at, keyOf(goalId, ref)), proposal = active(at, keyOf(goalId, ref, role.proposal));
      if (recordedAt !== undefined && [linked, proposal].some(edge => edge && edge.recorded_at !== recordedAt)) throw undoChanged();
      // Others withdraw their proposals; only the person takes back a confirmed link or turns a proposal down.
      if (!isDirectGoalHuman(caller) && proposal && proposal.actor_id !== at.actor_id) {
        throw new ActionError("actions.forbidden", "Only the proposer or a direct user may withdraw this proposal", { text_key: "goals.error.proposal-owner" });
      }
      if (!isDirectGoalHuman(caller) && linked && !proposal) throw new ActionError(`${role.code}_confirmed`, "Only a direct user action may remove a confirmed artifact link",
        { text_key: role === OUTPUT_ROLE ? "goals.error.deliverable-confirmed" : "goals.error.input-confirmed" });
      const ended = [isDirectGoalHuman(caller) ? linked : null, proposal].filter((edge): edge is ContextEdge => edge !== null)
        .filter(edge => ports.ledger.commands.remove(at, edge.key, edge.type === role.type ? `${role.code}_removed` : `${role.code}_declined`));
      return ended.length ? { removed: true, ended: { goal_id: goalId, links: ended.map(edge => ({ role: role === OUTPUT_ROLE ? "output" as const : "input" as const,
        proposed: edge.type === role.proposal, reference: refOf(edge), cause: edge.cause, recorded_at: edge.recorded_at })) } } : { removed: false };
    };
    const list = async (caller: ActionExecutionContext, request: GoalPageRequest): Promise<Page<GoalDeliverable>> => {
      const page = ports.read(() => {
        requireGoal(request.goal_id);
        const at = access(caller);
        const edges = [role.type, role.proposal].flatMap(type => ports.ledger.query.list(at, { type, source: goalRef(request.goal_id, at.scope) }));
        return pageByKey(edges.filter(edge => edge.state === "active" && shown(edge)), request, edge => JSON.stringify([edge.type === role.type ? 0 : 1, edge.key]));
      });
      const headers = await listed(caller, page.items.map(refOf));
      return { items: page.items.map(edge => view(edge, headers)!), next_cursor: page.next_cursor };
    };
    return { record, remove, list };
  };
  const outputs = links(OUTPUT_ROLE, (deliverable, replayed, made) => ({ deliverable, replayed, ...(made ? { made } : {}) }));
  const inputs = links(INPUT_ROLE, (input, replayed, made) => ({ input, replayed, ...(made ? { made } : {}) }));
  const bindLinks = <R extends { replayed: boolean }>(
    actions: Pick<typeof goalsDeliverableActions, "remove" | "list"> & { add: ActionDefinition<InferActionInput<typeof addInput>, R> },
    role: ReturnType<typeof links<R>>,
  ): ActionHandlerBinding[] => [
    bindActionHandler(actions.add, async (value, caller) => {
      ports.read(() => requireGoal(value.goal_id));
      const headers = await headersOf(caller, [value.reference]);
      return writeLinks(caller, value.goal_id, () => role.record(caller, value.goal_id, value.reference, value.reason, headers), ({ replayed }) => !replayed);
    }),
    bindActionHandler(actions.remove, (value, caller) =>
      writeLinks(caller, value.goal_id, () => role.remove(caller, value.goal_id, value.reference, value.recorded_at), ({ removed }) => removed)),
    bindActionHandler(actions.list, (input, caller) => role.list(caller, input)),
  ];
  /** Fixing goes through the owner of the object (it may wait), and the link is written after, once the caller is still allowed to. */
  const bindPin = <R extends { replayed: boolean }>(action: ActionDefinition<InferActionInput<typeof pinInput>, R>,
    role: ReturnType<typeof links<R>>): ActionHandlerBinding => bindActionHandler(action, async (value, caller) => {
    ports.read(() => requireGoal(value.goal_id));
    const reference = await ports.pin(caller, value.subject);
    const headers = await headersOf(caller, [reference]);
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    return writeLinks(caller, value.goal_id, () => role.record(caller, value.goal_id, reference, value.reason, headers), ({ replayed }) => !replayed);
  });
  return [
    ...bindLinks(goalsDeliverableActions, outputs),
    ...bindLinks(goalsArtifactInputActions, inputs),
    bindActionHandler(goalsDeliverableActions.restore, async ({ goal_id, links: ended }, caller) => {
      await writeLinks(caller, goal_id, () => {
        const at = access(caller), roles = ended.map(link => ({ link, role: link.role === "output" ? OUTPUT_ROLE : INPUT_ROLE }));
        // A confirmed link is the person's word; an AI putting one back by itself cannot give it.
        if (!isDirectGoalHuman(caller) && ended.some(link => !link.proposed)) throw new ActionError("actions.forbidden", "Only a direct user action may put back a confirmed artifact link", { text_key: "goals.error.input-person-only" });
        if (roles.some(({ link, role }) => [role.type, role.proposal].some(type => active(at, edgeKey(type, goal_id, link.reference))))) throw undoChanged();
        for (const { link, role } of roles) {
          const type = link.proposed ? role.proposal : role.type;
          ports.ledger.commands.put(at, { key: edgeKey(type, goal_id, link.reference), type, cause: link.cause, source: goalRef(goal_id, at.scope),
            target: { module: "artifacts", id: link.reference.version_uuid, version: null, scope: at.scope }, recorded_at: link.recorded_at });
        }
      }, () => ended.length > 0);
      return { restored: ended.length };
    }),
    bindPin(goalsDeliverableActions.pin, outputs),
    bindPin(goalsArtifactInputActions.pin, inputs),
    bindActionHandler(goalsDeliverableActions.candidates, async (value, caller) => {
      ports.read(() => requireGoal(value.goal_id));
      const kinds = await ports.pinnableKinds(caller);
      return ports.boundObjects(value, new Set(kinds), caller.signal);
    }),
  ];
}
