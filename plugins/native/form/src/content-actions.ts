import { isDeepStrictEqual } from "node:util";
import { createExecutionLifetime, workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionExecutionContext, type ActionHandlerBinding, type WorkflowItemRef, type WorkflowReceiveInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { planPromptMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginModelClient, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FixedForm, FormQuestionInput, FormRecord } from "./contract.js";
import {
  afterWrite, confirmFormHandoff, createFormOnce, discardUndo, formErrors, formTitle, indexedTopics,
  keepFormHandoffDraft, notifyingWrite, refreshMetadata, type FormStores,
} from "./store.js";

/** A form is a workflow content station: it hands its questions on as a list and drafts questions from incoming content. */
const station = defineWorkflowContentActions({ id: "form", title: "问卷", icon: "clipboard", create: { title: "问卷", title_text: { key: "form.create.kind-title" } }, subject_kind: "form",
  receive_scheduling: "concurrent", read_permissions: ["form:read"], write_permissions: ["form:read", "form:write"] });
export const formContentActions = {
  ...station,
  receive: refreshMetadata({ ...station.receive, action: {
    ...station.receive.action,
    description: "Use the configured text model to draft questions from the workflow handoff and save an editable form with the source text. Check any saved draft before retrying an incomplete result.",
    permissions: [...station.receive.action.permissions, "model:invoke"], execution: { cost: "metered" },
  } }, afterWrite),
  create: refreshMetadata({ ...station.create!, action: { ...station.create!.action, undo: { ...discardUndo, input: { id: "subject.id" } } } }, { invalidates: indexedTopics, result_subject: { id: "subject.id" } }),
};

export function formMarkdown(record: FixedForm): string {
  const lines = [`# ${formTitle(record)}`];
  if (record.description) lines.push("", record.description);
  lines.push("");
  record.questions.forEach((question, index) => {
    lines.push(`${index + 1}. ${question.required ? t.text("form.question.title-required", { title: question.title }) : question.title}`);
    for (const option of question.options ?? []) lines.push(`   - ${option.label}`);
  });
  return lines.join("\n") + "\n";
}

const handoffSchema = { type: "object", additionalProperties: false, required: ["description", "questions"], properties: {
  description: { type: "string" }, questions: { type: "array", items: { type: "string", pattern: "\\S" } },
} };

interface Handoff {
  input: WorkflowReceiveInput;
  attempt?: Promise<WorkflowItemRef>;
  answer?: Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated" | "retry">;
}

export function createFormContentHandlers(stores: FormStores, model?: Pick<PluginModelClient, "complete">): ActionHandlerBinding[] {
  const { read, write } = stores;
  const receive = notifyingWrite(stores);
  const pending = new Map<string, Handoff>();
  const reference = (form: FormRecord) => ({ subject: { kind: "form", id: form.id }, title: formTitle(form) });
  const incomplete = (form: FormRecord & { truncated?: true }, jsonInvalid = true) => formErrors.invalid(
    jsonInvalid ? "Saved an incomplete handoff as an editable form draft" : "Saved a truncated handoff as an editable form",
    { key: jsonInvalid ? "form.error.handoff-incomplete" : "common.error.model-output-truncated" },
    { draft_id: form.id, ...(jsonInvalid ? { json_invalid: true } : {}), ...(form.truncated ? { truncated: true } : {}) });
  const draft = async (handoff: Handoff, caller: ActionExecutionContext) => {
    const { title, body, request_id } = handoff.input;
    const original = body.trim();
    let validateResult: (() => void) | undefined;
    if (handoff.answer) {
      // The retry binds this caller's writes to the original model. The first call's validator cannot be reused.
      if (!handoff.answer.retry) throw new ActionError("actions.unavailable", "Cannot recheck the handoff answer", { text_key: "common.error.unavailable" });
      await handoff.answer.retry.recheck();
    } else {
      if (!model) throw new ActionError("actions.model_required", "No text model for the form handoff", { text_key: "common.error.model-required" });
      if (!original) throw formErrors.invalid("Form handoff body is empty", { key: "form.error.handoff-empty" });
      const { materials, text_materials } = planPromptMaterials({ source: "form-handoff", title, body: original },
        "Form handoff", AGENT_TEXT_MATERIAL_CHARS);
      const answer = await model.complete({ prompt_id: "form.receive-questions", data: "", materials }, {
        output: { schema: handoffSchema, name: "form_handoff" }, signal: caller.signal, text_materials, retain_for_retry: true,
      });
      const { text, value, json_invalid, truncated, retry } = answer;
      if (!value && !text.trim()) {
        retry?.release();
        const flags = { ...(json_invalid ? { json_invalid: true } : {}), ...(truncated ? { truncated: true } : {}) };
        throw formErrors.invalid(
          truncated ? "The form handoff reached the model output limit." : "The model returned no form for the handoff",
          { key: truncated ? "common.error.model-output-truncated" : "form.error.handoff-no-form" },
          json_invalid || truncated ? flags : undefined,
        );
      }
      handoff.answer = { text, value, json_invalid, truncated, retry };
      validateResult = answer.validateResult;
    }
    const answer = handoff.answer;
    caller.signal?.throwIfAborted();
    const saved = await receive(store => {
      caller.signal?.throwIfAborted();
      validateResult?.();
      if (answer.json_invalid) return keepFormHandoffDraft(store, request_id, title, original, answer.text, answer.truncated);
      const result = answer.value as { description: string; questions: string[] };
      const questions = result.questions.map((questionTitle): FormQuestionInput => ({ type: "text", title: questionTitle.trim(), required: false }));
      return store.receive(request_id, title, questions, result.description.trim(), original, answer.truncated);
    });
    // An incomplete or truncated draft is also a committed save. Never retry it just because the workflow must pause.
    delete handoff.answer;
    answer.retry?.release();
    if (answer.json_invalid) throw incomplete(saved, true);
    if (answer.truncated) throw incomplete(saved, false);
    return reference(saved);
  };
  return bindWorkflowContentHandlers(formContentActions, {
    list: (request, caller) => read(store => workflowStartPage(store.list().map(form => ({ item_id: form.id, title: formTitle(form), caption: t.text("form.list.question-count", { count: form.questions.length }), at: form.updated_at })), request, 100, caller)),
    read: ({ item_id }) => read(store => { const form = store.get(item_id); return { title: formTitle(form), body: formMarkdown(form), source: t.text("form.create.kind-title") }; }),
    receive: async (input, caller) => {
      const id = input.request_id;
      const key = JSON.stringify([caller.actor_id, caller.project_id, id]);
      const lifetime = createExecutionLifetime({ signal: caller.signal });
      try {
        for (;;) {
          lifetime.assertActive();
          await caller.beforeEffect();
          lifetime.assertActive();
          const prior = read(store => store.received(id));
          if (prior) {
            if (prior.truncated) throw incomplete(prior, false);
            return reference(prior);
          }
          const kept = read(store => store.handoffDraft(id));
          if (kept) {
            if (!kept.questions.length) throw incomplete(kept);
            return write(store => reference(confirmFormHandoff(store, id)));
          }
          const handoff = pending.get(key) ?? { input };
          if (handoff.attempt) {
            try { await lifetime.wait(handoff.attempt); }
            catch { lifetime.assertActive(); }
            continue;
          }
          if (!isDeepStrictEqual(input, handoff.input)) throw formErrors.request_conflict("Handoff input changed before saving", { key: "common.error.conflict" });
          // Serialize both generation and save retries. A failed write leaves the paid answer here for the next live caller.
          handoff.attempt = lifetime.wait(draft(handoff, caller)).finally(() => {
            delete handoff.attempt;
            if (!handoff.answer) pending.delete(key);
          });
          pending.set(key, handoff);
          return await handoff.attempt;
        }
      } finally { lifetime.dispose(); }
    },
    create: ({ title, request_id }) => write(store => { const form = createFormOnce(store, title, request_id); return { subject: { kind: "form", id: form.id }, title: form.title }; }),
  });
}
