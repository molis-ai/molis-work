import { collectPages } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, say, tryUiText, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import {
  declaredUndo, isIrreversible, presentActionResult,
  ActionError,
  type ActionAvailability, type ActionDefinition, type ActionError as ActionErrorType, type ActionExecutionContext,
  type ActionReference, type ActionView, type BoundActionClient, type WorkflowContentBinding,
  type WorkflowContentRole, type WorkflowItemRef, type WorkflowPayload, type WorkflowStartItem,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import { BRIEF_PRESET, usesBriefPreset } from "./template-fields.js";
import {
  advanceInstance, aiHandoffPrompt, applyFunctionRule, asCodedError, handoffKey, holdInstance,
  isActionStation, linkRefusal, mapActionInput, nextUpdatedAt, refusalReason, workflowsErrors, WORKFLOWS_PLUGIN_ID,
  type ContinueInput, type WorkflowActionStep, type WorkflowArrival, type WorkflowChain, type WorkflowHandoff,
  type WorkflowHandoffFlags, type WorkflowInstance, type WorkflowLink, type WorkflowStation,
  type WorkflowStationInfo, type WorkflowStepItem, type WorkflowVerdict,
} from "./model.js";
import { recordStoppedDelivery, type WorkflowsStore, type WorkflowsStores } from "./store.js";

/** Cross-plugin content, bound per call to the caller's own authority. */
export interface WorkflowContentPorts {
  stations(): Promise<readonly WorkflowStationInfo[]>;
  resolveStation(station: WorkflowChain["stations"][number]): Promise<WorkflowChain["stations"][number]>;
  listStartItems(plugin: string, signal: AbortSignal): Promise<readonly WorkflowStartItem[]>;
  createBlank(plugin: string, title: string, content?: WorkflowContentBinding): Promise<WorkflowStepItem>;
  read(item: WorkflowStepItem, content?: WorkflowContentBinding): Promise<WorkflowPayload>;
  /** Receivers return the same item for the same request id: a workflow's is the one for an instance and a step (`workflowRequestId`). */
  receive(plugin: string, payload: WorkflowPayload, requestId: string, content?: WorkflowContentBinding): Promise<WorkflowStepItem>;
}

/** Other registered actions, reached as the call's original caller (a step's action, a judgment rule on a link). */
export interface WorkflowActionReach {
  discover(): Promise<readonly ActionView[]>;
  invoke(reference: ActionReference & { provider_id: string }, input: unknown): Promise<unknown>;
  /** Refuses as `invoke` would (a target this caller cannot reach, an input its schema rejects) without running the target or logging a call. */
  check(reference: ActionReference & { provider_id: string }, input: unknown): Promise<void>;
}

/** Reports this plugin's own facts through `observation.report@1`; a report that is refused or lost never changes the step. */
export type WorkflowStepReport = (fact: ObservationFactInput) => Promise<void>;

type Pending = NonNullable<WorkflowInstance["steps"][number]["pending"]>;
type StepOutcome = "succeeded" | "failed" | "refused";
interface StepMore { readonly verdict?: WorkflowVerdict; readonly retry?: boolean; readonly error?: string }

/** What a step needs of the handler that runs it: its project, and the one write the handler makes (authority is checked again inside it). */
export interface RunScope {
  readonly projectId: string;
  commit<T>(caller: ActionExecutionContext, run: (store: WorkflowsStore) => T): Promise<T>;
}

/** What preparing a handoff needs besides the write: whether the text model is usable, and the model call itself. */
export interface HandoffScope extends RunScope {
  readonly ports: {
    textModel(): ActionAvailability;
    complete?(prompt: PromptCall, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch(): void | Promise<void> }): Promise<PluginModelResult>;
  };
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

/** A published Choice rule a link can use to decide whether content goes on. */
export interface WorkflowJudgmentChoice {
  readonly ref: { readonly capability_id: string; readonly provider_id: string };
  readonly title: string;
  readonly description: string;
  readonly choices: readonly string[];
  readonly available: boolean;
  readonly reason?: string;
}

/** The roles a step hands content through. What a station does for its tables, and handing out single pictures, are not among them. */
export type HandoffRole = Exclude<WorkflowContentRole, "append" | "summary" | "pictures">;
const ROLE_KEYS: Record<HandoffRole, string> = {
  list: "workflows.content-client.role-list",
  read: "workflows.content-client.role-read",
  receive: "workflows.content-client.role-receive",
  create: "workflows.content-client.role-create",
};
const roleLabel = (role: HandoffRole) => tryUiText(ROLE_KEYS[role]) ?? role;

// A station that declares it only starts a run (`receives: false`) has no receive; where it may stand is the chain's rule.
const requiredFor = (views: readonly ActionView[]): readonly HandoffRole[] =>
  views.some(view => view.action.workflow_content!.receives === false) ? ["list", "read"] : ["list", "read", "receive"];
const stationKey = (view: ActionView) => `${view.provider.provider_id}\0${view.action.workflow_content!.id}`;
const actionDefinition = (view: ActionView): ActionDefinition => ({ ...view, provider_id: view.provider.provider_id });

/**
 * The request id of one handoff: this instance's delivery at this step. A retry after a crash and a second concurrent advance send the
 * same id, so a receiver makes one object for it. "Instance" and "step" are the workflow's own words; a receiver only sees the id.
 */
const workflowRequestId = (instanceId: string, step: number): string => `workflow:${instanceId}:${step}`;

/** The consumer understands the content protocol, never a provider's plugin ID or implementation. */
export function createWorkflowContentPorts(actions: BoundActionClient): WorkflowContentPorts {
  // These ports live for one action call (the caller's scoped authority), so the directory is read once per call, like
  // `reachFor` does for action steps; a list of N workflows no longer re-discovers every capability for each station.
  // Every invocation is still checked by the kernel, and a failed read is not kept.
  let views: Promise<readonly ActionView[]> | undefined;
  const directory = () => views ??= actions.discover()
    .then(all => all.filter(view => view.action.workflow_content?.protocol === 1 && Object.hasOwn(ROLE_KEYS, view.action.workflow_content.role)))
    .catch(error => { views = undefined; throw error; });
  const group = (all: readonly ActionView[]) => {
    const groups = new Map<string, ActionView[]>();
    for (const view of all) groups.set(stationKey(view), [...(groups.get(stationKey(view)) ?? []), view]);
    return [...groups.values()];
  };
  const bindingFor = (entries: readonly ActionView[]): WorkflowContentBinding => {
    const roles: Partial<Record<HandoffRole, ActionView>> = {};
    for (const view of entries) {
      const role = view.action.workflow_content!.role as HandoffRole;
      // A single role must resolve to one action on this provider.
      if (roles[role]) throw workflowsErrors.ambiguous("Multiple actions serve the same station role", { key: "workflows.content-client.multiple-actions" });
      roles[role] = view;
    }
    for (const role of requiredFor(entries)) if (!roles[role]) throw workflowsErrors.unavailable("Required station role is not authorized",
      { key: "workflows.content-client.missing-role", args: { role: roleLabel(role) } });
    return { provider_id: entries[0]!.provider.provider_id,
      actions: Object.fromEntries(Object.entries(roles).map(([role, view]) => [role, { capability_id: view.capability_id }])) };
  };
  const stationViews = (all: readonly ActionView[], plugin: string): ActionView[] => {
    const byId = all.filter(view => view.action.workflow_content!.id === plugin);
    return byId.length ? byId : all.filter(view => view.provider.plugin_id === plugin);
  };
  const resolve = async (plugin: string, saved?: WorkflowContentBinding): Promise<WorkflowContentBinding> => {
    const all = await directory();
    const matching = stationViews(all, plugin);
    if (saved) {
      const station = matching.filter(view => view.provider.provider_id === saved.provider_id);
      for (const role of requiredFor(station)) if (!saved.actions[role]) throw workflowsErrors.unavailable("Saved station lacks a required role",
        { key: "workflows.content-client.saved-missing-role", args: { role: roleLabel(role) } });
      for (const [role, ref] of Object.entries(saved.actions)) {
        const view = matching.find(view => view.provider.provider_id === saved.provider_id && view.capability_id === ref.capability_id
          && view.action.workflow_content!.role === role);
        if (!view) throw workflowsErrors.unavailable("Saved station action not found",
          { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role as HandoffRole) } });
        // Optional blank creation does not disable existing content handoffs.
        if (role !== "create" && !view.availability.available) throw workflowsErrors.unavailable("Saved station action is unavailable",
          { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role as HandoffRole) } });
      }
      return saved;
    }
    const matches = group(matching);
    if (!matches.length) throw workflowsErrors.unavailable("No authorized station provider found", { key: "workflows.content-client.plugin-unauthorized" });
    if (matches.length !== 1) throw workflowsErrors.ambiguous("Multiple providers match the station", { key: "workflows.content-client.duplicate-station" });
    return resolve(plugin, bindingFor(matches[0]!));
  };
  const invoke = async <T>(plugin: string, role: HandoffRole, input: unknown, binding?: WorkflowContentBinding): Promise<T> => {
    const saved = await resolve(plugin, binding);
    const ref = saved.actions[role];
    if (!ref) throw workflowsErrors.unavailable("Station does not support the requested role",
      { key: role === "receive" ? "workflows.content-client.first-only" : "workflows.content-client.no-blank-start" });
    const view = (await directory()).find(view => view.provider.provider_id === saved.provider_id && view.capability_id === ref.capability_id);
    if (!view) throw workflowsErrors.unavailable("Station action disappeared before invocation",
      { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role) } });
    const result = await actions.invoke(actionDefinition(view), input);
    if (role === "create" || role === "receive") {
      // The station's object is of the kind it declares; anything else is not this station's.
      const made = result as WorkflowItemRef;
      if (made.subject.kind !== view.action.subject_kinds[0]) throw workflowsErrors.invalid_result("Station returned an unexpected subject kind", { key: "common.error.invalid" });
      const pluginUuid = view.provider.plugin_id;
      return { plugin, ...(pluginUuid ? { plugin_uuid: pluginUuid } : {}), item_id: made.subject.id, title: made.title } satisfies WorkflowStepItem as T;
    }
    return result as T;
  };
  return {
    stations: async () => {
      const groups = group(await directory());
      return groups.map(entries => {
        const { action, provider } = entries[0]!;
        const station = action.workflow_content!;
        const info: WorkflowStationInfo = { plugin: station.id, ...(provider.plugin_id ? { plugin_uuid: provider.plugin_id } : {}), label: station.title, icon: station.icon, supported: true,
          provider: { kind: provider.kind, provider_id: provider.provider_id, ...(provider.plugin_id && { plugin_id: provider.plugin_id }),
            ...(provider.title_text && { title_text: provider.title_text }) },
          can_start_blank: entries.some(view => view.action.workflow_content!.role === "create" && view.availability.available),
          receives: !entries.some(view => view.action.workflow_content!.receives === false) };
        try {
          if (groups.filter(other => other[0]!.action.workflow_content!.id === station.id).length > 1) throw workflowsErrors.ambiguous("Duplicate workflow station", { key: "workflows.content-client.duplicate-station" });
          bindingFor(entries);
          const unavailable = entries.find(view => view.action.workflow_content!.role !== "create" && !view.availability.available);
          if (unavailable && !unavailable.availability.available) throw workflowsErrors.unavailable("Required station action is unavailable", { key: "workflows.content-client.station-unavailable" });
          return info;
        } catch (error) {
          return { ...info, supported: false, reason: refusalReason(asCodedError(error), "workflows.content-client.station-unavailable") };
        }
      });
    },
    resolveStation: async station => ({ ...station, content: await resolve(station.plugin, station.content) }),
    listStartItems: (plugin, signal) => collectPages(request => invoke<Page<WorkflowStartItem>>(plugin, "list", request), signal),
    createBlank: (plugin, title, content) => invoke<WorkflowStepItem>(plugin, "create", { title }, content),
    read: (item, content) => invoke<WorkflowPayload>(item.plugin, "read", { item_id: item.item_id }, content),
    receive: (plugin, payload, requestId, content) => invoke<WorkflowStepItem>(plugin, "receive", { ...payload, request_id: requestId }, content),
  };
}

/** Transient controls for calls on this provider. Durable instance status fences commits after restart as well. */
export function createWorkflowRunControls(read: WorkflowsStores["read"]) {
  const running = new Map<string, Set<AbortController>>();
  return {
    acquire(id: string, original: ActionExecutionContext) {
      const controller = new AbortController();
      const calls = running.get(id) ?? new Set<AbortController>();
      calls.add(controller); running.set(id, calls);
      const signal = original.signal ? AbortSignal.any([original.signal, controller.signal]) : controller.signal;
      const caller: ActionExecutionContext = { ...original, signal, assert_authority_current: (reference, requiredPermissions) => {
        original.assert_authority_current?.(reference, requiredPermissions); signal.throwIfAborted();
      }, beforeEffect: async () => {
        await original.beforeEffect(); signal.throwIfAborted();
        const status = read(store => store.instance(id).status);
        if (status === "stopped") throw new ActionError("actions.cancelled", "Workflow run stopped before commit", { text_key: "workflows.error.run-cancelled" });
        original.assert_authority_current?.(); signal.throwIfAborted();
      } };
      return { caller, release() { calls.delete(controller); if (!calls.size) running.delete(id); } };
    },
    stop(id: string) {
      for (const controller of running.get(id) ?? []) controller.abort(new ActionError("actions.cancelled", "Workflow run stopped before commit", { text_key: "workflows.error.run-cancelled" }));
    },
  };
}

const cut = (text: string, length: number) => [...text].slice(0, length).join("");

/**
 * One handoff of a run, as a work record (specs/observation-collection/design.md §4「工作流」): which link and who handed over, the
 * judgment's answer and the station it reached, pinned to the version the run fixed when it started. The handoff's text stays in the
 * run (its owner keeps it for as long as the run), so the record names it, never copies it.
 */
function workflowStepFact(instance: WorkflowInstance, from: number, outcome: StepOutcome, handoff: Pick<WorkflowHandoff, "kind" | "actor"> & { readonly key: string },
  more: StepMore = {}): ObservationFactInput {
  const target = instance.chain.stations[from + 1], verdict = more.verdict;
  return {
    fact: "738c293f-f4f6-4752-9526-2580d65c2ae4.step", outcome, stage: handoff.kind,
    work: { work_ref: instance.instance_id },
    subjects: [{ kind: "workflow_run", id: instance.instance_id }, { kind: "workflow", id: instance.workflow_id }],
    detail: {
      from, kind: handoff.kind, actor: handoff.actor,
      ...(target ? { to_plugin: target.plugin } : {}),
      ...(target && isActionStation(target) ? { action: `${target.action.ref.capability_id}`, action_provider: target.action.ref.provider_id } : {}),
      ...(verdict ? { verdict_passed: verdict.passed, verdict_status: verdict.status, verdict_function: verdict.function_key,
        ...(verdict.choice !== null ? { verdict_choice: cut(verdict.choice, 200) } : {}), ...(verdict.confidence !== null ? { verdict_confidence: verdict.confidence } : {}) } : {}),
      ...(more.retry ? { retry: true } : {}),
      ...(more.error ? { error: cut(more.error, 400) } : {}),
    },
    ...(outcome === "succeeded" ? { evidence: [{ role: "handoff", ref: { kind: "owner" as const, owner: WORKFLOWS_PLUGIN_ID, id: handoff.key, version: instance.updated_at } }] } : {}),
  };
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

/** Choice rules come from the caller's directory: a published judgment whose result names a finite set of answers. */
export function workflowJudgmentChoices(directory: readonly ActionView[]): WorkflowJudgmentChoice[] {
  return directory.flatMap(view => {
    if (view.action.kind !== "judgment" || view.operation !== "command" || !view.action.audiences.includes("workflow")) return [];
    const data = (view.action.output_schema?.properties as Record<string, { properties?: Record<string, { enum?: unknown[] }> }> | undefined)?.data;
    const choices = data?.properties?.choice?.enum?.filter((value): value is string => typeof value === "string") ?? [];
    if (!choices.length) return [];
    return [{ ref: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, title: view.action.title,
      description: view.action.description, choices, available: view.availability.available,
      ...(view.availability.available ? {} : { reason: refusalReason(view.availability, "workflows.ready.rule-unavailable") }) }];
  });
}

/** An untitled step stores the capability id. Use the current title when available and keep that id out of refusals. */
function actionLabel(step: WorkflowActionStep, choice?: WorkflowActionChoice): string {
  return step.title === step.ref.capability_id ? choice?.title ?? tryUiText("workflows.station.action") ?? "" : step.title;
}

/** Why a saved mapping no longer fits the action's current contract, or null when it does. */
function actionMappingProblem(action: string, mapping: WorkflowActionStep["mapping"], fields: readonly WorkflowActionField[]): ActionErrorType | null {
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
export function reachFor(ports: { actions(caller: ActionExecutionContext): WorkflowActionReach }, caller: ActionExecutionContext) {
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
function workflowIrreversibleStepRefusal(effect: ActionView["action"]["effect"], action: string): ActionErrorType | undefined {
  if (effect === "destructive") return workflowsErrors.unavailable("Workflows cannot automate a destructive action", { key: "workflows.error.action-delete", args: { action } });
  if (effect === "external_send") return workflowsErrors.unavailable("Workflows cannot automate an external send", { key: "workflows.error.action-send", args: { action } });
}

/** An action step resolves against the caller's own directory; its mapping must still fit the action's contract. */
async function resolveAction(reach: Reach, station: WorkflowStation & { action: WorkflowActionStep }): Promise<WorkflowActionChoice> {
  const view = await reach.find(station.action.ref);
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

const AI_HANDOFF_OUTPUT = {
  name: "workflow_handoff",
  schema: {
    type: "object",
    properties: { title: { type: "string" }, body: { type: "string", minLength: 1, pattern: "\\S" } },
    required: ["title", "body"],
    additionalProperties: false,
  },
};

/** Runs the link's exact rule on the step's content, with the caller's own authority; a changed or revoked rule stops here. */
async function judge(reach: Reach, link: WorkflowLink, handed: WorkflowPayload): Promise<WorkflowVerdict> {
  const ref = link.judgment!;
  const view = await reach.find(ref);
  if (!view) throw workflowsErrors.not_ready("Saved judgment rule not found", { key: "workflows.ready.rule-gone" });
  if (!view.availability.available) throw workflowsErrors.not_ready("Judgment rule is unavailable", { key: "workflows.ready.rule-unavailable" });
  const content = [handed.title, handed.body].filter(Boolean).join("\n\n");
  const result = await reach.invoke({ capability_id: ref.capability_id, provider_id: ref.provider_id }, { content }) as
    { status: "ok" | "needs_review"; function_key: string; data: { choice?: string | null }; confidence: number | null };
  const choice = result.data?.choice ?? null;
  return { choice, status: result.status, passed: result.status === "ok" && !!choice && (link.pass ?? []).includes(choice),
    function_key: result.function_key, confidence: result.confidence ?? null };
}

/** What preparing a handoff left: one to deliver, a run a judgment stopped, or a run whose step another call handed on first (`kept`). */
type PreparedHandoff = { stopped: WorkflowInstance } | { kept: WorkflowInstance; pending: Pending } | { instance: WorkflowInstance; pending: Pending };

/**
 * What this link hands on — by rule, template, model or the person — fixed and saved before anything reaches the next
 * station. A judgment that holds the content back stops the run instead.
 */
async function prepareHandoff(scope: HandoffScope, caller: ActionExecutionContext, content: WorkflowContentPorts, reach: Reach, current: WorkflowInstance, from: number,
  input: ContinueInput): Promise<PreparedHandoff> {
  const resolved = { ...current.chain, stations: await Promise.all(current.chain.stations.map((station, index) => index < from ? station : resolveStation(reach, content, station))) };
  const link = current.chain.links[from]!;
  const refusal = linkRefusal(link, scope.ports.textModel());
  if (refusal) throw refusal;
  const handed = await readStep(content, current, from);
  let output: WorkflowPayload, actor: WorkflowHandoff["actor"], rule: WorkflowHandoff["rule"], judged: WorkflowVerdict | undefined;
  let answer: PluginModelResult | undefined;
  if (link.kind === "manual") {
    const edited = { title: (input.title ?? "").trim(), body: (input.body ?? "").trim() };
    if (!edited.title || !edited.body) throw workflowsErrors.invalid("Manual handoff needs a title and body", { key: "workflows.error.handoff-incomplete" });
    const unchanged = edited.title === handed.title.trim() && edited.body === handed.body.trim();
    // Edited content is no longer the object it was read from; unchanged, the receiver may still take that object itself.
    const { source_ref, ...rest } = handed;
    output = { ...rest, ...edited, ...(unchanged && source_ref ? { source_ref } : {}) };
    actor = "person";
  } else if (link.kind === "judgment") {
    // The rule only decides whether this content goes on; what goes on is the step's own content.
    const verdict = await judge(reach, link, handed);
    if (!verdict.passed) {
      const at = new Date().toISOString();
      return { stopped: await scope.commit(caller, store => store.saveInstance(current, holdInstance(current, from, { at, reason: "judgment", verdict }))) };
    }
    output = handed; actor = "judgment"; judged = verdict;
    rule = link.judgment!.title ?? link.judgment!.capability_id;
  } else if (link.kind === "function") {
    output = applyFunctionRule(link, handed);
    actor = "function";
    rule = { title_template: link.title_template, body_template: link.body_template };
  } else {
    if (!scope.ports.complete) throw new ActionError("actions.model_required", "No text model for AI handoff", { text_key: "common.error.model-required" });
    const prompt = aiHandoffPrompt(link, handed, current.chain.stations[from]!.plugin, current.chain.stations[from + 1]!.plugin);
    caller.signal?.throwIfAborted();
    answer = await scope.ports.complete(prompt, { output: AI_HANDOFF_OUTPUT, signal: caller.signal, beforeDispatch: caller.beforeEffect });
    // Keep a paid reply outside the schema whole so the person can read it in the handoff.
    const reply = answer.json_invalid ? { title: "", body: answer.text } : answer.value as Pick<WorkflowPayload, "title" | "body">;
    output = { title: reply.title.trim() || handed.title, body: reply.body, url: handed.url ?? null, source: handed.source ?? null };
    actor = "ai";
    rule = usesBriefPreset(link) ? { preset: BRIEF_PRESET } : link.instructions;
  }
  if (!output.body.trim()) throw workflowsErrors.invalid("Handoff produced an empty body", { key: "workflows.error.handoff-empty" });
  const pending: Pending = { key: handoffKey(current, from), kind: link.kind, actor, at: new Date().toISOString(), input: handed, output,
    ...(rule ? { rule } : {}), ...(judged ? { verdict: judged } : {}), ...(answer ? handoffFlags(answer) : {}) };
  const written = await scope.commit(caller, store => {
    // A cancelled, revoked or rebound call writes nothing (C-09): `commit` and the model's own check refuse it here.
    answer?.validateResult();
    if (pending.actor !== "ai") return { instance: store.saveInstance(current, { ...withPending(current, from, pending), chain: resolved }) };
    return keepModelHandoff(store, current, from, pending, resolved);
  });
  // Losing a race delivers nothing: the other call's fixed handoff wins, and this answer stays on the step.
  return { ...written, pending };
}

/**
 * Saves the model's handoff over the run as it is now (decision 70: an answer that came back is not dropped). While the step still
 * waits for a handoff it becomes the fixed one, whatever else moved; when another call fixed one meanwhile, or the run moved on, it is
 * kept on the step (`kept_handoffs`) and not handed on. A run that is gone leaves nothing to write to.
 */
function keepModelHandoff(store: WorkflowsStore, current: WorkflowInstance, from: number, pending: Pending, chain: WorkflowInstance["chain"]):
  { instance: WorkflowInstance } | { kept: WorkflowInstance } {
  const latest = store.instance(current.instance_id);
  const step = latest.steps[from];
  if (latest.status === "active" && latest.current === from && step && !step.pending && !step.handoff) {
    return { instance: store.saveInstance(latest, { ...withPending(latest, from, pending), chain }) };
  }
  if (!step) throw workflowsErrors.not_found("Workflow step no longer exists", { key: "workflows.error.step-not-found" });
  const { key: _key, ...answer } = pending;
  return { kept: store.saveInstance(latest, { ...latest, updated_at: new Date().toISOString(),
    steps: latest.steps.map((item, index) => index === from ? { ...item, kept_handoffs: [...(item.kept_handoffs ?? []), answer] } : item) }) };
}

/**
 * Runs an action step with the fixed handoff mapped into its fields. Actions carry no delivery key, so a run whose result
 * was never confirmed is not repeated unless the person says so; the attempt is recorded before the call.
 */
async function runActionStep(scope: RunScope, caller: ActionExecutionContext, reach: Reach, current: WorkflowInstance, from: number, pending: Pending, target: WorkflowStation & { action: WorkflowActionStep },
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

interface ContinuationDependencies {
  scope: HandoffScope;
  read: WorkflowsStores["read"];
  write: WorkflowsStores["write"];
  live(store: WorkflowsStore, id: string): WorkflowInstance;
  /** Tells open pages that a run of this workflow changed, for writes a failed call made (`announce` in actions.ts). */
  announce(caller: ActionExecutionContext, workflowId: string): void;
  report?: WorkflowStepReport;
}

/** Only this call's answer, even when a different handoff won the race or this is a redelivery. */
function handoffFlags({ json_invalid, truncated }: WorkflowHandoffFlags): WorkflowHandoffFlags {
  return { ...(json_invalid ? { json_invalid } : {}), ...(truncated ? { truncated } : {}) };
}

/** One continuation owns its fixed handoff and attempt; the store's CAS, rather than a process queue, settles concurrent calls. */
export function createWorkflowContinuation(d: ContinuationDependencies) {
  return async (input: ContinueInput, content: WorkflowContentPorts, caller: ActionExecutionContext, reach: Reach, original: ActionExecutionContext) => {
    let current = d.read(store => { store.assertExecutableInstance(input.id); return d.live(store, input.id); });
    const readAt = current.updated_at;
    if (input.updated_at !== undefined && input.updated_at !== current.updated_at) throw workflowsErrors.conflict("Workflow run changed before continuation", { key: "workflows.error.run-changed" });
    const from = handoffIndex(current, input.from);
    let pending = current.steps[from]!.pending;
    if (!pending) {
      const prepared = await prepareHandoff(d.scope, caller, content, reach, current, from, input);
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
    let arrival: WorkflowArrival = {};
    const retry = input.retry_action === true;
    try {
      if (isActionStation(target)) ({ instance: current, arrived, arrival } = await runActionStep(d.scope, caller, reach, current, from, pending, target, retry));
      else {
        current = await d.scope.commit(caller, store => store.saveInstance(current, withPending(current, from, { ...pending, attempted_at: new Date().toISOString() })));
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
      const advanced = await d.scope.commit(caller, store => store.saveInstance(base, advanceInstance(base, from, recorded, arrived, nextUpdatedAt(base.updated_at), arrival)));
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
function storedRun(d: ContinuationDependencies, instanceId: string): WorkflowInstance | undefined {
  try { return d.read(store => store.instance(instanceId)); }
  catch { return undefined; /* the run was deleted under the call: there is no attempt to report */ }
}

const withPending = (instance: WorkflowInstance, from: number, pending: Pending): WorkflowInstance => ({ ...instance,
  steps: instance.steps.map((step, index) => index === from ? { ...step, pending } : step), updated_at: new Date().toISOString() });

export function handoffIndex(current: WorkflowInstance, raw: ContinueInput["from"]): number {
  const from = Number(raw ?? current.current);
  if (!Number.isInteger(from) || from < 0 || from >= current.chain.links.length) throw workflowsErrors.invalid("Step has no successor", { key: "workflows.error.no-next-step" });
  if (current.status !== "active") throw workflowsErrors.invalid("Workflow run is no longer active", { key: current.status === "done" ? "workflows.run.done" : "workflows.error.run-ended" });
  if (from !== current.current) throw workflowsErrors.conflict("Step already handed off", { key: "workflows.error.already-handed-off" });
  return from;
}
