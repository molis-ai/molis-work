import type { InteractionRequestResult } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import assert from "node:assert/strict";
import test from "node:test";
import type { FormRecord, FormSubmissionRecord } from "@molis-ai/molis-work-plugin-form/contract";
import { FORM_ANSWER_FORMAT } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome } from "./fixtures/test-home.js";
import { pageText } from "./fixtures/page-text.js";

/**
 * Forms runs as a Plugin Runtime plugin in each project (W4-04): its page reaches it under the
 * project's `/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`, and each route only maps the request to the action of the same name.
 */
const answerFile = (form: FormRecord, answerId: string, value: string) => ({ name: `${answerId}.molis-answer.json`,
  content: JSON.stringify({ format: FORM_ANSWER_FORMAT, form_id: form.id, form_version: form.version, answer_id: answerId,
    submitted_at: "2026-10-15T01:02:03.000Z", questions: form.questions, answers: { q: value } }) });

test("W4-04-03 the page reaches Forms through the project's Runtime routes: edit, collect, results, files and a repeated pin", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Forms on the Runtime", [builtinPluginUuid("form")]);
  const forms = `/projects/${project.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`;
  const { form: created } = await home.web.post<{ form: FormRecord }>(forms, { title: "周报", project_id: project.project_id });
  assert.equal(created.project_id, project.project_id);
  let { form } = await home.web.post<{ form: FormRecord }>(`${forms}/${created.id}`, {
    questions: [{ id: "q", type: "singleChoice", title: "用得最多的工具", required: true, options: [{ id: "a", label: "编辑器" }, { id: "b", label: "终端" }] }] });
  form = (await home.web.post<{ form: FormRecord }>(`${forms}/${form.id}/generate-questions`, { prompt: "还想要什么" })).form;
  assert.deepEqual(form.questions.map(question => question.title), ["用得最多的工具", "还想要什么"]);
  form = (await home.web.post<{ form: FormRecord }>(`${forms}/${form.id}/publish`, {})).form;
  const refused = await fetch(`${home.origin}${forms}/${form.id}/submit`, { method: "POST", body: JSON.stringify({ answers: {} }),
    headers: { "content-type": "application/json", origin: home.origin, "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": crypto.randomUUID() } });
  const failure = await refused.json(), key = "form.fill.missing-required-title", args = { title: form.questions[0]!.title };
  assert.deepEqual([refused.status, failure.code, failure.text_key, failure.text_args, failure.error],
    [400, "form.invalid", key, args, pageText("zh", "form")(key, args)]);
  const { submission } = await home.web.post<{ submission: FormSubmissionRecord }>(`${forms}/${form.id}/submit`, { answers: { [form.questions[0]!.id]: "编辑器" } });
  assert.equal(submission.source, "preview", "the page is the person; without a claim it is the trial fill");
  const results = await home.web.get<{ analysis: { submission_count: number } }>(`${forms}/${form.id}/results`);
  assert.equal(results.analysis.submission_count, 1);
  const csv = await home.web.get<{ mime_type: string; count: number }>(`${forms}/${form.id}/results.csv`);
  assert.deepEqual([csv.mime_type, csv.count], ["text/csv", 1]);
  const page = await home.web.get<{ mime_type: string; content: string }>(`${forms}/${form.id}/fill-page`);
  assert.equal(page.mime_type, "text/html");
  assert.match(page.content, /用得最多的工具/u);

  type Pin = { form: FormRecord; artifact: { version_uuid: string }; ordinal: number; recovered: boolean };
  const pin = () => home.web.post<Pin>(`${forms}/${form.id}/promote`, {});
  const first = await pin();
  assert.ok(isUuid(first.artifact.version_uuid));
  assert.deepEqual(first, { form, artifact: { version_uuid: first.artifact.version_uuid }, ordinal: 1, recovered: false });
  assert.deepEqual(await pin(), { ...first, recovered: true });
  const listed = await home.web.get<{ items: (FormRecord & { fixed_ordinal: number })[] }>(forms);
  assert.deepEqual(listed.items, [{ ...form, fixed_ordinal: 1 }]);

  // The data stays where it was: the Home's form library, at its one baseline.
  const store = openFormStore(home.home, project.project_id);
  try { assert.equal(store.analyze(form.id).submission_count, 1); } finally { store.close(); }
  // The Host's hand-written Form routes are gone.
  await assert.rejects(home.web.get(`/projects/${project.project_id}/api/form`), { status: 404 });
});

test("W4-04-04 a page asking one project's Forms about another project is refused, and an answer file still comes in after collection stops", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Forms here", [builtinPluginUuid("form")]), other = await home.createProject("Forms elsewhere", [builtinPluginUuid("form")]);
  const forms = `/projects/${project.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`;
  await home.web.post(`/projects/${other.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`, { title: "别处的问卷" });
  await assert.rejects(home.web.get(`${forms}?project_id=${encodeURIComponent(other.project_id)}`), { code: "actions.scope_mismatch" });
  await assert.rejects(home.web.post(forms, { title: "写到别处", project_id: other.project_id }), { code: "actions.scope_mismatch" });
  assert.deepEqual((await home.web.get<{ items: FormRecord[] }>(forms)).items, [], "nothing was written, and the other project's form is not listed here");

  let { form } = await home.web.post<{ form: FormRecord }>(forms, { title: "回访" });
  form = (await home.web.post<{ form: FormRecord }>(`${forms}/${form.id}`, { questions: [{ id: "q", type: "text", title: "哪里可以更好？" }] })).form;
  form = (await home.web.post<{ form: FormRecord }>(`${forms}/${form.id}/publish`, {})).form;
  form = (await home.web.post<{ form: FormRecord }>(`${forms}/${form.id}/close`, {})).form;
  // The page promises that answer files people send back still come in after collection stops: through its route the caller is the person.
  assert.deepEqual(await home.web.post(`${forms}/${form.id}/answers`, { files: [answerFile(form, "page-stopped-0001", "停止后经页面导入")] }),
    { imported: 1, skipped: 0, rejected: [] });
});

test("W4-04-05 「AI 生成题目」 asks first through the Runtime route: the browser draws the shared question card, and the answer goes on to a draft", { timeout: 90_000 }, async t => {
  const prompts: string[] = [];
  const home = await openTestHome(t, { host: { completeText: async prompt => {
    prompts.push(prompt);
    return JSON.stringify(/内部同事/u.test(prompt) ? { status: "done", questions: [{ title: "你最常用的工具是什么？", type: "text" }] }
      : { status: "needs_input", why: "先确认问卷给谁填", questions: [{ id: "audience", prompt: "给谁填？", options: [{ label: "内部同事", recommended: true }, { label: "外部客户" }] }] });
  } } });
  const project = await home.createProject("Forms drafting", [builtinPluginUuid("form")]);
  const forms = `/projects/${project.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`;
  const { form } = await home.web.post<{ form: FormRecord }>(forms, { title: "工具调研" });
  const asked = await home.web.post<InteractionRequestResult>(`${forms}/${form.id}/draft-questions`,
    { prompt: "问问大家的常用工具" });
  assert.equal(asked.status, "needs_input");
  assert.ok(!("html" in asked.interaction));
  const html = renderInteractionQuestion(asked.interaction.view!);
  assert.match(html, /data-ix-question/u);
  assert.match(html, /给谁填？/u);
  const drafted = await home.web.post<{ status: string; form: FormRecord }>(`${forms}/${form.id}/draft-questions`,
    { prompt: "问问大家的常用工具", interaction: { interaction_id: asked.interaction.interaction_id, values: { q0: ["0"] } } });
  assert.equal(drafted.status, "done");
  assert.deepEqual(drafted.form.questions.map(question => question.title), ["你最常用的工具是什么？"]);
  assert.equal(prompts.length, 2);
});
