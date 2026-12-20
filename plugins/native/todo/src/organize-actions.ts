import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { choices, date, decision, id, materialInput, open, subject, text, time } from "./action-schema.js";
import { pageFields, pageOutput } from "./pagination.js";
import { subjectContextPage, actionErrorKind, createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema as array, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, format, listArg, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, defineSubjectContextAction, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_PLUGIN_ID, type TodoBatch, type TodoMaterialFailure, type TodoRawReply } from "./contract.js";
import { todoReplyLabel } from "./reply-label.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { keepDecisions, onboardingDraftBatch, todoOnboardingActions } from "./onboarding-drafts.js";
import { localDate } from "./dates.js";
import { todoErrors, todoModelRequired } from "./error.js";
import { organizeParts, organizePrompt, organizeCandidates, type TodoCandidateDraft } from "./organize-model.js";
import { replyFlags, TODO_ORGANIZE_REPLY_SCHEMA, type TodoModelCall, type TodoOrganizeReply } from "./model-replies.js";
import { TodoOrganizer, validEdits, type TodoApplyResult } from "./organize.js";
import { todoRequestKey } from "./store-types.js";
import type { TodoAccess, TodoStores } from "./store.js";

export { TODO_BATCH_SUBJECT_KIND };

const changeValues = object(Object.fromEntries(["title", "due_date", "due_time", "planned_date", "notes"].map(key => [key, nullable(text)])), []);
const candidateFields = {
  candidate_id: id, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: text, why: text,
  owner: object({ value: text, stated: { type: "boolean" } }), due_date: nullable(date), due_time: nullable(time), due_phrase: nullable(text),
  suggested_date: nullable(date), topic: nullable(text), waiting: nullable(object({ who: text, what: text })),
  evidence: array(object({ material: { type: "integer", minimum: 1 }, excerpt: text })), uncertain: array(text), depends_on: array(id),
  existing: nullable(object({ item_id: id, title: text, relation: { enum: ["same", "update", "conflict", "maybe_done", "reopen"] }, changes: changeValues,
    protected: array(object({ field: { enum: ["title", "due_date", "due_time", "planned_date", "notes"] }, value: nullable(text) })), reason: text })),
  selected: { type: "boolean" },
  decision: nullable(object({ action: { enum: ["added", "merged", "updated", "ignored"] }, item_id: nullable(id), reason: text, at: text })),
};
const candidate = object({ ...candidateFields, unverified: { type: "boolean" } }, Object.keys(candidateFields));
const material = object({ index: { type: "integer", minimum: 1 }, title: text, subject: nullable(subject), open: nullable(open), received_at: nullable(text),
  read: { enum: ["read", "truncated", "failed"] }, note: text, failure: nullable({ enum: ["quota", "permission", "other"] }) });
const batch = object({ batch_id: id, title: text, origin: { enum: ["assistant", "onboarding", "manual"] }, method: text,
  materials: array(material), candidates: array(candidate), reference_only: array(object({ summary: text, material: { type: "integer", minimum: 1 } })),
  notes: array(text),
  note_entries: array(object({ kind: { enum: ["ignored_again", "handled_again", "unread_replies", "material_unreadable"] }, count: { type: "integer", minimum: 0 }, index: { type: "integer", minimum: 1 }, title: text, read: { enum: ["truncated", "failed"] }, note: text }, ["kind"])),
  truncated: { const: true },
  raw_replies: array(object({ materials: array({ type: "integer", minimum: 1 }), text, json_invalid: { const: true }, truncated: { const: true } }, ["materials", "text"])),
  status: { enum: ["open", "done"] }, created_at: text, updated_at: text, revision: { type: "integer", minimum: 1 } },
  ["batch_id", "title", "origin", "method", "materials", "candidates", "reference_only", "notes", "status", "created_at", "updated_at", "revision"]);

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`todo.${name}`, operation, { title, description, scope: "project",
    audiences: ["user", "agent", "workflow", "mcp"], permissions: [...permissions], subject_kinds: [TODO_BATCH_SUBJECT_KIND], input_schema: input, output_schema: output, ...extra });
const READ = ["todo:read"], WRITE = ["todo:read", "todo:write"];

const batchReader = defineSubjectContextAction("todo.batch.subject.read", TODO_BATCH_SUBJECT_KIND, "task organization result", ["todo:read"]);

export const todoOrganizeActions = {
  extract: define<{ batch: TodoBatch; replayed: boolean }>()(
    "organize.extract", "整理材料里的待办", "Read the authorized materials first and pass their full text. Extract requests, commitments, waiting items and suggestions, compare them with existing to-dos and save a draft for review without changing any to-do. Use basic by default and organizer for the Todo organizer. Put the person’s current instructions in request and their names or nicknames in me.", "local_write",
    // R8 single-batch request parameter bounds for one organize call.
    object({ materials: { ...array(materialInput), minItems: 1, maxItems: 50 }, title: text, request: { ...text, title: "User request for this run" }, request_id: id,
      origin: { enum: ["onboarding"], title: "Triggered during onboarding" },
      me: { ...array({ ...text, minLength: 1, maxLength: 40 }), maxItems: 8, title: "Names or nicknames for the user in the materials" },
      method: choices([["basic", "Basic organize"], ["organizer", "To-do organizer method"]], "Organize method") }, ["materials"]),
    object({ batch, replayed: { type: "boolean" } }), [...WRITE, "model:invoke"],
    // Organizing only saves a result to confirm; taking it back puts that result away (nothing was added to Todo).
    { invalidates: [], execution: { cost: "metered" }, scheduling: "concurrent", result_subject: { id: "batch.batch_id", revision: "batch.revision" },
      result_view: { summary: "Organize result saved for your review", title_pointer: "/batch/title", truncated_pointer: "/batch/truncated" },
      undo: { capability_id: "todo.organize.close", input: { id: "batch.batch_id" } } }),
  list: define<Page<TodoBatch>>()("organize.list", "列出整理结果", "Page through pending review batches or request all batches, including closed ones.", "query",
    object({ ...pageFields, status: choices([["open", "Awaiting review"], ["all", "All"]], "Filter") }, []), pageOutput(batch), READ),
  get: define<{ batch: TodoBatch }>()("organize.get", "读取整理结果", "Reads an organize result’s candidates, source excerpts, matches with existing to-dos, and extra notes.", "query",
    object({ id }), object({ batch }), READ),
  apply: define<TodoApplyResult>()("organize.apply", "采用整理结果", "Apply the person’s choices atomically to add, merge, update, complete, reopen or skip candidates. Use change_batch_id to undo the whole batch.", "local_write",
    object({ id, decisions: { ...array(decision), minItems: 1 } }, ["id", "decisions"]),
    object({ batch, change_batch_id: id, results: array(object({ candidate_id: id, action: text, item_id: nullable(id) })) }), WRITE,
    { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" }, undo: { capability_id: "todo.changes.revert", input: { batch_id: "change_batch_id" } } }),
  close: define<{ batch: TodoBatch }>()("organize.close", "收起整理结果", "Closes this organize result while keeping unhandled candidates intact so you can reopen it later.", "local_write",
    object({ id }), object({ batch }), WRITE, { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" } }),
  subject: { ...batchReader, action: { ...batchReader.action, description: "Reads an organize result’s current content, version, and links for accurate reference.", execution: { cost: "none" as const } } },
};

export interface TodoOrganizePorts extends TodoStores {
  modelAvailability(): ActionAvailability;
  complete?: TodoModelCall;
  today?(): string;
  access(caller: ActionCallContext): TodoAccess;
}

const KIND_KEYS: Record<string, string> = { request: "todo.review.kind-request", commitment: "todo.review.kind-commitment", waiting: "todo.review.kind-waiting", suggestion: "todo.review.kind-suggestion" };
const KIND_FALLBACK: Record<string, string> = { request: "Action needed", commitment: "Your commitment", waiting: "Waiting on", suggestion: "Suggestion" };
const DECISION_KEYS: Record<string, string> = { added: "todo.review.done-added", merged: "todo.review.done-merged", updated: "todo.review.done-updated", ignored: "todo.review.done-ignored" };
const DECISION_FALLBACK: Record<string, string> = { added: "Added", merged: "Merged", updated: "Updated", ignored: "Ignored" };

/** Plain text of a batch for readers (the Assistant's work view, search): candidates with their evidence and state. */
export function batchText(batch: TodoBatch): string {
  const statusLabel = batch.status === "open"
    ? (tryUiText("todo.batch.status-open") ?? "Awaiting review")
    : (tryUiText("todo.batch.status-done") ?? "Completed");
  const statusLine = tryUiText("todo.context.status-line", { status: statusLabel }) ?? `Status: ${statusLabel}`;
  const notes = batch.notes.map(note => tryUiText("todo.context.notes-line", { notes: note }) ?? `Note: ${note}`);
  const lines = [statusLine, ...notes];
  for (const candidate of batch.candidates) {
    const kindLabel = (Object.hasOwn(KIND_KEYS, candidate.kind) ? tryUiText(KIND_KEYS[candidate.kind]!) : undefined) ?? KIND_FALLBACK[candidate.kind] ?? candidate.kind;
    const state = candidate.decision
      ? ` (${(Object.hasOwn(DECISION_KEYS, candidate.decision.action) ? tryUiText(DECISION_KEYS[candidate.decision.action]!) : undefined) ?? DECISION_FALLBACK[candidate.decision.action] ?? candidate.decision.action})`
      : "";
    const parts = [
      `[${kindLabel}] ${candidate.title}${state}`,
      ...(candidate.due_date ? [tryUiText("todo.batch.due-inline", { date: candidate.due_date }) ?? `due ${candidate.due_date}`] : []),
      ...(candidate.existing ? [tryUiText("todo.batch.existing-relation-line", { title: candidate.existing.title, relation: candidate.existing.relation }) ?? `existing "${candidate.existing.title}": ${candidate.existing.relation}`] : []),
    ];
    lines.push(`- ${parts.length > 1 ? (activeUiLocale() ? format.list.text(parts) : parts.join(", ")) : parts[0]}`);
    for (const entry of candidate.evidence) {
      const mat = batch.materials[entry.material - 1];
      const source = mat?.title || (tryUiText("todo.batch.material-fallback", { n: entry.material }) ?? (tryUiText("todo.source.material") ?? "Material"));
      lines.push("  " + (candidate.unverified
        ? (tryUiText("todo.batch.evidence-unverified-line", { source, excerpt: entry.excerpt }) ?? `Evidence (${source}, unverified): ${entry.excerpt}`)
        : (tryUiText("todo.batch.evidence-line", { source, excerpt: entry.excerpt }) ?? `Evidence (${source}): ${entry.excerpt}`)));
    }
  }
  for (const reply of batch.raw_replies ?? []) {
    const { key, titles } = todoReplyLabel(batch, reply);
    lines.push(uiText.text(key, { materials: listArg(titles) }));
    if (reply.truncated) lines.push(uiText.text("common.model.answer-truncated"));
    lines.push(reply.text);
  }
  return lines.join("\n");
}

/** Why a model call failed, as the page names it: a used-up quota, a model this caller may not use, or anything else. */
function materialFailure(error: unknown): TodoMaterialFailure {
  const kind = actionErrorKind(error);
  return kind === "rate_limited" ? "quota" : kind === "forbidden" ? "permission" : "other";
}

/** Cancelling one retry releases just its own wait, even while the original call is still at the model. */
async function waitForOrganization(waiters: Set<() => void>, caller: ActionExecutionContext) {
  const signal = caller.signal && caller.execution_signal ? AbortSignal.any([caller.signal, caller.execution_signal]) : caller.signal ?? caller.execution_signal;
  caller.on_progress?.({ stage: "waiting", progress: 0 });
  signal?.throwIfAborted();
  await new Promise<void>(resolve => {
    const resume = () => {
      waiters.delete(resume);
      signal?.removeEventListener("abort", resume);
      resolve();
    };
    waiters.add(resume);
    signal?.addEventListener("abort", resume, { once: true });
  });
  signal?.throwIfAborted();
}

export function createTodoOrganizeHandlers(ports: TodoOrganizePorts): ActionHandlerBinding[] {
  const reading = <T>(run: (value: TodoOrganizer) => T) => ports.read(store => run(new TodoOrganizer(store)));
  const writing = <T>(caller: ActionExecutionContext, run: (value: TodoOrganizer) => T) => ports.write(caller, store => run(new TodoOrganizer(store)));
  type ExtractInput = typeof todoOrganizeActions.extract extends ActionDefinition<infer I, unknown> ? I : never;
  const organize = async (input: ExtractInput, caller: ActionExecutionContext, access: TodoAccess) => {
      if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
      const existing = ports.read(store => store.list(access).filter(item => item.archived_at === null));
      const byId = new Map(existing.map(item => [item.id, item]));
      const today = ports.today?.() ?? localDate();
      const drafts: TodoCandidateDraft[] = [];
      const reference: TodoBatch["reference_only"][number][] = [];
      const rawReplies: TodoRawReply[] = [];
      // The specialist works by the basic rules and then its own: the rules go first, in the person's version when they edited them.
      const basic = "todo.organize.basic", organizer = input.method === "organizer", method = organizer ? "todo.organize.organizer" : basic;
      const parts = organizeParts(input.materials);
      // A long material can have both successful and failed parts.
      const organized = new Set<number>();
      const unorganized = new Map<number, TodoMaterialFailure>();
      const validators: Array<() => void> = [];
      let failure: unknown;
      for (const [part, pieces] of parts.entries()) {
        caller.signal?.throwIfAborted();
        caller.on_progress?.({ stage: "organizing", progress: part / Math.max(parts.length, 1) });
        let parsed, reason: TodoMaterialFailure = "other", unread: Omit<TodoRawReply, "materials"> | undefined;
        let replyValidate: (() => void) | undefined;
        // One model call per part (113-6 ③ C12): a reply that is not the requested JSON is not paid for twice. It is kept as it came
        // and this part is marked; a model call that fails (not a cancel) marks this part too, so the parts already organized are kept.
        try {
          const { prompt, text_materials } = organizePrompt(method, { materials: input.materials, pieces, existing, today, request: input.request, me: input.me });
          const reply = await ports.complete(prompt, { signal: caller.signal, ...(organizer ? { system: basic } : {}),
            output: { schema: TODO_ORGANIZE_REPLY_SCHEMA, name: "todo_organize" }, ...(text_materials ? { text_materials } : {}) });
          replyValidate = reply.validateResult;
          if (reply.json_invalid || reply.truncated) unread = { text: reply.text, ...replyFlags(reply) };
          else {
            const value = reply.value as TodoOrganizeReply;
            const ids = value.candidates.map((candidate, i) => candidate.ref?.trim() || `c${i + 1}`);
            if (new Set(ids).size !== ids.length) unread = { text: reply.text || JSON.stringify(value) };
            else parsed = organizeCandidates(value, input.materials, byId, today);
          }
        } catch (error) {
          caller.signal?.throwIfAborted();
          failure = error;
          reason = materialFailure(error);
        }
        // Recheck outside try/catch so revocation or stale model configuration propagates instead of being marked unorganized.
        if (replyValidate) {
          replyValidate();
          validators.push(replyValidate);
        }
        if (!parsed) {
          const indexes = pieces.map(piece => piece.index);
          for (const index of indexes) unorganized.set(index, reason);
          // BP todo raw reply kept: an answer that could not be read is paid for; the person sees it as it came, next to the mark.
          if (unread) rawReplies.push({ materials: indexes.map(index => index + 1), ...unread });
          continue;
        }
        for (const piece of pieces) organized.add(piece.index);
        drafts.push(...parsed.candidates.map(draft => ({ ...draft, ref: `p${part}-${draft.ref}`, depends_on: draft.depends_on.map(ref => `p${part}-${ref}`) })));
        reference.push(...parsed.reference_only);
      }
      // Nothing at all came back to keep (every model call failed): that is still a failure, with no batch.
      if (!rawReplies.length && !organized.size && unorganized.size) throw failure ?? todoErrors.model_invalid("No usable result from to-do extraction", { key: "todo.error.no-organized-result" });
      const materials = input.materials.map((material, index) => {
        const failure = unorganized.get(index);
        return failure ? { ...material, read: organized.has(index) ? "truncated" as const : "failed" as const, failure } : material;
      });
      return writing(caller, value => {
        for (const validate of validators) validate();
        return value.create({ title: input.title ?? "", origin: input.origin === "onboarding" ? "onboarding" : caller.audience === "agent" ? "assistant" : "manual", method,
          materials, candidates: drafts, reference_only: reference, raw_replies: rawReplies, request_id: input.request_id }, access);
      });
  };
  // One handler instance serves one partition. The two entry points share only completion notifications, never answers or grants.
  const pending = new Map<string, Set<() => void>>();
  const extract = async (input: ExtractInput, caller: ActionExecutionContext) => {
    const access = ports.access(caller), requestId = input.request_id;
    const key = todoRequestKey(access, requestId);
    if (!requestId || !key) return organize(input, caller, access);
    const active = pending.get(key);
    if (active) {
      await waitForOrganization(active, caller);
      await caller.beforeEffect();
      caller.assert_authority_current?.();
    }
    const replay = reading(value => value.byRequest(requestId, access));
    if (replay) return { batch: replay, replayed: true };
    // The first call failed or the batch has since moved. Only a fresh request may spend another model call.
    if (active) throw todoErrors.not_found("No saved batch for the pending request", { key: "todo.review.result-unavailable" });
    const waiters = new Set<() => void>();
    pending.set(key, waiters);
    try { return await organize(input, caller, access); }
    finally {
      pending.delete(key);
      for (const resume of waiters) resume();
    }
  };
  return [
    bindActionHandler(todoOrganizeActions.extract, extract, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    // Onboarding's drafts (contract-design §2.5): the same organizer and request key, in the platform's shape.
    bindActionHandler(todoOnboardingActions.draft, async (input, caller) => ({ batch: onboardingDraftBatch((await extract({ origin: "onboarding", title: input.title, request_id: input.request_id,
      materials: input.materials.map(material => ({ title: material.title, text: material.text })) }, caller)).batch) }), { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    bindActionHandler(todoOnboardingActions.get, (input, caller) => reading(value => ({ batches: input.ids.map(id => onboardingDraftBatch(value.get(id, ports.access(caller)))) }))),
    bindActionHandler(todoOnboardingActions.keep, (input, caller) => writing(caller, value => {
      const access = ports.access(caller), batch = value.get(input.id, access);
      const decisions = keepDecisions(batch, input.keep);
      return { batch: onboardingDraftBatch(decisions.length ? value.apply(input.id, decisions, access).batch : batch) };
    })),
    bindActionHandler(todoOrganizeActions.list, (input, caller) => reading(value => value.list(ports.access(caller), input.status ?? "open", input))),
    bindActionHandler(todoOrganizeActions.get, (input, caller) => reading(value => ({ batch: value.get(input.id, ports.access(caller)) }))),
    bindActionHandler(todoOrganizeActions.apply, (input, caller) => writing(caller, value => {
      if (!input.decisions.every(entry => validEdits(entry.edits))) throw todoErrors.invalid("Invalid date or time in candidate edits", { key: "todo.error.date-time-invalid" });
      return value.apply(input.id, input.decisions, ports.access(caller));
    })),
    bindActionHandler(todoOrganizeActions.close, (input, caller) => writing(caller, value => ({ batch: value.close(input.id, ports.access(caller)) }))),
    bindActionHandler(todoOrganizeActions.subject, (input, caller) => reading(value => {
      const found = value.get(input.subject_id, ports.access(caller));
      const title = found.title || (tryUiText("todo.batch.default-title", { count: found.materials.length }) ?? `Organize ${found.materials.length} materials`);
      return subjectContextPage({ subject: { kind: TODO_BATCH_SUBJECT_KIND, id: found.batch_id }, revision: String(found.revision), title, content: batchText(found),
        open: { surface: TODO_PLUGIN_ID, id: "batch:" + found.batch_id } }, input, caller);
    })),
  ];
}
