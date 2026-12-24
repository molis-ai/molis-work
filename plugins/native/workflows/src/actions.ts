import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginBackgroundClient, PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  CONTENT_ADOPTION_RESULT_SCHEMA, CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, CONTENT_OFFER_INPUT_SCHEMA,
  contentAdoptionInputSchema, contentAdoptionReadInputSchema, contentAdoptionReadOutputSchema, contentOfferOutputSchema,
  type ContentAdoptionInput, type ContentAdoptionReadInput, type ContentAdoptionReadOutput, type ContentAdoptionResult, type ContentAdoptionRevertInput,
  type ContentAdoptionRevertResult, type ContentOfferOutput,
} from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { objectSchema as object, createActionDefinition, definePublishedKind, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingSchema } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  ActionError, bindActionHandler, defineActionUsagesAction, referencesAction,
  CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type ActionSchema, type ActionUsage, type ActionView, type BackgroundJobStep, type InferActionInput,
  type SearchEntriesPage, type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { abilitiesOf, abilityOf, asksPerson, isAbility, judgeRulesOf, objectSourcesOf, offeredOf, withAccounts, type Ability, type JudgeRule, type ObjectSource } from "./catalog.js";
import { CARRIED_SCHEMA, createCarried, type CarriedWorkflow, type NamedBlanks } from "./carried.js";
import { asCodedError, refusalReason, WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { agreedKeys, type AbilityNow } from "./auto.js";
import { autoCommands, autoSchemas, createAuto, type AutoLook, type AutoPorts, type AutoView } from "./auto-actions.js";
import { assertReady, createExecutor, type ActionReach, type ExecutionPorts } from "./execute.js";
import { beganAgain, currentStep, endedAt, goesByItself, goesOn, interruptedRun, isSettled, jobSteps, leftOut, OPEN_RUN_STATES, runOf, stepToAnswer, withStep, type RunItem, type RunStep, type Workflow, type WorkflowRun, stoppedRun, stoppedItem } from "./run.js";
import { createWorkflowsSearchHandlers, workflowsSearchActions } from "./search.js";
import { choicePage, pageFields, pageOutput, type RunSummary, type WorkflowSummary, type WorkflowsStore } from "./store.js";
import { asksForPress } from "./shape.js";
import { definitionAt, flatSteps, numberOf, parseStart, parseSteps, withFreshIds, type EachStep, type WorkflowStep } from "./steps.js";

/** Where the handlers read and write, and how they reach the rest of the directory: always as the running call, never as the plugin itself. */
export interface WorkflowsActionPorts extends Omit<ExecutionPorts, "titleOf" | "sending">, Omit<AutoPorts, "read" | "write"> {
  readonly fixedVersions: PluginFixedVersionsClient;
  readonly background: Pick<PluginBackgroundClient, "start">;
}

const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 200 } as const;
const steps = { type: "array", items: { type: "object" } } as const;
const reference = object({ capability_id: id, provider_id: id });
const workflow = { type: "object", properties: { workflow_id: text, title: text, steps, revision: { type: "integer" } }, required: ["workflow_id", "title", "steps", "revision"] };
const run = { type: "object", properties: { run_id: text, workflow_id: text, title: text, state: text, steps }, required: ["run_id", "workflow_id", "title", "state", "steps"] };
const runView = object({ run, steps: { type: "array" }, imported: { type: "boolean" }, items: { type: "object" } });
const read = ["workflows:read"], write = ["workflows:write"], carry = [...write, "model:invoke"], tells = [...carry, "notifications:write"];

const start = { type: ["object", "null"], description: "When it starts by itself, once the person has turned that on: `time: { rule, start, time, time_zone }` at a time, `watch: { owner, kind, id, title }` when that object of a plugin changes, or both. Writing it down turns nothing on. Null takes it away.", properties: { watch: { type: ["object", "null"], properties: { owner: text, kind: text, id: text, title: text }, required: ["owner", "kind", "id", "title"], additionalProperties: false }, time: { anyOf: [recurrenceTimingSchema, { type: "null" }] } } } as const;
const createInput = object({ title: text, steps, start }, []);
const updateInput = object({ id, revision: { type: "integer", minimum: 1 }, title: text, steps, start }, ["id"]);
/** How many of one source are read at a time. */
const OBJECTS_AT_ONCE = 200;
const objectsInput = object({ source: reference, cursor: { type: ["string", "null"] } }, ["source"]);
const runsInput = object({ id, ...pageFields }, ["id"]);
const item = { ...text, minLength: 1, description: "Which thing, by its id in `items`, when the step is done for each one." } as const;
const answerInput = object({ id, step: id, item, answer: { enum: ["again", "done", "read", "skip", "redo", "all", "none"] }, text }, ["id", "step", "answer"]);
const itemInput = object({ id, step: id, item }, ["id", "step", "item"]);
const sendInput = object({ id, step: id, item, version: { type: "integer", minimum: 1 }, action: reference, input: { type: "object" } }, ["id", "step", "version", "action", "input"]);
const undoInput = object({ id, step: id, item, again: { type: "boolean", description: "Send the undo once more after its outcome was not known. Only after checking at the destination that nothing was taken back." } }, ["id", "step"]);

type Declared = Partial<Pick<ActionDefinition["action"], "audiences" | "execution" | "invalidates" | "result_subject" | "background_job" | "job_report" | "subject_kinds"
  | "requires_trusted_decision" | "trusted_decision_request" | "trusted_send" | "trusted_grant">>;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], declared: Declared = {}) => createActionDefinition<InferActionInput<S>, O>(`workflows.${name}`, operation, { title, description, ...declared,
  // A step waits on other plugins and on a model; the store's own comparison keeps concurrent calls safe.
  scheduling: "concurrent", audiences: declared.audiences ?? ["user", "agent", "mcp"], permissions, subject_kinds: declared.subject_kinds ?? ["workflow"], input_schema: input, output_schema: output });

const workflowWrite: Declared = { invalidates: ["self", "search"], result_subject: { id: "workflow.workflow_id", revision: "workflow.revision" } };
/** A command that carries a run on answers at once; whoever started it follows the run by `workflows.runs.get`, on a task board too. */
const carries: Declared = { invalidates: ["self"], result_subject: { id: "run.workflow_id" }, execution: { cost: "metered" }, background_job: {
  status: { capability_id: "workflows.runs.get" }, id: "run.run_id", input: "id", state: "run.state", done: ["done", "ended", "stopped"], failed: [] } };

/** What the page needs beside a workflow: why a step cannot run as it stands. A step that can has no entry. */
export type StepGaps = Readonly<Record<string, string>>;
/** One thing of a step done for each, as a list shows it: what waits for the person is whole, of any other only where its steps stand (`workflows.runs.item` has the rest). */
export type ItemView = Pick<RunItem, "id" | "title" | "state" | "steps"> & { readonly whole?: true; /** What became of the letter it had. */ readonly letter?: "sent" | "left" };
export interface RunView { readonly run: WorkflowRun; readonly steps: readonly BackgroundJobStep[]; readonly imported: boolean; /** By the step that is done for each of them. */ readonly items: Readonly<Record<string, readonly ItemView[]>> }

const sendReview = define<TrustedReviewOffer>()("runs.send-review", "发出前看一眼",
  "Show exactly what a waiting step would send, for the person to read and edit before sending it.", "query", TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" }, read,
  { audiences: ["user"], subject_kinds: ["workflow_run"] });

const autoReview = define<TrustedReviewOffer>()("auto.review", "打开前看一眼",
  "Show what a workflow would do by itself, for the person to read before turning it on.", "query", autoSchemas.review, { type: "object" }, read, { audiences: ["user"] });

export const workflowsActions = {
  list: define<Page<WorkflowSummary>>()("list", "工作流列表", "List the project's workflows by most recent edit, each with its latest run.", "query", object(pageFields, []), object(pageOutput(workflow)), read),
  get: define<{ workflow: Workflow; gaps: StepGaps; ai_available: boolean; auto: AutoView | null }>()("get", "读取工作流",
    "Read a workflow's steps. `gaps` says, by step, what keeps it from running as it stands. `auto` says whether it starts by itself here, when next, and why not.", "query", object({ id }), object({ workflow, gaps: { type: "object" }, ai_available: { type: "boolean" }, auto: { type: ["object", "null"] } }), read),
  abilities: define<Page<Ability> & { objects: readonly ObjectSource[]; roles: CharacterRoleCatalog | null }>()("abilities.list", "能放进工作流的事",
    "Page through what a workflow step can do: every action a plugin opens to workflows, with the blanks it takes (`fields`) and what it hands on to later steps (`gives`). An `external_send` ability always waits for the person's OK at that step. `objects` lists where to pick the things they act on, and `roles` whom an `ai` step can work as.",
    "query", object(pageFields, []), object({ ...pageOutput({ type: "object" }), objects: { type: "array" }, roles: { type: ["object", "null"] } }), read),
  objects: define<{ items: readonly SearchEntry[]; next_cursor: string | null }>()("objects.list", "可以选的东西",
    "List the objects of one source from `workflows.abilities.list`, a page at a time.", "query", objectsInput, object({ items: { type: "array" }, next_cursor: { type: ["string", "null"] } }), read),
  judgments: define<Page<JudgeRule>>()("judgments.list", "可用的判断规则", "Page through the judgment rules a judge step can decide by, with the answers each can give.", "query",
    object(pageFields, []), object(pageOutput({ type: "object" })), read),
  create: define<{ workflow: Workflow }>()("create", "新建工作流",
    "Create a workflow from ordered steps. A step is one of: `ability` ({ action, title, group, subject?, input }), `ai` ({ how: write | work, instructions, uses, role?, parts? }; work has the role do it in a conversation with its tools), `judge` ({ uses, rule and pass, or test }) and `review` ({ uses }). To do different things for different answers, give a `judge` step `paths` instead of `pass`: [{ when: [answers], steps: [...] }], each answer on one path, a `test` answering \"yes\" or \"no\"; the path taken is done, then the steps below go on. An answer on no path ends the run, or with `otherwise: \"show\"` stops for the person first. Nothing outside a path can read what a step on it handed on. To do the same for each thing in a list, add `each` ({ uses: [the list], steps: [...] }) to the workflow's own steps: inside it `{ step: <its step_id>, path: \"item.<field>\" }` is the thing at hand, after it `done` and `skipped` count them. Things done by an earlier run are left out unless `all: true`. Every step has a `step_id`. A blank in `input` is { value }, { step, path } for something an earlier step handed on, or { text: [...] } mixing words and such values. Creating never runs it.",
    "local_write", createInput, object({ workflow }), write, workflowWrite),
  update: define<{ workflow: Workflow; previous?: Workflow }>()("update", "修改工作流",
    "Update the title or steps. The last save wins. Include the revision you read to get the previous workflow back when another save came between.", "local_write", updateInput,
    object({ workflow, previous: workflow }, ["workflow"]), write, workflowWrite),
  delete: define<{ ok: true }>()("delete", "删除工作流", "Remove a workflow from the list and keep its past runs.", "destructive", object({ id }), object({ ok: { const: true } }), write, { invalidates: ["self", "search"] }),
  runs: define<Page<RunSummary> & { total: number }>()("runs.list", "以前跑过的", "List a workflow's runs, newest first, with each step's state.", "query", runsInput, object({ ...pageOutput(run), total: { type: "integer" } }), read),
  run: define<RunView>()("runs.get", "读取一次运行", "Read one run: where it stands, and what each step handed on.", "query", object({ id }),
    object({ run, steps: { type: "array", items: object({ id: text, title: text, state: text }) }, imported: { type: "boolean" } }), read,
    { job_report: { state: "run.state", title: "run.title", waiting: ["waiting", "checking", "held"], steps: "steps", open: { surface: WORKFLOWS_PLUGIN_ID, id: "run.workflow_id" } } }),
  start: define<RunView>()("runs.start", "开始跑", "Start a workflow. It goes on by itself, step by step, and stops only for the person: to nod to a send, to read something, or when a step could not be done.",
    "local_write", object({ id }), runView, carry, carries),
  // The person's own answers at a step. An Agent that started a run does not answer for them.
  answer: define<RunView>()("runs.answer", "接着跑",
    "The person's answer where a run, or one thing in it (`item`), stands: `again` tries the step once more, `done` says what was not known did happen, `read` lets reviewed text go on, with their edits in `text`. For one thing also `skip`, and `redo` from the start. A step that asks about things that were there before takes `all` or `none`.",
    "local_write", answerInput, runView, carry, { ...carries, audiences: ["user"] }),
  sendReview,
  // C-08: the one way anything leaves this computer from a workflow. The platform holds the person's decision to exactly this action and input, once.
  send: define<RunView>()("runs.send", "发出", "Send what the person has just read and agreed to, once, and carry the run on.", "local_write", sendInput,
    runView, carry, { ...carries, audiences: ["user"], subject_kinds: ["workflow_run"], result_subject: { id: "run.run_id" },
      requires_trusted_decision: true, trusted_decision_request: { capability_id: sendReview.capability_id }, trusted_send: { action: "action", input: "input" } }),
  stop: define<RunView>()("runs.stop", "停下", "Stop a run. What earlier steps did stays; a step that waits to send is not sent.", "local_write", object({ id }),
    runView, write, { invalidates: ["self"], result_subject: { id: "run.workflow_id" } }),
  item: define<{ item: RunItem }>()("runs.item", "一条做到哪了", "Read one thing a step was done for in a run: its own steps and what they handed on.", "query", itemInput, object({ item: { type: "object" } }), read),
  undoStep: define<RunView>()("runs.undo-step", "撤销一步", "Take back what one step did, with its own plugin's undo. Later steps are not touched.", "local_write", undoInput,
    runView, write, { invalidates: ["self"], result_subject: { id: "run.workflow_id" } }),
  // Starting by itself (decision 119). Only the person turns it on, on the platform's own card; the last three are the platform's and the workflow's own.
  autoLook: define<AutoLook>()("auto.look", "打开前看一眼有多少", "Before turning a workflow on: how many things an earlier run left, and how many are there already.", "query", autoSchemas.look, object({ left: { type: "integer" }, old: { type: "integer" }, later: { type: "boolean" }, request: text }), read, { audiences: ["user"] }),
  autoReview,
  autoOpen: define<{ on: true }>()("auto.open", "让它自己跑", "Turn on starting by itself for exactly what the person has just read.", "local_write", autoSchemas.open, object({ on: { const: true } }), write,
    { audiences: ["user"], invalidates: ["self"], requires_trusted_decision: true, trusted_decision_request: { capability_id: autoReview.capability_id }, trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } }),
  autoClose: define<{ on: false }>()("auto.close", "关上自己跑", "Turn off starting by itself. A run it started by itself stops; one the person started goes on.", "local_write", autoSchemas.close, object({ on: { const: false } }), write, { invalidates: ["self"] }),
  autoWake: define<{ taken: true }>()("auto.wake", "到点了", "The platform woke Workflows for one of its times.", "local_write", autoSchemas.wake, object({ taken: { const: true } }), tells, { audiences: ["plugin"], subject_kinds: [], invalidates: ["self", "overview"], execution: { cost: "metered" } }),
  begin: define<RunView>()("runs.begin", "自己开始跑", "A workflow the person turned on starts at its time.", "local_write", autoSchemas.begin, runView, tells, { ...carries, audiences: ["workflow"] }),
  carryOn: define<RunView>()("runs.carry-on", "自己接着跑", "A run that started by itself goes on as the workflow after the person dealt with what it waited for.", "local_write", autoSchemas.carryOn, runView, tells, { ...carries, audiences: ["workflow"] }),
  // What another space can take of a workflow, and how it comes in (118-4). The platform's scenes call these for the person.
  carriedOffer: define<ContentOfferOutput<CarriedWorkflow>>()("carried.offer", "可以带走的工作流", "List this project's workflows as another project could take them: steps, judgments and written words, without the objects, accounts or automatic start chosen here.", "query",
    CONTENT_OFFER_INPUT_SCHEMA, contentOfferOutputSchema(CARRIED_SCHEMA), read, { audiences: ["user"] }),
  carriedAdopt: define<ContentAdoptionResult>()("carried.adopt", "带入工作流", "Make a workflow here from one another project offered. Nothing in it starts by itself.", "local_write",
    contentAdoptionInputSchema(CARRIED_SCHEMA), CONTENT_ADOPTION_RESULT_SCHEMA, write, { audiences: ["user"], invalidates: ["self", "search"], result_subject: { id: "subject.id", revision: "revision" } }),
  carriedRead: define<ContentAdoptionReadOutput<CarriedWorkflow>>()("carried.read", "核对带入的工作流", "Read what stands here of workflows another project offered.", "query",
    contentAdoptionReadInputSchema(CARRIED_SCHEMA), contentAdoptionReadOutputSchema(), read, { audiences: ["user"] }),
  carriedRevert: define<ContentAdoptionRevertResult>()("carried.revert", "撤回带入的工作流", "Take back a workflow that came from another project, unless it was changed since.", "local_write",
    CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, write, { audiences: ["user"], invalidates: ["self", "search"] }),
  usages: defineActionUsagesAction("workflows.usages", "工作流里的使用位置", read),
  searchEntries: workflowsSearchActions.entries,
  directoryList: workflowsSearchActions.directoryList,
  subject: workflowsSearchActions.subject,
};

autoCommands.begin = workflowsActions.begin as never;
autoCommands.carryOn = workflowsActions.carryOn as never;

type PublishedDefinition = { title: string; steps: readonly WorkflowStep[] };
export const workflowPublication = definePublishedKind<PublishedDefinition>({
  kind: "workflow", artifact_type_id: "workflows.definition", title: "工作流", title_text: { key: "workflows.definition.artifact" }, read: ["workflows:read"], write: ["workflows:write"],
});

export const WORKFLOWS_ACTIONS: readonly ActionDefinition[] = [...Object.values(workflowsActions), ...workflowPublication.actions];
export const WORKFLOWS_ACTION_PERMISSIONS = [...new Set(WORKFLOWS_ACTIONS.flatMap(definition => definition.action.permissions))];

const decoded = (text: string): string => { try { return decodeURIComponent(text); } catch { return movedOn(); } };
/** What a conversation itself answered: nothing more comes of it. */
const WORK_ENDED: readonly string[] = ["workflows.work.gone", "workflows.work.failed"];
const movedOn = (): never => { throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" }); };

/** A step as a list names it: what it does, or for an AI step the first words it was asked with. */
export function stepTitle(step: WorkflowStep): string {
  if (step.type === "ability") return step.group ? `${step.group} · ${step.title}` : step.title;
  if (step.type === "ai") return uiText.text("workflows.step.ai");
  if (step.type === "each") return uiText.text("workflows.step.each");
  return step.type === "judge" ? uiText.text("workflows.step.judge") : uiText.text("workflows.step.review");
}

export function createWorkflowsActionHandlers(projectId: string, ports: WorkflowsActionPorts): ActionHandlerBinding[] {
  /** Runs this activation is carrying on now, each with the way to stop it. A run saved as running that is not here was cut off. */
  const active = new Map<string, AbortController>();
  /** Runs the platform is just now asked to have carried on as their workflow. */
  const handed = new Set<string>();
  /** Runs just written as going on, until whatever carries them on has them: nobody finds one cut off in between. Marked inside the write itself. */
  const moving = new Map<string, number>();
  const moves = async <T>(work: (mark: (runId: string) => void) => Promise<T>): Promise<T> => {
    const marked: string[] = [];
    try { return await work(runId => { marked.push(runId); moving.set(runId, (moving.get(runId) ?? 0) + 1); }); }
    finally { for (const runId of marked) { const left = moving.get(runId)! - 1; if (left) moving.set(runId, left); else moving.delete(runId); } }
  };

  const inScope = (caller: ActionExecutionContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow requested for another project", { text_key: "common.error.forbidden" });
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext, reach: ActionReach) => Promise<O>) => bindActionHandler(definition, async (input, caller) => {
    inScope(caller);
    return handle(input, caller, ports.reach(controlOf(caller)));
  });

  /** What is being carried on or sent here just now, as `active` names it. */
  const keyOf = (runId: string, stepId?: string, itemId?: string) => [runId, stepId, itemId].filter(part => part !== undefined).join("\n");
  /**
   * Whether a step of a run that goes by itself, or of one thing in it, was handed over on the person's own press and is not through. Only they can read
   * that conversation (C-11): once nothing follows it for them any more, it is left for their next press.
   */
  const leftToPerson = (runId: string, stepId: string, itemId?: string): boolean => ports.read(store => {
    const run = store.run(runId);
    if (!goesByItself(run) || !flatSteps(run.definition).some(step => step.type === "ai" && step.how === "work")) return false;
    const steps = itemId === undefined ? run.steps.filter(step => step.step_id === stepId) : store.item(runId, stepId, itemId).steps, at = steps[currentStep({ steps })];
    return !!at?.conversation && at.state !== "done";
  });
  const executor = createExecutor({ ...ports, titleOf: stepTitle, sending: (...one) => active.has(keyOf(...one)) || leftToPerson(...one) });

  /** Whether the person's own press is seeing to a step of this run just now: a letter on its way, work with tools. */
  const pressed = (runId: string): boolean => [...active.keys()].some(key => key.startsWith(runId + "\n"));
  /** Whether the step the run itself stands at is on its way out on the person's own press. */
  const beingSent = (run: WorkflowRun): boolean => run.steps.some(step => active.has(keyOf(run.run_id, step.step_id)));
  /** One that began by itself, and whose workflow no longer may: it is over, though nobody was here to write that down yet. */
  const lapsed = (store: WorkflowsStore, runId: string): boolean => { const run = store.run(runId); return goesByItself(run) && OPEN_RUN_STATES.includes(run.state) && !store.isImported(runId) && !auto.startsIn(store, run.workflow_id); };
  /** The run as it really stands: one that says it runs, with nothing carrying it on here, was interrupted. */
  const standing = (store: WorkflowsStore, runId: string): WorkflowRun => {
    const stored = store.run(runId);
    // While what the person pressed is under way it is shown as that, and can be stopped.
    if (lapsed(store, runId)) return pressed(runId) ? stored : stoppedRun(stored, stored.updated_at);
    return active.has(runId) || moving.has(runId) || beingSent(stored) || store.isImported(runId) ? stored : interruptedRun(stored);
  };
  /** The step done for each thing that this step is, or stands in. */
  const eachOf = (stored: WorkflowRun, stepId: string): EachStep => {
    const found = stored.definition.find((step): step is EachStep => step.type === "each" && (step.step_id === stepId || flatSteps(step.steps).some(inner => inner.step_id === stepId)));
    return found ?? movedOn();
  };
  const standingItem = (store: WorkflowsStore, stored: WorkflowRun, step: EachStep, one: RunItem): WorkflowRun => {
    const small = runOf(stored, step, lapsed(store, stored.run_id) && !active.has(keyOf(stored.run_id, step.step_id, one.id)) ? stoppedItem(runOf(stored, step, one)) : one);
    return one.state === "queued" || active.has(stored.run_id) || moving.has(stored.run_id) || active.has(keyOf(stored.run_id, step.step_id, one.id)) || store.isImported(stored.run_id) ? small : interruptedRun(small);
  };
  /** The run a step stands in: the whole, or the small one of the thing that is named. */
  const placeOf = (store: WorkflowsStore, input: { readonly id: string; readonly step: string; readonly item?: string }): WorkflowRun => {
    const stored = standing(store, input.id);
    if (input.item === undefined) return stored;
    const step = eachOf(stored, input.step);
    return standingItem(store, stored, step, store.item(input.id, step.step_id, input.item));
  };
  const view = (stored: WorkflowRun): RunView => ports.read(store => ({ run: stored, steps: jobSteps(stored, stepTitle), imported: store.isImported(stored.run_id),
    items: Object.fromEntries(stored.definition.flatMap(step => step.type !== "each" ? [] : [[step.step_id, store.items(stored.run_id, step.step_id).map((one): ItemView => {
      const small = standingItem(store, stored, step, one), { id, title } = one, letter = one.steps.some(step => step.sent) ? "sent" as const : one.steps.some(step => step.send && step.state === "skipped") ? "left" as const : undefined;
      const line = { id, title, ...(letter ? { letter } : {}) }, state = one.state === "queued" || one.state === "skipped" ? one.state : small.state;
      return state === "waiting" || state === "checking" || state === "held" ? { ...line, state, steps: small.steps, whole: true } : { ...line, state, steps: small.steps.map(({ step_id, state }) => ({ step_id, state })) };
    })]])) }));
  /** Goes on in the background with this call's own authority. A run is carried on once at a time. */
  const carryOn = async (stored: WorkflowRun, rested?: () => Promise<void>): Promise<void> => {
    if (active.has(stored.run_id)) return;
    const controller = new AbortController();
    active.set(stored.run_id, controller);
    const over = () => { if (active.get(stored.run_id) === controller) active.delete(stored.run_id); };
    try {
      const execution = await ports.background.start(async control => {
        try {
          for (;;) {
            const run = await executor.advance(control, stored.run_id);
            // Something was answered after its last look: it is taken up before this ends, for no other call would.
            if (!executor.more(stored.run_id)) return run;
          }
        }
        // Said while this work may still speak: a run left as running with nothing carrying it on is shown as cut off from now on.
        finally {
          over();
          try { ports.moved(stored); } catch { /* the plugin is stopping, and its page with it */ }
          // A notice that is refused or lost, or a run owed that cannot begin, leaves this one as it is.
          await rested?.().catch(() => undefined);
          await auto.over(stored.workflow_id).catch(() => undefined);
        }
      }, { signal: controller.signal });
      void execution.result.then(over, over);
    } catch (error) { over(); throw error; }
  };

  /** These abilities, those of a service the person has no account of marked so. When the platform cannot say, each is left to its own action to refuse. */
  const known = async (reach: ActionReach, directory: readonly ActionView[], views: readonly ActionView[]): Promise<Ability[]> => {
    const abilities = abilitiesOf(directory, views), query = directory.find(view => view.capability_id === CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID);
    if (!query || !abilities.some(one => one.service)) return abilities;
    const accounts = await reach.invoke({ capability_id: query.capability_id, provider_id: query.provider.provider_id }, {}).then(found => found as readonly { readonly service_id: string }[], () => undefined);
    return accounts ? withAccounts(abilities, new Set(accounts.map(one => one.service_id)), uiText.text("workflows.step.not-connected")) : abilities;
  };
  const carried = createCarried({ projectId, read: ports.read, write: ports.write, titleOf: stepTitle });
  /** Which blanks of an action are there for an object, as its owner says now. */
  const namedBlanks = async (reach: ActionReach): Promise<NamedBlanks> => {
    const views = new Map((await reach.discover()).map(view => [`${view.provider.provider_id}\0${view.capability_id}`, view]));
    const known = new Map<string, readonly string[]>();
    return ({ action }) => {
      const key = `${action.provider_id}\0${action.capability_id}`, view = views.get(key), blanks = known.get(key) ?? (view ? abilityOf(view).fields.flatMap(field => field.subject ? [field.name] : []) : []);
      known.set(key, blanks);
      return blanks;
    };
  };
  /** What each step of one workflow uses, as it is now: the ability it runs, or what its rule can answer. */
  const usedBy = async (reach: ActionReach, definition: readonly WorkflowStep[]) => {
    const directory = await reach.discover(), uses = new Set(flatSteps(definition).flatMap(step => step.type === "ability" ? [`${step.action.provider_id}\0${step.action.capability_id}`] : []));
    const abilities = await known(reach, directory, directory.filter(view => isAbility(view) && uses.has(`${view.provider.provider_id}\0${view.capability_id}`))), rules = judgeRulesOf(directory);
    const named = <T extends { readonly action: ActionReference }>(list: readonly T[], action: ActionReference | undefined) => action && list.find(one => one.action.capability_id === action.capability_id && one.action.provider_id === action.provider_id);
    return (step: WorkflowStep) => ({ ability: step.type === "ability" ? named(abilities, step.action) : undefined, answers: step.type === "judge" ? named(rules, step.rule)?.choices : undefined });
  };

  /** What each step's action is now, for weighing what a workflow does by itself. */
  const abilityNow = async (reach: ActionReach, definition: readonly WorkflowStep[]): Promise<AbilityNow> => {
    const uses = flatSteps(definition).flatMap(step => step.type === "ability" ? [step.action] : []), directory = uses.length ? await reach.discover() : [];
    const views = new Map(directory.filter(isAbility).map(view => [`${view.provider.provider_id}\0${view.capability_id}`, view]));
    return action => { const found = views.get(`${action.provider_id}\0${action.capability_id}`), job = found?.action.background_job; return found && { ...abilityOf(found), ...(job ? { status: { capability_id: job.status.capability_id, provider_id: found.provider.provider_id } } : {}) }; };
  };
  const assertRunnable = async (reach: ActionReach, { steps: definition }: Pick<Workflow, "steps">): Promise<void> => {
    if (!definition.length) throw workflowsErrors.not_ready("Workflow has no steps", { key: "workflows.run.need-step" });
    const used = await usedBy(reach, definition);
    flatSteps(definition).forEach(step => assertReady(definition, step, used(step)));
  };
  /** The person dealt with something of a workflow: what was said about it is over, and where that ended the run, a change that came meanwhile is taken up. */
  const dealtWith = async (workflowId: string): Promise<void> => { await auto.dealt(workflowId); await auto.over(workflowId).catch(() => undefined); };
  /** Stops a run and whatever carries it on or is being sent from it. */
  const halt = async (runId: string): Promise<WorkflowRun> => {
    const { working, stopped } = await ports.write(store => stopIn(store, runId));
    await letGo(runId, working);
    ports.moved(stopped);
    await dealtWith(stopped.workflow_id);
    return stopped;
  };
  /** Ends what a workflow had going by itself. What the person pressed themselves comes to its own end first; the last of that ends the run. */
  const ends = async (runId: string): Promise<void> => { if (pressed(runId)) hush(runId); else await halt(runId); };
  /** The same inside a write, for a run that is over but not written so yet; what it answers goes to `lets` after it. */
  const lapses = (store: WorkflowsStore, runId: string): readonly string[] => {
    if (!pressed(runId)) return stopIn(store, runId).working;
    store.stopItems(store.run(runId), (...one) => active.has(keyOf(runId, ...one)));
    return [];
  };
  const lets = async (runId: string, working: readonly string[]): Promise<void> => { if (pressed(runId)) hush(runId); else await letGo(runId, working); };
  /** Writes that a run is over, and says which conversations were doing a step of it. */
  const stopIn = (store: WorkflowsStore, runId: string): { working: string[]; stopped: WorkflowRun } => {
    store.assertOwnRun(runId);
    const before = store.run(runId), places = [before, ...before.definition.flatMap(step => step.type === "each" ? store.items(runId, step.step_id).map(one => runOf(before, step, one)) : [])];
    return { working: OPEN_RUN_STATES.includes(before.state) ? places.filter(place => OPEN_RUN_STATES.includes(place.state)).flatMap(place => place.steps[currentStep(place)]?.conversation ?? []) : [], stopped: store.stopRun(runId) };
  };
  const cut = () => new ActionError("actions.cancelled", "Workflow run stopped", { text_key: "workflows.error.run-cancelled" });
  /** What carries the run on writes nothing more, however long what it called takes to answer: what is picked out from here on is carried on anew. */
  const hush = (runId: string): void => { active.get(runId)?.abort(cut()); active.delete(runId); };
  const letGo = async (runId: string, working: readonly string[]): Promise<void> => {
    for (const [key, going] of active) if (key.startsWith(runId + "\n")) going.abort(cut());
    hush(runId);
    // The role doing a step stops with the run. Its conversation stays, and a stop that does not reach it leaves the run stopped all the same.
    for (const work of working) await ports.release(work).catch(() => undefined);
  };
  const auto = createAuto({ ports, executor, stepTitle, abilityNow, assertRunnable, standing, isActive: runId => active.has(runId) || moving.has(runId) || pressed(runId), moves, carryOn, ends, stopIn, letGo });
  /** Turned off, or its permission taken back: nothing more is done (C-09). */
  const isLapsed = (runId: string): boolean => ports.read(store => lapsed(store, runId));
  /** Goes on after the person dealt with something: a run that is the workflow's own as the workflow, while that is on, any other as the person. */
  const goesOnAfter = async (run: WorkflowRun): Promise<void> => {
    // Whatever carries it on, or is about to, takes this up as well.
    if (active.has(run.run_id) || handed.has(run.run_id)) { ports.moved(run); return; }
    // Decided at once: nobody may read the run in between and find it cut off.
    if (!goesByItself(run)) { await carryOn(run); return; }
    if (isLapsed(run.run_id)) { await ends(run.run_id); return; }
    handed.add(run.run_id);
    try { await auto.resume(run); }
    catch (error) { ports.moved(run); throw error; }
    finally { handed.delete(run.run_id); }
  };
  /** Once one step was done by the person's own press while the rest was let be: what comes after it goes on, and so does what was answered meanwhile. */
  const goesOnFrom = ({ run_id, outer }: WorkflowRun): Promise<void> => moves(async mark => {
    if (isLapsed(run_id)) { await ends(run_id); return; }
    if (outer) {
      // Stopped while this was on its way: it stays so (C-09).
      const on = await ports.write(store => {
        const run = store.run(run_id);
        if (active.has(run_id) || !OPEN_RUN_STATES.includes(run.state) || lapsed(store, run_id)) return undefined;
        const saved = store.saveRun(run, goesOn(standing(store, run_id), outer.step.step_id));
        mark(run_id);
        return saved;
      });
      if (on) await goesOnAfter(on);
    }
    if (executor.more(run_id)) { mark(run_id); await goesOnAfter(ports.read(store => store.run(run_id))); }
  });
  /**
   * Work with tools in a run that began by itself, or a step refused with nobody there, is done for whoever presses, as them (C-11), and that step alone: what comes after it, and what
   * else the run has to do meanwhile, is the workflow's.
   */
  const doneByPerson = async (place: WorkflowRun, stepId: string): Promise<void> => {
    const { run_id, outer } = place, key = keyOf(run_id, outer?.step.step_id ?? stepId, outer?.item.id), own = new AbortController();
    active.set(key, own);
    const over = () => { if (active.get(key) === own) active.delete(key); };
    try {
      const execution = await ports.background.start(async control => {
        try { await executor.pressed(control, run_id, stepId, outer && { step: outer.step, id: outer.item.id }); }
        finally {
          over();
          try { ports.moved(place); } catch { /* the plugin is stopping, and its page with it */ }
          executor.answered(run_id);
          if (!own.signal.aborted) {
            await goesOnFrom(place).catch(() => undefined);
            // Nothing came after it: the run is over with it.
            await auto.over(place.workflow_id).catch(() => undefined);
          }
        }
      }, { signal: own.signal });
      void execution.result.then(over, over);
    } catch (error) { over(); throw error; }
    if (outer) await goesOnFrom(place);
  };

  /** Every step as it would run now: what it lacks, in words. */
  const gapsOf = (definition: readonly WorkflowStep[], used: Awaited<ReturnType<typeof usedBy>>): StepGaps => Object.fromEntries(flatSteps(definition).flatMap(step => {
    try { assertReady(definition, step, used(step)); return []; }
    catch (error) { return [[step.step_id, refusalReason(asCodedError(error), "workflows.step.action-unavailable")]]; }
  }));

  const undo = async (input: InferActionInput<typeof undoInput>, reach: ActionReach): Promise<RunView> => {
    const find = (stored: WorkflowRun) => stored.steps.findIndex(step => step.step_id === input.step);
    const asked = ports.read(store => { store.assertOwnRun(input.id); return placeOf(store, input); }), declared = asked.steps[find(asked)]?.undo;
    if (!declared) throw workflowsErrors.invalid("Step has no undo command", { key: "workflows.error.undo-none" });
    if (!await reach.find(declared.reference)) throw workflowsErrors.unavailable("Step undo command is unavailable", { key: "workflows.error.undo-unavailable" });
    await reach.check(declared.reference as Required<ActionReference>, declared.input);
    // Marked before it is sent, so of two presses one sends; the mark stays when nobody said what came of it, and only `again` sends once more.
    const change = async (next: (step: RunStep) => RunStep) => {
      const saved = await ports.write(store => {
        const stored = placeOf(store, input), index = find(stored);
        return store.mergeRun(stored, { ...stored, steps: stored.steps.map((step, at) => at === index ? next(step) : step) });
      });
      ports.moved(saved);
      return saved;
    };
    await change(step => {
      if (step.undone_at) throw workflowsErrors.conflict("Step was already undone", { key: "workflows.error.undo-none" });
      if (step.undo_sent_at && !input.again) throw workflowsErrors.uncertain("An earlier undo has no known outcome", { key: "workflows.error.undo-unconfirmed" });
      return { ...step, undo_sent_at: new Date().toISOString() };
    });
    await reach.invoke(declared.reference as Required<ActionReference>, declared.input);
    await change(({ undo_sent_at: _sent, ...step }) => ({ ...step, undone_at: new Date().toISOString() }));
    return view(ports.read(store => standing(store, input.id)));
  };

  return [
    ...workflowPublication.bind(ports.fixedVersions, {
      snapshot: workflowId => ports.read(store => { const { title, steps: definition } = store.get(workflowId); return { title, steps: definition }; }),
      preview: ({ title, steps: definition }) => ({ media_type: "text/plain", text: [title, ...flatSteps(definition).map(stepTitle)].join("\n") }),
      save: (definition, _caller, copyId) => ports.write(store => {
        const made = store.create({ title: definition.title, steps: withFreshIds(parseSteps(definition.steps)) }, copyId);
        return { surface: WORKFLOWS_PLUGIN_ID, id: made.workflow_id, title: made.title };
      }),
    }),
    bind(workflowsActions.list, async input => ports.read(store => {
      const page = store.listPage(input);
      return { ...page, items: page.items.map(item => ({ ...item, ...(item.start ? { on: auto.starts(item.workflow_id), ...(auto.turnedOff(item.workflow_id) ? { turned_off: true as const } : {}) } : {}), ...(item.last_run ? { last_run: { ...item.last_run, state: standing(store, item.last_run.run_id).state } } : {}) })) };
    })),
    bind(workflowsActions.get, async (input, _caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      return { workflow: found, gaps: gapsOf(found.steps, await usedBy(reach, found.steps)), ai_available: ports.textModel().available, auto: auto.view(found, await abilityNow(reach, found.steps)) };
    }),
    bind(workflowsActions.abilities, async (input, _caller, reach) => {
      const directory = await reach.discover();
      return { ...choicePage(await known(reach, directory, offeredOf(directory)), input, one => [one.group, one.title, one.action.provider_id, one.action.capability_id]), objects: objectSourcesOf(directory),
        // Someone who may not read the roles still sees everything else; an AI step then works as the Assistant.
        roles: await reach.invoke(characterRoleActions.list, {}).then(found => found as CharacterRoleCatalog, () => null) };
    }),
    bind(workflowsActions.objects, async (input, _caller, reach) => {
      const source = await reach.find(input.source);
      if (!source?.action.search_source) throw workflowsErrors.unavailable("Object source is not available", { key: "workflows.step.action-unavailable" });
      const { entries, next_cursor } = await reach.invoke(input.source, { cursor: input.cursor ?? null, limit: OBJECTS_AT_ONCE }) as SearchEntriesPage;
      return { items: entries, next_cursor };
    }),
    bind(workflowsActions.judgments, async (input, _caller, reach) => choicePage(judgeRulesOf(await reach.discover()), input, one => [one.title, one.action.provider_id, one.action.capability_id])),
    bind(workflowsActions.create, async input => {
      const definition = parseSteps(input.steps ?? []);
      return { workflow: await ports.write(store => store.create({ title: input.title ?? "", steps: definition, ...(input.start ? { start: parseStart(input.start) } : {}) })) };
    }),
    bind(workflowsActions.update, async (input, caller, reach) => {
      const definition = input.steps === undefined ? undefined : parseSteps(input.steps), start = input.start === undefined ? undefined : input.start && parseStart(input.start);
      for (;;) {
        const { before, record } = ports.read(store => ({ before: store.get(input.id), record: store.auto(input.id) })), steps = definition ?? before.steps;
        // Another name adds nothing, whatever can be asked about its steps just now.
        const keys = record && (definition || start !== undefined ? agreedKeys(steps, start === undefined ? before.start : start ?? undefined, await abilityNow(reach, steps)) : record.now);
        const answer = await ports.write(store => {
          // Saved from elsewhere since it was weighed: what this makes of it is weighed again.
          if (keys && store.get(input.id).revision !== before.revision) return undefined;
          const previous = input.revision === undefined ? undefined : store.get(input.id);
          const saved = store.update(input.id, { ...(input.title === undefined ? {} : { title: input.title }), ...(definition ? { steps: definition } : {}), ...(start === undefined ? {} : { start }) });
          if (keys) auto.edited(store, input.id, caller, keys, before.start);
          return { workflow: saved, ...(previous && input.revision !== previous.revision ? { previous } : {}) };
        });
        // More to do than the person agreed to, or changed by someone else: what it was doing by itself stops with it.
        if (!answer) continue;
        if (keys) { await auto.keep(input.id); if (!auto.starts(input.id)) await auto.stopOwn(input.id); }
        return answer;
      }
    }),
    bind(workflowsActions.delete, async input => { await ports.write(store => store.delete(input.id)); await auto.keep(input.id); await auto.stopOwn(input.id); await auto.dealt(input.id); return { ok: true as const }; }),
    bind(workflowsActions.runs, async input => ports.read(store => {
      const page = store.runsPage(input.id, input);
      return { ...page, items: page.items.map(item => OPEN_RUN_STATES.includes(item.state) ? { ...item, state: standing(store, item.run_id).state } : item) };
    })),
    bind(workflowsActions.run, async input => view(ports.read(store => standing(store, input.id)))),
    bind(workflowsActions.start, async (input, _caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      await assertRunnable(reach, found);
      return moves(async mark => {
        const { started, over } = await ports.write(store => {
          // What was taken back in Settings still stands as if it went on: it holds nothing from the person's own run.
          const over = store.openRuns(input.id).filter(run => lapsed(store, run.run_id)).map(({ run_id }) => ({ run_id, working: lapses(store, run_id) })), started = store.beginRun(found);
          mark(started.run_id);
          return { started, over };
        });
        for (const { run_id, working } of over) await lets(run_id, working);
        await carryOn(started);
        return view(started);
      });
    }),
    bind(workflowsActions.answer, async input => {
      const answerIn = (store: WorkflowsStore, stored: WorkflowRun): WorkflowRun => {
        const at = new Date().toISOString();
        if (input.answer === "skip" || input.answer === "redo") {
          const { run, step, item: one } = stored.outer ?? movedOn(), over = isSettled(one), stands = stored.steps[currentStep(stored)]?.state;
          // What may have been sent is looked into first, and what goes on just now is let be.
          if (input.answer === "redo" ? !over : over || !["waiting", "held", "failed"].includes(stands ?? "")) return movedOn();
          store.saveItem(run, step, one, input.answer === "redo" ? beganAgain(step, one) : leftOut({ ...one, steps: stored.steps }, at));
          return stored;
        }
        if (input.answer === "all" || input.answer === "none") {
          const index = stepToAnswer(stored, input.step, ["waiting"]);
          if (stored.steps[index]!.asks === undefined) return movedOn();
          return store.mergeRun(stored, withStep(stored, index, { state: "running", answer: input.answer }));
        }
        if (input.answer === "read") {
          const index = stepToAnswer(stored, input.step, ["waiting"]), asked = definitionAt(stored, index);
          // Seen: this answer had no way on, so it ends here, as it would have without stopping to show it.
          if (asked.type === "judge") return store.mergeRun(stored, endedAt(stored, index, stored.steps[index]!.verdict!, at));
          if (asked.type !== "review") return movedOn();
          return store.mergeRun(stored, withStep(stored, index, { state: "done", ended_at: at, ...(input.text === undefined ? {} : { output: { text: input.text } }) }));
        }
        // It is still being sent: what came of it is told by the send itself.
        if (active.has(keyOf(input.id, stored.outer?.step.step_id ?? input.step, stored.outer?.item.id))) throw workflowsErrors.conflict("It is still being sent", { key: "workflows.error.still-sending" });
        const checked = input.answer === "done" ? stepToAnswer(stored, input.step, ["checking"]) : -1;
        if (checked >= 0) return store.mergeRun(stored, withStep(stored, checked, { ...(stored.steps[checked]!.send ? { sent: true as const } : {}), state: "done", ended_at: at, output: null }, ["attempted_at", "problem", "send"]));
        const index = stepToAnswer(stored, input.step, ["checking", "held", "failed"]), step = stored.steps[index]!;
        // A send is never repeated from here: it waits for the person's nod again, over what it would send.
        return store.mergeRun(stored, step.send ? withStep(stored, index, { state: "waiting", send: { ...step.send, version: step.send.version + 1 } }, ["attempted_at", "problem"])
          // Work that ended without an answer is handed over anew; work only lost from sight, or not to be read just then, is followed on.
          : withStep(stored, index, { state: "queued" }, ["attempted_at", "problem", "started_at", ...(step.problem && "key" in step.problem && WORK_ENDED.includes(step.problem.key) ? ["conversation"] as const : [])]));
      };
      return moves(async mark => {
        const { answered, on, left, working, theirs } = await ports.write(store => {
          store.assertOwnRun(input.id);
          // Off by now: what it had begun by itself is over, and what the person takes up of it is theirs from here on.
          const before = store.run(input.id), working = goesByItself(before) && !auto.startsIn(store, before.workflow_id) ? lapses(store, input.id) : undefined;
          if (working) store.takeUp(input.id);
          const stored = placeOf(store, input), answered = answerIn(store, stored), run = store.run(input.id);
          // The run goes on with this one, whatever it stood at: it waited, was stopped, or was over. One that is being carried on takes it up by itself.
          const on = stored.outer && (working || !active.has(input.id)) ? store.saveRun(run, goesOn(standing(store, input.id), stored.outer.step.step_id)) : undefined;
          mark(input.id);
          return { answered, on, working, theirs: goesByItself(run) && byPerson(stored, input), left: input.answer === "skip" ? stored.steps[currentStep(stored)]?.conversation : undefined };
        });
        if (working) await lets(input.id, working);
        executor.answered(input.id);
        // Left out, it needs no answer any more. A stop that does not reach the conversation changes nothing here.
        if (left) await ports.release(left).catch(() => undefined);
        if (theirs) await doneByPerson(answered, input.step);
        else if (answered.outer ? on : answered.state === "running") await goesOnAfter(on ?? answered);
        else ports.moved(answered);
        await dealtWith(answered.workflow_id);
        return view(answered.outer ? ports.read(store => store.run(input.id)) : answered);
      });
    }),
    bind(workflowsActions.item, async input => ports.read(store => {
      const stored = placeOf(store, input), one = stored.outer!.item;
      return { item: one.state === "queued" || one.state === "skipped" ? one : { ...one, state: stored.state, steps: stored.steps } };
    })),
    bind(workflowsActions.sendReview, async input => ports.read(store => {
      // `run:step`, and `run:step:thing` for one of many, as the page and a followed task name it.
      const [runId = "", stepId = "", named] = input.request_id.split(":"), of = named === undefined ? {} : { item: decoded(named) }, stored = placeOf(store, { id: runId, step: stepId, ...of }), index = stepToAnswer(stored, stepId, ["waiting"]), send = stored.steps[index]!.send;
      if (!send) throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" });
      const edited = input.draft?.input, content = edited && typeof edited === "object" && !Array.isArray(edited) ? edited as Record<string, unknown> : send.input;
      return {
        request: { summary: stepTitle(definitionAt(stored, index)), requirements: [], approver: { kind: "person" as const }, expires_at: null,
          choices: [{ id: "send", label: { key: "workflows.actions.runs-send.title" }, availability: { available: true as const }, accepts: [], returns: [] }] },
        target: { subject: { kind: "workflow_run", id: runId }, version: [stepId, named, send.version].filter(part => part !== undefined).join(":") },
        round_id: [stepId, named, send.version].filter(part => part !== undefined).join(":"),
        commands: { send: { id: runId, step: stepId, ...of, version: send.version, action: send.action, input: content } },
      };
    })),
    bind(workflowsActions.send, async (input, caller, reach) => {
      const stored = ports.read(store => { store.assertOwnRun(input.id); return placeOf(store, input); });
      const index = stepToAnswer(stored, input.step, ["waiting"]), send = stored.steps[index]!.send;
      if (!send || send.version !== input.version || send.action.capability_id !== input.action.capability_id || send.action.provider_id !== input.action.provider_id)
        throw workflowsErrors.conflict("What waits to be sent changed", { key: "workflows.error.run-changed" });
      const target = await reach.find(send.action);
      // What the action is now counts, not what it was when the step came to it: only a send goes out from here, never a deletion.
      if (!target?.availability.available || !isAbility(target) || !asksPerson(target)) throw workflowsErrors.unavailable("Sending action is unavailable", { key: "workflows.error.action-unavailable", args: { action: stepTitle(definitionAt(stored, index)) } });
      // The input is what the person read last, their own edits included; it is what goes out and what the run keeps.
      const agreed = { ...stored, steps: stored.steps.map((step, at) => at === index ? { ...step, send: { ...send, input: input.input } } : step) };
      // While it is on its way nobody is asked what became of it, and another window cannot send it again.
      // The rest goes on meanwhile: only this step, or this one thing, is taken.
      const key = keyOf(stored.run_id, stored.outer?.step.step_id ?? input.step, stored.outer?.item.id);
      if (active.has(key)) throw workflowsErrors.conflict("It is still being sent", { key: "workflows.error.still-sending" });
      const sending = new AbortController(), control = controlOf(caller);
      active.set(key, sending);
      let sent: WorkflowRun;
      try {
        sent = await executor.perform({ ...control, signal: control.signal ? AbortSignal.any([control.signal, sending.signal]) : sending.signal }, ports.reach({ ...control, work: input.id }), agreed, index, target, input.input as Record<string, unknown>, stored);
        await ports.report(sent, index, sent.steps[index]!.state === "done" ? "succeeded" : "failed");
      }
      // Whoever asks from here on finds the run over, standing, or already carried on below: never as cut off.
      finally { active.delete(key); ports.moved(stored); }
      executor.answered(input.id);
      // The person's nod was for this one send.
      await goesOnFrom(sent);
      await dealtWith(sent.workflow_id);
      return view(ports.read(store => store.run(input.id)));
    }),
    bind(workflowsActions.stop, async input => view(await halt(input.id))),
    bind(workflowsActions.undoStep, (input, caller) => undo(input, ports.reach({ ...controlOf(caller), work: input.id }))),
    bind(workflowsActions.autoLook, (input, caller, reach) => auto.look(input.id, controlOf(caller), reach)),
    bind(workflowsActions.autoReview, (input, _caller, reach) => auto.review(input.request_id, reach)),
    bind(workflowsActions.autoOpen, async (input, caller, reach) => { const was = auto.turnedOff(input.id), opened = await auto.open(input, controlOf(caller), reach); if (was) await auto.dealt(input.id); return opened; }),
    bind(workflowsActions.autoClose, async input => { await auto.close(input.id); return { on: false as const }; }),
    bind(workflowsActions.autoWake, async (input, caller) => {
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== WORKFLOWS_PLUGIN_ID) throw new ActionError("actions.forbidden", "Only Workflows takes its own times", { text_key: "common.error.forbidden" });
      await auto.due(input);
      return { taken: true as const };
    }),
    bind(workflowsActions.begin, async (input, caller) => view(await auto.begin(input, caller))),
    bind(workflowsActions.carryOn, async (input, caller) => view(await auto.carriesOn(input.id, caller))),
    bind(workflowsActions.carriedOffer, async (_input, _caller, reach) => carried.offer(await namedBlanks(reach))),
    bind(workflowsActions.carriedAdopt, async (input, _caller, reach) => carried.adopt(input as unknown as ContentAdoptionInput<CarriedWorkflow>, await namedBlanks(reach),
      // Whoever may not read the roles still gets the workflow; the steps that need one say so.
      () => reach.invoke(characterRoleActions.list, {}).then(found => found as CharacterRoleCatalog, () => null))),
    bind(workflowsActions.carriedRead, async (input, _caller, reach) => carried.read(input as unknown as ContentAdoptionReadInput<CarriedWorkflow>, await namedBlanks(reach))),
    bind(workflowsActions.carriedRevert, async input => carried.revert(input as unknown as ContentAdoptionRevertInput)),
    bind(workflowsActions.usages, async input => ({ usages: ports.read(store => store.list()).flatMap(flow => usagesOf(flow, input.action)) })),
    ...createWorkflowsSearchHandlers(projectId, ports.read, standing),
  ];
}

/**
 * Whether trying this step again in a run of the workflow's own is done as whoever presses, that step alone: work with tools (C-11), and what it was
 * refused for want of a person. Anything else goes on as the workflow.
 */
const byPerson = (stored: WorkflowRun, input: { readonly step: string; readonly answer: string }): boolean => {
  const step = flatSteps(stored.definition).find(one => one.step_id === input.step), stands = stored.steps.find(one => one.step_id === input.step);
  return input.answer === "again" && (step?.type === "ai" && step.how === "work" || !!stands && asksForPress(stands));
};

/** Where a workflow names an action: a step that runs it, or a judge step that decides by it. */
function usagesOf(flow: Workflow, action: ActionReference): ActionUsage[] {
  return flatSteps(flow.steps).flatMap(step => {
    const named = step.type === "ability" ? step.action : step.type === "judge" ? step.rule : undefined;
    return named && referencesAction(named, action) ? [{ usage_id: `${flow.workflow_id}:${step.step_id}`, enabled: true, detail: stepTitle(step),
      title: uiText.text("workflows.usage.step", { workflow: flow.title || uiText.text("workflows.flow.untitled"), step: numberOf(flow.steps, step.step_id)! }) }] : [];
  });
}

/** What a nested call carries of the running one: its stop signal, its checks before an effect and its final authority check. */
export function controlOf(caller: ActionExecutionContext): PluginExecutionControl {
  return { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, ...(caller.project_id ? { project_id: caller.project_id } : {}),
    ...(caller.assert_authority_current ? { assert_authority_current: caller.assert_authority_current } : {}) } as PluginExecutionControl;
}
