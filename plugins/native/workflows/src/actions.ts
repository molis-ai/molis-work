import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { workflowPublication } from "./publication.js";
import { tokenLabel } from "./template-fields.js";
import { objectSchema as object, createActionDefinition, createInFlightCoalescer, isActionError, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ACTION_ERROR_TEXT_KEYS, ActionError, bindActionHandler, isActionErrorKind, platformErrorKind, isIrreversible, retainActionAuthority, defineActionUsagesAction, referencesAction, type ActionAvailability, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type ActionSchema, type ActionUsage, type ActionView, type InferActionInput, type WorkflowContentBinding, type WorkflowContentRole, type WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import {
  applyFunctionRule, linkReadiness, parseChain, reopenHeldInstance, withPendingLinks,
  isActionStation, sameUndo, WORKFLOW_PAYLOAD_FIELDS, WORKFLOWS_PLUGIN_ID,
  type WorkflowStationInfo, type Workflow, type WorkflowChain, type WorkflowHandoffFlags, type WorkflowInstance, type WorkflowInstanceSummary, type WorkflowStep, type WorkflowStepItem, type WorkflowLink, type WorkflowPayload, type WorkflowStation,
} from "./model.js";
import { continueInput, createInput, id, text, updateInput } from "./action-schema.js";
import type { WorkflowSummary, WorkflowsStore, WorkflowsStores } from "./store.js";
import { createWorkflowsSearchHandlers, workflowsSearchActions } from "./search.js";
import { asCodedError, refusalReason, workflowsErrors } from "./error.js";
import { listArg, t as uiText, textArgs, tryOwnedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InvalidateTarget, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { choicePage, pageFields, pageOutput } from "./pagination.js";
import { createWorkflowRunControls } from "./run-control.js";
import { createWorkflowContinuation, handoffIndex } from "./continuation.js";
import type { WorkflowStepReport } from "./observation.js";
import { prepareHandoff, workflowJudgmentChoices, type WorkflowJudgmentChoice } from "./handoff.js";
import { labelOf, readStep, reachFor, resolveStation, runActionStep, workflowActionChoices, type Reach, type WorkflowActionChoice } from "./step-runner.js";

/**
 * What the owner's failed undo said, kept as words the run page reads in its current language: a shared `common.*` key with its parameters, else
 * the shared sentence for the kind of failure. The page reads only Workflows' own words and the shared ones, so another plugin's own key would
 * show as unavailable there; an error with no kind (a host that stopped answering, an internal failure) keeps none of its wording.
 */
function undoErrorText(error: unknown): OwnedTextRef {
  const coded = asCodedError(error);
  if (coded) {
    const shared = typeof coded.text_key === "string" && coded.text_key.startsWith("common.")
      ? tryOwnedTextRef({ key: coded.text_key, ...(coded.text_args ? { args: textArgs(coded.text_args) } : {}) }, WORKBENCH_TEXT_OWNER)
      : null;
    if (shared) return shared;
    const kind = isActionErrorKind(coded.kind) ? coded.kind : platformErrorKind(coded.code);
    if (kind) return { owner: WORKBENCH_TEXT_OWNER.owner, key: ACTION_ERROR_TEXT_KEYS[kind] };
  }
  return { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.result.undo-owner-unknown" };
}

export type { WorkflowStationInfo } from "./model.js";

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
interface WorkflowActionReach {
  discover(): Promise<readonly ActionView[]>;
  invoke(reference: ActionReference & { provider_id: string }, input: unknown): Promise<unknown>;
  /** Refuses as `invoke` would (a target this caller cannot reach, an input its schema rejects) without running the target or logging a call. */
  check(reference: ActionReference & { provider_id: string }, input: unknown): Promise<void>;
}

/**
 * Where the handlers read and write (`read`, `write`) and how they reach the rest of the directory. `content` and `actions` are given
 * the call's own authority and bound to it: every nested call is the original caller's, under the workflow audience.
 */
export interface WorkflowsActionPorts extends WorkflowsStores {
  fixedVersions: PluginFixedVersionsClient;
  content(caller: ActionExecutionContext): WorkflowContentPorts;
  actions(caller: ActionExecutionContext): WorkflowActionReach;
  /** The model service's availability, including its own refusal code and words. */
  textModel(): ActionAvailability;
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: PromptCall, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch(): void | Promise<void> }): Promise<PluginModelResult>;
  /**
   * Tells open pages that a run changed in a call that then failed (`services.ui.invalidate`): a successful command's own
   * `invalidates` already covers its writes, a failed one announces nothing. Absent, nothing is told.
   */
  invalidate?(target: InvalidateTarget): void;
  /** Reports a handoff to the work records (`observation.report@1`, consumed as this installation); absent, nothing is reported. */
  report?: WorkflowStepReport;
}

const choiceKey = (choice: WorkflowActionChoice | WorkflowJudgmentChoice): readonly (string | number)[] =>
  [choice.title, choice.ref.provider_id, choice.ref.capability_id];
const CHOICE_KEY_TYPES = ["string", "string", "string"] as const;
const ITEM_KEY_TYPES = ["string", "string"] as const;
const workflow = { type: "object", properties: { workflow_id: text, revision: { type: "integer" } }, required: ["workflow_id", "title", "stations", "links", "revision"] };
const instance = { type: "object", properties: { instance_id: text, workflow_id: text }, required: ["instance_id", "workflow_id", "status", "current", "chain", "steps"] };
const payload = { type: "object", required: ["title", "body"] };
const read = ["workflows:read"], write = ["workflows:write"];
const instancesInput = object({ id: { type: "string", minLength: 1, maxLength: 200 }, ...pageFields }, ["id"]);
const undoStepInput = object({ id: { type: "string", minLength: 1, maxLength: 200 }, step: { type: "integer", minimum: 0 }, retry: { type: "boolean", description: "Retry a sent undo with an unknown outcome only after confirming at the original destination that the action has not been undone." } }, ["id", "step"]);
type Declared = Partial<Pick<ActionDefinition["action"], "audiences" | "execution" | "invalidates" | "result_subject">>;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], declared: Declared = {}) => {
  // Handoffs wait on other plugins and on a model; the store's revisions and delivery keys keep concurrent calls safe.
  return createActionDefinition<InferActionInput<S>, O>(`workflows.${name}`, operation, { title, description, ...declared,
    scheduling: "concurrent", audiences: declared.audiences ?? ["user", "agent", "mcp"], permissions, subject_kinds: ["workflow"], input_schema: input, output_schema: output });
};
/** A write to a workflow changes the list, its page and what search indexes for it. */
const workflowWrite: Declared = { invalidates: ["self", "search"], result_subject: { id: "workflow.workflow_id", revision: "workflow.revision" } };
/** A write to a run changes its page and its workflow's runs; runs are not indexed. The changed object named is the run's workflow. */
const runWrite: Declared = { result_subject: { id: "instance.workflow_id" } };

export const workflowsActions = {
  list: define<Page<WorkflowSummary> & { stations: readonly WorkflowStationInfo[]; ai_available: boolean }>()("list", "工作流程列表",
    "List project workflows by most recent edit, one page at a time, with step availability and the plugins that can join a workflow.", "query", object(pageFields, []),
    object({ ...pageOutput(workflow), stations: { type: "array" }, ai_available: { type: "boolean" } }), read),
  get: define<{ workflow: Workflow; ai_available: boolean }>()("get", "读取工作流程", "Read a workflow and its step availability. Use workflows.instances.list for runs and workflows.instances.get for each step's inputs and results.",
    "query", object({ id }), object({ workflow, ai_available: { type: "boolean" } }), read),
  instances: define<Page<WorkflowInstanceSummary> & { total: number }>()("instances.list", "一条流程的运行",
    "List a workflow's run progress by start time, newest first, with pagination and a total count.", "query", instancesInput,
    object({ ...pageOutput(instance), total: { type: "integer" } }), read),
  create: define<{ workflow: Workflow }>()("create", "新建工作流程", "Create a workflow from the selected steps and handoff modes. Save the chosen provider and action references. Each run checks availability and permissions again.",
    "local_write", createInput, object({ workflow }), write, workflowWrite),
  update: define<{ workflow: Workflow; previous?: Workflow }>()("update", "修改工作流程",
    "Update the workflow title or steps. The last save wins. Include the revision you read to receive the previous workflow if another save intervened.", "local_write", updateInput,
    object({ workflow, previous: workflow }, ["workflow"]), write, workflowWrite),
  delete: define<{ ok: true }>()("delete", "删除工作流程", "Remove a workflow from the list and retain its run history.", "destructive", object({ id }), object({ ok: { const: true } }), write,
    { invalidates: ["self", "search"] }),
  stationItems: define<Page<WorkflowStartItem> & { can_start_blank: boolean }>()("stations.items", "起点可选内容",
    "List existing items at the first step by cursor and report whether a run can start with a blank item.", "query", object({ plugin: { type: "string", pattern: `${UUID_PATTERN}|^[a-z][a-z0-9-]{1,40}$` }, ...pageFields }, ["plugin"]),
    object({ items: { type: "array" }, next_cursor: pageFields.cursor, can_start_blank: { type: "boolean" } }), read),
  start: define<{ instance: WorkflowInstance }>()("instances.start", "开始一次运行",
    "Start a run with an existing item at the first step, or a blank item if supported.", "local_write", object({ id, item_id: { type: "string", maxLength: 200 }, title: text }, ["id"]),
    object({ instance }), write, runWrite),
  instance: define<{ instance: WorkflowInstance; workflow_title: string; ai_available: boolean }>()("instances.get", "读取一次运行",
    "Read a run's progress, handoff records, step results and availability.", "query", object({ id }), object({ instance, workflow_title: text, ai_available: { type: "boolean" } }), read),
  preview: define<{ from: number; link: WorkflowLink; readiness: { ready: boolean; reason: string }; input: WorkflowPayload; output: WorkflowPayload | null }>()(
    "instances.preview", "预览交接", "Read the current step's input and preview the output of a configured template without calling a model or saving anything.", "query",
    object({ id, from: { type: "integer", minimum: 0 } }, ["id"]),
    object({ from: { type: "integer" }, link: { type: "object" }, readiness: { type: "object" }, input: payload, output: { anyOf: [payload, { type: "null" }] } }), read),
  continue: define<{ instance: WorkflowInstance } & WorkflowHandoffFlags>()("instances.continue", "交给下一站",
    "Hand off content using a judgment rule, template, AI or manual edits. An action step runs with its mapped inputs. Retries reuse a prepared handoff. Set retry_action only to explicitly rerun an action whose outcome is unknown.", "local_write",
    continueInput,
    object({ instance, json_invalid: { const: true }, truncated: { const: true } }, ["instance"]), [...write, "model:invoke"], { ...runWrite, execution: { cost: "metered" } }),
  // Started by the person only: a run a judgment stopped stays stopped until they ask, and then runs that station's handoff again.
  retry: define<{ instance: WorkflowInstance }>()("instances.retry", "重试这一站",
    "Only the person can resume a run held by a judgment rule. Retry that step's handoff under the same judgment and permission checks.", "local_write",
    object({ id, updated_at: text }, ["id"]), object({ instance }), [...write, "model:invoke"], { ...runWrite, audiences: ["user"], execution: { cost: "metered" } }),
  actionSteps: define<Page<WorkflowActionChoice> & { fields: readonly string[] }>()("steps.actions", "可放进流程的动作",
    "Page through registered workflow actions and their input fields by provider. Map the incoming title, body, source, URL or date to a field. Destructive actions and external sends cannot run as workflow steps.", "query", object(pageFields, []),
    object({ items: { type: "array" }, next_cursor: pageFields.cursor, fields: { type: "array", items: text } }), read),
  judgments: define<Page<WorkflowJudgmentChoice>>()("judgments.list", "可用的判断规则",
    "Page through Choice judgment rules and the outcomes each can return for a handoff.", "query", object(pageFields, []),
    object({ items: { type: "array" }, next_cursor: pageFields.cursor }), read),
  /** Saved references to a capability: action steps, judgment links and pinned content stations. */
  usages: defineActionUsagesAction("workflows.usages", "流程里的使用位置", read),
  stop: define<{ instance: WorkflowInstance }>()("instances.stop", "结束一次运行", "Cancel the current uncommitted step. Keep effects already applied and do not automatically retry an action with an unknown outcome.", "local_write",
    object({ id }), object({ instance }), write, runWrite),
  undoStep: define<{ instance: WorkflowInstance }>()("runs.undo-step", "撤销一步",
    "Use the action provider's own undo command to reverse one step's effect. Later steps are unaffected.", "local_write",
    undoStepInput, object({ instance }), write, runWrite),
  searchEntries: workflowsSearchActions.entries,
  directoryList: workflowsSearchActions.directoryList,
  subject: workflowsSearchActions.subject,
};
export const WORKFLOWS_ACTIONS: readonly ActionDefinition[] = [...Object.values(workflowsActions), ...workflowPublication.actions];
export const WORKFLOWS_ACTION_PERMISSIONS = [...new Set(WORKFLOWS_ACTIONS.flatMap(definition => definition.action.permissions))];

export function createWorkflowsActionHandlers(projectId: string, ports: WorkflowsActionPorts): ActionHandlerBinding[] {
  const runs = createWorkflowRunControls(ports.read);
  const scoped = (caller: ActionExecutionContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow requested for another project", { text_key: "common.error.forbidden" });
    // The workflow is the consumer of each station: the port reaches the directory as the original caller under that audience, so the
    // caller's permissions and exact grants still bound every nested call.
    return ports.content(caller);
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>,
    handle: (input: I, content: WorkflowContentPorts, caller: ActionExecutionContext, reach: Reach, original: ActionExecutionContext) => Promise<O>,
    runId?: (input: I) => string) => bindActionHandler(definition, async (input, caller) => {
      const run = runId ? runs.acquire(runId(input), caller) : null;
      try {
        const execution = run?.caller ?? caller;
        const authority = retainActionAuthority(execution, { ...definition, provider_id: WORKFLOWS_PLUGIN_ID }, execution.beforeEffect);
        return await handle(input, scoped(authority), execution, reachFor(ports, authority), caller);
      } finally { run?.release(); }
    });
  const validChain = async (content: WorkflowContentPorts, value: unknown, reach: Reach): Promise<WorkflowChain> => {
    const parsed = parseChain(value);
    if (parsed.stations[0] && isActionStation(parsed.stations[0])) throw workflowsErrors.invalid("The first step cannot be an action", { key: "workflows.step.start-with-picker" });
    const stations = await Promise.all(parsed.stations.map(station => resolveStation(reach, content, station)));
    return { ...parsed, stations: await sourcesFirst(stations, plugin => labelOf(content, plugin)) };
  };
  const describe = async <T extends WorkflowChain>(content: WorkflowContentPorts, chainValue: T, reach: Reach): Promise<T> => ({ ...chainValue,
    stations: await Promise.all(chainValue.stations.map(async station => {
      try { await resolveStation(reach, content, station); return { ...station, availability: { available: true } }; }
      catch (error) {
        const reason = refusalReason(asCodedError(error), "workflows.content-client.station-unavailable");
        return { ...station, availability: { available: false, reason } };
      }
    })),
  });
  const live = (store: WorkflowsStore, instanceId: string): WorkflowInstance => {
    const current = store.instance(instanceId);
    try { return withPendingLinks(current, store.get(current.workflow_id)); } catch { return current; }
  };
  /** One write: the call's `beforeEffect()` is awaited first, then its authority and signal are checked again inside the transaction, before the first SQL. */
  const commit = <T>(caller: ActionExecutionContext, run: (store: WorkflowsStore) => T): Promise<T> =>
    ports.write(caller, store => { caller.assert_authority_current?.(); caller.signal?.throwIfAborted(); return run(store); });
  const scope = { projectId, commit, ports };
  const continuation = createWorkflowContinuation<Reach>({ projectId, read: ports.read, write: ports.write, commit, live, report: ports.report,
    announce: (caller, workflowId) => announce(ports, caller, workflowId),
    prepareHandoff: (caller, content, reach, current, from, input) => prepareHandoff(scope, caller, content, reach, current, from, input),
    runActionStep: (caller, reach, current, from, pending, target, retry) => runActionStep(scope, caller, reach, current, from, pending, target, retry) });
  type UndoWaiter = {
    readonly caller: ActionExecutionContext;
    readonly runInScope: <T>(fn: () => T) => T;
  };
  const undoing = createInFlightCoalescer<{ instance: WorkflowInstance }>();
  const undoWaiters = new Map<string, Set<UndoWaiter>>();
  const undoAbortError = (): Error => {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    return error;
  };
  const isWaiterAuthorityError = (error: unknown, signal?: AbortSignal): boolean => {
    if (signal?.aborted) return true;
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
    const coded = asCodedError(error);
    if (coded) {
      if (coded.code.startsWith("workflows.")) return false;
      const kind = isActionErrorKind(coded.kind) ? coded.kind : platformErrorKind(coded.code);
      return kind === "cancelled" || kind === "forbidden"
        || coded.code === "actions.cancelled"
        || coded.code === "actions.forbidden"
        || coded.code === "actions.expired"
        || coded.code === "actions.plugin_permission"
        || coded.code === "actions.provider_stopped"
        || coded.code === "actions.authority_revoked"
        || coded.code === "mcp.action_revoked"
        || coded.code === "assistant.action_revoked";
    }
    return false;
  };
  /** Picks the first live, authorized waiter (skipping aborted or revoked peers), mirroring `startSharedRefresh`. */
  const pickLiveUndoWaiterSync = (claim: string, signal: AbortSignal, reference?: ActionReference, requiredPermissions?: readonly string[]): UndoWaiter => {
    signal.throwIfAborted();
    let lastError: unknown;
    for (const entry of [...(undoWaiters.get(claim) ?? [])]) {
      if (entry.caller.signal?.aborted) continue;
      try {
        entry.runInScope(() => {
          entry.caller.signal?.throwIfAborted();
          entry.caller.assert_authority_current?.(reference, requiredPermissions);
        });
        signal.throwIfAborted();
        return entry;
      } catch (error) {
        lastError = error;
      }
    }
    signal.throwIfAborted();
    if (lastError !== undefined) throw lastError;
    throw undoAbortError();
  };
  const pickLiveUndoWaiterAsync = async (claim: string, signal: AbortSignal, extra?: (caller: ActionExecutionContext) => Promise<void> | void): Promise<UndoWaiter> => {
    signal.throwIfAborted();
    let lastError: unknown;
    for (const entry of [...(undoWaiters.get(claim) ?? [])]) {
      if (entry.caller.signal?.aborted) continue;
      try {
        await entry.runInScope(async () => {
          entry.caller.signal?.throwIfAborted();
          await entry.caller.beforeEffect();
          if (extra) await extra(entry.caller);
          entry.caller.signal?.throwIfAborted();
          entry.caller.assert_authority_current?.();
        });
        signal.throwIfAborted();
        return entry;
      } catch (error) {
        lastError = error;
      }
    }
    signal.throwIfAborted();
    if (lastError !== undefined) throw lastError;
    throw undoAbortError();
  };
  const activeUndoCaller = (claim: string, signal: AbortSignal): ActionExecutionContext => {
    const initial = pickLiveUndoWaiterSync(claim, signal).caller;
    return {
      ...initial,
      signal,
      beforeEffect: async () => { await pickLiveUndoWaiterAsync(claim, signal); },
      validate_authority: async reference => {
        await pickLiveUndoWaiterAsync(claim, signal, async caller => { await caller.validate_authority?.(reference); });
      },
      assert_authority_current: (reference, requiredPermissions) => {
        pickLiveUndoWaiterSync(claim, signal, reference, requiredPermissions);
      },
    };
  };
  /** One step's undo mark, changed on the stored run inside the write: nothing read before it is written back. */
  const markUndo = (caller: ActionExecutionContext, instanceId: string, index: number, change: (step: WorkflowStep) => WorkflowStep) => commit(caller, store => {
    const latest = store.instance(instanceId);
    const step = latest.steps[index]!, next = change(step);
    return next === step ? latest : store.saveInstance(latest, { ...latest, updated_at: new Date().toISOString(), steps: latest.steps.map((item, at) => at === index ? next : item) });
  });
  /** Commits an undo mark inside the genuine Host scope of the first surviving authorized waiter (C-09). */
  const markUndoActive = async (claim: string, signal: AbortSignal, instanceId: string, index: number, change: (step: WorkflowStep) => WorkflowStep): Promise<{ readonly instance: WorkflowInstance; readonly waiter: UndoWaiter }> => {
    signal.throwIfAborted();
    let lastError: unknown;
    for (const entry of [...(undoWaiters.get(claim) ?? [])]) {
      if (entry.caller.signal?.aborted) continue;
      try {
        const instance = await entry.runInScope(() => markUndo(entry.caller, instanceId, index, change));
        return { instance, waiter: entry };
      } catch (error) {
        if (!isWaiterAuthorityError(error, entry.caller.signal)) throw error;
        lastError = error;
      }
    }
    signal.throwIfAborted();
    if (lastError !== undefined) throw lastError;
    throw undoAbortError();
  };
  /** This caller's own right to the step's undo, checked before it starts one or shares one already running. */
  const mayUndo = async (input: InferActionInput<typeof undoStepInput>, caller: ActionExecutionContext, reach: Reach): Promise<NonNullable<WorkflowStep["undo"]>> => {
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    const undo = ports.read(store => { store.assertExecutableInstance(input.id); return store.instance(input.id); }).steps[input.step]?.undo;
    if (!undo) throw workflowsErrors.invalid("Step has no undo command", { key: "workflows.error.undo-none" });
    if (!await reach.find(undo.reference)) throw workflowsErrors.unavailable("Step undo command is unavailable", { key: "workflows.error.undo-unavailable" });
    await reach.check(undo.reference, undo.input);
    caller.signal?.throwIfAborted();
    return undo;
  };
  /** Sends the undo `mayUndo` just checked for this caller, if the stored step still offers that same one. */
  const undoStep = async (claim: string, signal: AbortSignal, input: InferActionInput<typeof undoStepInput>, caller: ActionExecutionContext, reach: Reach, checked: NonNullable<WorkflowStep["undo"]>): Promise<{ instance: WorkflowInstance }> => {
    const retry = input.retry === true, { reference, input: undoInput } = checked;
    await caller.beforeEffect();
    // Marked on the run before the owner is called, so the undo is sent once: a call stopped after sending leaves the mark, and the page
    // asks the person to look at the owner before sending it again. The write checks the stored step again first: it must still be
    // undoable, and its undo the one `find` and `check` just passed, or nothing is written and nothing is sent.
    const sentAt = new Date().toISOString();
    const { waiter: sender } = await markUndoActive(claim, signal, input.id, input.step, step => {
      if (!sameUndo(undoable(step, retry), checked))
        throw workflowsErrors.unavailable("Step undo command changed before dispatch", { key: "workflows.error.undo-unavailable" });
      return { ...withoutSent(step), undo_sent_at: sentAt };
    });
    const ours = (step: WorkflowStep) => step.undo_sent_at === sentAt;
    try {
      const invoker = sender.caller.signal?.aborted ? await pickLiveUndoWaiterAsync(claim, signal) : sender;
      await invoker.runInScope(() => reach.invoke(reference, undoInput));
    } catch (error) {
      // Sent: the owner may have written before it failed (a downstream refusal, a host that stopped answering), and no error code proves
      // nothing happened. The mark stays with what it said, and only the person's "undo again" (`retry`) sends it once more. Its own
      // refusals before sending (`find`, `check`) came before the mark.
      const said = undoErrorText(error);
      try {
        await caller.beforeEffect();
        const { instance: marked, waiter } = await markUndoActive(claim, signal, input.id, input.step, step => ours(step) ? { ...step, undo_error: said } : step);
        // The failed call announces nothing itself; other pages learn of the mark here, under the same authority as the write.
        waiter.runInScope(() => announce(ports, waiter.caller, marked.workflow_id));
      } catch { /* stopped or no longer allowed meanwhile: the mark stays without what it said */ }
      throw error;
    }
    await caller.beforeEffect();
    const undoneAt = new Date().toISOString();
    const { instance } = await markUndoActive(claim, signal, input.id, input.step, step => ours(step) ? { ...withoutSent(step), undone_at: undoneAt } : step);
    return { instance };
  };
  return [
    ...workflowPublication.bind(ports.fixedVersions, {
      snapshot: id => ports.read(store => {
        const { title, stations, links } = store.get(id);
        return { title, stations: stations.map(({ station_id: _, ...station }) => station), links };
      }),
      preview: ({ title, stations }) => ({ media_type: "text/plain",
        text: [title, ...stations.map(station => station.action?.title ?? station.plugin)].join("\n") }),
      save: (definition, caller, copyId) => ports.write(caller, store => {
        const workflow = store.create({ title: definition.title, chain: parseChain(definition) }, copyId);
        return { surface: WORKFLOWS_PLUGIN_ID, id: workflow.workflow_id, title: workflow.title };
      }),
    }),
    bind(workflowsActions.list, async (input, content, _caller, reach) => {
      const page = ports.read(store => store.listPage(input));
      return { items: await Promise.all(page.items.map(row => describe(content, row, reach))), next_cursor: page.next_cursor,
        stations: await content.stations(), ai_available: ports.textModel().available };
    }),
    bind(workflowsActions.get, async (input, content, _caller, reach) => {
      const row = ports.read(store => store.get(input.id));
      return { workflow: await describe(content, row, reach), ai_available: ports.textModel().available };
    }),
    bind(workflowsActions.instances, async input => ports.read(store => store.instancesPage(input.id, input))),
    bind(workflowsActions.create, async (input, content, caller, reach) => {
      const chainValue = await validChain(content, input.chain, reach);
      return { workflow: await commit(caller, store => store.create({ title: input.title ?? "", chain: chainValue })) };
    }),
    bind(workflowsActions.update, async (input, content, caller, reach) => {
      const chainValue = input.chain === undefined ? undefined : await validChain(content, input.chain, reach);
      return commit(caller, store => {
        const previous = input.revision === undefined ? undefined : store.get(input.id);
        const workflow = store.update(input.id, { title: input.title, chain: chainValue });
        return { workflow, ...(previous && input.revision !== previous.revision ? { previous } : {}) };
      });
    }),
    bind(workflowsActions.delete, async (input, _content, caller) => {
      await commit(caller, store => store.delete(input.id));
      return { ok: true as const };
    }),
    bind(workflowsActions.stationItems, async (input, content, caller) => {
      const info = (await content.stations()).find(station => station.plugin === input.plugin || station.plugin_uuid === input.plugin);
      if (!info?.supported) throw workflowsErrors.invalid("Plugin cannot serve as a workflow station", { key: "workflows.error.unsupported-station" });
      const items = await content.listStartItems(input.plugin, caller.execution_signal ?? caller.signal!);
      return { ...choicePage(items, input, item => [item.title, item.item_id], ITEM_KEY_TYPES), can_start_blank: info.can_start_blank };
    }),
    bind(workflowsActions.start, async (input, content, caller, reach) => {
      const stored = ports.read(store => store.get(input.id));
      const current = { ...stored, ...await validChain(content, stored, reach) };
      if (current.stations.length < 2) throw workflowsErrors.invalid("A run needs at least two stations", { key: "workflows.run.need-two" });
      const first = current.stations[0]!;
      const itemId = input.item_id?.trim();
      let item: WorkflowStepItem;
      if (itemId) {
        const info = (await content.stations()).find(station => station.plugin === first.plugin || station.plugin_uuid === first.plugin);
        item = { plugin: first.plugin, ...(info?.plugin_uuid ? { plugin_uuid: info.plugin_uuid } : {}), item_id: itemId, title: (await content.read({ plugin: first.plugin, item_id: itemId, title: "" }, first.content)).title };
      } else {
        const info = (await content.stations()).find(station => station.plugin === first.plugin || station.plugin_uuid === first.plugin);
        if (!info?.can_start_blank) throw workflowsErrors.invalid("The first station requires an existing item",
          info?.label ? { key: "workflows.error.pick-item", args: { station: info.label } } : { key: "workflows.run.pick-first" });
        await caller.beforeEffect();
        item = await content.createBlank(first.plugin, input.title?.trim() ?? "", first.content);
      }
      return { instance: await commit(caller, store => store.startInstance(current, item)) };
    }),
    bind(workflowsActions.instance, async (input, content, _caller, reach) => {
      const { current, title } = ports.read(store => { const current = live(store, input.id); return { current, title: workflowTitle(store, current) }; });
      return { instance: { ...current, chain: await describe(content, current.chain, reach) }, workflow_title: title, ai_available: ports.textModel().available };
    }),
    bind(workflowsActions.preview, async (input, content) => {
      const current = ports.read(store => live(store, input.id));
      const from = handoffIndex(current, input.from);
      const link = current.chain.links[from]!;
      const readiness = linkReadiness(link, ports.textModel());
      const handed = await readStep(content, current, from);
      return { from, link, readiness, input: handed, output: link.kind === "function" && readiness.ready ? applyFunctionRule(link, handed) : null };
    }),
    bind(workflowsActions.continue, continuation, input => input.id),
    // BP workflows retry stopped station: the judgment's stop wrote nothing more (C-09); this is a new call the person starts. It sets the run
    // active at the held station with its own authority, then hands that station on through the same continuation as 「交给下一站」: the
    // same judgment, run again with the caller's own reach, and the same run controls, so 「结束」 still cancels it.
    bind(workflowsActions.retry, async (input, content, caller, reach, original) => {
      const reopened = await commit(original, store => {
        store.assertExecutableInstance(input.id);
        const current = live(store, input.id);
        if (input.updated_at !== undefined && input.updated_at !== current.updated_at) throw workflowsErrors.conflict("Workflow run changed before retry", { key: "workflows.error.run-changed" });
        return store.saveInstance(current, reopenHeldInstance(current, new Date().toISOString()));
      });
      return continuation({ id: input.id, from: reopened.current, updated_at: reopened.updated_at }, content, caller, reach, original);
    }, input => input.id),
    bind(workflowsActions.usages, async input => ({ usages: ports.read(store => store.list()).flatMap(flow => workflowUsages(flow, input.action)) })),
    bind(workflowsActions.stop, async (input, _content, caller) => {
      return { instance: await commit(caller, store => { const stopped = store.stopInstance(input.id); runs.stop(input.id); return stopped; }) };
    }),
    // Whoever calls this (the run page, the assistant, MCP) undoes through the owner's own undo command with the caller's own reach: it is
    // found and checked again now, and the owner decides whether it still applies. A second call while one runs (another tab, the assistant
    // at the same time) gets that one's outcome and sends nothing — only once this caller itself may still send that undo: not stopped,
    // not revoked, and its own reach passes the owner's undo command. A caller that may not is refused here and writes nothing.
    bind(workflowsActions.undoStep, async (input, _content, caller, reach) => {
      const claim = `${input.id}:${input.step}`;
      const checked = await mayUndo(input, caller, reach);
      const waiter: UndoWaiter = { caller, runInScope: AsyncLocalStorage.snapshot() };
      let waiters = undoWaiters.get(claim);
      if (!waiters) { waiters = new Set(); undoWaiters.set(claim, waiters); }
      waiters.add(waiter);
      const dropWaiter = () => {
        waiters!.delete(waiter);
        if (waiters!.size === 0 && undoWaiters.get(claim) === waiters) undoWaiters.delete(claim);
      };
      caller.signal?.addEventListener("abort", dropWaiter, { once: true });
      try {
        for (;;) {
          let led = false;
          try {
            return await undoing.run(
              claim,
              signal => {
                led = true;
                const sharedCaller = activeUndoCaller(claim, signal);
                const sharedAuthority = retainActionAuthority(sharedCaller, { ...workflowsActions.undoStep, provider_id: WORKFLOWS_PLUGIN_ID }, sharedCaller.beforeEffect);
                return undoStep(claim, signal, input, sharedCaller, reachFor(ports, sharedAuthority), checked);
              },
              {
                signal: caller.signal,
                assertCurrent: () => {
                  caller.signal?.throwIfAborted();
                  caller.assert_authority_current?.();
                },
                beforeReturn: () => caller.beforeEffect(),
              },
            );
          } catch (error) {
            // Never auto-replay an external undo once `undo_sent_at` has been written (C-08).
            // Only promote a surviving authorized waiter if the peer leader failed before marking `undo_sent_at`.
            if (led || caller.signal?.aborted) throw error;
            caller.assert_authority_current?.();
            await caller.beforeEffect();
            const step = ports.read(store => store.instance(input.id).steps[input.step]);
            if (step?.undo_sent_at || step?.undone_at) throw error;
            if (!isWaiterAuthorityError(error)) throw error;
          }
        }
      } finally {
        caller.signal?.removeEventListener("abort", dropWaiter);
        dropWaiter();
      }
    }),
    // What a workflow cannot run yet (a deletion or a send, the kernel's `workflowIrreversibleRefusal`) is not offered as a step; a saved one stops with that reason.
    bind(workflowsActions.actionSteps, async (input, _content, _caller, reach) => ({
      ...choicePage(workflowActionChoices((await reach.all()).filter(view => !isIrreversible(view.action.effect))), input, choiceKey, CHOICE_KEY_TYPES), fields: WORKFLOW_PAYLOAD_FIELDS })),
    bind(workflowsActions.judgments, async (input, _content, _caller, reach) => choicePage(workflowJudgmentChoices(await reach.all()), input, choiceKey, CHOICE_KEY_TYPES)),
    ...createWorkflowsSearchHandlers(projectId, ports.read),
  ];
}

/**
 * Tells open pages that a run of `workflowId` changed, after a write in a call that then failed. Only while the call still holds its
 * authority and was not stopped (C-09): a stop announces itself, and a refused notice is not the call's failure.
 */
function announce(ports: Pick<WorkflowsActionPorts, "invalidate">, caller: ActionExecutionContext, workflowId: string): void {
  if (!ports.invalidate || caller.signal?.aborted) return;
  try { caller.assert_authority_current?.(); ports.invalidate({ topics: ["self"], subjects: [{ kind: "workflow", id: workflowId }] }); }
  catch { /* revoked or deactivated meanwhile: nothing is announced */ }
}

/** A station that only provides content (the 成果库) starts a run; nothing is handed to it. */
async function sourcesFirst(stations: WorkflowStation[], labelOf: (plugin: string) => Promise<string | undefined>): Promise<WorkflowStation[]> {
  const late = stations.find((station, index) => index > 0 && !isActionStation(station) && !station.content?.actions.receive);
  if (late) {
    const station = await labelOf(late.plugin);
    throw workflowsErrors.invalid("A source-only station must come first",
      station ? { key: "workflows.error.source-first", args: { station } } : { key: "workflows.content-client.first-only" });
  }
  return stations;
}

const CONTENT_ROLE_USE: Readonly<Record<WorkflowContentRole, string>> = {
  list: "workflows.usage.station-lists", read: "workflows.usage.station-reads", receive: "workflows.usage.station-receives", create: "workflows.usage.station-creates",
};
/** Every place in one workflow that names this capability, in the words the editor uses. */
function workflowUsages(flow: Pick<Workflow, "workflow_id" | "title" | "stations" | "links">, action: ActionReference): ActionUsage[] {
  const usages: ActionUsage[] = [];
  flow.stations.forEach((station, index) => {
    if (station.action && referencesAction(station.action.ref, action)) {
      const fields = Object.entries(station.action.mapping).map(([name, source]) => "from" in source
        ? uiText.text("workflows.usage.field-from", { name, source: tokenLabel(source.from, uiText.text) })
        : uiText.text("workflows.usage.field-value", { name, value: String(source.value) }));
      usages.push({ usage_id: `${flow.workflow_id}:step:${station.station_id}`, title: uiText.text("workflows.usage.step", { workflow: flow.title, step: index + 1 }), enabled: true,
        detail: fields.length ? uiText.text("workflows.usage.runs-with-fields", { fields: listArg(fields) }) : uiText.text("workflows.usage.runs-without-fields") });
    }
    for (const [role, ref] of Object.entries(station.content?.actions ?? {}) as [WorkflowContentRole, ActionReference | undefined][]) {
      if (ref && referencesAction(ref, action)) usages.push({ usage_id: `${flow.workflow_id}:station:${station.station_id}:${role}`,
        title: uiText.text("workflows.usage.station", { workflow: flow.title, station: index + 1 }), detail: uiText.text(CONTENT_ROLE_USE[role]), enabled: true });
    }
  });
  flow.links.forEach((link, index) => {
    if (link.kind !== "judgment" || !link.judgment || !referencesAction(link.judgment, action)) return;
    const pass = link.pass ?? [];
    usages.push({ usage_id: `${flow.workflow_id}:link:${index}`, title: uiText.text("workflows.usage.handoff", { workflow: flow.title, from: index + 1, to: index + 2 }), enabled: pass.length > 0,
      detail: pass.length ? uiText.text("workflows.usage.handoff-passes", { results: listArg(pass) }) : uiText.text("workflows.usage.handoff-none") });
  });
  return usages;
}

function workflowTitle(store: WorkflowsStore, current: WorkflowInstance): string {
  try { return store.get(current.workflow_id).title; } catch { return uiText.text("workflows.flow.deleted"); }
}

/** The undo a step can take now: refused when there is none, when it is done, or when one was sent and its outcome is not known yet. */
function undoable(step: WorkflowStep | undefined, retry: boolean): NonNullable<WorkflowStep["undo"]> {
  if (!step?.undo) throw workflowsErrors.invalid("Step has no undo command", { key: "workflows.error.undo-none" });
  if (step.undone_at) throw workflowsErrors.conflict("Step already undone", { key: "workflows.error.undo-done" });
  if (step.undo_sent_at && !retry) throw workflowsErrors.conflict("Step undo sent but unconfirmed", { key: "workflows.error.undo-unconfirmed" });
  return step.undo;
}

const withoutSent = ({ undo_sent_at: _sent, undo_error: _error, ...step }: WorkflowStep): WorkflowStep => step;
