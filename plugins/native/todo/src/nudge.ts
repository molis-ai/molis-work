import { actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, type ActionAvailability, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { arraySchema as array, createActionDefinition, nullableSchema as nullable, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { date, id, idsInput, itemSchema, localDate, text, todoErrors, todoModelRequired } from "./action-schema.js";
import { TODO_SUBJECT_KIND, type TodoItem } from "./contract.js";
import { replyFlags, type TodoModelCall } from "./date-reading.js";
import { waitingPeople } from "./waiting.js";
import type { TodoAccess } from "./store-support.js";
import type { TodoStore, TodoStores } from "./store.js";

// R8 inline prompt threshold; longer passages go whole as an on-demand material.
const NUDGE_DATA_MAX_CHARS = 60_000;

const LETTER_SCHEMA = object({ subject: text, letter: text });
const draftInput = object({ ids: idsInput });
const draftOutput = object({ subject: text, letter: text, raw_reply: text, json_invalid: { const: true }, truncated: { const: true } }, ["subject", "letter"]);
const recordInput = object({ ids: idsInput,
  read_revisions: { ...array(object({ id, wait_change_id: id })), title: "To-dos as seen before sending", title_text: { key: "todo.field.nudge-revisions" },
    description: "Use each selected id and wait_change_id from todo.items.list filtered by person before sending. A missing or changed wait is skipped. An empty list records nothing. Omit this field only when manually recording a follow-up for the current waits." },
  follow_up_on: { ...nullable({ ...date, format: "date" }), title: "Follow up on (YYYY-MM-DD)", title_text: { key: "todo.field.follow-up" }, description: "The day to remind the person again if there is no reply, or null for no reminder." },
  address: { ...text, title: "Email address it was sent to", title_text: { key: "todo.field.address" }, description: "Kept as the contact of these to-dos. Omit it when it was not an email." } }, ["ids", "follow_up_on"]);

export type TodoNudgeDraft = InferActionInput<typeof draftOutput>;
export interface TodoNudged { readonly items: TodoItem[]; readonly batch_id: string | null }

export const todoNudgeActions = {
  draft: createActionDefinition<InferActionInput<typeof draftInput>, TodoNudgeDraft>("todo.nudge.draft", "query", {
    title: "起草跟进消息", description: "Draft one short follow-up covering the selected items awaiting a response from the same person. This metered model call neither sends nor saves the message.",
    scope: "project", audiences: ["user", "agent"], permissions: ["todo:read", "model:invoke"], subject_kinds: [TODO_SUBJECT_KIND], scheduling: "concurrent", execution: { cost: "metered" },
    input_schema: draftInput, output_schema: draftOutput,
  }),
  record: createActionDefinition<InferActionInput<typeof recordInput>, TodoNudged>("todo.nudge.record", "local_write", {
    title: "记录跟进", description: "Record that someone was just followed up with about these waiting to-dos and when to follow up next. Use only after the message was really sent. It sends nothing itself. Include read_revisions from before sending. Returns only the to-dos still on the same wait. If none qualify, batch_id is null.",
    scope: "project", audiences: ["user", "agent"], permissions: ["todo:read", "todo:write"], subject_kinds: [TODO_SUBJECT_KIND], result_subject: false,
    input_schema: recordInput, output_schema: object({ items: array(itemSchema), batch_id: nullable(id) }), invalidates: [], undo: { capability_id: "todo.changes.revert", input: { batch_id: "batch_id" } },
  }),
};

const days = (from: string, to: string) => Math.max(0, Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000));

const stillWaits = (item: TodoItem | null): boolean => item?.status === "waiting" && !item.archived_at && item.waiting !== null;

/** Use all current waits to disambiguate names, even when only one of two addresses was selected. */
function checkRecipient(store: TodoStore, items: readonly TodoItem[]): void {
  if (items.length < 2) return;
  const { personOf } = waitingPeople(store.active().filter(item => item.status === "waiting"));
  const key = personOf(items[0]!).key;
  if (!key || items.some(item => personOf(item).key !== key)) {
    throw todoErrors.invalid("These to-dos are waiting on different people", { key: "todo.error.same-recipient" });
  }
}

function waited(store: TodoStore, ids: readonly string[], access: TodoAccess): TodoItem[] {
  const items = ids.map(itemId => {
    const item = store.get(itemId, access);
    if (!stillWaits(item)) throw todoErrors.invalid("This to-do is not waiting on anyone", { key: "todo.error.not-waiting", args: { title: item.title } });
    return item;
  });
  checkRecipient(store, items);
  return items;
}

/**
 * What the letter is written from: what each thing is, when it was asked, when it is needed, and the passage it came from, without a passage of
 * what the person keeps from AI (`kept`).
 */
export function nudgePrompt(items: readonly TodoItem[], today: string, keptOf?: ActionExecutionContext["kept_from_ai"]) {
  const kept = keptOf?.(items.flatMap(item => [{ kind: TODO_SUBJECT_KIND, id: item.id }, ...item.sources.flatMap(({ subject }) => subject ? [subject] : [])])) ?? [];
  if (kept.some(entry => entry.kind === TODO_SUBJECT_KIND && items.some(item => item.id === entry.id))) {
    throw todoErrors.forbidden("This to-do excludes AI access", { key: "todo.error.nudge-private" });
  }
  const given = ({ excerpt, subject }: TodoItem["sources"][number]) => excerpt && !(subject && kept.some(({ kind, id }) => kind === subject.kind && id === subject.id));
  const evidence = planPromptMaterials({
    source: "todo.nudge", today, app_language: activeUiLocale() ?? "en",
    to: items.find(item => item.waiting?.who)?.waiting?.who ?? "",
    waiting_on: items.map(({ title, waiting, due_date, due_time, sources }) => ({ title, asked_for: waiting!.what, asked_on: waiting!.since, days_waited: days(waiting!.since, today),
      needed_by: due_date ? `${due_date}${due_time ? ` ${due_time}` : ""}` : null, last_nudged: waiting!.nudged_at ? localDate(new Date(waiting!.nudged_at)) : null,
      passages: sources.filter(given).map(source => ({ from: source.title, text: source.excerpt })) })),
  }, "What is waited on", NUDGE_DATA_MAX_CHARS, "nudge-evidence");
  const prompt: PromptCall = { prompt_id: "todo.nudge.draft", data: "", materials: evidence.materials };
  return { ...(evidence.text_materials ? { text_materials: evidence.text_materials } : {}), prompt };
}

export function createTodoNudgeHandlers(ports: Pick<TodoStores, "read" | "write"> & {
  today(): string; complete?: TodoModelCall; access(caller: ActionCallContext): TodoAccess; modelAvailability(): ActionAvailability;
}): ActionHandlerBinding[] {
  return [
    bindActionHandler(todoNudgeActions.draft, async (input, caller) => {
      if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
      const items = ports.read(store => waited(store, input.ids, ports.access(caller)));
      const { prompt, text_materials } = nudgePrompt(items, ports.today(), caller.kept_from_ai);
      const reply = await ports.complete(prompt, { signal: caller.signal, output: { schema: LETTER_SCHEMA, name: "todo_nudge" }, ...(text_materials ? { text_materials } : {}) });
      await caller.beforeEffect();
      if (reply.json_invalid || reply.truncated) return { subject: "", letter: "", raw_reply: reply.text, ...replyFlags(reply) };
      const { subject, letter } = reply.value as InferActionInput<typeof LETTER_SCHEMA>;
      return { subject: subject.replace(/\s+/gu, " ").trim(), letter: letter.trim() };
    }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    bindActionHandler(todoNudgeActions.record, (input, caller) => ports.write(store => {
      // The letter has gone out by now: what was finished or deleted meanwhile must not keep the rest from being written down.
      const read = input.read_revisions && new Map(input.read_revisions.map(item => [item.id, item.wait_change_id]));
      const ids = input.ids.filter(itemId => {
        const item = store.find(itemId);
        return item && stillWaits(item) && (!read || store.sameWaitSince(itemId, read.get(itemId)));
      });
      const access = ports.access(caller);
      if (ids.length > 1) waited(store, ids, access);
      return store.nudged(ids, { follow_up_on: input.follow_up_on, address: input.address }, access);
    })),
  ];
}
