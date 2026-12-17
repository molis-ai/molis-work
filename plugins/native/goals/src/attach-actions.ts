import { pageCaller, pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parseArtifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, bindActionHandler, definePlacementRelationAction, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding,
  type ActionSubject, type PlacementRelationResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACTS_READ_PERMISSION, CONTEXT_LEDGER_WRITE_PERMISSION, usingServices } from "./action-contract.js";
import { goalEntryActions } from "./contract/goal-actions.js";
import { goalsArtifactInputActions } from "./deliverable-actions.js";
import { goalsInputActions, type GoalBoundObject } from "./input-actions.js";

/** The relation placement keeps for the person between any object and a Goal (「挂到…」, PG-032). */
export const GOALS_ATTACH_RELATION = "goal";
const GOAL = "goal";

/** Every Goals write is authored by a Session when a Runtime makes it, as `goalAction` says for Goals' own commands. */
const authored = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, authorship: "session" } });
/** The person attaches; agents use Goals' own actions. Any object the person can read may be attached (no kinds). */
const part = (title: string, description: string, permission: "goals:read" | "goals:write") =>
  ({ kinds: [], title, description, permissions: [permission], audiences: ["user"] as const });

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
  create: affectsGoalSlices(authored(definePlacementRelationAction(GOALS_ATTACH_RELATION, "create", "goals.attach.create", 
    part("建成目标", "Creates a new goal with this item attached as input, using its opening text as the initial outcome when provided.", "goals:write"))), "home", "search", "mainline"),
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
  const create = of(goalEntryActions.create);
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
      return pageByKey(goals.map(id => ({ subject: asGoal(id), current: current.has(id) })), input, 100,
        target => (target.current ? "0" : "1") + target.subject.id, pageCaller(caller), ["placement.candidates", input.subject.kind, input.subject.id]);
    }),
    bindActionHandler(goalsAttachActions.create, async (input, caller) => {
      // The start of the content becomes the Goal's outcome; where it came from is its why. The same request makes the same Goal.
      const source = input.read?.title.trim();
      const made = await create(caller, { title: input.name, outcome: input.read?.excerpt?.trim() || input.name,
        ...(source ? { why: uiText.text("goals.attach.source", { source }) } : {}), source_kind: "web",
        idempotency_key: createHash("sha256").update(JSON.stringify(input.request_id === undefined
          ? [input.subject.kind, input.subject.id, input.name] : [input.request_id])).digest("hex") }) as { goal: { goal_id: string } };
      await bind(caller, { goal_id: made.goal.goal_id, subject: input.subject, title: source || input.subject.id,
        ...(input.read?.revision ? { read_revision: input.read.revision } : {}) });
      return targets(caller, input.subject, made.goal.goal_id);
    }),
  ];
}
