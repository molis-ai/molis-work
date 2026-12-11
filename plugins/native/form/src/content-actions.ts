import { workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { afterWrite, indexedTopics, notifyingWrite, refreshMetadata } from "./refresh.js";
import { ActionError, bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionHandlerBinding, type WorkflowContentHandlers } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { FormQuestionInput, FormRecord } from "./contract.js";
import { formErrors } from "./error.js";
import { FORM_RECEIVE_QUESTIONS } from "./prompts.js";
import { type FormStores } from "./store.js";

/** A form is a workflow content station: it hands its questions on as a list and drafts questions from incoming content. */
const station = defineWorkflowContentActions({ id: "form", title: "问卷", icon: "clipboard", create: { title: "问卷", title_text: { key: "form.create.kind-title" } }, subject_kind: "form",
  receive_scheduling: "concurrent", read_permissions: ["form:read"], write_permissions: ["form:read", "form:write"] });
export const formContentActions = {
  ...station,
  receive: refreshMetadata({ ...station.receive, action: { ...station.receive.action, permissions: [...station.receive.action.permissions, "model:invoke"], execution: { cost: "metered" } } }, afterWrite),
  create: refreshMetadata(station.create!, { invalidates: indexedTopics, result_subject: { id: "subject.id" } }),
};

export function formMarkdown(record: FormRecord): string {
  const lines = [`# ${record.title}`];
  if (record.description) lines.push("", record.description);
  lines.push("");
  record.questions.forEach((question, index) => {
    lines.push(`${index + 1}. ${question.title}${question.required ? "（必填）" : ""}`);
    for (const option of question.options ?? []) lines.push(`   - ${option.label}`);
  });
  return lines.join("\n") + "\n";
}

const handoffSchema = { type: "object", additionalProperties: false, required: ["description", "questions"], properties: {
  description: { type: "string" }, questions: { type: "array", items: { type: "string", pattern: "\\S" } },
} };

export function createFormContentHandlers(stores: FormStores, model?: Pick<PluginModelClient, "complete">): ActionHandlerBinding[] {
  const { read, write } = stores;
  const receive = notifyingWrite(stores);
  const reference = (form: FormRecord) => ({ subject: { kind: "form", id: form.id }, title: form.title });
  const draft: NonNullable<WorkflowContentHandlers["receive"]> = async ({ title, body, request_id }, caller) => {
    if (!model) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
    const original = body.trim();
    if (!original) throw formErrors.invalid("收到的内容没有正文");
    const content = fencedMaterials({ title, body: original }, crypto.randomUUID());
    const material = content.length > AGENT_TEXT_MATERIAL_CHARS
      ? { material_id: "form-handoff", title: "Form handoff", text: content, delivery: "on-demand" as const }
      : undefined;
    const answer = await model.complete(instructed(FORM_RECEIVE_QUESTIONS, material ? `Read all of ${material.material_id} using read_text_material.` : content), {
      output: { schema: handoffSchema, name: "form_handoff", tool: true }, signal: caller.signal, ...(material ? { text_materials: [material] } : {}),
    });
    const result = answer.value as { description: string; questions: string[] } | undefined;
    const questions = result?.questions.map(title => title.trim()).filter(Boolean).map((title): FormQuestionInput => ({ type: "text", title, required: false }));
    if (!result || !questions?.length) throw formErrors.invalid("模型没有返回可用题目，交接尚未保存，可重试");
    return receive(caller, store => {
      answer.validateResult();
      return reference(store.receive(request_id, title, questions, result.description.trim(), original));
    });
  };
  const pending = new Map<string, ReturnType<typeof draft>>();
  return bindWorkflowContentHandlers(formContentActions, {
    list: (request, caller) => read(store => workflowStartPage(store.list().map(form => ({ item_id: form.id, title: form.title, caption: form.questions.length + " 题", at: form.updated_at })), request, 100, caller)),
    read: ({ item_id }) => read(store => { const form = store.get(item_id); return { title: form.title, body: formMarkdown(form), source: "问卷" }; }),
    receive: async (input, caller) => {
      const id = input.request_id;
      const prior = read(store => store.received(id));
      if (prior) return reference(prior);
      const inProgress = pending.get(id);
      if (inProgress) {
        const result = await inProgress;
        await caller.beforeEffect();
        return result;
      }
      const attempt = draft(input, caller);
      pending.set(id, attempt);
      try { return await attempt; } finally { pending.delete(id); }
    },
    create: ({ title }, caller) => write(caller, store => { const form = store.create({ title }); return { subject: { kind: "form", id: form.id }, title: form.title }; }),
  });
}
