import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginBackgroundClient, PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { objectSchema as object, createActionDefinition, definePublishedKind, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  ActionError, bindActionHandler, defineActionUsagesAction, referencesAction,
  CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type ActionSchema, type ActionUsage, type ActionView, type BackgroundJobStep, type InferActionInput,
  type SearchEntriesPage, type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { abilitiesOf, asksPerson, isAbility, judgeRulesOf, objectSourcesOf, offeredOf, withAccounts, type Ability, type JudgeRule, type ObjectSource } from "./catalog.js";
import { asCodedError, refusalReason, WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { assertReady, createExecutor, type ActionReach, type ExecutionPorts } from "./execute.js";
import { beganAgain, currentStep, endedAt, goesOn, interruptedRun, isSettled, jobSteps, OPEN_RUN_STATES, runOf, stepToAnswer, withStep, type RunItem, type RunStep, type Workflow, type WorkflowRun } from "./run.js";
import { createWorkflowsSearchHandlers, workflowsSearchActions } from "./search.js";
import { choicePage, pageFields, pageOutput, type RunSummary, type WorkflowSummary, type WorkflowsStore } from "./store.js";
import { definitionAt, flatSteps, numberOf, parseSteps, withFreshIds, type EachStep, type WorkflowStep } from "./steps.js";

/** Where the handlers read and write, and how they reach the rest of the directory: always as the running call, never as the plugin itself. */
export interface WorkflowsActionPorts extends Omit<ExecutionPorts, "titleOf" | "sending"> {
  readonly fixedVersions: PluginFixedVersionsClient;
  readonly background: Pick<PluginBackgroundClient, "start">;
}

const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 200 } as const;
const steps = { type: "array", items: { type: "object" } } as const;
const reference = object({ capability_id: id, provider_id: id });
const workflow = { type: "object", properties: { workflow_id: text, title: text, steps, revision: { type: "integer" } }, required: ["workflow_id", "title", "steps", "revision"] };
const run = { type: "object", properties: { run_id: text, workflow_id: text, title: text, state: text, steps }, required: ["run_id", "workflow_id", "title", "state", "steps"] };
const runView = object({ run, steps: { type: "array" }, imported: { type: "boolean" }, items: { type: "object" } });
const read = ["workflows:read"], write = ["workflows:write"], carry = [...write, "model:invoke"];

const createInput = object({ title: text, steps }, []);
const updateInput = object({ id, revision: { type: "integer", minimum: 1 }, title: text, steps }, ["id"]);
const objectsInput = object({ source: reference, cursor: { type: ["string", "null"] } }, ["source"]);
const runsInput = object({ id, ...pageFields }, ["id"]);
const item = { ...text, minLength: 1, description: "Which thing, by its id in `items`, when the step is done for each one." } as const;
const answerInput = object({ id, step: id, item, answer: { enum: ["again", "done", "read", "skip", "redo", "all", "none"] }, text }, ["id", "step", "answer"]);
const itemInput = object({ id, step: id, item }, ["id", "step", "item"]);
const sendInput = object({ id, step: id, item, version: { type: "integer", minimum: 1 }, action: reference, input: { type: "object" } }, ["id", "step", "version", "action", "input"]);
const undoInput = object({ id, step: id, item, again: { type: "boolean", description: "Send the undo once more after its outcome was not known. Only after checking at the destination that nothing was taken back." } }, ["id", "step"]);

type Declared = Partial<Pick<ActionDefinition["action"], "audiences" | "execution" | "invalidates" | "result_subject" | "background_job" | "job_report" | "subject_kinds"
  | "requires_trusted_decision" | "trusted_decision_request" | "trusted_send">>;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], declared: Declared = {}) => createActionDefinition<InferActionInput<S>, O>(`workflows.${name}`, operation, { title, description, ...declared,
  // A step waits on other plugins and on a model; the store's own comparison keeps concurrent calls safe.
  scheduling: "concurrent", audiences: declared.audiences ?? ["user", "agent", "mcp"], permissions, subject_kinds: declared.subject_kinds ?? ["workflow"], input_schema: input, output_schema: output });

const workflowWrite: Declared = { invalidates: ["self", "search"], result_subject: { id: "workflow.workflow_id", revision: "workflow.revision" } };
/** A command that carries a run on answers at once; whoever started it follows the run by `workflows.runs.get`, on a task board too. */
const carries: Declared = { result_subject: { id: "run.workflow_id" }, execution: { cost: "metered" }, background_job: {
  status: { capability_id: "workflows.runs.get" }, id: "run.run_id", input: "id", state: "run.state", done: ["done", "ended", "stopped"], failed: [] } };

/** What the page needs beside a workflow: why a step cannot run as it stands. A step that can has no entry. */
export type StepGaps = Readonly<Record<string, string>>;
/** One thing of a step done for each, as a list shows it: what waits for the person is whole, of any other only where its steps stand (`workflows.runs.item` has the rest). */
export type ItemView = Pick<RunItem, "id" | "title" | "state" | "steps"> & { readonly whole?: true };
export interface RunView { readonly run: WorkflowRun; readonly steps: readonly BackgroundJobStep[]; readonly imported: boolean; /** By the step that is done for each of them. */ readonly items: Readonly<Record<string, readonly ItemView[]>> }

const sendReview = define<TrustedReviewOffer>()("runs.send-review", "发出前看一眼",
  "Show exactly what a waiting step would send, for the person to read and edit before sending it.", "query", TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" }, read,
  { audiences: ["user"], subject_kinds: ["workflow_run"] });

export const workflowsActions = {
  list: define<Page<WorkflowSummary>>()("list", "工作流列表", "List the project's workflows by most recent edit, each with its latest run.", "query", object(pageFields, []), object(pageOutput(workflow)), read),
  get: define<{ workflow: Workflow; gaps: StepGaps; ai_available: boolean }>()("get", "读取工作流",
    "Read a workflow's steps. `gaps` says, by step, what keeps it from running as it stands.", "query", object({ id }), object({ workflow, gaps: { type: "object" }, ai_available: { type: "boolean" } }), read),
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
    runView, write, { result_subject: { id: "run.workflow_id" } }),
  item: define<{ item: RunItem }>()("runs.item", "一条做到哪了", "Read one thing a step was done for in a run: its own steps and what they handed on.", "query", itemInput, object({ item: { type: "object" } }), read),
  undoStep: define<RunView>()("runs.undo-step", "撤销一步", "Take back what one step did, with its own plugin's undo. Later steps are not touched.", "local_write", undoInput,
    runView, write, { result_subject: { id: "run.workflow_id" } }),
  usages: defineActionUsagesAction("workflows.usages", "工作流里的使用位置", read),
  searchEntries: workflowsSearchActions.entries,
  directoryList: workflowsSearchActions.directoryList,
  subject: workflowsSearchActions.subject,
};

type PublishedDefinition = { title: string; steps: readonly WorkflowStep[] };
export const workflowPublication = definePublishedKind<PublishedDefinition>({
  kind: "workflow", artifact_type_id: "workflows.definition", title: "工作流", title_text: { key: "workflows.definition.artifact" }, read: ["workflows:read"], write: ["workflows:write"],
});

export const WORKFLOWS_ACTIONS: readonly ActionDefinition[] = [...Object.values(workflowsActions), ...workflowPublication.actions];
export const WORKFLOWS_ACTION_PERMISSIONS = [...new Set(WORKFLOWS_ACTIONS.flatMap(definition => definition.action.permissions))];

const decoded = (text: string): string => { try { return decodeURIComponent(text); } catch { return movedOn(); } };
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

  const inScope = (caller: ActionExecutionContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow requested for another project", { text_key: "common.error.forbidden" });
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext, reach: ActionReach) => Promise<O>) => bindActionHandler(definition, async (input, caller) => {
    inScope(caller);
    return handle(input, caller, ports.reach(controlOf(caller)));
  });

  /** What is being carried on or sent here just now, as `active` names it. */
  const keyOf = (runId: string, stepId?: string, itemId?: string) => [runId, stepId, itemId].filter(part => part !== undefined).join("\n");
  const executor = createExecutor({ ...ports, titleOf: stepTitle, sending: (...one) => active.has(keyOf(...one)) });

  /** The run as it really stands: one that says it runs, with nothing carrying it on here, was interrupted. */
  const standing = (store: WorkflowsStore, runId: string): WorkflowRun => {
    const stored = store.run(runId);
    return active.has(runId) || store.isImported(runId) ? stored : interruptedRun(stored);
  };
  /** The step done for each thing that this step is, or stands in. */
  const eachOf = (stored: WorkflowRun, stepId: string): EachStep => {
    const found = stored.definition.find((step): step is EachStep => step.type === "each" && (step.step_id === stepId || flatSteps(step.steps).some(inner => inner.step_id === stepId)));
    return found ?? movedOn();
  };
  const standingItem = (store: WorkflowsStore, stored: WorkflowRun, step: EachStep, one: RunItem): WorkflowRun => {
    const small = runOf(stored, step, one);
    return one.state === "queued" || active.has(stored.run_id) || active.has(keyOf(stored.run_id, step.step_id, one.id)) || store.isImported(stored.run_id) ? small : interruptedRun(small);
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
      const small = standingItem(store, stored, step, one), { id, title } = one, state = one.state === "queued" || one.state === "skipped" ? one.state : small.state;
      return state === "waiting" || state === "checking" || state === "held" ? { id, title, state, steps: small.steps, whole: true } : { id, title, state, steps: small.steps.map(({ step_id, state }) => ({ step_id, state })) };
    })]])) }));
  const goOn = (runId: string, stepId: string) => ports.write(store => { const stored = store.run(runId); return store.saveRun(stored, goesOn(stored, stepId)); });

  /** The step at which a run nothing carries on can go on by itself: something in it can, or it only waited for things that are all settled now. */
  const left = (runId: string): string | undefined => ports.read(store => {
    const stored = store.run(runId);
    return stored.definition.find(step => {
      if (step.type !== "each") return false;
      const items = store.standings(runId, step.step_id), going = items.filter(one => active.has(keyOf(runId, step.step_id, one.id)));
      return items.some(one => (one.state === "queued" || one.state === "running") && !going.includes(one))
        || stored.state === "waiting" && stored.steps.find(one => one.step_id === step.step_id)?.state === "waiting" && items.length > 0 && !going.length && items.every(one => isSettled(one) || one.state === "stopped");
    })?.step_id;
  });

  /** Goes on in the background with this call's own authority. A run is carried on once at a time. */
  const carryOn = async (stored: WorkflowRun): Promise<void> => {
    if (active.has(stored.run_id)) return;
    const controller = new AbortController();
    active.set(stored.run_id, controller);
    const over = () => { if (active.get(stored.run_id) === controller) active.delete(stored.run_id); };
    try {
      const execution = await ports.background.start(async control => {
        try {
          let run = await executor.advance(control, stored.run_id);
          // Something was answered after the last look at the things: it is taken up before this ends, for no other call would.
          for (let at = left(stored.run_id); at; at = left(stored.run_id)) { await goOn(stored.run_id, at); run = await executor.advance(control, stored.run_id); }
          return run;
        }
        // Said while this work may still speak: a run left as running with nothing carrying it on is shown as cut off from now on.
        finally { over(); try { ports.moved(stored); } catch { /* the plugin is stopping, and its page with it */ } }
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
  /** What each step of one workflow uses, as it is now: the ability it runs, or what its rule can answer. */
  const usedBy = async (reach: ActionReach, definition: readonly WorkflowStep[]) => {
    const directory = await reach.discover(), uses = new Set(flatSteps(definition).flatMap(step => step.type === "ability" ? [`${step.action.provider_id}\0${step.action.capability_id}`] : []));
    const abilities = await known(reach, directory, directory.filter(view => isAbility(view) && uses.has(`${view.provider.provider_id}\0${view.capability_id}`))), rules = judgeRulesOf(directory);
    const named = <T extends { readonly action: ActionReference }>(list: readonly T[], action: ActionReference | undefined) => action && list.find(one => one.action.capability_id === action.capability_id && one.action.provider_id === action.provider_id);
    return (step: WorkflowStep) => ({ ability: step.type === "ability" ? named(abilities, step.action) : undefined, answers: step.type === "judge" ? named(rules, step.rule)?.choices : undefined });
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
    const change = (next: (step: RunStep) => RunStep) => ports.write(store => {
      const stored = placeOf(store, input), index = find(stored);
      return store.mergeRun(stored, { ...stored, steps: stored.steps.map((step, at) => at === index ? next(step) : step) });
    });
    await change(step => {
      if (step.undone_at) throw workflowsErrors.conflict("Step was already undone", { key: "workflows.error.undo-none" });
      if (step.undo_sent_at && !input.again) throw workflowsErrors.uncertain("An earlier undo has no known outcome", { key: "workflows.error.undo-unconfirmed" });
      const { undo_problem: _problem, ...rest } = step;
      return { ...rest, undo_sent_at: new Date().toISOString() };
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
      return { ...page, items: page.items.map(item => item.last_run ? { ...item, last_run: { ...item.last_run, state: standing(store, item.last_run.run_id).state } } : item) };
    })),
    bind(workflowsActions.get, async (input, _caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      return { workflow: found, gaps: gapsOf(found.steps, await usedBy(reach, found.steps)), ai_available: ports.textModel().available };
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
      const { entries, next_cursor } = await reach.invoke(input.source, { cursor: input.cursor ?? null, limit: 50 }) as SearchEntriesPage;
      return { items: entries, next_cursor };
    }),
    bind(workflowsActions.judgments, async (input, _caller, reach) => choicePage(judgeRulesOf(await reach.discover()), input, one => [one.title, one.action.provider_id, one.action.capability_id])),
    bind(workflowsActions.create, async input => {
      const definition = parseSteps(input.steps ?? []);
      return { workflow: await ports.write(store => store.create({ title: input.title ?? "", steps: definition })) };
    }),
    bind(workflowsActions.update, async input => {
      const definition = input.steps === undefined ? undefined : parseSteps(input.steps);
      return ports.write(store => {
        const previous = input.revision === undefined ? undefined : store.get(input.id);
        const saved = store.update(input.id, { ...(input.title === undefined ? {} : { title: input.title }), ...(definition ? { steps: definition } : {}) });
        return { workflow: saved, ...(previous && input.revision !== previous.revision ? { previous } : {}) };
      });
    }),
    bind(workflowsActions.delete, async input => { await ports.write(store => store.delete(input.id)); return { ok: true as const }; }),
    bind(workflowsActions.runs, async input => ports.read(store => {
      const page = store.runsPage(input.id, input);
      return { ...page, items: page.items.map(item => item.state === "running" ? { ...item, state: standing(store, item.run_id).state } : item) };
    })),
    bind(workflowsActions.run, async input => view(ports.read(store => standing(store, input.id)))),
    bind(workflowsActions.start, async (input, _caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      if (!found.steps.length) throw workflowsErrors.not_ready("Workflow has no steps", { key: "workflows.run.need-step" });
      const used = await usedBy(reach, found.steps);
      flatSteps(found.steps).forEach(step => assertReady(found.steps, step, used(step)));
      const started = await ports.write(store => store.beginRun(found));
      await carryOn(started);
      return view(started);
    }),
    bind(workflowsActions.answer, async input => {
      const answerIn = (store: WorkflowsStore, stored: WorkflowRun): WorkflowRun => {
        const at = new Date().toISOString();
        if (input.answer === "skip" || input.answer === "redo") {
          const { run, step, item: one } = stored.outer ?? movedOn(), over = isSettled(one), stands = stored.steps[currentStep(stored)]?.state;
          // What may have been sent is looked into first, and what goes on just now is let be.
          if (input.answer === "redo" ? !over : over || !["waiting", "held", "failed"].includes(stands ?? "")) return movedOn();
          store.saveItem(run, step, one, input.answer === "redo" ? beganAgain(step, one) : { ...one, state: "skipped", steps: stored.steps });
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
        if (input.answer === "done") return store.mergeRun(stored, withStep(stored, stepToAnswer(stored, input.step, ["checking"]), { state: "done", ended_at: at, output: null }, ["attempted_at", "problem", "send"]));
        const index = stepToAnswer(stored, input.step, ["checking", "held", "failed"]), step = stored.steps[index]!;
        // A send is never repeated from here: it waits for the person's nod again, over what it would send.
        return store.mergeRun(stored, step.send ? withStep(stored, index, { state: "waiting", send: { ...step.send, version: step.send.version + 1 } }, ["attempted_at", "problem"])
          // Work that ended without an answer is handed over anew; work only lost from sight is followed on.
          : withStep(stored, index, { state: "queued" }, ["attempted_at", "problem", "started_at", ...(step.state === "failed" ? ["conversation"] as const : [])]));
      };
      const { answered, on } = await ports.write(store => {
        store.assertOwnRun(input.id);
        const stored = placeOf(store, input), answered = answerIn(store, stored), run = store.run(input.id);
        // The run goes on with this one, whatever it stood at: it waited, was stopped, or was over. One that is being carried on takes it up by itself.
        return { answered, on: stored.outer && !active.has(input.id) ? store.saveRun(run, goesOn(run, stored.outer.step.step_id)) : undefined };
      });
      if (answered.outer) {
        executor.answered(input.id);
        if (on) await carryOn(on);
        return view(ports.read(store => store.run(input.id)));
      }
      if (answered.state === "running") await carryOn(answered);
      return view(answered);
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
      // One thing is sent while the others go on: only that thing is taken.
      const key = keyOf(stored.run_id, stored.outer?.step.step_id, stored.outer?.item.id);
      if (active.has(key)) throw workflowsErrors.conflict("The run is under way", { key: "workflows.error.run-changed" });
      const sending = new AbortController(), control = controlOf(caller);
      active.set(key, sending);
      let sent: WorkflowRun;
      try {
        sent = await executor.perform({ ...control, signal: control.signal ? AbortSignal.any([control.signal, sending.signal]) : sending.signal }, reach, agreed, index, target, input.input as Record<string, unknown>);
        await ports.report(sent, index, sent.steps[index]!.state === "done" ? "succeeded" : "failed");
      }
      // Whoever asks from here on finds the run over, standing, or already carried on below: never as cut off.
      finally { active.delete(key); ports.moved(stored); }
      if (sent.outer) {
        const { run: before, step } = sent.outer;
        executor.answered(input.id);
        // Stopped while this was on its way: it stays stopped (C-09). One that was stopped before is what the person picked this out of.
        const on = await ports.write(store => { const run = store.run(input.id); return active.has(input.id) || run.state === "stopped" && before.state !== "stopped" ? undefined : store.saveRun(run, goesOn(run, step.step_id)); });
        if (on) await carryOn(on);
        return view(ports.read(store => store.run(input.id)));
      }
      if (sent.state === "running") await carryOn(sent);
      return view(sent);
    }),
    bind(workflowsActions.stop, async input => {
      const { working, stopped } = await ports.write(store => {
        store.assertOwnRun(input.id);
        const before = store.run(input.id), places = [before, ...before.definition.flatMap(step => step.type === "each" ? store.items(input.id, step.step_id).map(one => runOf(before, step, one)) : [])];
        return { working: OPEN_RUN_STATES.includes(before.state) ? places.filter(place => OPEN_RUN_STATES.includes(place.state)).flatMap(place => place.steps[currentStep(place)]?.conversation ?? []) : [], stopped: store.stopRun(input.id) };
      });
      for (const [key, going] of active) if (key === input.id || key.startsWith(input.id + "\n")) going.abort(new ActionError("actions.cancelled", "Workflow run stopped", { text_key: "workflows.error.run-cancelled" }));
      // The role doing a step stops with the run. Its conversation stays, and a stop that does not reach it leaves the run stopped all the same.
      for (const work of working) await ports.release(work).catch(() => undefined);
      return view(stopped);
    }),
    bind(workflowsActions.undoStep, (input, _caller, reach) => undo(input, reach)),
    bind(workflowsActions.usages, async input => ({ usages: ports.read(store => store.list()).flatMap(flow => usagesOf(flow, input.action)) })),
    ...createWorkflowsSearchHandlers(projectId, ports.read, standing),
  ];
}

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
