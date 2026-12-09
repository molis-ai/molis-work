import { workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { afterWrite, indexedTopics, notifyingWrite, refreshMetadata } from "./refresh.js";
import { bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormQuestionInput, FormRecord } from "./contract.js";
import { formErrors } from "./error.js";
import { type FormStores } from "./store.js";

/** A form is a workflow content station: it hands its questions on as a list, and turns a list it receives into questions. */
const station = defineWorkflowContentActions({ id: "form", title: "问卷", icon: "clipboard", create: { title: "问卷", title_text: { key: "form.create.kind-title" } }, subject_kind: "form",
  read_permissions: ["form:read"], write_permissions: ["form:read", "form:write"] });
export const formContentActions = {
  ...station,
  receive: refreshMetadata(station.receive, afterWrite),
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

/**
 * A form from a list someone hands over: every list item or other line becomes a fill-in question, its text as written (only the list
 * marker and the edge whitespace go); heading lines become the form's description, so nothing handed over is dropped.
 */
export function formFromText(text: string, title = ""): { description: string; questions: FormQuestionInput[] } {
  const headings: string[] = [], questions: FormQuestionInput[] = [];
  for (const raw of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.*)$/u.exec(line);
    // A heading that only repeats the form's title is already kept as the title.
    if (heading) { if (heading[1]!.trim() !== title.trim()) headings.push(heading[1]!.trim()); continue; }
    questions.push({ type: "text", title: line.replace(/^(?:[-*+]\s+|\d+[.)]\s+|\d+、\s*)/u, "") || line, required: false });
  }
  if (!questions.length) throw formErrors.invalid("收到的内容里没有可以做成题目的文字");
  return { description: headings.join("\n"), questions };
}

/** Questions from a list someone hands over (see `formFromText`). */
export function questionsFromText(text: string): FormQuestionInput[] {
  return formFromText(text).questions;
}

export function createFormContentHandlers(stores: FormStores): ActionHandlerBinding[] {
  const { read, write } = stores;
  const receive = notifyingWrite(stores);
  return bindWorkflowContentHandlers(formContentActions, {
    list: (request, caller) => read(store => workflowStartPage(store.list().map(form => ({ item_id: form.id, title: form.title, caption: form.questions.length + " 题", at: form.updated_at })), request, 100, caller)),
    read: ({ item_id }) => read(store => { const form = store.get(item_id); return { title: form.title, body: formMarkdown(form), source: "问卷" }; }),
    receive: ({ title, body, request_id }, caller) => receive(caller, store => {
      const handed = formFromText(body, title);
      const form = store.receive(request_id, title.trim(), handed.questions, handed.description);
      return { subject: { kind: "form", id: form.id }, title: form.title };
    }),
    create: ({ title }, caller) => write(caller, store => { const form = store.create({ title }); return { subject: { kind: "form", id: form.id }, title: form.title }; }),
  });
}
