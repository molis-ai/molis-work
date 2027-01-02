import type { NotificationPutOff } from "@molis-ai/molis-work-contracts/services/notifications";
import { eventSaid, stoppedForPerson, taskStopped, waitingMark, rankWorkLineEvents, placedWorkLineEvent, toldOnce, workLineTasksBySubject, WORK_LINE_UNDER_WAY_STATES } from "@molis-ai/molis-work-contracts/services/mainline";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isDeepStrictEqual } from "node:util";
import { ActionError, actionSubjectKey as subjectKey, isItemBelongingAction, BACKGROUND_TASKS_OUTPUT_TYPE, TASK_SERVES_RELATION, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, assertWorkEventWindow, type ActionCallContext, type ActionClient, type ActionExecutionContext,
  type ActionProvider, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView, type BackgroundTask, type BackgroundTaskAnswer, type BackgroundTaskCollection,
  type BackgroundTaskCommand, type BackgroundTaskDecision, type BackgroundTaskPhrase, type OpenTarget, type RetainedActionAuthority,
  type TaskServesRole, type WorkEvent, type WorkEventCollection, type WorkEventWindow, withinWorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import { STATE_RING_FAMILIES, type ReviewOwner, type ReviewReference, type StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import { MAINLINE_ARRANGE_PERMISSION, mainlineErrors, type BackgroundTaskCommandRequest, type BackgroundTaskCommandResult, type BackgroundTaskDecideRequest,
  type BackgroundTaskDecideResult, type BackgroundTaskHeldReview, type BackgroundTaskRow, type BackgroundTasksReadResult, type MainlineIssue, type MainlineRevertRequest, type ObjectOpenRequest,
  type ObjectOpenResult, type TaskPlaceRequest, type TaskPlaceResult, type WaitingItem, type WaitingReadResult, type WorkLineContainsRequest, type WorkLineEvent,
  type WorkLineReadRequest, type WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { PRESENTATION_VALUES_INPUT_TYPE, PRESENTATION_VALUES_OUTPUT_TYPE, type OwnedPresentationObject, type PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { codeOf, untilCancelled } from "./sources.js";
import { belongingTo, checkItemPlacement, inReads, itemLineScope, placeInItem, revertChanges, taskBelongsToItem, withMainlineStore, type ItemLineScope, type MainlineItemPorts } from "./items.js";
import { compareCodeUnits, isNonEmptyString as text, isRecord as record } from "@molis-ai/molis-work-contracts/platform/json";
import { actionReferenceOf as referenceOf, isProjectReadQuery, resolveActionSubject, sameActionReference as same } from "@molis-ai/molis-work-plugin-sdk";

export { readAutomatic, resumeAutomatic, stopAutomatic } from "./automatic.js";
export { decideRelation, findRelations, inTheWay, type InTheWay, keepRead, suggestRelation, undoRelation, withdrawRelation } from "./relation-actions.js";
export { assertStillJoined, matterReader, type JoinedProjects, type MatterProject, type MatterText, type RelationPlaces, type RelationPorts } from "./matter-text.js";
export { MAINLINE_HOME_TABLES, completeItem, completeObject, convertItem, createItem, detachItem, editGroups, holdsBind, holdsCandidates, holdsCreate, holdsList, holdsRelease,
  moveItem, readContents, readItemSubject, readMainline, removeItem, renameItem, restoreItem, setFirst, switchItem, type ItemDeclaration, type MainlineItemPorts } from "./items.js";

// The mainline service (specs/work-line §5–§6): discovers a project's event registrants and task providers in the caller's own
// directory, asks each once and checks every row before a page draws it. Nothing is stored here; every call asks again.

const TOKEN = /^[a-zA-Z0-9_-]{1,64}$/;
const STATES: ReadonlySet<string> = new Set(STATE_RING_FAMILIES.flatMap(family => [...family.states]));

function phraseOf(value: unknown): BackgroundTaskPhrase | null {
  return record(value) && text(value.text) && Object.keys(value).length === 1 ? { text: value.text } : null;
}
function subjectOf(value: unknown): ActionSubject | null {
  return record(value) && text(value.kind) && text(value.id) ? { kind: value.kind, id: value.id } : null;
}
function openOf(value: unknown): OpenTarget | null {
  if (!record(value) || !text(value.surface, 64) || !TOKEN.test(value.surface) || !text(value.title) || !text(value.label)) return null;
  if (value.kind === "surface") return value.id === null ? { kind: "surface", surface: value.surface, id: null, title: value.title, label: value.label } : null;
  return (value.kind === "item" || value.kind === "group") && text(value.id, 400) ? { kind: value.kind, surface: value.surface, id: value.id, title: value.title, label: value.label } : null;
}
function commandOf<Role extends string = BackgroundTaskCommand["role"]>(value: unknown, source: Required<ActionReference>, roles: readonly string[] = ["stop", "pause", "resume", "end"]): { role: Role; action: Required<ActionReference>; input: Record<string, unknown>; summary: string } | null {
  if (!record(value) || !roles.includes(value.role as string) || typeof value.summary !== "string" || !record(value.input) || !record(value.action)) return null;
  const { capability_id, provider_id } = value.action;
  if (!text(capability_id, 200) || (provider_id !== undefined && provider_id !== source.provider_id)) return null;
  return { role: value.role as Role, action: { capability_id, provider_id: source.provider_id }, input: value.input, summary: value.summary };
}
function reviewRefOf(value: unknown): ReviewReference<ReviewOwner> | null {
  if (!record(value)) return null;
  const { id, version, owner } = value;
  if (!text(id, 2800) || !text(version, 240) || !record(owner) || !text(owner.project_id, 240)) return null;
  const projectId = owner.project_id;
  if (owner.kind === "agent-review" && text(owner.plugin_id, 240) && text(owner.install_id, 240)) {
    return { owner: { kind: owner.kind, project_id: projectId, plugin_id: owner.plugin_id, install_id: owner.install_id }, id, version };
  }
  if (owner.kind === "trusted-decision" && (owner.scope === "home" || owner.scope === "project") && text(owner.plugin_id, 240) && text(owner.install_id, 240) && text(owner.installation_generation, 240)) {
    return { owner: { kind: "trusted-decision", project_id: projectId, scope: owner.scope, plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: owner.installation_generation }, id, version };
  }
  if (owner.kind === "trusted-decision" && owner.scope === "project" && !("plugin_id" in owner) && text(owner.provider_id, 240)) {
    return { owner: { kind: "trusted-decision", project_id: projectId, scope: "project", provider_id: owner.provider_id }, id, version };
  }
  return null;
}

function decisionOf(value: unknown, source: Required<ActionReference>): BackgroundTaskDecision | null {
  if (!record(value) || !text(value.id, 200) || !text(value.ask) || (value.why !== undefined && !text(value.why))
    || !Array.isArray(value.changes) || !Array.isArray(value.answers)) return null;
  const reference = value.reference === undefined ? undefined : reviewRefOf(value.reference);
  if (value.reference !== undefined && !reference) return null;
  const changes = value.changes.map(line => record(line) && text(line.label) && typeof line.value === "string"
    && (line.format === undefined || line.format === "diff" || line.format === "exact") ? { label: line.label, value: line.value, ...(line.format ? { format: line.format } : {}) } : null);
  const answers = value.answers.map(answer => commandOf<BackgroundTaskAnswer["role"]>(answer, source, ["approve", "revise", "reject"]));
  if (changes.includes(null) || answers.includes(null) || new Set(answers.map(answer => answer!.role)).size !== answers.length) return null;
  return { id: value.id, ...(reference ? { reference } : {}), ask: value.ask, ...(value.why === undefined ? {} : { why: value.why as string }), changes: changes as BackgroundTaskDecision["changes"], answers: answers as BackgroundTaskAnswer[] };
}

/** Who answered, as the answer names itself, or null when it is not a plain surface, name and glyph. */
export function backgroundTaskOrigin(output: unknown): BackgroundTaskCollection["source"] | null {
  const origin = record(output) ? output.source : null;
  return record(origin) && text(origin.surface, 64) && TOKEN.test(origin.surface) && text(origin.title) && text(origin.icon, 64) && TOKEN.test(origin.icon)
    ? { surface: origin.surface, title: origin.title, icon: origin.icon } : null;
}

type SourceTaskRow = Omit<BackgroundTaskRow, "decisions"> & Pick<BackgroundTask, "decisions" | "held_reviews">;

/** The Host owns the queue and the protected person entry, while mainline owns the read of the task and its provider. */
export interface TaskReviewPorts {
  /** Which of the approvals a row says it waits for are open, by the row's id. */
  open(caller: ActionCallContext, provider: ActionProvider, tasks: readonly SourceTaskRow[]): Promise<ReadonlyMap<string, readonly string[]>>;
  /** What they propose: for the person at their page, and empty for anybody else. */
  read(caller: ActionCallContext, provider: ActionProvider, tasks: readonly SourceTaskRow[]): Promise<ReadonlyMap<string, BackgroundTaskHeldReview[]>>;
  decide(caller: ActionExecutionContext, provider: ActionProvider, review: { id: string; sessionId: string; version: string; role: "approve" | "reject" },
    source: { authority: RetainedActionAuthority; checkTask(): Promise<void> }): Promise<unknown>;
}

function heldReviewsOf(task: Record<string, unknown>): BackgroundTask["held_reviews"] {
  const held = task.held_reviews;
  if (task.waiting !== true || task.scope !== "project" || !record(held) || !text(held.session_id, 500)
    || !Array.isArray(held.ids) || !held.ids.length
    || !held.ids.every(id => text(id, 200))) return undefined;
  return { session_id: held.session_id, ids: [...new Set(held.ids)] };
}

/**
 * One task of an answer, or null when the provider sent something a page cannot draw or a kind it did not declare. A place to open that is not
 * one costs the task only its link: what is under way or waits on the person still shows (122-2).
 */
export function backgroundTaskRow(task: unknown, source: Required<ActionReference>, origin: BackgroundTaskCollection["source"], kinds: readonly string[]): SourceTaskRow | null {
  if (!record(task)) return null;
  const subject = subjectOf(task.subject), executor = record(task.executor) ? task.executor : null;
  if (!subject || !kinds.includes(subject.kind) || typeof task.title !== "string" || !STATES.has(task.state as string) || typeof task.waiting !== "boolean" || !text(task.updated_at, 64)
    || !Array.isArray(task.details) || !Array.isArray(task.serves) || !Array.isArray(task.commands) || !Array.isArray(task.decisions) || (task.scope !== "project" && task.scope !== "personal")
    || !executor || !["assistant", "character", "plugin", "platform"].includes(executor.kind as string) || !text(executor.label)
    || (task.started_at !== undefined && !text(task.started_at, 64)) || (task.reports_to !== undefined && task.reports_to !== "assistant")) return null;
  const details = task.details.map(phraseOf), serves = task.serves.map(subjectOf), step = task.step === undefined ? undefined : phraseOf(task.step);
  const decisions = task.decisions.map(decision => decisionOf(decision, source));
  if (details.includes(null) || serves.includes(null) || step === null || decisions.includes(null) || new Set(decisions.map(decision => decision!.id)).size !== decisions.length) return null;
  const held = heldReviewsOf(task), carrying = record(task.carried_in) ? task.carried_in : null, carried = carrying && subjectOf(carrying);
  if (task.carried_in !== undefined && !(carried && text(carrying!.plugin_id, 200))) return null;
  return { id: JSON.stringify([source.provider_id, source.capability_id, subject.kind, subject.id]), source, origin, subject, title: task.title, state: task.state as StateRingState,
    ...(step ? { step } : {}), details: details as BackgroundTaskPhrase[], waiting: task.waiting, ...(task.started_at === undefined ? {} : { started_at: task.started_at as string }), updated_at: task.updated_at,
    executor: { kind: executor.kind as BackgroundTask["executor"]["kind"], label: executor.label as string }, serves: serves as ActionSubject[], scope: task.scope,
    commands: task.commands.flatMap(command => { const offered = commandOf(command, source); return offered ? [offered] : []; }), decisions: decisions as BackgroundTaskDecision[], open: openOf(task.open),
    ...(held ? { held_reviews: held } : {}), ...(carried ? { carried_in: { ...carried, plugin_id: carrying!.plugin_id as string } } : {}),
    ...(task.reports_to === "assistant" ? { reports_to: "assistant" as const } : {}) };
}

/** The rows of one provider's answer, or null when the answer as a whole cannot be read. */
export function backgroundTaskRows(output: unknown, source: Required<ActionReference>, kinds: readonly string[]): SourceTaskRow[] | null {
  const origin = backgroundTaskOrigin(output), tasks = record(output) && Array.isArray(output.tasks) ? output.tasks : null;
  if (!origin || !tasks) return null;
  return tasks.flatMap(task => { const row = backgroundTaskRow(task, source, origin, kinds); return row ? [row] : []; });
}

/** A Host's client can check just the actions asked for; without that, the whole directory is read and narrowed here. */
export interface MainlineClient extends ActionClient {
  discoverMatching?(caller: ActionCallContext, select: (definition: Pick<ActionView, "action" | "operation">) => boolean): ReturnType<ActionClient["discover"]>;
}

/** What tells a line's events, what is under way or which items hold them (`notPlaced`). The line asks for nothing else of the directory unless it is one item's, and every action of every plugin costs far more to check. */
const lineSources = async (caller: ActionCallContext, client: MainlineClient): Promise<readonly ActionView[]> => {
  const select = (definition: Pick<ActionView, "action" | "operation">) => isWorkEventSource(definition) || isTaskSource(definition) || isItemBelongingAction(definition);
  return client.discoverMatching ? client.discoverMatching(caller, select) : (await client.discover(caller)).filter(select);
};

const isTaskSource = (view: Pick<ActionView, "action" | "operation">) => view.action.output_type === BACKGROUND_TASKS_OUTPUT_TYPE && isProjectReadQuery(view);

/** Whether a page is told less than the provider sent: a task left out, or one whose place to open was not one. */
const partlyRead = (output: unknown, rows: readonly SourceTaskRow[]): boolean => {
  const tasks = record(output) && Array.isArray(output.tasks) ? output.tasks as unknown[] : [];
  return tasks.length !== rows.length || tasks.some((task, at) => record(task) && task.open !== null && rows[at]!.open === null);
};

async function rowsFrom(caller: ActionCallContext, client: Pick<ActionClient, "invoke">, view: ActionView): Promise<{ rows: SourceTaskRow[]; partly: boolean } | null> {
  const source = referenceOf(view), output = await untilCancelled(caller.signal, signal => client.invoke({ ...caller, query_only: true, signal }, source, {}));
  const rows = backgroundTaskRows(output, source, view.action.subject_kinds ?? []);
  // Whose row stands for another one's is the platform's to say: a plugin that said it could take what somebody else asks from before the person.
  if (view.provider.kind !== "system") for (const row of rows ?? []) delete row.carried_in;
  return rows && { rows, partly: partlyRead(output, rows) };
}

export async function readBackgroundTasks(caller: ActionCallContext, client: MainlineClient, discovered?: readonly ActionView[], reviews?: TaskReviewPorts): Promise<BackgroundTasksReadResult> {
  const reader: ActionCallContext = { ...caller, query_only: true };
  const views = discovered ?? await lineSources(reader, client);
  const answers = await Promise.all(views.filter(isTaskSource).map(async (view): Promise<{ tasks: BackgroundTaskRow[]; issues: MainlineIssue[] }> => {
    const source = referenceOf(view), issue = (code: string) => ({ tasks: [], issues: [{ source, title: view.action.title, code }] });
    if (!view.availability.available) return view.availability.code === "actions.plugin_disabled" ? { tasks: [], issues: [] } : issue(view.availability.code);
    try {
      const read = await rowsFrom(caller, client, view);
      if (!read) return issue("actions.output_invalid");
      const { rows } = read, told: MainlineIssue[] = read.partly ? issue("actions.output_invalid").issues : [];
      let reviewIssue: MainlineIssue | undefined;
      const projected = reviews && rows.some(row => row.held_reviews)
        ? await untilCancelled(caller.signal, async signal => ({ open: await reviews.open({ ...reader, signal }, view.provider, rows), shown: await reviews.read({ ...reader, signal }, view.provider, rows) })).catch(error => {
            caller.signal?.throwIfAborted();
            reviewIssue = { source, title: view.action.title, code: codeOf(error) };
            return undefined;
          })
        : undefined;
      caller.signal?.throwIfAborted();
      const tasks = rows.map(({ held_reviews, ...row }) => {
        if (!held_reviews) return row;
        const held = new Set(held_reviews.ids), asks = projected?.open.get(row.id);
        return { ...row, decisions: [...row.decisions.filter(decision => !held.has(decision.id)), ...projected?.shown.get(row.id) ?? []], ...(asks?.length ? { asks: [...asks] } : {}) };
      });
      return { tasks, issues: reviewIssue ? [...told, reviewIssue] : told };
    } catch (error) {
      caller.signal?.throwIfAborted();
      return issue(codeOf(error));
    }
  }));
  return { tasks: answers.flatMap(answer => answer.tasks).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || compareCodeUnits(a.id, b.id)), issues: answers.flatMap(answer => answer.issues) };
}

export async function runBackgroundTaskCommand(caller: ActionCallContext, client: ActionClient, request: BackgroundTaskCommandRequest): Promise<BackgroundTaskCommandResult> {
  const views = await client.discover(caller), view = views.find(candidate => isTaskSource(candidate) && same(request.source, referenceOf(candidate)));
  if (!view?.availability.available) throw mainlineErrors.source_changed("Background task provider unavailable", { key: "workbench.mainline.error.source-changed" });
  const source = referenceOf(view);
  const rows = (await rowsFrom(caller, client, view))?.rows;
  const task = rows?.find(row => row.subject.kind === request.subject.kind && row.subject.id === request.subject.id);
  const asked = { ...request.command, action: { ...request.command.action, provider_id: request.command.action.provider_id ?? source.provider_id } };
  const command = task?.commands.find(offered => isDeepStrictEqual(offered, asked));
  if (!command) throw mainlineErrors.task_changed("Background task no longer offers this command", { key: "workbench.mainline.error.task-changed" });
  const guarded: ActionCallContext = { ...caller, validate_authority: async reference => {
    await caller.validate_authority?.(reference);
    await caller.validate_authority?.(source);
  } };
  return { role: command.role, output: await client.invoke(guarded, command.action, command.input) };
}

export async function decideBackgroundTask(caller: ActionExecutionContext, client: ActionClient, request: BackgroundTaskDecideRequest, reviews?: TaskReviewPorts): Promise<BackgroundTaskDecideResult> {
  if ((request.role === "revise") !== (typeof request.note === "string" && request.note.trim().length > 0)) throw mainlineErrors.note_invalid("Only a revision requires a nonempty note", { key: "workbench.mainline.error.revision-note" });
  const views = await client.discover(caller), view = views.find(candidate => isTaskSource(candidate) && same(request.source, referenceOf(candidate)));
  if (!view?.availability.available) throw mainlineErrors.source_changed("Background task provider unavailable", { key: "workbench.mainline.error.source-changed" });
  const source = referenceOf(view);
  const sourceAuthority = request.review_version && caller.retainAuthority?.([source]);
  const readTask = async () => (await rowsFrom(caller, client, view))?.rows.find(row => sameSubject(row.subject, request.subject));
  const task = await readTask();
  const changed = () => mainlineErrors.decision_changed("Task decision or offered answer changed", { key: "workbench.mainline.error.decision-changed" });
  const held = task?.held_reviews;
  if (request.review_version !== undefined || held?.ids.includes(request.decision)) {
    if (!held?.ids.includes(request.decision) || !reviews || !sourceAuthority || !request.review_version || request.role === "revise" || request.note !== undefined) throw changed();
    const output = await reviews.decide(caller, view.provider, { id: request.decision, sessionId: held.session_id, version: request.review_version, role: request.role }, {
      authority: sourceAuthority,
      async checkTask() {
        const current = (await readTask())?.held_reviews;
        if (current?.session_id !== held.session_id || !current.ids.includes(request.decision)) throw changed();
      },
    });
    return { role: request.role, output };
  }
  const answer = task?.decisions.find(decision => decision.id === request.decision)?.answers.find(offered => offered.role === request.role);
  if (!answer) throw changed();
  const guarded: ActionCallContext = { ...caller, validate_authority: async reference => {
    await caller.validate_authority?.(reference);
    await caller.validate_authority?.(source);
  } };
  return { role: answer.role, output: await client.invoke(guarded, answer.action, answer.role === "revise" ? { ...answer.input, note: request.note!.trim() } : answer.input) };
}

/** An event registrant: a query with the event registry's two types (specs/work-line §5). There is no other list of registrants. */
export const isWorkEventSource = ({ action }: Pick<ActionView, "action">): boolean => action.input_type === WORK_EVENTS_INPUT_TYPE && action.output_type === WORK_EVENTS_OUTPUT_TYPE;

export type GatheredWorkEvent = WorkEvent & { id: string; source: Required<ActionReference>; origin: WorkEventCollection["source"] };
export interface WorkEventSourceAnswer {
  revision?: string;
  view: ActionView;
  source: Required<ActionReference>;
  events?: GatheredWorkEvent[];
  failure?: { kind: "unavailable"; code: string; reason: string } | { kind: "failed"; code: string; error: unknown };
}
export type WorkEventSliceReader = (view: ActionView, window: WorkEventWindow, read: (signal?: AbortSignal) => Promise<WorkEventCollection>,
  late: () => boolean) => Promise<WorkEventCollection | undefined>;

/**
 * The most text of its own an event brings to the line, which is read again at every change and kept by the page. A longer one, as a mail or an
 * article is, gives its summary there; whoever opens it reads the whole from its owner.
 */
const EVENT_CONTENT_CHARS = 2_000;

export async function gatherWorkEvents(caller: ActionCallContext, client: Pick<ActionClient, "invoke">, window: WorkEventWindow, sources: readonly ActionView[], slice?: WorkEventSliceReader): Promise<WorkEventSourceAnswer[]> {
  assertWorkEventWindow(window);
  return await Promise.all(sources.map(async (view): Promise<WorkEventSourceAnswer> => {
    const source = referenceOf(view);
    if (!view.availability.available) return { view, source, failure: { kind: "unavailable", code: view.availability.code, reason: view.availability.reason } };
    try {
      const read = (signal = caller.signal) => client.invoke({ ...caller, signal }, source, window) as Promise<WorkEventCollection>;
      const result = await untilCancelled(caller.signal, signal =>
        slice ? slice(view, window, (override = signal) => read(override), () => signal.aborted) : read(signal));
      if (!result) return { view, source };
      const ids = new Set<string>();
      for (const event of result.events) {
        if (ids.has(event.event_id) || !view.action.subject_kinds.includes(event.subject.kind)) throw new ActionError("actions.event_invalid", "Duplicate or undeclared event subject", { text_key: "common.error.conflict" });
        ids.add(event.event_id);
      }
      return { view, source, ...(result.revision === undefined ? {} : { revision: result.revision }), events: result.events.map(({ left_open, ...event }) => ({ ...event, ...(left_open === undefined || view.provider.plugin_id ? {} : { left_open }), content: event.content.length > EVENT_CONTENT_CHARS ? event.summary : event.content, id: JSON.stringify([source.provider_id, source.capability_id, event.event_id]), source, origin: result.source })) };
    } catch (error) {
      caller.signal?.throwIfAborted();
      return { view, source, failure: { kind: "failed", code: codeOf(error), error } };
    }
  }));
}

const sameSubject = (a: ActionSubject, b: ActionSubject) => a.kind === b.kind && a.id === b.id;

export async function workLineContains(caller: ActionCallContext, client: MainlineClient, { subject, window }: WorkLineContainsRequest,
  items?: MainlineItemPorts, discovered?: readonly ActionView[]): Promise<{ on_line: boolean }> {
  const reader: ActionCallContext = { ...caller, query_only: true };
  const directory = discovered ?? await lineSources(reader, client);
  const sources = directory.filter(view => isWorkEventSource(view) && view.action.subject_kinds.includes(subject.kind));
  const answers = await gatherWorkEvents(reader, client, window, sources);
  const matches = answers.flatMap(answer => answer.events ?? []).filter(event => !event.along_the_way && sameSubject(event.subject, subject));
  return { on_line: (await notPlaced(reader, client, items, window, directory, matches)).events.length > 0 };
}

/** What was left open and is in a work item, in an open one, in several or in one that is complete, is not open by itself: the item is, or is not. Before the window it then has no place on the line. */
async function notPlaced(caller: ActionCallContext, client: ActionClient, items: MainlineItemPorts | undefined, window: WorkEventWindow, directory: readonly ActionView[], events: GatheredWorkEvent[]): Promise<{ events: GatheredWorkEvent[]; issues: MainlineIssue[] }> {
  const asked = events.filter(event => event.left_open !== undefined);
  if (!items || !asked.length) return { events, issues: [] };
  // Put in one by hand, or opened in one from the start: that, its owner keeps, and an item taken off the line holds nothing any more.
  const { there, placed } = withMainlineStore(items, caller, store => ({ there: store.read().items.map(item => item.item_id), placed: new Set(asked.filter(event => store.holding(event.subject).length).map(event => subjectKey(event.subject))) }));
  const { groups, issues } = await belongingTo(caller, client, there, directory);
  for (const { subjects } of groups) for (const subject of subjects) placed.add(subjectKey(subject));
  // Only the owner can say a conversation stands alone across windows. Its dated event is still evidence.
  const unread = new Set(issues.map(issue => issue.source.provider_id));
  const visible = events.flatMap(({ left_open, ...event }) => left_open === undefined ? [event]
    : !placed.has(subjectKey(event.subject)) && !unread.has(event.source.provider_id) ? [{ ...event, left_open }]
    : withinWorkEventWindow(event.occurred_at, window) ? [event] : []);
  return { events: visible, issues };
}

export async function readWorkLine(caller: ActionCallContext, client: MainlineClient, request: WorkLineReadRequest, items?: MainlineItemPorts, reviews?: TaskReviewPorts, slice?: WorkEventSliceReader): Promise<WorkLineReadResult> {
  const { item: itemId, source_plugin_uuid, source_partition_id, ...window } = request;
  assertWorkEventWindow(window);
  const reader: ActionCallContext = { ...caller, query_only: true };
  const directory = itemId === undefined ? await lineSources(reader, client) : await client.discover(reader);
  if (itemId !== undefined && !items) throw mainlineErrors.source_unavailable("Mainline items unavailable", { key: "workbench.mainline.error.items-unavailable" });
  const scope = itemId !== undefined ? await itemLineScope(caller, client, items!, itemId, directory) : undefined;
  const selected = source_plugin_uuid === undefined ? directory : directory.filter(view => view.provider.plugin_id === source_plugin_uuid && (view.provider.project_id ?? null) === source_partition_id);
  const [answers, wholeTable] = await Promise.all([gatherWorkEvents(reader, client, window, selected.filter(isWorkEventSource), slice), readBackgroundTasks(caller, client, selected, reviews)]);
  const table = scope ? { ...wholeTable, tasks: wholeTable.tasks.filter(task => taskBelongsToItem(task, scope.item.item_id, scope.subjects)) } : wholeTable;
  const issues: MainlineIssue[] = answers.flatMap(answer => !answer.failure || answer.failure.code === "actions.plugin_disabled" ? [] : [{ source: answer.source, title: answer.view.action.title, code: answer.failure.code }]);
  const visible = await notPlaced(reader, client, items, window, directory, answers.flatMap(answer => answer.events ?? []));
  const gathered = visible.events.filter(event => !scope || inScope(scope, event.subject));
  for (const issue of visible.issues) {
    if (!scope?.issues.some(other => other.source.provider_id === issue.source.provider_id && other.source.capability_id === issue.source.capability_id)) issues.push(issue);
  }
  const held = scope && await heldEvents(reader, client, scope, window, selected, gathered);
  if (held) gathered.push(...held.events);
  const bySubject = workLineTasksBySubject(table);
  const events = gathered.map(event => placedWorkLineEvent({
    ...event, wing: "now", rank: 0, waiting: false, tasks: { running: 0, waiting: 0, refs: [] },
  }, bySubject, WORK_LINE_UNDER_WAY_STATES));
  if (scope?.next) events.push(suggestionOf(scope, window, events));
  const revisions = new Map(answers.map(answer => [answer.view, answer.revision]));
  const slices = selected.flatMap(view => view.availability.available && view.provider.plugin_id && (isWorkEventSource(view) || isTaskSource(view)) ? [{
    ...referenceOf(view), plugin_uuid: view.provider.plugin_id, partition_id: view.provider.project_id ?? null,
    ...(revisions.get(view) === undefined ? {} : { revision: revisions.get(view) }), ...(isTaskSource(view) ? { tasks: true as const } : {}),
  }] : []);
  return { ...(slices.length ? { slices } : {}), events: rankWorkLineEvents(events), table, issues: [...issues, ...table.issues, ...scope?.issues ?? [], ...held?.issues ?? []] };
}

const inScope = (scope: ItemLineScope, subject: ActionSubject) => scope.subjects.has(subjectKey(subject));

export async function readItemTasks(caller: ActionCallContext, client: MainlineClient, directory?: readonly ActionView[]) {
  const { tasks } = toldOnce({ tasks: (await readBackgroundTasks(caller, client, directory)).tasks, events: [] });
  return { tasks: tasks.map(task => ({ subject: task.subject, serves: task.carried_in ? [...task.serves, { kind: task.carried_in.kind, id: task.carried_in.id }] : task.serves, waiting: taskStopped(task), running: !taskStopped(task) && WORK_LINE_UNDER_WAY_STATES.includes(task.state) })) };
}

function suggestionOf(scope: ItemLineScope, window: WorkEventWindow, events: readonly WorkLineEvent[]): WorkLineEvent {
  const subject = scope.item.source!, step = scope.next!.step, on = events.find(event => sameSubject(event.subject, subject));
  return { event_id: `next:${subject.kind}:${subject.id}`, subject, title: step.text, summary: step.waiting_on ?? "", content: "", facts: [], category: "personal",
    placement: "today", occurred_at: window.now, needs_attention: false, open: on?.open ?? null, id: JSON.stringify([scope.next!.source.provider_id, scope.next!.source.capability_id, subject.kind, subject.id]),
    source: scope.next!.source, origin: on?.origin ?? { surface: "mainline", title: subject.kind, icon: "next" }, wing: "next", rank: 0, waiting: false,
    tasks: { running: 0, waiting: 0, refs: [] }, suggestion: step };
}

async function heldEvents(reader: ActionCallContext, client: ActionClient, scope: ItemLineScope, window: WorkEventWindow,
  directory: readonly ActionView[], already: readonly GatheredWorkEvent[]): Promise<{ events: GatheredWorkEvent[]; issues: MainlineIssue[] }> {
  const on = new Set(already.map(event => subjectKey(event.subject))), off = scope.held.filter(subject => !on.has(subjectKey(subject)));
  if (!off.length) return { events: [], issues: [] };
  const unread = new Map<string, MainlineIssue>(), declarations = scope.declarations, kinds = [...new Set(off.map(subject => subject.kind))];
  const found = await Promise.all(kinds.flatMap(kind => inReads(off.filter(subject => subject.kind === kind)).map(async subjects => {
    const declared = declarations.find(object => object.kind === kind), view = declared && directory.find(candidate => candidate.availability.available
      && candidate.provider.provider_id === declared.provider_id && candidate.action.input_type === PRESENTATION_VALUES_INPUT_TYPE
      && candidate.action.output_type === PRESENTATION_VALUES_OUTPUT_TYPE && candidate.action.subject_kinds.includes(kind));
    if (!declared || !view) return [];
    const roles = timeRoles(declared);
    if (!roles.due && !roles.happened && !roles.status) return [];
    try {
      const values = await untilCancelled(reader.signal, signal => client.invoke({ ...reader, signal }, referenceOf(view),
        { subjects, fields: [...new Set([roles.title, roles.due, roles.happened, roles.status].filter((key): key is string => !!key))] })) as PresentationValues;
      return values.items.flatMap((entry): GatheredWorkEvent[] => {
        if ((entry.state !== "ok" && entry.state !== "stale") || !entry.values) return [];
        const value = (key?: string) => key ? entry.values![key] : undefined, fieldText = (key?: string) => typeof value(key) === "string" ? value(key) as string : undefined;
        const due = fieldText(roles.due), happened = fieldText(roles.happened), state = fieldText(roles.status), mapping = state !== undefined ? declared.status?.map[state] : undefined;
        const waiting = mapping?.attention === "needs_decision" || mapping?.attention === "needs_acceptance";
        if (!waiting && !due && !happened) return [];
        const placement = waiting ? "active" : happened && !due ? "occurred" : "today";
        return [{ event_id: `held:${entry.subject.id}`, subject: entry.subject, title: fieldText(roles.title) ?? entry.subject.id, summary: "", content: "", facts: [],
          category: "personal", placement, occurred_at: happened ?? due ?? window.now, ...(due ? { scheduled_at: due } : {}), ...(mapping ? { state: waiting && !stoppedForPerson(mapping.ring) ? "answer" as const : mapping.ring } : {}),
          needs_attention: waiting, open: null, id: JSON.stringify([view.provider.provider_id, view.capability_id, entry.subject.kind, entry.subject.id]),
          source: referenceOf(view), origin: { surface: "mainline", title: kind, icon: "item" } }];
      });
    } catch (error) {
      reader.signal?.throwIfAborted();
      // One kind can be read in several parts: what is missing is said once.
      unread.set(kind, { source: referenceOf(view), title: view.action.title, code: codeOf(error) });
      return [];
    }
  })));
  return { events: found.flat(), issues: [...unread.values()] };
}

function timeRoles(declared: OwnedPresentationObject): { title?: string; due?: string; happened?: string; status?: string } {
  const role = (name: string) => declared.fields.find(field => field.role === name)?.key;
  return { title: role("title"), due: role("due_at"), happened: role("happened_at"), status: declared.status?.field };
}

/** `putOffs`: what the person put off here; it waits for them again when its day comes or it stands otherwise (`waitingMark`). `reviews`: as for the line, or a held approval reads otherwise here than where it was put off. */
export async function readWaiting(caller: ActionCallContext, client: MainlineClient, window: WorkEventWindow, putOffs: readonly Pick<NotificationPutOff, "object_id" | "mark">[] = [], reviews?: TaskReviewPorts): Promise<WaitingReadResult> {
  const line = await readWorkLine(caller, client, window, undefined, reviews), { tasks, events } = toldOnce({ tasks: line.table.tasks, events: line.events });
  const waitingTasks = tasks.filter(taskStopped), onLine = new Set(events.filter(event => !event.along_the_way).map(event => subjectKey(event.subject)));
  const asksOf = (subject: ActionSubject) => tasks.filter(task => taskStopped(task) && [task.subject, ...task.serves].some(one => sameSubject(one, subject)));
  const later = (subject: ActionSubject, said?: readonly string[]) => putOffs.some(one => one.object_id === subject.id && one.mark === waitingMark(asksOf(subject), said));
  const items: WaitingItem[] = events.filter(event => event.waiting && !later(event.subject, eventSaid(event))).map(event => {
    const task = waitingTasks.find(candidate => candidate.serves.some(served => sameSubject(served, event.subject)));
    return { subject: event.subject, title: event.title, summary: event.summary || event.origin.title, source: task ? "task" : "event", event_id: event.id, ...(task ? { task: task.subject } : {}), since: task?.updated_at ?? event.occurred_at, open: event.open };
  });
  for (const task of waitingTasks) {
    if (!later(task.subject) && !task.serves.some(served => onLine.has(subjectKey(served)))) items.push({ subject: task.subject, title: task.title, summary: task.step?.text || task.origin.title, source: "task", task: task.subject, since: task.updated_at, open: task.open });
  }
  items.sort((a, b) => Date.parse(b.since) - Date.parse(a.since) || compareCodeUnits(subjectKey(a.subject), subjectKey(b.subject)));
  const bySubject = new Map<string, WaitingItem>();
  for (const item of items) {
    const key = subjectKey(item.subject);
    if (!bySubject.has(key)) bySubject.set(key, item);
  }
  return { items: [...bySubject.values()], counts: { total: bySubject.size }, issues: line.issues };
}

function servesOf(output: unknown): ActionSubject[] {
  const serves = record(output) && Array.isArray(output.serves) ? output.serves.map(subjectOf) : null;
  if (!serves || serves.includes(null)) throw mainlineErrors.owner_answer_invalid("Invalid task relation response", { key: "workbench.mainline.error.owner-answer-invalid" });
  return serves as ActionSubject[];
}

export async function placeTask(caller: ActionExecutionContext, client: ActionClient, request: TaskPlaceRequest, items?: MainlineItemPorts): Promise<TaskPlaceResult> {
  if (!request.to && !request.item) throw new ActionError("actions.input_invalid", "Task placement needs an event or item target", { text_key: "common.error.invalid" });
  if (request.item) {
    if ((request.item.kind === "item") !== (request.item.item_id !== undefined)) throw new ActionError("actions.input_invalid", "Item placement target does not match its destination", { text_key: "common.error.invalid" });
    if (!caller.permissions.includes(MAINLINE_ARRANGE_PERMISSION)) throw new ActionError("actions.forbidden", "Caller cannot arrange mainline items", { text_key: "common.error.forbidden" });
    if (!items) throw mainlineErrors.source_unavailable("Mainline items unavailable", { key: "workbench.mainline.error.items-unavailable" });
  }
  const directory = await client.discover(caller);
  const visible = async () => (await readBackgroundTasks({ ...caller, query_only: true }, client, directory)).tasks.some(task => sameSubject(task.subject, request.task));
  if (request.to && request.item) await checkItemPlacement(caller, items!, request.task, request.item, visible);
  const placed = request.to ? await placeServes(caller, client, { ...request, to: request.to }, directory, items) : { task: request.task, serves: await currentServes(caller, client, request.task, directory) };
  if (!request.item) return placed;
  const { items: held, undo } = await placeInItem(caller, items!, request.task, request.item, visible), changes = [...placed.undo ?? [], ...(undo ? [undo] : [])];
  return { ...placed, items: held, ...(changes.length ? { undo: changes } : {}) };
}

export const revertMainline = (caller: ActionExecutionContext, client: ActionClient, items: MainlineItemPorts, request: MainlineRevertRequest) =>
  revertChanges(caller, client, items, request, async ({ task, before, after }) => {
    const part = servesParts(task, await client.discover(caller)), list = part("list"), event = before[0];
    const change = part(!event ? "release" : sameSubject(event, task) ? "create" : "bind");
    if (!list || !change || before.length > 1) throw mainlineErrors.task_not_placeable("Task owner does not offer this placement", { key: "workbench.mainline.error.task-not-placeable" });
    if (!isDeepStrictEqual(servesOf(await client.invoke({ ...caller, query_only: true }, list, { task })), after)) throw mainlineErrors.conflict("The task was reassigned since", { key: "common.error.conflict" });
    await client.invoke(caller, change, event && !sameSubject(event, task) ? { task, event } : { task });
  });

async function currentServes(caller: ActionCallContext, client: ActionClient, task: ActionSubject, directory: readonly ActionView[]): Promise<ActionSubject[]> {
  const reader: ActionCallContext = { ...caller, query_only: true };
  const list = directory.find(view => view.availability.available && view.action.placement_relation?.relation === TASK_SERVES_RELATION
    && view.action.placement_relation.role === "list" && view.action.subject_kinds.includes(task.kind));
  return list ? servesOf(await client.invoke(reader, referenceOf(list), { task })) : [];
}

/** The parts the task's one owner offers of the relation it keeps for this kind of task. */
function servesParts(task: ActionSubject, directory: readonly ActionView[]): (role: TaskServesRole) => Required<ActionReference> | null {
  const parts = directory.filter(view => view.availability.available && view.action.placement_relation?.relation === TASK_SERVES_RELATION && view.action.subject_kinds.includes(task.kind));
  const owners = [...new Set(parts.map(view => view.provider.provider_id))];
  if (owners.length > 1) throw mainlineErrors.relation_ambiguous("Multiple owners declare this task relation", { key: "common.error.conflict" }, { owners });
  return role => { const view = parts.find(candidate => candidate.action.placement_relation?.role === role); return view ? referenceOf(view) : null; };
}

async function placeServes(caller: ActionExecutionContext, client: ActionClient, request: TaskPlaceRequest & { to: NonNullable<TaskPlaceRequest["to"]> }, directory: readonly ActionView[], items?: MainlineItemPorts): Promise<TaskPlaceResult> {
  const { task, to } = request, reader: ActionCallContext = { ...caller, query_only: true };
  const part = servesParts(task, directory), list = part("list"), change = part(to.kind === "event" ? "bind" : to.kind === "new_event" ? "create" : "release");
  if (!list || !change) throw mainlineErrors.task_not_placeable("Task owner does not offer this placement", { key: "workbench.mainline.error.task-not-placeable" });
  if (to.kind === "event" ? !to.subject || !request.window : to.subject !== undefined) throw new ActionError("actions.input_invalid", "Event placement requires an event and a time window", { text_key: "common.error.invalid" });
  const before = servesOf(await client.invoke(reader, list, { task }));
  if (to.kind === "event") {
    const event = to.subject!;
    const membership = await workLineContains(reader, client, { subject: event, window: request.window! }, items, directory);
    if (!membership.on_line) throw mainlineErrors.event_unreadable("Event missing or unreadable on the work line", { key: "workbench.mainline.error.event-unreadable" });
    if (before.length === 1 && sameSubject(before[0]!, event)) return { task, serves: before };
  } else if (to.kind === "none" && !before.length) return { task, serves: [] };
  const writer = request.item ? withArrangePermission(caller) : caller;
  if (request.item) await caller.validate_permissions?.([MAINLINE_ARRANGE_PERMISSION]);
  const serves = servesOf(await client.invoke(writer, change, to.kind === "event" ? { task, event: to.subject } : { task }));
  const done = to.kind === "event" ? serves.length === 1 && sameSubject(serves[0]!, to.subject!) : to.kind === "none" ? serves.length === 0 : serves.length === 1;
  if (!done) throw mainlineErrors.owner_answer_invalid("Task owner did not confirm placement", { key: "workbench.mainline.error.placement-unconfirmed" });
  return { task, serves, ...(isDeepStrictEqual(before, serves) ? {} : { undo: [{ of: "serves", task, before, after: serves }] }) };
}

function withArrangePermission(caller: ActionCallContext): ActionCallContext {
  const permissionsFor = (required: readonly string[] = []) => required.includes(MAINLINE_ARRANGE_PERMISSION)
    ? required : [...required, MAINLINE_ARRANGE_PERMISSION];
  return { ...caller,
    validate_permissions: required => caller.validate_permissions?.(permissionsFor(required)),
    assert_authority_current: (ref, required) => caller.assert_authority_current?.(ref, permissionsFor(required)),
  };
}

export async function openObject(caller: ActionCallContext, client: ActionClient, request: ObjectOpenRequest): Promise<ObjectOpenResult> {
  return openedObject((await resolveActionSubject(client, caller, request.subject, undefined, undefined, "header")).context);
}

/** What an object is called and where it opens, from its owner's answer. */
export function openedObject({ subject, title: named, open }: ActionSubjectContext): ObjectOpenResult {
  const title = named.trim() || subject.id;
  return { subject, title, target: open ? { kind: "item", surface: open.surface, id: open.id, title, label: uiText.text("workbench.mainline.open") } : null };
}
