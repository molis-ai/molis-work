import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  CONTENT_ADOPTION_RESULT_SCHEMA, CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, CONTENT_OFFER_INPUT_SCHEMA,
  contentAdoptionInputSchema, contentAdoptionReadInputSchema, contentAdoptionReadOutputSchema, contentOfferOutputSchema,
  type ContentAdoptionReadOutput, type ContentAdoptionResult, type ContentAdoptionRevertResult, type ContentOfferOutput,
} from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { objectSchema as object, createActionDefinition, onlyTakesBack, definePublishedKind, defineSelfRunningAction, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingSchema } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  defineActionUsagesAction, type ActionDefinition, type ActionExecutionContext, type ActionSchema, type BackgroundJobStep, type InferActionInput,
  type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { Ability, JudgeRule, ObjectSource, StepRoles } from "./catalog.js";
import { CARRIED_SCHEMA, type CarriedWorkflow } from "./carried.js";
import { WORKFLOWS_PLUGIN_ID } from "./errors.js";
import { autoSchemas, type AutoLook, type AutoView } from "./auto-actions.js";
import type { RunItem, Workflow, WorkflowRun } from "./run.js";
import type { RunPorts } from "./runs.js";
import { workflowsPresentationValues } from "./presentation.js";
import { workflowsSearchActions } from "./search.js";
import { pageFields, pageOutput, type RunSummary, type WorkflowSummary } from "./store.js";
import type { WorkflowStep } from "./steps.js";
import type { StepGaps } from "./uses.js";

/** Where the handlers read and write, and how they reach the rest of the directory: always as the running call, never as the plugin itself. */
export interface WorkflowsActionPorts extends RunPorts {
  readonly fixedVersions: PluginFixedVersionsClient;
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
export const OBJECTS_AT_ONCE = 200;
const objectsInput = object({ source: reference, cursor: { type: ["string", "null"] } }, ["source"]);
const runsInput = object({ id, ...pageFields }, ["id"]);
const item = { ...text, minLength: 1, description: "Which thing, by its id in `items`, when the step is done for each one." } as const;
const answerInput = object({ id, step: id, item, answer: { enum: ["again", "done", "read", "skip", "redo", "all", "none"] }, text }, ["id", "step", "answer"]);
const itemInput = object({ id, step: id, item }, ["id", "step", "item"]);
const sendInput = object({ id, step: id, item, version: { type: "integer", minimum: 1 }, action: reference, input: { type: "object" } }, ["id", "step", "version", "action", "input"]);
export const undoInput = object({ id, step: id, item, again: { type: "boolean", description: "Send the undo once more after its outcome was not known. Only after checking at the destination that nothing was taken back." } }, ["id", "step"]);

type Declared = Partial<Pick<ActionDefinition["action"], "audiences" | "execution" | "invalidates" | "result_subject" | "background_job" | "job_report" | "subject_kinds"
  | "undo" | "nothing_to_undo" | "removes_subject" | "deletes" | "requires_trusted_decision" | "trusted_decision_request" | "trusted_send" | "trusted_grant">>;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], declared: Declared = {}) => createActionDefinition<InferActionInput<S>, O>(`workflows.${name}`, operation, { title, description, ...declared,
  // A step waits on other plugins and on a model; the store's own comparison keeps concurrent calls safe.
  scheduling: "concurrent", audiences: declared.audiences ?? ["user", "agent", "mcp"], permissions, subject_kinds: declared.subject_kinds ?? ["workflow"], input_schema: input, output_schema: output });

/** What takes a change to a workflow back: what stood before an edit, that it was deleted, or neither for one that was just made. `revision` is as the change left it. */
export interface WorkflowUndo { readonly workflow_id: string; readonly revision: number; readonly before?: Pick<Workflow, "title" | "steps" | "start">; readonly deleted?: true }
const workflowUndo = object({ workflow_id: id, revision: { type: "integer", minimum: 1 }, before: object({ title: text, steps, start: { type: "object" } }, ["title", "steps"]), deleted: { const: true } }, ["workflow_id", "revision"]);
const undo = { capability_id: "workflows.restore", input: { undo: "undo" } } as const;
const workflowWrite: Declared = { undo, invalidates: ["self", "search"], result_subject: { id: "workflow.workflow_id", revision: "workflow.revision" } };
/** A command that carries a run on answers at once; whoever started it follows the run by `workflows.runs.get`, on a task board too. */
const carries: Declared = { invalidates: ["self"], result_subject: { id: "run.workflow_id" }, execution: { cost: "metered" }, background_job: {
  status: { capability_id: "workflows.runs.get" }, id: "run.run_id", input: "id", state: "run.state", done: ["done", "ended", "stopped"], failed: [] } };

/** One thing of a step done for each, as a list shows it: what waits for the person is whole, of any other only where its steps stand (`workflows.runs.item` has the rest). */
export type ItemView = Pick<RunItem, "id" | "title" | "state" | "steps"> & { readonly whole?: true; /** What became of the letter it had. */ readonly letter?: "sent" | "left" };
export interface RunView { readonly run: WorkflowRun; readonly steps: readonly BackgroundJobStep[]; readonly imported: boolean; /** By the step that is done for each of them. */ readonly items: Readonly<Record<string, readonly ItemView[]>>; /** Steps whose result was left out, since the caller has it (`have`). */ readonly same?: readonly string[] }

const sendReview = define<TrustedReviewOffer>()("runs.send-review", "发送前确认",
  "Show exactly what a waiting step would send, for the person to read and edit before sending it.", "query", TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" }, read,
  { audiences: ["user"], subject_kinds: ["workflow_run"] });

const autoReview = define<TrustedReviewOffer>()("auto.review", "核对自动运行范围",
  "Show what a workflow would do by itself, for the person to read before turning it on.", "query", autoSchemas.review, { type: "object" }, read, { audiences: ["user"] });

export const workflowsActions = {
  list: define<Page<WorkflowSummary>>()("list", "工作流列表", "List the project's workflows by most recent edit, each with its latest run.", "query", object(pageFields, []), object(pageOutput(workflow)), read),
  get: define<{ workflow: Workflow; gaps: StepGaps; ai_available: boolean; auto: AutoView | null }>()("get", "读取工作流",
    "Read a workflow's steps. `gaps` says, by step, what keeps it from running as it stands. `auto` says whether it starts by itself here, when next, and why not.", "query", object({ id }), object({ workflow, gaps: { type: "object" }, ai_available: { type: "boolean" }, auto: { type: ["object", "null"] } }), read),
  abilities: define<Page<Ability> & { objects: readonly ObjectSource[]; roles: StepRoles | null }>()("abilities.list", "工作流可用操作",
    "Page through what a workflow step can do: every action a plugin opens to workflows, with the blanks it takes (`fields`) and what it hands on to later steps (`gives`). An `external_send` ability always waits for the person's OK at that step. `objects` lists where to pick the things they act on, and `roles` whom an `ai` step can be given to, by its `how`: `role` and `title` of one that is `available` make the step's `role` ({ ref, title }).",
    "query", object(pageFields, []), object({ ...pageOutput({ type: "object" }), objects: { type: "array" }, roles: { type: ["object", "null"] } }), read),
  objects: define<{ items: readonly SearchEntry[]; next_cursor: string | null }>()("objects.list", "可选条目",
    "List the objects of one source from `workflows.abilities.list`, a page at a time.", "query", objectsInput, object({ items: { type: "array" }, next_cursor: { type: ["string", "null"] } }), read),
  judgments: define<Page<JudgeRule>>()("judgments.list", "可用的判断规则", "Page through the judgment rules a judge step can decide by, with the answers each can give.", "query",
    object(pageFields, []), object(pageOutput({ type: "object" })), read),
  create: define<{ workflow: Workflow; undo: WorkflowUndo }>()("create", "新建工作流",
    "Create a workflow from ordered steps. A step is one of: `ability` ({ action, title, group, subject?, input }), `ai` ({ how: write | work, instructions, uses, role?, parts? }; work has the role do it in a conversation with its tools), `judge` ({ uses, rule and pass, or test }) and `review` ({ uses }). To do different things for different answers, give a `judge` step `paths` instead of `pass`: [{ when: [answers], steps: [...] }], each answer on one path, a `test` answering \"yes\" or \"no\"; the path taken is done, then the steps below go on. An answer on no path ends the run, or with `otherwise: \"show\"` stops for the person first. Nothing outside a path can read what a step on it handed on. To do the same for each thing in a list, add `each` ({ uses: [the list], steps: [...] }) to the workflow's own steps: inside it `{ step: <its step_id>, path: \"item.<field>\" }` is the thing at hand, after it `done` and `skipped` count them. Things done by an earlier run are left out unless `all: true`. Every step has a `step_id`. A blank in `input` is { value }, { step, path } for something an earlier step handed on, or { text: [...] } mixing words and such values. Creating never runs it.",
    "local_write", createInput, object({ workflow, undo: workflowUndo }), write, workflowWrite),
  update: define<{ workflow: Workflow; previous?: Workflow; undo: WorkflowUndo }>()("update", "修改工作流",
    "Update the title or steps. The last save wins. Include the revision you read to get the previous workflow back when another save came between.", "local_write", updateInput,
    object({ workflow, previous: workflow, undo: workflowUndo }, ["workflow", "undo"]), write, workflowWrite),
  delete: define<{ ok: true; undo: WorkflowUndo; title: string }>()("delete", "删除工作流", "Remove a workflow from the list and keep its past runs. It stops starting by itself. workflows.restore brings it back, but only the person can turn that on again.", "local_write", object({ id }), object({ ok: { const: true }, undo: workflowUndo, title: text }), write, { invalidates: ["self", "search"], removes_subject: true, deletes: true, undo }),
  restore: onlyTakesBack(define<{ ok: true }>()("restore", "撤销对工作流的改动", "Take back one creation, edit or deletion of a workflow, given its undo unchanged. Refused when the workflow changed, or a new one ran, since. Starting by itself, once off, stays off.", "local_write",
    object({ undo: workflowUndo }), object({ ok: { const: true } }), write, { invalidates: ["self", "search"], result_subject: false })),
  runs: define<Page<RunSummary> & { total: number }>()("runs.list", "运行记录", "List a workflow's runs, newest first, with each step's state.", "query", runsInput, object({ ...pageOutput(run), total: { type: "integer" } }), read),
  run: define<RunView>()("runs.get", "读取运行详情", "Read one run: where it stands, and what each step handed on.", "query",
    object({ id, have: { type: "array", items: text, description: "Results the caller has from an earlier read, each as `<step_id>@<ended_at>`. They are left out and their steps named in `same`." } }, ["id"]),
    object({ run, steps: { type: "array", items: object({ id: text, title: text, state: text }) }, imported: { type: "boolean" }, same: { type: "array", items: text } }, ["run", "steps", "imported"]), read,
    { job_report: { state: "run.state", title: "run.title", waiting: ["waiting", "checking", "held"], steps: "steps", open: { surface: WORKFLOWS_PLUGIN_ID, id: "run.workflow_id" } } }),
  start: define<RunView>()("runs.start", "开始运行", "Start a workflow and report its returned state. It may wait for review, require a decision about an unknown outcome or pause on a failed step. Starting a run does not establish completion.",
    "local_write", object({ id }), runView, carry, carries),
  // The person's own answers at a step. An Agent that started a run does not answer for them.
  answer: define<RunView>()("runs.answer", "处理暂停步骤",
    "The person's answer where a run, or one thing in it (`item`), stands: `again` tries the step once more, `done` says what was not known did happen, `read` lets reviewed text go on, with their edits in `text`. For one thing also `skip`, and `redo` from the start. A step that asks about things that were there before takes `all` or `none`.",
    "local_write", answerInput, runView, carry, { ...carries, audiences: ["user"] }),
  sendReview,
  // C-08: the one way anything leaves this computer from a workflow. The platform holds the person's decision to exactly this action and input, once.
  send: define<RunView>()("runs.send", "确认发送", "Send what the person has just read and agreed to, once, and carry the run on.", "local_write", sendInput,
    runView, carry, { ...carries, audiences: ["user"], subject_kinds: ["workflow_run"], result_subject: { id: "run.run_id" },
      requires_trusted_decision: true, trusted_decision_request: { capability_id: sendReview.capability_id }, trusted_send: { action: "action", input: "input" } }),
  stop: define<RunView>()("runs.stop", "停止运行", "Stop a run. What earlier steps did stays; a step that waits to send is not sent.", "local_write", object({ id }),
    runView, write, { invalidates: ["self"], result_subject: { id: "run.workflow_id" }, nothing_to_undo: true }),
  item: define<{ item: RunItem }>()("runs.item", "读取单条处理进度", "Read one thing a step was done for in a run: its own steps and what they handed on.", "query", itemInput, object({ item: { type: "object" } }), read),
  undoStep: define<RunView>()("runs.undo-step", "撤销步骤", "Take back what one step did, with its own plugin's undo. Later steps are not touched.", "local_write", undoInput,
    runView, write, { invalidates: ["self"], result_subject: { id: "run.workflow_id" } }),
  // Starting by itself (decision 119). Only the person turns it on, on the platform's own card; the last three are the platform's and the workflow's own.
  autoLook: define<AutoLook>()("auto.look", "查看自动运行前的待处理数量", "Before turning a workflow on: how many things an earlier run left, and how many are there already.", "query", autoSchemas.look, object({ left: { type: "integer" }, old: { type: "integer" }, later: { type: "boolean" }, request: text }), read, { audiences: ["user"] }),
  autoReview,
  autoOpen: define<{ on: true }>()("auto.open", "开启自动运行", "Turn on starting by itself for exactly what the person has just read.", "local_write", autoSchemas.open, object({ on: { const: true } }), write,
    { audiences: ["user"], invalidates: ["self"], requires_trusted_decision: true, trusted_decision_request: { capability_id: autoReview.capability_id }, trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } }),
  autoClose: define<{ on: false }>()("auto.close", "关闭自动运行", "Turn off starting by itself. A run it started by itself stops; one the person started goes on.", "local_write", autoSchemas.close, object({ on: { const: false } }), write, { invalidates: ["self"], audiences: ["user", "agent", "workflow", "mcp"] }),
  autoRunning: defineSelfRunningAction("workflows.auto.running", "自动运行的工作流", ["workflows:read"]),
  autoWake: define<{ taken: true }>()("auto.wake", "定时唤醒工作流", "The platform woke Workflows for one of its times.", "local_write", autoSchemas.wake, object({ taken: { const: true } }), tells, { audiences: ["plugin"], subject_kinds: [], invalidates: ["self", "overview"], execution: { cost: "metered" } }),
  begin: define<RunView>()("runs.begin", "自动开始运行", "A workflow the person turned on starts at its time.", "local_write", autoSchemas.begin, runView, tells, { ...carries, audiences: ["workflow"] }),
  carryOn: define<RunView>()("runs.carry-on", "自动继续运行", "A run that started by itself goes on as the workflow after the person dealt with what it waited for.", "local_write", autoSchemas.carryOn, runView, tells, { ...carries, audiences: ["workflow"] }),
  // What another space can take of a workflow, and how it comes in (118-4). The platform's scenes call these for the person.
  carriedOffer: define<ContentOfferOutput<CarriedWorkflow>>()("carried.offer", "列出可复用的工作流", "List this project's workflows as another project could take them: steps, judgments and written words, without the objects, accounts or automatic start chosen here.", "query",
    CONTENT_OFFER_INPUT_SCHEMA, contentOfferOutputSchema(CARRIED_SCHEMA), read, { audiences: ["user"] }),
  carriedAdopt: define<ContentAdoptionResult>()("carried.adopt", "导入工作流", "Make a workflow here from one another project offered. Nothing in it starts by itself.", "local_write",
    contentAdoptionInputSchema(CARRIED_SCHEMA), CONTENT_ADOPTION_RESULT_SCHEMA, write, { audiences: ["user"], invalidates: ["self", "search"], result_subject: { id: "subject.id", revision: "revision" } }),
  carriedRead: define<ContentAdoptionReadOutput<CarriedWorkflow>>()("carried.read", "核对已导入的工作流", "Read what stands here of workflows another project offered.", "query",
    contentAdoptionReadInputSchema(CARRIED_SCHEMA), contentAdoptionReadOutputSchema(), read, { audiences: ["user"] }),
  carriedRevert: define<ContentAdoptionRevertResult>()("carried.revert", "撤销导入的工作流", "Take back a workflow that came from another project, unless it was changed since.", "local_write",
    CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, write, { audiences: ["user"], invalidates: ["self", "search"] }),
  usages: defineActionUsagesAction("workflows.usages", "工作流使用位置", read),
  searchEntries: workflowsSearchActions.entries,
  directoryList: workflowsSearchActions.directoryList,
  subject: workflowsSearchActions.subject,
  presentation: workflowsPresentationValues,
};

type PublishedDefinition = { title: string; steps: readonly WorkflowStep[] };
export const workflowPublication = definePublishedKind<PublishedDefinition>({
  kind: "workflow", artifact_type_id: "workflows.definition", title: "工作流", title_text: { key: "workflows.definition.artifact" }, read: ["workflows:read"], write: ["workflows:write"],
});

export const WORKFLOWS_ACTIONS: readonly ActionDefinition[] = [...Object.values(workflowsActions), ...workflowPublication.actions];
export const WORKFLOWS_ACTION_PERMISSIONS = [...new Set(WORKFLOWS_ACTIONS.flatMap(definition => definition.action.permissions))];

/** What a nested call carries of the running one: its stop signal, its checks before an effect and its final authority check. */
export function controlOf(caller: ActionExecutionContext): PluginExecutionControl {
  return { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, ...(caller.project_id ? { project_id: caller.project_id } : {}),
    ...(caller.assert_authority_current ? { assert_authority_current: caller.assert_authority_current } : {}) } as PluginExecutionControl;
}
