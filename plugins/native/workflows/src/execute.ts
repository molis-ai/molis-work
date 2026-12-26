import {
  actionDotPathValue, actionResultSubject, declaredUndo, isIrreversible, presentActionResult,
  type ActionAvailability, type ActionReference, type ActionView, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginAgentClient, PluginAgentStartInput, PluginAgentWork, PluginExecutionControl, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_ERROR_TEXT_KEYS, ActionError, isActionErrorKind, platformErrorKind, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { pluginTextOwner, textArgs, tryOwnedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { abilityGap, abilityOf, asksPerson, isAbility, ownerOf, unavailableReason, type Ability } from "./catalog.js";
import { asCodedError, WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { currentStep, ITEM_ID_CHARACTERS, doneAgain, endedAt, endsAs, goesByItself, goesOn, isSettled, newItem, nothingToDo, onPath, openSteps, OPEN_RUN_STATES, resultsOf, runOf, stepToGoOn, wholeOf, withStep, type RunItem, type RunStep, type Verdict, type Workflow, type WorkflowRun } from "./run.js";
import { asText, brokenValue, definitionAt, fillValue, flatSteps, itemIdOf, numberOf, passesTest, readValue, type AbilityStep, type AiStep, type EachStep, type JudgeStep, type ReviewStep, type StepValue, type WorkflowStep } from "./steps.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";

/**
 * Carries a run on: one step after another, until it is over or only the person can move it. Every step is called with the authority of whoever
 * started the run, checked again each time; nothing here runs as the plugin itself.
 */

/** The rest of the directory, as the running call reaches it. */
export interface ActionReach {
  /** For the person who pressed this one step, in a run that began by itself. */
  readonly person?: true;
  discover(): Promise<readonly ActionView[]>;
  find(reference: ActionReference): Promise<ActionView | undefined>;
  /** One that names no provider is a platform action, answered by the platform's own. */
  invoke(reference: ActionReference, input: unknown): Promise<unknown>;
  check(reference: ExactActionReference, input: unknown): Promise<void>;
  /** Has an AI do a piece of the run's work; the platform lets only what the person pressed do that. */
  hand(work: PluginAgentStartInput): Promise<{ id: string }>;
  /** Whom such a piece of work can be given to. */
  workers(): ReturnType<PluginAgentClient["roles"]>;
}

export interface ExecutionPorts extends WorkflowsStores {
  reach(control: PluginExecutionControl): ActionReach;
  textModel(): ActionAvailability;
  /** A step as a person reads it in a list. */
  titleOf(step: WorkflowStep): string;
  complete?(prompt: PromptCall, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch(): void | Promise<void> }): Promise<PluginModelResult>;
  /** Tells open pages, and whoever follows the run, that it moved. */
  moved(run: WorkflowRun): void;
  /** The conversations its steps are done in, by their id: whoever stops the run, the work it waits on stops with it. */
  readonly agents: Pick<PluginAgentClient, "read" | "stop">;
  /** Reports what a step did to the work records; a report that is refused or lost never changes the step. */
  report(run: WorkflowRun, index: number, outcome: "succeeded" | "failed" | "refused"): Promise<void>;
  /** Whether this step of the run, or something of this thing, is being sent on the person's own press just now: the run leaves it alone. */
  sending?(runId: string, stepId: string, itemId?: string): boolean;
}

const OWN_WORDS = pluginTextOwner({ plugin_uuid: WORKFLOWS_PLUGIN_ID, ui: { locales: { text_prefix: "workflows" } } });
/** Why a step stands still, as words any page can read later in its own language: this plugin's or the platform's, never another plugin's. */
export function problemOf(error: unknown): OwnedTextRef {
  const coded = asCodedError(error);
  if (coded?.text_key) {
    const owner = coded.text_key.startsWith("workflows.") ? OWN_WORDS : isPlatformTextKey(coded.text_key) ? WORKBENCH_TEXT_OWNER : undefined;
    const words = owner && tryOwnedTextRef({ key: coded.text_key, ...(coded.text_args ? { args: textArgs(coded.text_args) } : {}) }, owner);
    if (words) return words;
  }
  const kind = coded && (isActionErrorKind(coded.kind) ? coded.kind : platformErrorKind(coded.code));
  return kind ? { owner: WORKBENCH_TEXT_OWNER.owner, key: ACTION_ERROR_TEXT_KEYS[kind] } : { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.run.step-failed" };
}

/** What stopped a step, and whether it only waits for the person: whoever refused it says so (`recovery`), and its words are not read for that. */
const stoppedBy = (error: unknown): Pick<RunStep, "problem" | "press" | "because"> => {
  const coded = asCodedError(error), because = error instanceof ActionError ? error.details?.because as OwnedTextRef | undefined : undefined;
  return { problem: problemOf(error), ...(coded?.recovery === "ask_person" ? { press: true as const } : {}), ...(because ? { because } : {}) };
};

/**
 * Whether a send that failed is known not to have gone out. Only an action that sends through the person's account tells the two apart: the
 * platform turns every answer that does not prove a refusal into `actions.outcome_unknown` (`ActionAccount.send.definite_failures`). Any other
 * action that sends may have sent before it failed.
 */
const surelyNotSent = (view: ActionView, error: unknown): boolean => !!view.action.account?.send && surelyRefused(error);
/** The action said no, in so many words. An error nobody named may have come after the change was made. */
const surelyRefused = (error: unknown): boolean => {
  const code = asCodedError(error)?.code;
  return !!code && code !== "actions.execution_failed" && !mayHaveHappened(error);
};

/** Work a step started that its owner says did not succeed: known, so it can be tried again. */
const endedBadly = new WeakSet<object>();
/** Whether something may have been changed although the call failed: nobody answered in time, or the answer says to look first. The platform says so of both. */
const mayHaveHappened = (error: unknown): boolean => (error as { recovery?: unknown }).recovery === "check_result";

/** The run, or one thing in it, as it is stored. */
type Stored = (store: WorkflowsStore) => WorkflowRun;
/** What a step did to its run. `go` on with the next one, or `stop` here. */
type Moved = { readonly run: WorkflowRun; readonly go: boolean };

const now = () => new Date().toISOString();
const say = (key: string, args?: Record<string, string>): never => { throw workflowsErrors.not_ready("Workflow step is not ready", { key, ...(args ? { args } : {}) }); };

/** The input an ability is called with, every blank filled from what came before. */
export function inputOf(step: AbilityStep, ability: Ability, run: Pick<WorkflowRun, "steps">): Record<string, unknown> {
  const results = resultsOf(run);
  return Object.fromEntries(Object.entries(step.input).flatMap(([name, source]) => {
    const value = fillValue(source, results, ability.fields.find(field => field.name === name)?.type === "text");
    return value === undefined ? [] : [[name, value] as const];
  }));
}

/** The gap of a step as a refusal the person can act on. `ability` is what an ability step runs, `answers` what the rule of a judge step can answer, `offered` whether the role of an AI step can be given it, all as they are now. */
export function assertReady(steps: readonly WorkflowStep[], step: WorkflowStep, { ability, answers, offered }: { readonly ability?: Ability | undefined; readonly answers?: readonly string[] | undefined; readonly offered?: boolean } = {}): void {
  const broken = brokenValue(steps, step);
  if (broken?.why === "gone") say("workflows.ready.value-gone");
  if (broken?.why === "later") say("workflows.ready.value-later");
  if (broken?.why === "apart") say("workflows.ready.value-apart");
  if (step.type === "ability") {
    const gap = abilityGap(step, ability);
    if (gap?.why === "gone") say("workflows.error.action-gone", { action: step.title });
    if (gap?.why === "account") say("workflows.error.not-connected", { service: ability!.group });
    if (gap?.why === "off") say("workflows.error.action-unavailable", { action: step.title });
    if (gap?.why === "blank") say("workflows.error.action-field-required", { action: step.title, field: gap.title });
    if (gap?.why === "kind") say("workflows.error.action-field-type", { action: step.title, field: gap.title });
  }
  if (step.type === "ai" && offered === false) say("workflows.ready.role-gone", { role: step.role!.title });
  if (step.type === "ai" && !step.instructions.trim()) say("workflows.ready.no-instructions");
  // Never the Assistant in its place: whose way of working it takes is the person's choice.
  if (step.type === "ai" && step.role && !step.role.ref) say("workflows.ready.role-missing", { role: step.role.title });
  if (step.type === "review" && !step.uses.length) say("workflows.ready.no-review");
  if (step.type === "judge" && !step.uses.length) say("workflows.ready.no-judged");
  if (step.type === "judge" && !step.rule && !step.test) say("workflows.ready.no-judgment");
  if (step.type === "judge" && step.rule && !step.paths && !step.pass?.length) say("workflows.ready.no-pass");
  if (step.type === "judge" && step.paths?.some(path => !path.when.length)) say("workflows.ready.path-unset");
  if (step.type === "each" && !step.uses.length) say("workflows.ready.no-list");
  if (step.type === "each" && !step.steps.length) say("workflows.ready.no-each-steps");
  // An answer the rule no longer gives leads nowhere, and what it gives instead would end the run.
  const gone = step.type === "judge" && step.rule && answers ? [...step.pass ?? [], ...(step.paths ?? []).flatMap(path => path.when)].find(answer => !answers.includes(answer)) : undefined;
  if (gone !== undefined) say("workflows.ready.answer-gone", { choice: gone });
}

/** What writing answers with: a title, the text, and each further piece the person named. */
const writingOutput = (step: AiStep): PluginModelSchemaOutput => {
  const parts = Object.fromEntries((step.parts ?? []).map(part => [part.id, { type: "string", description: part.title }]));
  return { name: "workflow_text", schema: { type: "object", additionalProperties: false, required: ["title", "text", ...Object.keys(parts)],
    properties: { title: { type: "string", description: "A short title or subject line." }, text: { type: "string", minLength: 1, pattern: "\\S", description: "The finished text. It may use Markdown." }, ...parts } } };
};

/** What a step reads, named by the step it came from. */
const materialsOf = (run: WorkflowRun, uses: readonly StepValue[], titleOf: ExecutionPorts["titleOf"]) => uses.map(use => {
  const whole = wholeOf(run), from = flatSteps(whole).find(step => step.step_id === use.step)!;
  return { from_step: numberOf(whole, use.step)!, from: titleOf(from), part: use.path, content: asText(readValue(use, resultsOf(run))) };
});

/**
 * What a request made for one step is known by to whoever answers it: the same again after a cut-off, another for each thing, and another once the
 * person has that thing done again. As long for every thing: its own id may be longer than a receiver takes.
 */
const requestOf = (run: WorkflowRun, { step_id, again = 0 }: RunStep) => `${run.run_id}:${sha256Json([run.outer?.step.step_id ?? null, run.outer?.item.id ?? null, step_id, again])}`;
/** Where in what `stepId` hands on the lists are that steps of this run go through thing by thing. */
const listsGoneThrough = (run: WorkflowRun, stepId: string) => [...new Set(run.definition.flatMap(step => step.type === "each" && step.uses[0]?.step === stepId ? [step.uses[0].path ?? ""] : []))];

/** What a step done for each thing hands on: how many went which way. */
const counts = (items: readonly Pick<RunItem, "state">[]) => { const settled = items.filter(isSettled), skipped = settled.filter(item => item.state === "skipped").length; return { done: settled.length - skipped, skipped }; };

const pathFor = (step: JudgeStep, answer: string) => step.paths?.find(path => path.when.includes(answer))?.path_id;

export function createExecutor(ports: ExecutionPorts) {
  /**
   * Before anything is written for a run: it is still going. A stop is written first and tells whoever carries the run on after that, so what was
   * ready to be written in between is let go here (C-09).
   */
  const goingOn = (store: WorkflowsStore, control: PluginExecutionControl, runId: string): void => {
    control.signal?.throwIfAborted();
    if (!OPEN_RUN_STATES.includes(store.run(runId).state)) throw workflowsErrors.conflict("Workflow run is over", { key: "workflows.error.run-changed" });
  };
  /** One saved change of a run. A stop that came first is kept, and so is what was done meanwhile to a step this change leaves alone (one taken back). */
  const save = async (control: PluginExecutionControl, run: WorkflowRun, next: WorkflowRun, check?: () => void): Promise<WorkflowRun> => {
    const saved = await ports.write((store: WorkflowsStore) => { goingOn(store, control, run.run_id); check?.(); return store.mergeRun(run, next); });
    ports.moved(saved);
    return saved;
  };
  /** One change worked out from what is stored at that very moment, for what only the one who carries the run on changes. */
  const update = async (control: PluginExecutionControl, stored: Stored, change: (run: WorkflowRun) => WorkflowRun): Promise<WorkflowRun> => {
    const saved = await ports.write((store: WorkflowsStore) => { const run = stored(store); goingOn(store, control, run.run_id); return store.mergeRun(run, change(run)); });
    ports.moved(saved);
    return saved;
  };
  const finish = (run: WorkflowRun, index: number, result: Partial<RunStep>): WorkflowRun =>
    withStep(run, index, { ...result, ...(run.steps[index]!.send ? { sent: true as const } : {}), state: "done", ended_at: now() }, ["attempted_at", "problem", "send"]);

  /** Background work a step started is followed to its end by the query its action names; the wait grows from one second to fifteen. */
  const followed = async (control: PluginExecutionControl, reach: ActionReach, view: ActionView, output: unknown): Promise<unknown> => {
    const job = view.action.background_job;
    if (!job) return output;
    const id = actionDotPathValue(output, job.id), status = { capability_id: job.status.capability_id, provider_id: view.provider.provider_id };
    const input = job.input.split(".").reduceRight<unknown>((value, key) => ({ [key]: value }), id);
    for (let wait = 1_000; ; wait = Math.min(wait * 2, 15_000)) {
      const answer = await reach.invoke(status, input), state = actionDotPathValue(answer, job.state);
      if (job.done.includes(String(state))) return answer;
      if (job.failed.includes(String(state))) { const failed = workflowsErrors.unavailable("Background work of a step failed", { key: "workflows.run.step-failed" }); endedBadly.add(failed); throw failed; }
      await pause(wait, control.signal);
    }
  };

  /** Every page of a list that is gone through thing by thing: one left out unread would pass for a thing that is not there. */
  const wholeList = async (control: PluginExecutionControl, reach: ActionReach, view: ActionView, input: Record<string, unknown>, first: unknown, list: string): Promise<unknown> => {
    const takes = (view.action.input_schema?.properties ?? {}) as Record<string, unknown>, field = view.action.result_items?.next ?? (takes.cursor ? "cursor" : undefined);
    const nextOf = (page: unknown) => page && typeof page === "object" ? (page as { next_cursor?: unknown }).next_cursor : undefined, goes = (next: unknown): next is string | number => typeof next === "number" || typeof next === "string" && !!next;
    const pages = [first], seen = new Set<unknown>(), listOf = (page: unknown) => { const items = actionDotPathValue(page, list); return Array.isArray(items) ? items : []; };
    const more = async (asks: Record<string, unknown>) => { control.signal?.throwIfAborted(); pages.push(await reach.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, { ...input, ...asks })); };
    const unread = (): never => { throw workflowsErrors.not_ready("The rest of the list cannot be read", { key: "workflows.each.unread" }); };
    if (field) for (let next = nextOf(first); goes(next); next = nextOf(pages.at(-1))) {
      // Asked for the same page twice: nothing more comes of it, and what is left was not read.
      if (seen.has(next)) { if (listOf(pages.at(-1)).length) unread(); break; }
      seen.add(next); await more({ [field]: next });
    }
    // One that counts instead goes on until a page brings nothing.
    else if (takes.offset) for (let from = Number(input.offset ?? 0) + listOf(first).length; listOf(pages.at(-1)).length; from += listOf(pages.at(-1)).length) await more({ offset: from });
    else if (goes(nextOf(first))) unread();
    // The last page says itself that it is not the end, and gives no way to ask for the rest.
    if ((pages.at(-1) as { more?: unknown } | null)?.more === true) unread();
    if (pages.length === 1) return first;
    return { ...withListAt(first as Record<string, unknown>, list.split("."), pages.flatMap(listOf)), next_cursor: null, ...("more" in (first as object) ? { more: false } : {}) };
  };

  const ability = async (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number, step: AbilityStep): Promise<Moved> => {
    const view = await reach.find(step.action), known = view && isAbility(view) ? abilityOf(view) : undefined;
    // Offered to the person and not to work with nobody there (their roles, a list another plugin has to give): it is theirs to press.
    if (!reach.person && goesByItself(run.outer?.run ?? run) && abilityGap(step, known)?.why === "off") throw workflowsErrors.not_ready("Workflow step waits for the person", { key: "workflows.error.action-absent", args: { action: step.title } }, undefined, "ask_person");
    assertReady(wholeOf(run), step, { ability: known });
    const input = inputOf(step, known!, run);
    if (asksPerson(view!)) {
      // Nothing leaves this computer from here: the step waits with what it would send, and only `workflows.runs.send` sends it.
      const send = { action: step.action, input, version: (run.steps[index]!.send?.version ?? run.steps[index]!.shown ?? 0) + 1 };
      return { run: await save(control, run, withStep(run, index, { state: "waiting", send }, ["problem", "attempted_at"])), go: false };
    }
    return { run: await perform(control, reach, run, index, view!, input), go: true };
  };

  /** Calls the action and keeps what it answered. `stood` is the run as it was read, when `run` has the person's own words in it already. What changes something is marked first, so a run cut off here is checked, never done twice. */
  const perform = async (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number, view: ActionView, given: Record<string, unknown>, stood = run): Promise<WorkflowRun> => {
    const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    // A receiver answers the same request with the same object, so doing it again after a cut-off makes no second one.
    const input = view.action.workflow_content?.role === "receive" ? { ...given, request_id: `workflow:${requestOf(run, run.steps[index]!)}` } : given;
    if (!asksPerson(view)) await reach.check(action, input);
    const marked = view.action.effect === "read" ? run : await save(control, stood, withStep(run, index, { state: "running", attempted_at: now(), changed: true }, ["problem"]));
    let output: unknown, answered = false;
    const lists = view.action.effect === "read" && !run.outer ? listsGoneThrough(run, run.steps[index]!.step_id) : [], declares = view.action.result_items, by = declares && lists.includes(declares.list) ? declares : undefined;
    try {
      const answer = await reach.invoke(action, input);
      answered = true;
      output = lists.length ? answer : await followed(control, reach, view, answer);
      // Each list is read to its own end, from the answer as it came.
      for (const list of lists) if (list) {
        const whole = await wholeList(control, reach, view, input, answer, list);
        output = output === answer ? whole : withListAt(output as Record<string, unknown>, list.split("."), actionDotPathValue(whole, list) as readonly unknown[]);
      }
    }
    catch (error) {
      if (control.signal?.aborted) throw error;
      // What was accepted, or may have been, is not started a second time by trying again: the person looks first.
      const unsure = endedBadly.has(error as object) ? false : asksPerson(view) ? answered || !surelyNotSent(view, error) : view.action.effect !== "read" && (answered || mayHaveHappened(error));
      if (unsure) return save(control, marked, withStep(marked, index, { state: "checking" }, ["problem"]));
      // Refused before anything happened: this step changed nothing, whatever was noted before it was called. Else it stays noted, and only the person has it done again.
      const gone = ["attempted_at", ...(run.steps[index]!.changed || answered || !surelyRefused(error) ? [] : ["changed" as const])] as const;
      if (!asksPerson(view)) { if (marked !== run) await save(control, marked, withStep(marked, index, { state: "running" }, gone)); throw error; }
      const sent = marked.steps[index]!.send!;
      return save(control, marked, withStep(marked, index, { state: "waiting", problem: problemOf(error), send: { ...sent, version: sent.version + 1 } }, gone));
    }
    const presentation = presentActionResult(view.action.result_view, output, control.project_id ?? undefined), made = actionResultSubject(view.action, input, output);
    const declared = declaredUndo(view, output), command = declared ? await reach.find(declared.reference) : undefined;
    // A run that started by itself reaches only what it was turned on for; whether the undo is there is asked again when the person presses it.
    const undo = declared && (command ? command.availability.available && !isIrreversible(command.action.effect) : !!(run.outer?.run ?? run).by) ? declared : undefined;
    return save(control, marked, finish(marked, index, { output: output ?? null, ...(presentation ? { presentation } : {}), ...(made ? { subject: { owner: ownerOf(view), ...made.subject } } : {}), ...(undo ? { undo } : {}), ...(by ? { items_by: by } : {}) }));
  };

  /**
   * Has a role do the step in a conversation of its own and waits for what it answers. The conversation is kept as soon as it is open. When it waits
   * for the person the step does too, and lets what else can go on do so: `advance` asks after it until what they say there moves both on.
   */
  const work = async (control: PluginExecutionControl, reach: ActionReach, given: WorkflowRun, index: number, step: AiStep): Promise<Moved> => {
    let run = given, id = run.steps[index]!.conversation;
    if (!id) {
      const title = step.instructions.trim().split("\n")[0]!;
      try {
        ({ id } = await reach.hand({ request_id: `${requestOf(run, run.steps[index]!)}:${run.steps[index]!.started_at ?? ""}`, title, task: step.instructions,
          materials: materialsOf(run, step.uses, ports.titleOf).map(item => ({ title: item.from, text: item.content })), ...(step.role?.ref ? { role: step.role.ref } : {}) }));
      } catch (error) {
        // Conversations are opened for the person: a run their Assistant or an external tool started stops here until they press.
        throw asCodedError(error)?.code === "actions.person_required" ? workflowsErrors.not_ready("Work with tools starts from the person's own press", { key: "workflows.work.press" }, undefined, "ask_person") : error;
      }
      run = await save(control, run, withStep(run, index, { state: "running", conversation: id, changed: true }, ["problem"]));
    }
    for (let after: PluginAgentWork["state"] | undefined; ;) {
      const { state, reply, open, problem } = await ports.agents.read(id, after && { after, ...(control.signal ? { signal: control.signal } : {}) }), opens = open && !run.steps[index]!.open ? { open } : undefined;
      if (state === "succeeded") return { run: await save(control, run, finish(run, index, { output: { text: reply ?? "" }, ...opens })), go: true };
      if (state === "failed" || state === "gone") throw workflowsErrors.unavailable("Handed work did not finish", { key: state === "gone" ? "workflows.work.gone" : "workflows.work.failed" }, problem && { because: problem });
      if (run.steps[index]!.state !== state || opens) run = await save(control, run, withStep(run, index, { state, ...opens }));
      if (state === "waiting") return { run, go: false };
      after = state;
    }
  };

  const write = async (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number, step: AiStep): Promise<Moved> => {
    const model = ports.textModel();
    if (!model.available || !ports.complete) throw workflowsErrors.unavailable("No text model for a workflow step", { key: "workflows.ready.no-model" });
    // A role lends its way of working. The person chose it, whoever wrote its words, so they go with the request, not with the material.
    const role = step.role?.ref && step.role.ref.kind !== "assistant" ? { name: step.role.title, way_of_working: (await reach.invoke(characterRoleActions.content, { role: step.role.ref }) as { instructions: string }).instructions } : undefined;
    const prompt: PromptCall = { prompt_id: "workflows.write", data: JSON.stringify({ instructions: step.instructions, ...(role ? { role } : {}) }), materials: materialsOf(run, step.uses, ports.titleOf) };
    const answer = await ports.complete(prompt, { output: writingOutput(step), ...(control.signal ? { signal: control.signal } : {}), beforeDispatch: () => control.beforeEffect?.() });
    // A paid answer outside the asked shape is kept whole, for the person to read.
    const output = answer.json_invalid ? { title: "", text: answer.text } : answer.value as { title: string; text: string };
    const flags = { ...(answer.json_invalid ? { json_invalid: true as const } : {}), ...(answer.truncated ? { truncated: true as const } : {}) };
    return { run: await save(control, run, finish(run, index, { output, ...(Object.keys(flags).length ? { flags } : {}) }), () => answer.validateResult()), go: true };
  };

  const judge = async (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number, step: JudgeStep): Promise<Moved> => {
    let verdict: Verdict;
    if (step.test) {
      const holds = passesTest(step.test, readValue(step.uses[0]!, resultsOf(run))), path = pathFor(step, holds ? "yes" : "no");
      verdict = step.paths ? { passed: !!path, choice: holds ? "yes" : "no", ...(path ? { path } : {}) } : { passed: holds };
    }
    else {
      const view = await reach.find(step.rule!);
      if (!view) throw workflowsErrors.not_ready("Judgment rule not found", { key: "workflows.ready.rule-gone" });
      if (unavailableReason(view) !== undefined) throw workflowsErrors.not_ready("Judgment rule is unavailable", { key: "workflows.ready.rule-unavailable" });
      const content = materialsOf(run, step.uses, ports.titleOf).map(item => item.content).filter(Boolean).join("\n\n");
      const answer = await reach.invoke({ capability_id: step.rule!.capability_id, provider_id: step.rule!.provider_id }, { content }) as { status: "ok" | "needs_review"; data?: { choice?: string | null } };
      const choice = answer.data?.choice ?? undefined, sure = answer.status === "ok" && !!choice, path = sure ? pathFor(step, choice) : undefined;
      verdict = { passed: step.paths ? !!path : sure && step.pass!.includes(choice), ...(choice ? { choice } : {}), ...(answer.status === "needs_review" ? { needs_review: true as const } : {}), ...(path ? { path } : {}) };
    }
    if (verdict.path) return { run: await save(control, run, onPath(run, index, verdict, now())), go: true };
    // No way on is set for this answer: the person looks before it ends here.
    if (!verdict.passed && step.otherwise === "show") return { run: await save(control, run, withStep(run, index, { state: "waiting", verdict }, ["problem"])), go: false };
    return verdict.passed ? { run: await save(control, run, finish(run, index, { verdict, output: verdict })), go: true }
      : { run: await save(control, run, endedAt(run, index, verdict, now())), go: false };
  };

  const review = async (control: PluginExecutionControl, run: WorkflowRun, index: number, step: ReviewStep): Promise<Moved> => {
    const text = materialsOf(run, step.uses, ports.titleOf).map(item => item.content).filter(Boolean).join("\n\n");
    return { run: await save(control, run, withStep(run, index, { state: "waiting", output: { text } }, ["problem"])), go: false };
  };

  /** A list, thing by thing: what tells them apart, and how many could not be told. */
  const thingsOf = (list: readonly unknown[], by: RunStep["items_by"]): { readonly found: Map<string, Pick<RunItem, "id" | "title" | "value">>; readonly unknown: number } => {
    const found = new Map<string, Pick<RunItem, "id" | "title" | "value">>();
    let unknown = 0;
    list.forEach((value: unknown, at) => {
      const id = by ? itemIdOf(by.id, value) : String(at + 1);
      // Without an id, or with one that another has or that is no id at all, nothing could say later whether it was done.
      if (!id || id.length > ITEM_ID_CHARACTERS || found.has(id)) { unknown++; return; }
      found.set(id, { id, title: asText(by?.title ? actionDotPathValue(value, by.title) : typeof value === "object" ? "" : value), value });
    });
    return { found, unknown };
  };
  /** Which list this is, for asking once about each, and under what name its things are remembered: an id counts within one account. */
  const listNamed = (definition: readonly WorkflowStep[], step: EachStep): { readonly range: string; readonly known_as: string } => {
    const use = step.uses[0]!, from = definition.find(one => one.step_id === use.step), account = from?.type === "ability" ? from.input.account : undefined;
    return { range: from?.type === "ability" ? JSON.stringify([from.action, from.input]) : use.step, known_as: account && "value" in account && typeof account.value === "string" ? `${step.step_id}@${account.value}` : step.step_id };
  };
  /** The list a step goes through as it is now, before any run: null when an earlier step has to run first, nothing when its things are never told apart. */
  const listNow = async (control: PluginExecutionControl, reach: ActionReach, workflow: Pick<Workflow, "steps">, step: EachStep): Promise<{ readonly ids: readonly string[]; readonly range: string; readonly known_as: string } | null | undefined> => {
    const use = step.uses[0]!, from = workflow.steps.find(one => one.step_id === use.step);
    if (from?.type !== "ability" || Object.values(from.input).some(source => !("value" in source))) return null;
    const view = await reach.find(from.action), by = view?.action.result_items;
    if (!view || view.action.effect !== "read") return null;
    if (by?.list !== use.path) return undefined;
    const input = inputOf(from, abilityOf(view), { steps: [] }), first = await reach.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
    const list = actionDotPathValue(await wholeList(control, reach, view, input, first, by.list), by.list);
    return { ids: Array.isArray(list) ? [...thingsOf(list, by).found.keys()] : [], ...listNamed(workflow.steps, step) };
  };

  /** The things a step is to be done for, saved with it; or why it goes no further: none is left to do, or the person says first what becomes of those that were there before. */
  const gather = async (control: PluginExecutionControl, run: WorkflowRun, index: number, step: EachStep): Promise<Moved> => {
    const use = step.uses[0]!, list = readValue(use, resultsOf(run)), declared = run.steps.find(one => one.step_id === use.step)?.items_by, by = declared?.list === use.path ? declared : undefined;
    if (!Array.isArray(list)) throw workflowsErrors.not_ready("Nothing to go through", { key: "workflows.ready.no-list" });
    const { found, unknown } = thingsOf(list, by), { range, known_as } = listNamed(run.definition, step), all = step.all || !by, said = run.steps[index]!.answer;
    if (unknown && !found.size) throw workflowsErrors.not_ready("Nothing in the list can be told apart", { key: "workflows.each.no-ids" });
    const counted = (todo: number) => ({ total: list.length, todo, ...(unknown ? { unknown } : {}) });
    const next = await ports.write((store: WorkflowsStore) => {
      goingOn(store, control, run.run_id);
      const known = store.known(run.workflow_id, known_as), taken = all ? new Set<string>() : store.takenElsewhere(run, step.step_id, known_as), open = [...found.values()].filter(item => all || !known.get(item.id) && !taken.has(item.id));
      // What was there before this list was ever gone through; what an earlier run left is gone on with, without asking.
      const old = all ? [] : open.filter(item => !known.has(item.id)).map(item => item.id);
      if (!said && old.length && !store.knowsRange(run.workflow_id, known_as, range)) return store.mergeRun(run, withStep(run, index, { state: "waiting", asks: old.length, found: counted(open.length) }, ["problem"]));
      if (!all) store.setRange(run.workflow_id, known_as, range);
      if (said === "none") store.know(run.workflow_id, known_as, old, true);
      const todo = said === "none" ? open.filter(item => !old.includes(item.id)) : open;
      if (!todo.length) return store.mergeRun(run, nothingToDo(run, index, counted(0), now()));
      // Things without an id are only counted: that count says nothing about the next list.
      if (by) store.know(run.workflow_id, known_as, todo.map(item => item.id), false);
      store.addItems(run, step, todo.map(item => newItem(step, item, now())));
      return store.mergeRun(run, withStep(run, index, { state: "running", ...(by ? { known_as } : {}), found: counted(todo.length) }, ["problem", "asks", "answer"]));
    });
    ports.moved(next);
    return { run: next, go: next.state === "running" };
  };

  /** Goes through the things one after another. One that waits for the person, or could not be done, does not keep the next one back. */
  const each = async (control: PluginExecutionControl, reach: ActionReach, given: WorkflowRun, index: number, step: EachStep): Promise<Moved> => {
    let run = given;
    if (!run.steps[index]!.found || run.steps[index]!.asks !== undefined) { const begun = await gather(control, run, index, step); if (!begun.go) return begun; run = begun.run; }
    const { run_id } = run, standings = () => ports.read((store: WorkflowsStore) => store.standings(run_id, step.step_id));
    // Only this changes the step, but the person may end the run, or have one more thing done again, at any moment.
    const change = (next: (run: WorkflowRun) => WorkflowRun) => update(control, store => store.run(run_id), next);
    for (;;) {
      control.signal?.throwIfAborted();
      const next = standings().find(item => (item.state === "queued" || item.state === "running") && !ports.sending?.(run_id, step.step_id, item.id));
      if (!next) break;
      if (run.steps[index]!.state !== "running") run = await change(now => withStep(now, index, { state: "running" }, ["problem"]));
      await follow(control, reach, store => runOf(store.run(run_id), step, store.item(run_id, step.step_id, next.id)));
    }
    const ended = standings(), ended_at = now();
    if (ended.some(item => !isSettled(item) && item.state !== "stopped")) return { run: await change(now => withStep(now, index, { state: "waiting" }, ["problem"])), go: false };
    if (run.steps[index]!.back) return { run: await change(now => doneAgain(now, index, counts(ended))), go: false };
    // It was stopped before, and only what the person picked out went on: the rest is for the next run, and so is what comes after.
    if (ended.some(item => item.state === "stopped")) return { run: await change(now => endsAs(now, "stopped", now.steps.map((one, place) => place === index ? { ...one, state: "skipped", ended_at } : place > index && one.state === "queued" ? { ...one, state: "skipped" } : one))), go: false };
    return { run: await change(now => finish(now, index, { output: counts(ended) })), go: true };
  };

  const step = (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number): Promise<Moved> => {
    const at = definitionAt(run, index);
    if (at.type === "ability") return ability(control, reach, run, index, at);
    assertReady(wholeOf(run), at);
    if (at.type === "each") return each(control, reach, run, index, at);
    return at.type === "ai" ? at.how === "work" ? work(control, reach, run, index, at) : write(control, reach, run, index, at) : at.type === "judge" ? judge(control, reach, run, index, at) : review(control, run, index, at);
  };

  /** Goes on from where a run, or one thing in it, stands. Returns with it waiting, over, or held with the reason on its step. */
  async function follow(control: PluginExecutionControl, reach: ActionReach, stored: Stored, only?: string): Promise<WorkflowRun> {
    for (;;) {
      control.signal?.throwIfAborted();
      const found = ports.read(stored);
      if (found.state !== "running") return found;
      const index = only === undefined ? goesTo(found) : currentStep(found), stands = found.steps[index];
      if (only !== undefined && stands?.step_id !== only) return found;
      if (!stands) {
        // What the person sends just now is seen to by their press, which goes on from there.
        if (openSteps(found).length) return found;
        // A path with no steps on it, or a thing whose every step is behind it.
        return update(control, stored, run => ({ ...run, state: "done" }));
      }
      // Nothing carried it on any more, and it had called something that changes things: the person looks first.
      if (stands.attempted_at) { await update(control, stored, run => withStep(run, index, { state: "checking" })); continue; }
      const run = stands.state === "queued" ? await update(control, stored, run => withStep(run, index, { state: "running", started_at: now() })) : found;
      try {
        const moved = await step(control, reach, run, index);
        await ports.report(moved.run, index, moved.run.state === "ended" ? "refused" : "succeeded");
        if (!moved.go && moved.run.state !== "running") return moved.run;
      } catch (error) {
        if (control.signal?.aborted) throw error;
        const failed = await update(control, stored, run => OPEN_RUN_STATES.includes(run.state) ? withStep(run, index, { state: "failed", ...stoppedBy(error) }, ["attempted_at"]) : run);
        await ports.report(failed, index, "failed");
        if (failed.state !== "running") return failed;
      }
    }
  }
  /** The step a run can go on at by itself. */
  const goesTo = (run: WorkflowRun): number => stepToGoOn(run, stepId => !run.outer && !!ports.sending?.(run.run_id, stepId));

  /** Until one of these conversations no longer waits for the person, or something of this run is answered meanwhile. */
  const waits = new Map<string, () => void>();
  const untilHeard = async (runId: string, conversations: readonly string[], signal?: AbortSignal): Promise<void> => {
    let answered = () => {};
    const answer = new Promise<void>(resolve => { answered = resolve; }), over = new AbortController(), either = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
    waits.set(runId, answered);
    // What cannot be read here is asked for once more by its own step, which then says what is wrong with it.
    try { await Promise.race([answer, ...conversations.map(id => ports.agents.read(id, { after: "waiting", signal: either }).then(() => undefined, () => { signal?.throwIfAborted(); }))]); }
    finally { over.abort(); if (waits.get(runId) === answered) waits.delete(runId); }
  };

  /** A step done for each thing that can go on though the run does not say so: one in it was answered, or it only waited for things that are all settled now. */
  const ready = (store: WorkflowsStore, runId: string): string | undefined => {
    const run = store.run(runId), open = new Set(openSteps(run).map(at => run.steps[at]!.step_id));
    return run.definition.find(step => {
      const stands = step.type === "each" ? run.steps.find(one => one.step_id === step.step_id)! : undefined;
      if (!stands || stands.state === "failed") return false;
      const items = store.standings(runId, step.step_id), free = items.filter(item => !ports.sending?.(runId, step.step_id, item.id));
      return free.some(item => item.state === "queued" || item.state === "running")
        || OPEN_RUN_STATES.includes(run.state) && open.has(step.step_id) && stands.state === "waiting" && items.length > 0 && free.length === items.length && items.every(item => isSettled(item) || item.state === "stopped");
    })?.step_id;
  };
  /** What waits for the person in a conversation: they go on there, not here. */
  const talks = (store: WorkflowsStore, runId: string): WorkflowRun[] => {
    const run = store.run(runId);
    return (OPEN_RUN_STATES.includes(run.state) ? openSteps(run) : []).flatMap(at => { const step = definitionAt(run, at); return step.type === "each" ? store.items(runId, step.step_id).filter(one => one.state === "waiting").map(one => runOf(run, step, one)) : [run]; })
      // One whose work the person started themselves is seen to by their press.
      .filter(({ outer, steps }) => { const stands = steps[currentStep({ steps })]; return stands?.state === "waiting" && stands.conversation && !ports.sending?.(runId, outer?.step.step_id ?? stands.step_id, outer?.item.id); });
  };

  /** Whether the conversation this place waits in has moved on; the step then takes up what came of it. */
  const heard = async (control: PluginExecutionControl, stored: Stored, conversation: string): Promise<void> => {
    // What cannot be read here is asked for once more by its own step, which then says what is wrong with it.
    const state = await ports.agents.read(conversation).then(work => work.state, () => undefined);
    if (state === "waiting") return;
    // Unless they left it out here meanwhile.
    await update(control, stored, place => { const at = currentStep(place), stands = place.steps[at]; return stands?.state === "waiting" && stands.conversation === conversation ? withStep(place, at, { state: "running" }) : place; });
  };

  /** Does just this step of a run, or of one thing in it, to its end: work with tools, for the person who pressed. */
  const pressed = async (control: PluginExecutionControl, runId: string, stepId: string, item?: { readonly step: EachStep; readonly id: string }): Promise<void> => {
    const reach = { ...ports.reach({ ...control, work: runId }), person: true as const }, stored: Stored = store => { const run = store.run(runId); return item ? runOf(run, item.step, store.item(runId, item.step.step_id, item.id)) : run; };
    for (;;) {
      const place = await follow(control, reach, stored, stepId), stands = place.steps[currentStep(place)];
      if (stands?.step_id !== stepId || stands.state !== "waiting" || !stands.conversation) return;
      await untilHeard(`${runId} ${stepId}`, [stands.conversation], control.signal);
      await heard(control, stored, stands.conversation);
    }
  };

  /** Carries a run on until nothing in it can go on without the person. */
  const advance = async (control: PluginExecutionControl, runId: string): Promise<WorkflowRun> => {
    // What its steps change is known as changed by this run: a workflow does not start again for what it did itself.
    const reach = ports.reach({ ...control, work: runId });
    for (;;) {
      const run = await follow(control, reach, store => store.run(runId));
      if (ports.read((store: WorkflowsStore) => ready(store, runId))) {
        await ports.write((store: WorkflowsStore) => { control.signal?.throwIfAborted(); const at = ready(store, runId), stored = store.run(runId); return at === undefined ? stored : store.saveRun(stored, goesOn(stored, at)); });
        continue;
      }
      const waiting = ports.read((store: WorkflowsStore) => talks(store, runId));
      if (!waiting.length) return run;
      await untilHeard(runId, waiting.map(({ steps }) => steps[currentStep({ steps })]!.conversation!), control.signal);
      for (const { outer, steps } of waiting) {
        const stored: Stored = store => { const now = store.run(runId); return outer ? runOf(now, outer.step, store.item(runId, outer.step.step_id, outer.item.id)) : now; };
        await heard(control, stored, steps[currentStep({ steps })]!.conversation!);
      }
    }
  };

  return { save, perform, finish, advance, pressed, listNow, answered: (runId: string) => waits.get(runId)?.(),
    /** Whether something can go on by itself: answered after the last look `advance` took, or while nothing carried the run on. */
    more: (runId: string): boolean => ports.read((store: WorkflowsStore) => { const run = store.run(runId); return run.state === "running" && goesTo(run) >= 0 || ready(store, runId) !== undefined; }) };
}
export type Executor = ReturnType<typeof createExecutor>;

/** Waits, and stops waiting when the run is stopped. */
function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, milliseconds);
    function done() { clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(); }
    function stop() { clearTimeout(timer); reject(signal!.reason); }
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** The same answer with the list at this place replaced. */
const withListAt = (answer: Record<string, unknown>, [name, ...rest]: readonly string[], list: readonly unknown[]): Record<string, unknown> =>
  ({ ...answer, [name!]: rest.length ? withListAt(answer[name!] as Record<string, unknown>, rest, list) : list });
