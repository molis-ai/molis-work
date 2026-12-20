/**
 * What a station of a workflow is, against the caller's own directory: the actions a step can run and the mapping that fills them, a station
 * resolved to what it is now, the content of a step read back, and an action step run with the handoff mapped into its fields.
 * `createWorkflowsActionHandlers` binds these to the actions; they hold no state of their own.
 */
import { declaredUndo, isIrreversible, presentActionResult, type ActionError, type ActionExecutionContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { activeUiLocale, say, tryUiText, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isActionStation, mapActionInput, type WorkflowActionStep, type WorkflowArrival, type WorkflowInstance, type WorkflowStepItem, type WorkflowPayload, type WorkflowStation } from "./model.js";
import type { WorkflowsStore } from "./store.js";
import type { WorkflowContentPorts, WorkflowsActionPorts } from "./actions.js";
import { withPending } from "./continuation.js";
import { refusalReason, workflowsErrors } from "./error.js";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";

export type Pending = NonNullable<WorkflowInstance["steps"][number]["pending"]>;
/** What a step needs of the handler that runs it: its project, and the one write the handler makes (authority is checked again inside it). */
export interface RunScope {
  readonly projectId: string;
  commit<T>(caller: ActionExecutionContext, run: (store: WorkflowsStore) => T): Promise<T>;
}

/** One input field of a candidate action, as the mapping editor shows it. */
interface WorkflowActionField { readonly name: string; readonly type: string; readonly required: boolean; readonly title?: string; readonly enum?: readonly (string | number | boolean)[] }
/** A registered command a workflow step can run: grouped by provider, filled by mapping. */
export interface WorkflowActionChoice {
  readonly ref: { readonly capability_id: string; readonly provider_id: string };
  readonly title: string;
  readonly description: string;
  readonly group: string;
  readonly fields: readonly WorkflowActionField[];
  readonly available: boolean;
  readonly reason?: string;
}

const MAPPABLE = new Set(["string", "number", "integer", "boolean"]);
function fieldsOf(view: ActionView): WorkflowActionField[] | null {
  const schema = view.action.input_schema as { type?: unknown; properties?: Record<string, { type?: unknown; enum?: unknown[]; title?: unknown; description?: unknown }>; required?: unknown };
  if (schema.type !== "object" || !schema.properties) return null;
  const required = Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string") : [];
  const fields = Object.entries(schema.properties).map(([name, property]) => {
    const type = Array.isArray(property?.type) ? String(property.type.find(item => item !== "null") ?? "") : String(property?.type ?? (property?.enum ? "string" : ""));
    return { name, type, required: required.includes(name), ...(typeof property?.title === "string" || typeof property?.description === "string" ? { title: cutCharacters(String(typeof property.title === "string" ? property.title : property.description), 120) } : {}),
      ...(Array.isArray(property?.enum) ? { enum: property.enum.filter((value): value is string | number | boolean => ["string", "number", "boolean"].includes(typeof value)) } : {}) };
  });
  // A step fills flat fields; a required object or list cannot be mapped from handed-over text.
  return fields.some(field => field.required && !MAPPABLE.has(field.type)) ? null : fields;
}

/** Commands that accept flat input and are offered to workflows: the directory, not a Host list, decides what can be a step. */
export function workflowActionChoices(directory: readonly ActionView[]): WorkflowActionChoice[] {
  return directory.flatMap(view => {
    if (view.operation !== "command" || view.action.kind === "judgment" || !view.action.audiences.includes("workflow") || view.action.workflow_content
      || view.capability_id.startsWith("workflows.")) return [];
    const fields = fieldsOf(view);
    if (!fields) return [];
    return [{ ref: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, title: view.action.title,
      description: view.action.description, group: view.provider.title, fields, available: view.availability.available,
      ...(view.availability.available ? {} : { reason: refusalReason(view.availability, "workflows.step.action-unavailable") }) }];
  });
}

/** An untitled step stores the capability id. Use the current title when available and keep that id out of refusals. */
function actionLabel(step: WorkflowActionStep, choice?: WorkflowActionChoice): string {
  return step.title === step.ref.capability_id ? choice?.title ?? tryUiText("workflows.station.action") ?? "" : step.title;
}

/** Why a saved mapping no longer fits the action's current contract, or null when it does. */
function actionMappingProblem(action: string, mapping: WorkflowActionStep["mapping"], fields: readonly WorkflowActionField[]): ActionError | null {
  for (const field of fields) if (field.required && !mapping[field.name]) return workflowsErrors.not_ready("Required action field is unmapped",
    { key: "workflows.error.action-field-required", args: { action, field: field.title ?? field.name } });
  for (const [name, source] of Object.entries(mapping)) {
    const field = fields.find(item => item.name === name);
    const args = { action, field: field?.title ?? name };
    if (!field) return workflowsErrors.not_ready("Mapped action field no longer exists", { key: "workflows.error.action-field-removed", args });
    if (!MAPPABLE.has(field.type)) return workflowsErrors.not_ready("Unsupported action field type", { key: "workflows.error.action-field-unsupported", args });
    if ("from" in source) {
      if (field.type !== "string" || field.enum) return workflowsErrors.not_ready("Action field requires a fixed value", { key: "workflows.error.action-field-fixed", args });
      continue;
    }
    const value = source.value;
    const typed = field.type === "string" ? typeof value === "string" : field.type === "boolean" ? typeof value === "boolean"
      : typeof value === "number" && (field.type === "number" || Number.isInteger(value));
    if (!typed) return workflowsErrors.not_ready("Wrong type for fixed action input", { key: "workflows.error.action-field-type", args });
    if (field.enum && !field.enum.includes(value)) return workflowsErrors.not_ready("Fixed action input is outside the allowed choices", { key: "workflows.error.action-field-choice", args });
  }
  return null;
}

/** Other actions as this caller reaches them through the workflow: the directory is read once per call; every invocation is still checked by the kernel. */
export function reachFor(ports: Pick<WorkflowsActionPorts, "actions">, caller: ActionExecutionContext) {
  const reach = ports.actions(caller);
  let views: Promise<readonly ActionView[]> | undefined;
  const all = () => views ??= reach.discover();
  return {
    all,
    find: async (ref: ActionReference) => (await all()).find(row => row.capability_id === ref.capability_id && row.provider.provider_id === ref.provider_id),
    invoke: (ref: ActionReference & { provider_id: string }, input: unknown) => reach.invoke(ref, input),
    check: (ref: ActionReference & { provider_id: string }, input: unknown) => reach.check(ref, input),
  };
}
export type Reach = ReturnType<typeof reachFor>;

/** What a workflow says at an irreversible step until per-step approval (“执行前先问”) lands (User 2026-12-03 “先全部停用”, C-08). */
function workflowIrreversibleStepRefusal(effect: ActionView["action"]["effect"], action: string): ActionError | undefined {
  if (effect === "destructive") return workflowsErrors.unavailable("Workflows cannot automate a destructive action", { key: "workflows.error.action-delete", args: { action } });
  if (effect === "external_send") return workflowsErrors.unavailable("Workflows cannot automate an external send", { key: "workflows.error.action-send", args: { action } });
}

/** An action step resolves against the caller's own directory; its mapping must still fit the action's contract. */
export async function resolveAction(reach: Reach, station: WorkflowStation & { action: WorkflowActionStep }): Promise<WorkflowActionChoice> {
  const ref = station.action.ref;
  const view = await reach.find(ref);
  const choice = view && workflowActionChoices([view])[0];
  const action = actionLabel(station.action, choice);
  if (!choice) throw workflowsErrors.unavailable("Saved action no longer accepts workflow calls", { key: "workflows.error.action-gone", args: { action } });
  const stops = workflowIrreversibleStepRefusal(view.action.effect, action);
  if (stops) throw stops;
  if (!choice.available) throw workflowsErrors.unavailable("Workflow action is unavailable", { key: "workflows.error.action-unavailable", args: { action } });
  const problem = actionMappingProblem(action, station.action.mapping, choice.fields);
  if (problem) throw problem;
  return choice;
}
export async function resolveStation(reach: Reach, content: WorkflowContentPorts, station: WorkflowStation) {
  return isActionStation(station) ? (await resolveAction(reach, station), station) : content.resolveStation(station);
}

export async function labelOf(content: WorkflowContentPorts, plugin: string): Promise<string | undefined> {
  const station = (await content.stations()).find(item => item.plugin === plugin || item.plugin_uuid === plugin);
  if (!station) return undefined;
  const titleText = station.provider?.title_text;
  if (!titleText || !activeUiLocale()) return station.label;
  const localized = say.text(titleText);
  return localized === UI_TEXT_UNAVAILABLE ? station.label : localized;
}

/** The content a step holds, read through its own station; an action step hands on what it received. */
export async function readStep(content: WorkflowContentPorts, current: WorkflowInstance, index: number): Promise<WorkflowPayload> {
  // An action step hands on what it received; the action's result stays in its record.
  if (isActionStation(current.chain.stations[index]!)) {
    const payload = current.steps[index]?.payload;
    if (!payload) throw workflowsErrors.invalid("Action step has no handoff payload", { key: "workflows.error.step-empty" });
    return payload;
  }
  const item = current.steps[index]?.item;
  if (!item) throw workflowsErrors.invalid("Workflow step has no item", { key: "workflows.error.step-empty" });
  try { return await content.read(item, current.chain.stations[index]!.content); }
  catch (error) {
    if (error instanceof Error && "code" in error) throw error;
    const station = await labelOf(content, item.plugin);
    throw workflowsErrors.missing("Workflow item is unreadable", station
      ? { key: "workflows.error.item-unreadable", args: { station } } : { key: "workflows.error.step-unreadable" });
  }
}

/**
 * Runs an action step with the fixed handoff mapped into its fields. Actions carry no delivery key, so a run whose result
 * was never confirmed is not repeated unless the person says so; the attempt is recorded before the call.
 */
export async function runActionStep(scope: RunScope, caller: ActionExecutionContext, reach: Reach, current: WorkflowInstance, from: number, pending: Pending, target: WorkflowStation & { action: WorkflowActionStep },
  retry: boolean): Promise<{ instance: WorkflowInstance; arrived: WorkflowStepItem; arrival: WorkflowArrival }> {
  if (pending.attempted_at && !retry) {
    const args = { action: actionLabel(target.action), place: target.action.group ?? tryUiText("workflows.run.the-plugin") ?? "" };
    // What the action said stays with the attempt for developers and the model; the person is told only that it reported an error.
    throw workflowsErrors.uncertain("Previous action outcome is unconfirmed", { key: pending.attempt_error ? "workflows.error.action-failed" : "workflows.error.action-unconfirmed", args });
  }
  const choice = await resolveAction(reach, target);
  const mapped = mapActionInput(target.action, pending.output);
  const view = (await reach.find(choice.ref))!;
  // The target's own refusal of this input comes before an attempt is recorded, so a bad mapping is fixed and run again without a retry.
  await reach.check(choice.ref, mapped);
  const attempt: Pending = { ...pending, attempted_at: new Date().toISOString() };
  const instance = await scope.commit(caller, store => store.saveInstance(current, withPending(current, from, attempt)));
  let result: unknown;
  try { result = await reach.invoke(choice.ref, mapped); }
  catch (error) {
    // A provider may write before propagating a downstream authorization/validation error.
    // Once invoked, no error code proves that nothing happened: only an explicit retry may resend.
    const settled = { ...attempt, attempt_error: cutCharacters(error instanceof Error ? error.message : String(error), 400) };
    await caller.beforeEffect();
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    await scope.commit(caller, store => store.saveInstance(instance, withPending(instance, from, settled))).catch(() => undefined);
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    throw error;
  }
  const presentation = presentActionResult(view.action.result_view, result, scope.projectId);
  // The undo is offered only when its command is in this caller's directory and can run now, and a workflow may run it (not a deletion or
  // a send: the kernel refuses those to a workflow); running it is checked again then.
  const declared = declaredUndo(view, result);
  const command = declared ? await reach.find(declared.reference) : undefined;
  const undo = declared && command?.availability.available && !isIrreversible(command.action.effect) ? declared : null;
  return { instance, arrived: { plugin: "action", item_id: `${choice.ref.capability_id}:${attempt.key}`, title: target.action.title },
    arrival: { payload: attempt.output, result: result ?? null, ...(presentation ? { result_presentation: presentation } : {}), ...(undo ? { undo } : {}) } };
}
