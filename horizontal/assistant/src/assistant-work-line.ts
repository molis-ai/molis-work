import { actionSubjectKey, ActionError, pluginBehind, defineItemBelongingAction, defineSubjectContextAction, subjectContext, type ActionDefinition, type ActionSchema, type ActionExecutionContext, type ActionHandlerBinding, type ActionSubject, bindActionHandler, type InferActionInput, type WorkEvent, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AgentPendingQuestion, type AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { MAINLINE_PROVIDER_ID, mainlineActions, mainlineItemActions, WORK_ITEM_KIND, type MainlineContentsResult, type MainlineReadResult, type ObjectOpenResult, type WorkItem, type WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { eventSaid, toldOnce, waitingAsks, waitingMark, workLineWindow, workPathOf, type WorkPath, type WorkPathInput } from "@molis-ai/molis-work-contracts/services/work-line";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createActionDefinition, isCalendarDate, localDate } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { assistantErrors } from "./assistant-errors.js";
import type { PersonActions } from "./assistant-executor.js";
import { reviewWordsText } from "./assistant-present.js";
import { workPartition } from "./assistant-service-shared.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredPathNote, StoredWork } from "./assistant-store.js";

/**
 * The Assistant on the person's line of matters (specs/work-mainline §4.1). The task board holds the Assistant's own steps; this holds the
 * person's work: which work item a conversation is done for, what it makes for it, and what was settled on the way. What the Host already
 * knows it records itself (an answer, an approval, an object made); the round only says which item it works for and what nothing else shows.
 */
const PROVIDER = "system.assistant.rules";
export const ASSISTANT_WORK_KIND = "assistant_work";
type Client = Pick<PersonActions, "invoke">;
const mainline = (capability_id: string) => ({ capability_id, provider_id: MAINLINE_PROVIDER_ID });
const conversation = (work: Pick<StoredWork, "work_id">): ActionSubject => ({ kind: ASSISTANT_WORK_KIND, id: work.work_id });

/** The open work item a conversation is done for: the one it was opened in, else the only one that holds it. In several, none of them says whose work it is. */
export async function workItemOf(work: StoredWork, client: Client): Promise<WorkItem | undefined> {
  const items = async () => (await client.invoke(mainline(mainlineItemActions.read.capability_id), {}) as MainlineReadResult).mainline;
  if (work.work_item_id) return (await items()).items.find(item => item.item_id === work.work_item_id);
  const { targets } = await client.invoke(mainline(mainlineItemActions.holdsList.capability_id), { subject: conversation(work) }) as { targets: ActionSubject[] };
  if (!targets.length) return undefined;
  return onlyOpenHolder(await items(), targets);
}

export function onlyOpenHolder({ items, completed }: MainlineReadResult["mainline"], targets: readonly ActionSubject[]) {
  const open = targets.flatMap(target => items.find(item => item.item_id === target.id && !completed.includes(item.item_id)) ?? []);
  return open.length === 1 ? open[0] : undefined;
}

/** Where a conversation stands: the person's work items, those that hold it, and the open one it is in already. */
export async function standingOf(work: StoredWork, client: Client): Promise<{ items: readonly WorkItem[]; completed: readonly string[]; held: readonly string[]; already: string | undefined }> {
  const { mainline: { items, completed } } = await client.invoke(mainline(mainlineItemActions.read.capability_id), {}) as MainlineReadResult;
  const held = (await client.invoke(mainline(mainlineItemActions.holdsList.capability_id), { subject: conversation(work) }) as { targets: ActionSubject[] }).targets.map(target => target.id);
  return { items, completed, held, already: work.work_item_id ?? held.find(id => items.some(item => item.item_id === id) && !completed.includes(id)) };
}

const putting = new Map<string, Promise<unknown>>();
/** One at a time for one conversation: the round that joins an item and the platform that puts it in one each look where it stands before they write. */
export function putAlone<T>(workId: string, put: () => Promise<T>): Promise<T> {
  const own = (putting.get(workId) ?? Promise.resolve()).then(put, put);
  putting.set(workId, own);
  const over = () => { if (putting.get(workId) === own) putting.delete(workId); };
  own.then(over, over);
  return own;
}

/**
 * What a conversation newly made goes into the work item it is done for, as the person would put it there. A part that was handed out makes
 * it for the work that asked. `assertCurrent` is asked again right before it is written: a conversation put away meanwhile keeps the object to itself.
 */
export async function keepMade(work: StoredWork, made: ActionSubject, client: Client, parentOf: (work: StoredWork) => StoredWork | undefined, assertCurrent: () => void): Promise<void> {
  for (let at: StoredWork | undefined = work; at; at = parentOf(at)) {
    const item = await workItemOf(at, client);
    if (!item) continue;
    assertCurrent();
    await client.invoke(mainline(mainlineItemActions.holdsBind.capability_id), { subject: made, target: { kind: WORK_ITEM_KIND, id: item.item_id } });
    return;
  }
}

/** Only the person's readable conversations with an unambiguous matter, as in workItemOf. Never project a title or a word from a conversation.
 * A creation stays a creation across edits and is never suggested back to a person who removed the link. */
export async function matterEvidence(
  { store, actorId }: { store: Pick<AssistantStore, "get" | "relations" | "changesIn">; actorId: string },
  projectId: string, itemId: string, conversations: readonly string[], heldBy: (subject: ActionSubject) => Promise<string | undefined>,
) {
  const evidence = new Map<string, { subject: ActionSubject; reason: "created" | "updated" | "material" }>();
  const record = ({ kind, id }: ActionSubject, reason: "created" | "updated" | "material") => {
    const key = kind + ":" + id, was = evidence.get(key);
    if (kind === ASSISTANT_WORK_KIND || kind === WORK_ITEM_KIND || was?.reason === "created" || (was && reason === "material")) return;
    evidence.set(key, { subject: { kind, id }, reason });
  };
  for (const id of conversations) {
    let work: StoredWork;
    try { work = store.get(actorId, id); }
    catch (error) {
      // The conversation may have disappeared after the list was read.
      if (error instanceof ActionError && error.code === "assistant.not_found") continue;
      throw error;
    }
    if (work.archived || work.delegated_by || work.reply_target || workPartition(work) !== projectId) continue;
    if ((work.work_item_id ?? await heldBy(conversation(work))) !== itemId) continue;
    for (const { subject, change } of store.changesIn(id)) if (change) record(subject, change);
    for (const row of store.relations.forWork(identity(work))) if (row.relation === "material") record(row.object, "material");
  }
  return evidence;
}

/** What the person answered, in the words they were asked in and theirs: one note a question. One left empty settled nothing. */
export function answeredNotes(question: Pick<AgentPendingQuestion, "prompt" | "options" | "questions">, input: { text?: string; answers?: readonly AgentQuestionAnswer[] }): Pick<StoredPathNote, "text" | "said">[] {
  const note = (text: string, said: readonly (string | undefined)[]) => { const words = said.flatMap(one => one?.trim() ? [one.trim()] : []); return text.trim() && words.length ? [{ text: text.trim(), said: words }] : []; };
  if (!question.questions?.length || !input.answers) return note(question.prompt, [question.options.find(option => option.value === input.text)?.label ?? input.text]);
  return question.questions.flatMap(asked => {
    const answer = input.answers!.find(one => one.question === asked.index), value = answer?.value;
    return note(asked.prompt, [...(answer?.indexes ?? []).map(index => asked.options.find(option => option.index === index)?.label), answer?.other,
      ...(value === null || value === undefined ? [] : typeof value === "object" ? value.map(one => one.label) : [asked.unit ? `${value} ${asked.unit}` : String(value)])]);
  });
}

const settledTitle = ({ text: asked, said, decision }: StoredPathNote, text = typeof asked === "string" ? asked : reviewWordsText(asked)) => decision === "approve" ? uiText.text("workbench.assistant-line.you-approved", { what: text })
  : decision === "reject" ? uiText.text("workbench.assistant-line.you-declined", { what: text }) : said ? uiText.text("workbench.assistant-line.you-said", { ask: text, said: listArg(said) }) : text;

/** What was settled and noted along the way as events behind now. They are about the conversation and are not its end (`along_the_way`). */
export const pathEvents = (notes: readonly { work: StoredWork; note: StoredPathNote }[], openOf: (work: StoredWork) => WorkEvent["open"]): WorkEvent[] => notes.map(({ work, note }) => ({
  event_id: `${work.work_id}:${note.note_id}`, event_kind: note.by === "person" ? "settled" : "noted", subject: conversation(work), title: settledTitle(note),
  summary: note.by === "assistant" ? uiText.text("workbench.assistant-line.noted") : "", content: "", facts: [], category: "personal", placement: "occurred", occurred_at: note.at,
  needs_attention: false, open: openOf(work), along_the_way: true }));

/** The order of the person's line as their own page has it, for a round to read. No answer and no command is in it (S-49). */
export interface AssistantLineRow { subject: ActionSubject; title: string; work_item_id?: string }
export interface AssistantLineOrder {
  /** What the person can do now, first to last, and why it stands there. */
  now: Array<AssistantLineRow & { why: WorkPath["now"][number]["reason"]["code"]; day?: string; planned?: true; after?: string; by?: string }>;
  /** `after`: the work item the person put before it; `by`: the one that waits for it. */
  ahead: Array<AssistantLineRow & { how: WorkPath["ahead"][number]["way"]["code"]; day?: string; planned?: true; after?: string }>;
  /** Open work items nothing on the line belongs to: nobody is on them now. */
  quiet: string[];
}
const row = ({ subject, title, item_id }: WorkPath["now"][number] | WorkPath["ahead"][number]): AssistantLineRow => ({ subject: { kind: subject.kind, id: subject.id }, title, ...(item_id === undefined ? {} : { work_item_id: item_id }) });
export const lineOrder = (path: WorkPath): AssistantLineOrder => ({
  now: path.now.map(step => ({ ...row(step), why: step.reason.code, ...("at" in step.reason ? { day: step.reason.at, ...(step.reason.planned ? { planned: true as const } : {}) } : {}), ...(step.reason.code === "turn" ? { after: step.reason.after } : step.reason.code === "waited" ? { by: step.reason.by } : {}) })),
  ahead: path.ahead.map(step => ({ ...row(step), how: step.way.code, ...("at" in step.way && step.way.at !== null ? { day: step.way.at } : {}), ...(step.way.code === "dated" && step.event?.planned ? { planned: true as const } : {}), ...(step.way.code === "after" ? { after: step.way.first } : {}) })), quiet: path.idle });

/** What the matters in an order are called: one may come up by its name alone, and one that is a plugin's object has its owner's. */
async function namesInOrder(client: Client, { items, orders }: MainlineReadResult["mainline"]): Promise<ReadonlyMap<string, string>> {
  const within = new Set(orders.flatMap(({ first, then }) => [first, then])), names = await Promise.all(items.filter(item => within.has(item.item_id)).map(async ({ item_id, name, source }) => {
    const said = source ? await (client.invoke(mainline(mainlineActions.open.capability_id), { subject: source }) as Promise<ObjectOpenResult>).then(({ title }) => title, () => undefined) : name;
    return said === undefined ? [] : [[item_id, said] as const];
  }));
  return new Map(names.flat());
}

/**
 * The person's line and its task table, read as them through the mainline service and put in order by the rule their page runs. `plugin`: one stands behind
 * whoever asks. Which matter the person put before which is not told to it (S-plugin-context), and where a step stands would tell it: their orders are left out.
 */
export async function readPersonPath(client: Client, putOffs: WorkPathInput["putOffs"], at = new Date(), plugin = false): Promise<{ path: WorkPath; table: WorkLineReadResult["table"]; mainline: MainlineReadResult["mainline"]; issues: WorkLineReadResult["issues"] }> {
  const now = at.toISOString();
  const [line, { mainline: whole, ...read }] = await Promise.all([
    client.invoke(mainline(mainlineActions.line.capability_id), workLineWindow(at.getTime())) as Promise<WorkLineReadResult>,
    client.invoke(mainline(mainlineItemActions.read.capability_id), { counts: true }) as Promise<MainlineReadResult>]);
  const items = new Map([...read.counts?.task_items ?? [], ...read.counts?.subject_items ?? []].map(one => [actionSubjectKey(one.subject), one.item_id]));
  const matters = plugin ? { ...whole, orders: [] } : whole, names = await namesInOrder(client, matters);
  return { mainline: matters, issues: line.issues, table: { ...line.table, tasks: toldOnce({ tasks: line.table.tasks, events: [] }).tasks }, path: workPathOf({ events: line.events, tasks: line.table.tasks, mainline: matters, itemOf: subject => subject.kind === WORK_ITEM_KIND ? subject.id : items.get(actionSubjectKey(subject)),
    nameOf: id => names.get(id), finished: read.counts?.done ?? [],
    completes: new Set(read.sources.filter(source => source.complete).map(source => source.kind)), putOffs, now, dayOf: value => isCalendarDate(value) ? value : localDate(new Date(value)) }) };
}

const id = { type: "string", minLength: 1, maxLength: 200 } as const, words = { type: "string", minLength: 1 } as const;
const own = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, provider_id: PROVIDER });
const JOIN = { type: "object", properties: { item_id: { ...id, title: "Work item ID" }, name: { ...words, title: "Name of the new work item", description: "The person’s own words." } } } as const;
const LEAVE = { type: "object", required: ["work_id", "item_id", "created"], properties: { work_id: id, item_id: id, created: { type: "boolean" } } } as const;
const NOTE = { type: "object", required: ["text"], properties: { text: { ...words, title: "Note", description: "One sentence, from the person’s side." } } } as const;
const UNNOTE = { type: "object", required: ["work_id", "note_id"], properties: { work_id: id, note_id: id } } as const;
const finished = { type: "boolean", title: "Finished", description: "False keeps it among their work after a reply, for the person to go on with." } as const;
const FINISH = { type: "object", required: ["finished"], properties: { finished } } as const;
const SET_FINISHED = { type: "object", required: ["work_id", "finished"], properties: { work_id: id, finished } } as const;
const PUT_OFF = { type: "object", required: ["kind", "id", "title", "until"], properties: { kind: id, id, title: { ...words, title: "What to put off", description: "Its title on the line, exactly as assistant.background.read gives it." },
  until: { type: "string", format: "date-time", title: "Until" } } } as const;
const action = <O>() => <const S extends ActionSchema>(capability: string, title: string, description: string, input_schema: S, output_schema: ActionSchema, audiences: ("user" | "agent")[], undo?: ActionDefinition["action"]["undo"]) => own({
  ...createActionDefinition<InferActionInput<S>, O>(capability, "local_write", { title, description, scope: "project", audiences, permissions: [], subject_kinds: [ASSISTANT_WORK_KIND], input_schema, output_schema, ...(undo ? { undo } : {}) }) });


const conversationSubject = defineSubjectContextAction("assistant.conversation.read", ASSISTANT_WORK_KIND, "conversation", []);
/**
 * A conversation as an object of the person's: its name and where it opens, so it can go into a work item and be listed there, and the ones
 * opened in an item, which belong to it from the start (MLN-16). For the person alone, and never what was said in it.
 */
export const ASSISTANT_CONVERSATION_ACTIONS = {
  subject: own({ ...conversationSubject, action: { ...conversationSubject.action, audiences: ["user"] as ("user")[], description: "Read the name of one of the person’s conversations and where it opens. Its content is not returned." } }),
  ofItems: own(defineItemBelongingAction("assistant.work-item.conversations", { title: "Conversations of work items", description: "List the conversations opened in each of these work items.", permissions: [], audiences: ["user"] })),
};

export interface JoinedItem { work_id: string; item_id: string; name: string; created: boolean }
/**
 * Joining an item, or making one for this conversation, and a note run without asking: each says how it is undone. Putting something off
 * says none, so every one of them waits for the person's confirmation (S-notification-source).
 */
export const ASSISTANT_WORK_LINE_ACTIONS = {
  join: action<JoinedItem>()("assistant.work-item.join", "Put this conversation in a work item",
    "Put this conversation in one of the person’s open work items (item_id, from mainline.read), or in a new one (name). What you newly create here then joins that item on its own. Give exactly one of the two. A conversation that is in an item already stays in it.",
    JOIN, { type: "object", properties: { work_id: id, item_id: id, name: { type: "string" }, created: { type: "boolean" } }, required: ["work_id", "item_id", "name", "created"] }, ["agent"],
    { capability_id: "assistant.work-item.leave", input: { work_id: "work_id", item_id: "item_id", created: "created" } }),
  leave: action<{ left: boolean }>()("assistant.work-item.leave", "Take a conversation back out of a work item",
    "Undo assistant.work-item.join with the values it returned. An item made for the conversation is removed; everything that was put in it stays where it is.",
    LEAVE, { type: "object", properties: { left: { type: "boolean" } }, required: ["left"] }, ["user", "agent"]),
  note: action<{ work_id: string; note_id: string }>()("assistant.work-line.note", "Note something on the person’s work line",
    "Note one thing about the person’s work that nothing else shows: something agreed in conversation, with its reason, or something outside that the work now waits for. Answers, approvals and what you create are recorded without it.",
    NOTE, { type: "object", properties: { work_id: id, note_id: id }, required: ["work_id", "note_id"] }, ["agent"], { capability_id: "assistant.work-line.unnote", input: { work_id: "work_id", note_id: "note_id" } }),
  unnote: action<{ removed: boolean }>()("assistant.work-line.unnote", "Take a note off the work line",
    "Remove a note you made with assistant.work-line.note. What the person answered or approved cannot be removed.", UNNOTE, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }, ["user", "agent"]),
  finish: action<{ work_id: string; finished: boolean; before: boolean }>()("assistant.conversation.finish", "Mark this conversation finished or not",
    "Say whether the person is finished with what this conversation is about. Not finished, it stays among their work after a reply; finished, it goes to what is done. Use it when they say so themselves, or when a question has turned into work they will go on with.",
    FINISH, { type: "object", properties: { work_id: id, finished: { type: "boolean" }, before: { type: "boolean" } }, required: ["work_id", "finished", "before"] }, ["agent"],
    { capability_id: "assistant.conversation.set-finished", input: { work_id: "work_id", finished: "before" } }),
  setFinished: action<{ work_id: string; finished: boolean }>()("assistant.conversation.set-finished", "Set whether a conversation is finished",
    "Undo assistant.conversation.finish with the values it returned. The person’s own page uses it to finish a conversation or to keep it among their work.",
    SET_FINISHED, { type: "object", properties: { work_id: id, finished: { type: "boolean" } }, required: ["work_id", "finished"] }, ["user", "agent"]),
  putOff: action<{ until: string }>()("assistant.work-line.put-off", "Put something off",
    "Put one thing that waits for the person off to a later time, when they ask for it. It comes back then, or earlier if it changes. The person confirms each time. Nothing is answered or stopped.",
    PUT_OFF, { type: "object", properties: { until: { type: "string" } }, required: ["until"] }, ["agent"]),
};

/** What these need of the Assistant service: its conversations, the person's own actions there, and what is put off. */
export interface AssistantWorkLineSource {
  store: Pick<AssistantStore, "get" | "list" | "notePath" | "dropPathNote" | "recordCreatedWorkItem" | "clearCreatedWorkItem" | "update">;
  actorId: string;
  now(): Date;
  person(work: StoredWork, signal?: AbortSignal): Promise<Client>;
  putOffs(projectId: string): WorkPathInput["putOffs"];
  /** Keeps what the person's own page keeps when they put it off there. */
  putOff(projectId: string, one: { object_id: string; mark: string; until: string; also: readonly string[]; asks: readonly string[] }): void;
}

export function assistantWorkLineRegistration(source: () => AssistantWorkLineSource): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const A = ASSISTANT_WORK_LINE_ACTIONS;
  /** The conversation whose own round is calling: the Host says which session it runs in, no input can. */
  const calling = (caller: ActionExecutionContext): StoredWork => {
    const { store, actorId } = source();
    const work = caller.audience === "agent" && caller.skill_round?.consumer === "assistant" && !caller.host_plugin && !caller.delegated_by && caller.runtime_session_id
      ? store.list(actorId).find(one => one.session_id === caller.runtime_session_id && workPartition(one) === caller.project_id) : undefined;
    if (!work) throw assistantErrors.scope("Only a round of the Assistant's own conversation can do this", { key: "common.error.forbidden" });
    return work;
  };
  /** The same conversation, or the person's own click on its undo. */
  const mine = (caller: ActionExecutionContext, workId: string): StoredWork => {
    const { store, actorId } = source(), work = caller.audience === "user" ? store.get(actorId, workId) : calling(caller);
    if (work.work_id !== workId || workPartition(work) !== caller.project_id) throw assistantErrors.not_found("Work missing or inaccessible", { key: "workbench.assistant.error.work-inaccessible" });
    return work;
  };
  /** It is no new word in the conversation: where it stands among the others stays as it was. */
  const keepFinished = ({ work_id, goes_on }: StoredWork, finished: boolean) => {
    if (goes_on !== !finished) source().store.update(source().actorId, work_id, null, { goes_on: !finished, finished_at: finished ? source().now().toISOString() : undefined }, false);
    return { work_id, finished };
  };
  const beforeWrite = async (caller: ActionExecutionContext) => { await caller.beforeEffect(); assertCallerCurrent(caller); };
  const C = ASSISTANT_CONVERSATION_ACTIONS;
  return { definitions: [...Object.values(A), ...Object.values(C)] as ActionDefinition[], handlers: [
    bindActionHandler(C.subject, ({ subject_id }, caller) => {
      const work = mine(caller, subject_id);
      return subjectContext({ subject: conversation(work), revision: String(work.revision), title: work.title || uiText.text("workbench.assistant-line.untitled"), content: "", open: { surface: "assistant", id: work.work_id } });
    }),
    bindActionHandler(C.ofItems, ({ item_ids }, caller) => {
      const asked = new Map(item_ids.map(item_id => [item_id, [] as ActionSubject[]]));
      for (const work of source().store.list(source().actorId)) if (workPartition(work) === caller.project_id && !work.delegated_by && !work.reply_target) asked.get(work.work_item_id ?? "")?.push(conversation(work));
      return { items: [...asked].flatMap(([item_id, subjects]) => subjects.length ? [{ item_id, subjects }] : []) };
    }),
    bindActionHandler(A.join, async ({ item_id, name }, caller) => {
      if ((item_id === undefined) === (name === undefined || !name.trim())) throw assistantErrors.invalid("Give either item_id or name", { key: "common.error.invalid" });
      const work = calling(caller), client = await source().person(work, caller.signal), subject = conversation(work);
      const named = (items: readonly WorkItem[], id: string) => items.find(item => item.item_id === id)?.name ?? "";
      /** Which item a conversation belongs to is the person's: the round is told, and moves nothing. */
      const settled = async () => {
        const { items, held, already } = await standingOf(work, client);
        if (already !== undefined && already !== item_id) throw assistantErrors.conflict(`This conversation is in work item ${already} already`, { key: "workbench.assistant.error.item-fixed" });
        return { items, held, joined: already === undefined ? undefined : { work_id: work.work_id, item_id: already, name: named(items, already), created: false } };
      };
      const { joined } = await settled();
      if (joined) return joined;
      await beforeWrite(caller);
      return putAlone(work.work_id, async () => {
        // The platform may have put it in one since it was asked (`ownMatter`).
        const { items, held, joined } = await settled();
        if (joined) return joined;
        if (item_id !== undefined) {
          await client.invoke(mainline(mainlineItemActions.holdsBind.capability_id), { subject, target: { kind: WORK_ITEM_KIND, id: item_id } });
          return { work_id: work.work_id, item_id, name: named(items, item_id), created: false };
        }
        const made = await client.invoke(mainline(mainlineItemActions.holdsCreate.capability_id), { subject, name: name!.trim() }) as { targets: ActionSubject[] };
        const createdId = made.targets.find(target => !held.includes(target.id))!.id;
        source().store.recordCreatedWorkItem(source().actorId, work.work_id, createdId);
        return { work_id: work.work_id, item_id: createdId, name: name!.trim(), created: true };
      });
    }),
    bindActionHandler(A.leave, async ({ work_id, item_id, created }, caller) => {
      const work = mine(caller, work_id), { store, actorId } = source(), recorded = work.created_work_items?.includes(item_id) === true;
      if (created && !recorded) throw assistantErrors.scope("Only a work item created by this conversation can be removed", { key: "common.error.forbidden" });
      const client = await source().person(work, caller.signal), self = conversation(work);
      let remove = false;
      if (created) {
        const [{ mainline: { items, completed } }, contents] = await Promise.all([
          client.invoke(mainline(mainlineItemActions.read.capability_id), {}) as Promise<MainlineReadResult>,
          client.invoke(mainline(mainlineItemActions.contents.capability_id), { item_id }) as Promise<MainlineContentsResult>,
        ]);
        const item = items.find(one => one.item_id === item_id);
        const isSelf = (subject: ActionSubject) => subject.kind === self.kind && subject.id === self.id;
        remove = Boolean(item && !item.source && !completed.includes(item_id))
          && contents.next_cursor === null && contents.issues.length === 0
          && contents.held.length === 1 && isSelf(contents.held[0]!)
          && contents.related.every(group => group.subjects.every(isSelf));
      }
      await beforeWrite(caller);
      if (remove) await client.invoke(mainline(mainlineItemActions.remove.capability_id), { item_id });
      else await client.invoke(mainline(mainlineItemActions.holdsRelease.capability_id), { subject: self, target: { kind: WORK_ITEM_KIND, id: item_id } });
      if (recorded) store.clearCreatedWorkItem(actorId, work.work_id, item_id);
      return { left: true };
    }),
    bindActionHandler(A.note, async ({ text }, caller) => {
      if (!text.trim()) throw assistantErrors.invalid("A note needs words", { key: "common.error.invalid" });
      const work = calling(caller), note: StoredPathNote = { note_id: randomUUID(), at: source().now().toISOString(), by: "assistant", text: text.trim() };
      await beforeWrite(caller);
      source().store.notePath(work.work_id, undefined, [note]);
      return { work_id: work.work_id, note_id: note.note_id };
    }),
    bindActionHandler(A.unnote, async ({ work_id, note_id }, caller) => {
      const work = mine(caller, work_id);
      await beforeWrite(caller);
      return { removed: source().store.dropPathNote(work.work_id, note_id) };
    }),
    bindActionHandler(A.finish, async ({ finished }, caller) => {
      const work = calling(caller), before = work.goes_on !== true;
      await beforeWrite(caller);
      return { ...keepFinished(work, finished), before };
    }),
    bindActionHandler(A.setFinished, async ({ work_id, finished }, caller) => {
      const work = mine(caller, work_id);
      await beforeWrite(caller);
      return keepFinished(work, finished);
    }),
    bindActionHandler(A.putOff, async ({ kind, id, title, until }, caller) => {
      const work = calling(caller), projectId = workPartition(work), { putOffs, now } = source();
      if (!(Date.parse(until) > now().getTime())) throw new ActionError("actions.input_invalid", "Later must be in the future", { text_key: "workbench.notification.error-later-past" });
      const { path } = await readPersonPath(await source().person(work, caller.signal), putOffs(projectId), now(), pluginBehind(caller));
      const step = path.now.find(one => one.subject.kind === kind && one.subject.id === id);
      if (!step) throw assistantErrors.not_found("That no longer waits for the person", { key: "workbench.assistant.error.not-waiting" });
      // The person confirmed a card that shows this title: it has to be the thing's own.
      if (step.title !== title) throw assistantErrors.invalid("The title is not the one on the line", { key: "common.error.invalid" });
      await beforeWrite(caller);
      source().putOff(projectId, { object_id: id, mark: waitingMark(step.asks, step.event && eventSaid(step.event)), until: new Date(until).toISOString(), also: step.asks.map(task => task.subject.id), asks: step.asks.flatMap(waitingAsks) });
      return { until: new Date(until).toISOString() };
    }),
  ] };
}
