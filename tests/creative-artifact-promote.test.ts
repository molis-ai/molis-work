import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText, withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";

import { datasetActions, renderDatasetWorkbench } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_CLIENT_FACTORY_SCRIPT, formActions, renderFormWorkbench } from "@molis-ai/molis-work-plugin-form";
import {
  pagesActions, PAGES_CLIENT_FACTORY_SCRIPT,
  renderPagesWorkbench,
} from "@molis-ai/molis-work-plugin-pages";
import { pptActions, renderPptWorkbench } from "@molis-ai/molis-work-plugin-ppt";

import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";

const primitives = {
  escape: (value: unknown) => String(value ?? ""),
};

test("四个创作插件的列表和顶栏都有存为固定版本（放进 Artifacts）", () => {
  // Pages' words are stable keys: the page is shown in the person's language, as the Host would.
  const pages = withPageText("zh", ["pages"], () => renderPagesWorkbench({ primitives: { ...primitives, text: pageText("zh", "pages") } }));
  assert.match(pages, /data-pages-artifact-bar/);
  // Named by what the person gets: a version that no longer changes, kept in this location's Artifacts.
  assert.match(pages, /存为固定版本/);
  assert.match(PAGES_CLIENT_FACTORY_SCRIPT, /data-pages-artifact/);

  const form = withPageText("zh", ["form"], () => renderFormWorkbench({ primitives: { ...primitives, text: pageText("zh", "form") } }));
  assert.match(form, /data-form-artifact-bar/);
  assert.match(form, /data-form-publish/);
  assert.match(FORM_CLIENT_FACTORY_SCRIPT, /data-form-artifact/);

  const dataset = withPageText("zh", ["dataset"], () => renderDatasetWorkbench({ primitives: { ...primitives, text: pageText("zh", "dataset") } }));
  assert.match(dataset, /data-dataset-artifact-bar/);
  assert.match(dataset, /data-dataset-snapshot/);

  const ppt = withPageText("zh", ["ppt"], () => renderPptWorkbench({ primitives: { ...primitives, text: pageText("zh", "ppt") } }));
  assert.match(ppt, /data-ppt-artifact-bar/);
});

test("BSH-01 四家运行实例的固定版进入项目成果库并保留编辑稿", async t => {
  const h = await openTestHome(t), project = await h.createProject("Creative pins", ["form", "dataset", "ppt", "pages"].map(builtinPluginUuid));
  const person = await h.host.localPersonContext(project.reference);
  const actions = bindActionClient(h.host.actionClient(project.reference), () => person);
  const read = (reference: { version_uuid: string }) => h.host.withProject(project.reference,
    ({ artifacts }) => artifacts.query.getArtifactVersion(project.project_id, reference));

  const { form } = await actions.invoke(formActions.create, { title: "报名" });
  const firstForm = await actions.invoke(formActions.promote, { id: form.id });
  assert.deepEqual([firstForm.ordinal, firstForm.form], [1, form]);
  const fixedForm = await actions.invoke(formActions.artifactPin, { subject_id: form.id });
  assert.deepEqual(fixedForm, { artifact: firstForm.artifact, recovered: true });
  const questionnaire = await read(fixedForm.artifact);
  assert.deepEqual([questionnaire?.version, questionnaire?.title, questionnaire?.content_ref], [1, "报名", firstForm.artifact.version_uuid]);
  assert.ok((await actions.invoke(formActions.artifactPreview, { artifact: questionnaire! })).data.includes("报名"));
  assert.equal((await actions.invoke(formActions.artifactCompare, { artifact: questionnaire! })).state, "same");

  const { dataset } = await actions.invoke(datasetActions.create, { title: "分数" });
  await actions.invoke(datasetActions.update, { id: dataset.id, columns: [{ id: "c1", name: "姓名", type: "text", order: 1 }], rows: [] });
  assert.equal((await actions.invoke(datasetActions.snapshot, { id: dataset.id, note: "编辑历史" })).version.note, "编辑历史");
  const pinnedTable = await actions.invoke(datasetActions.promote, { id: dataset.id });
  assert.equal(pinnedTable.ordinal, 1);
  const fixedTable = await actions.invoke(datasetActions.artifactPin, { subject_id: dataset.id });
  assert.deepEqual(fixedTable, { artifact: pinnedTable.artifact, recovered: true });
  const table = await read(fixedTable.artifact);
  assert.deepEqual([table?.version, table?.content_kind, table?.content_ref, table?.payload], [1, "reference", fixedTable.artifact.version_uuid, null]);
  assert.equal((await actions.invoke(datasetActions.artifactPreview, { artifact: table! })).data, "姓名");
  assert.deepEqual(await actions.invoke(datasetActions.artifactCompare, { artifact: table! }), { state: "same" });

  const { presentation } = await actions.invoke(pptActions.create, { title: "发布会" });
  const firstDeck = await actions.invoke(pptActions.promote, { id: presentation.id });
  assert.deepEqual([firstDeck.ordinal, firstDeck.presentation], [1, presentation]);
  const fixedPpt = await actions.invoke(pptActions.artifactPin, { subject_id: presentation.id });
  assert.deepEqual(fixedPpt, { artifact: firstDeck.artifact, recovered: true });
  const deck = await read(fixedPpt.artifact);
  assert.deepEqual([deck?.version, deck?.title, deck?.content_ref], [1, "发布会", firstDeck.artifact.version_uuid]);
  const preview = await actions.invoke(pptActions.artifactPreview, { artifact: deck! });
  assert.ok(preview.data.includes("发布会"));
  assert.equal((await actions.invoke(pptActions.artifactCompare, { artifact: deck! })).state, "same");

  const { document } = await actions.invoke(pagesActions.create, { title: "发布记录", markdown: "原始正文" });
  const fixedPage = await actions.invoke(pagesActions.promote, { id: document.id, goal_id: "goal-shipping" });
  assert.equal(fixedPage.document.goal_id, "goal-shipping");
  assert.equal(fixedPage.ordinal, 1);
  const samePage = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  assert.deepEqual(samePage, { artifact: fixedPage.artifact, recovered: true });
  const edited = await actions.invoke(pagesActions.update, { id: document.id, title: "发布记录修订" });
  const nextPage = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  assert.notDeepEqual(nextPage.artifact, fixedPage.artifact);
  const indexed = await read(nextPage.artifact);
  assert.deepEqual([indexed?.version, indexed?.title, indexed?.content_kind, indexed?.content_ref, indexed?.payload],
    [2, "发布记录修订", "reference", nextPage.artifact.version_uuid, null]);
  assert.equal(Object.hasOwn(indexed!.metadata, "goal_id"), false);
  const draft = (await actions.invoke(pagesActions.get, { id: document.id })).document;
  assert.deepEqual([draft.goal_id, draft.version], ["goal-shipping", edited.document.version]);
});
