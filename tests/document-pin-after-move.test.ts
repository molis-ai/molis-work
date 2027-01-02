import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-ppt/contract";
import { pagesActions, PAGES_PLUGIN_ID, PAGES_ACTION_PERMISSIONS, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { formActions, FORM_PLUGIN_ID, FORM_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-form";
import { datasetActions, DATASET_PLUGIN_ID, DATASET_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-dataset";
import { pptActions, PPT_PLUGIN_ID, PPT_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-ppt";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { artifactsActions, ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
interface Kind { pluginId: string; subject: string; permissions: readonly string[] }
const pages = { pluginId: PAGES_PLUGIN_ID, subject: PAGES_SUBJECT_KIND, permissions: PAGES_ACTION_PERMISSIONS };
const formKind = { pluginId: FORM_PLUGIN_ID, subject: "form", permissions: FORM_ACTION_PERMISSIONS };
const ppt = { pluginId: PPT_PLUGIN_ID, subject: PPT_SUBJECT_KIND, permissions: PPT_ACTION_PERMISSIONS };
const dataset = { pluginId: DATASET_PLUGIN_ID, subject: "dataset", permissions: DATASET_ACTION_PERMISSIONS };

async function fixture(t: test.TestContext, kind: Kind) {
  const { home, host, createProject } = await openTestHome(t);
  const aProject = await createProject("Project A", [kind.pluginId]);
  const bProject = await createProject("Project B", [kind.pluginId]);
  const personalProject = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    // A new Home's personal space starts with Schedule only (batch 108): the plugin is added there as in each project.
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: kind.pluginId, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: personalProject.database_path, projectId: personalProject.project_id });
  const refA = aProject.reference, refB = bProject.reference;
  const person = await host.localPersonContext(refA);
  const as = (ref: typeof refA, actor_id: string, audience: ActionCallContext["audience"]) =>
    bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id, actor_id, audience,
      permissions: [...new Set([...person.permissions, ...kind.permissions])] }));
  const a = as(refA, "owner", "user"), b = as(refB, "owner", "user"), personal = as(personalRef, "owner", "user");
  const versions = (ref: typeof refA, artifactId: string) => host.withProject(ref, runtime => runtime.artifacts.query.listArtifactVersions(ref.project_id, artifactId));
  // A move between partitions is the placement service's (it carries the record from one partition's library to the other's), the person's own call.
  const mover = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null,
    permissions: [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...kind.permissions])] }));
  const move = (from: typeof refA, id: string, to: typeof refA) =>
    mover.invoke(placementActions.move, { object: { kind: kind.subject, id, project_id: from.project_id }, to_project_id: to.project_id });
  return { home, host, refA, refB, personalRef, a, b, personal, as, versions, move, mover };
}

test("Pages: a document's fixed versions move with it, readable where it is and nowhere it was, numbered on", async t => {
  const f = await fixture(t, pages);
  const id = ((await f.a.invoke(pagesActions.create, { title: "First", body: body("first") }))).document.id;
  const first = await f.a.invoke(pagesActions.artifactPin, { subject_id: id });
  const listed = async (client: typeof f.a) => (await client.invoke(artifactsActions.browser, { reference: null, supported_types: [] })).versions
    .filter(version => version.origin.kind === "pinned" && version.origin.subject.id === id).map(version => [version.version, version.version_uuid]).sort();
  const partitionOf = (uuid: string) => openAssetBlobStore(f.home).record(uuid)?.partition_id;
  assert.equal(partitionOf(first.artifact.version_uuid), f.refA.project_id);

  await f.move(f.refA, id, f.refB);
  assert.equal((await f.b.invoke(pagesActions.get, { id })).document.fixed_ordinal, 1, "the version came along");
  assert.deepEqual([await listed(f.a), await listed(f.b)], [[], [[1, first.artifact.version_uuid]]], "the same version, in the project the document is in");
  assert.equal(partitionOf(first.artifact.version_uuid), f.refB.project_id, "its bytes count as that project's, for reading and for deletion");
  const { selected } = await f.b.invoke(artifactsActions.read, { reference: first.artifact, supported_types: [] });
  assert.match((await f.b.invoke(pagesActions.artifactPreview, { artifact: selected! })).data, /first/u);

  await f.b.invoke(pagesActions.update, { id, title: "Second", body: body("second") });
  const second = await f.b.invoke(pagesActions.artifactPin, { subject_id: id });
  assert.deepEqual([second.ordinal, second.recovered], [2, false], "numbering goes on");
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  assert.deepEqual(await listed(f.a), [[1, first.artifact.version_uuid], [2, second.artifact.version_uuid]].sort());
  assert.deepEqual(await listed(f.b), []);
  assert.equal((await f.a.invoke(pagesActions.artifactPin, { subject_id: id })).recovered, true, "nothing changed on the way, so there is nothing new to fix");
});

test("Dataset: fixed versions and actor history follow the table, unchanged pins reuse the same UUID", async t => {
  const f = await fixture(t, dataset);
  const { id } = (await f.a.invoke(datasetActions.create, { title: "First" })).dataset;
  const agent = f.as(f.refA, "agent-x", "agent");
  const first = await agent.invoke(datasetActions.artifactPin, { subject_id: id });
  await f.move(f.refA, id, f.refB);
  assert.equal(openAssetBlobStore(f.home).record(first.artifact.version_uuid)?.partition_id, f.refB.project_id);
  const here = await f.b.invoke(datasetActions.artifactPin, { subject_id: id });
  assert.deepEqual([here.artifact, here.ordinal, here.recovered], [first.artifact, 1, true]);
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  const line = ownerLineId(DATASET_PLUGIN_ID, "dataset", id);
  for (const [actor, audience, title] of [["owner", "user", "Second"], ["client", "mcp", "Third"], ["run", "workflow", "Fourth"]] as const) {
    await f.a.invoke(datasetActions.update, { id, title });
    const next = await f.as(f.refA, actor, audience).invoke(datasetActions.artifactPin, { subject_id: id });
    assert.equal(next.recovered, false);
  }
  await f.a.invoke(artifactsActions.browser, { reference: null, supported_types: [] });
  assert.deepEqual((await f.versions(f.refA, line)).map(v => [v.version, v.title, v.created_by, v.owner_actor_id]), [
    [1, "First", "agent-x", LOCAL_PERSON_ACTOR_ID], [2, "Second", "owner", LOCAL_PERSON_ACTOR_ID],
    [3, "Third", "client", LOCAL_PERSON_ACTOR_ID], [4, "Fourth", "run", LOCAL_PERSON_ACTOR_ID],
  ]);
});

test("Dataset: a project can read and save a published table after its original is deleted, and keeps its copy on withdrawal", async t => {
  const { host, refA, personal, a, mover } = await fixture(t, dataset);
  const { id } = (await personal.invoke(datasetActions.create, { title: "预算" })).dataset;
  const note = '跨行\r\n"报价",' + "字".repeat(95_000);
  const original = (await personal.invoke(datasetActions.update, { id, description: "  不改说明\n",
    columns: [{ id: "private-name", name: "项目", type: "text" }, { id: "private-amount", name: "金额", type: "number" }],
    rows: [{ id: "private-row", cells: { "private-name": note, "private-amount": "009" } }] })).dataset;
  const subject = { kind: "dataset", id };
  const publish = () => mover.invoke(publishingActions.publish, { subject, to_partition_ids: [refA.project_id] });
  const first = await publish();
  assert.equal(first.targets[0]!.error_code, null);
  const here = { project_id: refA.project_id, reference_id: first.targets[0]!.reference_id! };
  const version_uuid = first.publication.version.asset_uuid;
  const replay = await publish();
  assert.deepEqual([replay.publication.version.asset_uuid, replay.targets[0]!.reference_id], [version_uuid, here.reference_id]);
  assert.deepEqual((await personal.invoke(datasetActions.get, { id })).dataset, original);
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, false);
  await personal.invoke(datasetActions.update, { id, description: "新说明" });
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, true);
  await personal.invoke(datasetActions.delete, { id });
  const opened = await mover.invoke(publishingActions.open, here);
  assert.equal(opened.generic, false);
  assert.equal(opened.file.data, '项目,金额\r\n"跨行\r\n""报价"",' + "字".repeat(95_000) + '",009');
  assert.ok(!JSON.stringify(opened).includes(id));
  assert.deepEqual((await a.invoke(datasetActions.list, {})).items, []);
  const save = () => mover.invoke(publishingActions.saveCopy, { ...here, request_id: "save-table" });
  const { object: { id: copyId }, open } = await save();
  assert.deepEqual(open, { project_id: here.project_id, surface: DATASET_PLUGIN_ID, id: copyId });
  const read = async () => (await a.invoke(datasetActions.get, { id: copyId })).dataset;
  const copy = await read();
  assert.notEqual(copyId, id);
  assert.deepEqual([copy.project_id, copy.title, copy.description], [refA.project_id, "预算", "  不改说明\n"]);
  assert.deepEqual(copy.columns.map(c => [c.name, c.type, copy.rows[0]!.cells[c.id]]), [["项目", "text", note], ["金额", "number", "009"]]);
  assert.ok(!JSON.stringify(copy).includes("private-"));
  await a.invoke(datasetActions.update, { id: copyId, title: "项目里的预算" });
  await host.closeProject(refA);
  assert.equal((await save()).object.id, copyId);
  assert.deepEqual((await a.invoke(datasetActions.list, {})).items.map(item => item.title), ["项目里的预算"]);
  await mover.invoke(publishingActions.withdraw, { version_uuid });
  await assert.rejects(mover.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  await assert.rejects(save(), { code: "placement.publish_withdrawn" });
  assert.equal((await read()).title, "项目里的预算");
});

test("PPT: versions, numbering and actor history move with the deck", async t => {
  const f = await fixture(t, ppt);
  const { id } = (await f.a.invoke(pptActions.create, { title: "First" })).presentation;
  const first = await f.as(f.refA, "agent-x", "agent").invoke(pptActions.artifactPin, { subject_id: id });
  await f.move(f.refA, id, f.refB);
  assert.equal(openAssetBlobStore(f.home).record(first.artifact.version_uuid)?.partition_id, f.refB.project_id);
  assert.equal((await f.b.invoke(pptActions.get, { id })).fixed_ordinal, 1);
  const replay = await f.b.invoke(pptActions.artifactPin, { subject_id: id });
  assert.deepEqual([replay.artifact, replay.ordinal, replay.recovered], [first.artifact, 1, true]);
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  for (const [actor, audience, title] of [["owner", "user", "Second"], ["client", "mcp", "Third"], ["run", "workflow", "Fourth"]] as const) {
    await f.a.invoke(pptActions.update, { id, title });
    const next = await f.as(f.refA, actor, audience).invoke(pptActions.artifactPin, { subject_id: id });
    assert.equal(next.recovered, false);
  }
  await f.a.invoke(artifactsActions.browser, { reference: null, supported_types: [] });
  const line = ownerLineId(PPT_PLUGIN_ID, PPT_SUBJECT_KIND, id);
  assert.deepEqual((await f.versions(f.refA, line)).map(v => [v.version, v.title, v.created_by, v.owner_actor_id]), [
    [1, "First", "agent-x", LOCAL_PERSON_ACTOR_ID], [2, "Second", "owner", LOCAL_PERSON_ACTOR_ID],
    [3, "Third", "client", LOCAL_PERSON_ACTOR_ID], [4, "Fourth", "run", LOCAL_PERSON_ACTOR_ID],
  ]);
});

test("PPT: the project reads a fixed outline after source deletion, saves independent slides and respects withdrawal", async t => {
  const { a, personal, mover, refA, host } = await fixture(t, ppt);
  const { id } = (await personal.invoke(pptActions.create, { title: "季度回顾" })).presentation;
  const subject = { kind: PPT_SUBJECT_KIND, id };
  const notes = "讲者备注\n" + "字".repeat(95_000);
  const slides = [{ id: "private-opening", title: "开场", bullets: ["收入", "进展"], notes },
    { id: "private-plan", title: "计划", bullets: ["下月目标"], notes: "" }];
  const { presentation } = await personal.invoke(pptActions.update, { id, description: "  现状与计划  ", slides,
    color_primary: "#44aa55", color_background: "#fffeff", color_text: "#001122" });
  const publish = () => mover.invoke(publishingActions.publish, { subject, to_partition_ids: [refA.project_id] });
  const first = await publish();
  assert.equal(first.targets[0]!.error_code, null);
  const here = { project_id: refA.project_id, reference_id: first.targets[0]!.reference_id! };
  const version_uuid = first.publication.version.asset_uuid;
  const replay = await publish();
  assert.deepEqual([replay.publication.version.asset_uuid, replay.targets[0]!.reference_id], [version_uuid, here.reference_id]);
  assert.deepEqual((await personal.invoke(pptActions.get, { id })).presentation, presentation);
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, false);
  await personal.invoke(pptActions.update, { id, color_text: "#111111" });
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, true);
  await personal.invoke(pptActions.delete, { id });
  const opened = await mover.invoke(publishingActions.open, here);
  assert.equal(opened.generic, false);
  assert.equal(opened.file.data, "# 季度回顾\n\n  现状与计划  \n\n## 开场\n- 收入\n- 进展\n\n> 讲者备注\n> " + "字".repeat(95_000) + "\n\n## 计划\n- 下月目标\n");
  assert.ok(!JSON.stringify(opened).includes(id));
  assert.deepEqual((await a.invoke(pptActions.list, {})).items, []);
  const save = () => mover.invoke(publishingActions.saveCopy, { ...here, request_id: "save-deck" });
  const { object: { id: copyId }, open } = await save();
  assert.deepEqual(open, { project_id: here.project_id, surface: PPT_PLUGIN_ID, id: copyId });
  const read = async () => (await a.invoke(pptActions.get, { id: copyId })).presentation;
  const copy = await read();
  assert.notEqual(copyId, id);
  assert.deepEqual([copy.project_id, copy.title, copy.description, copy.color_primary, copy.color_background, copy.color_text],
    [refA.project_id, "季度回顾", "  现状与计划  ", "#44aa55", "#fffeff", "#001122"]);
  assert.deepEqual(copy.slides.map(s => [s.order, s.title, s.bullets, s.notes]),
    [[1, "开场", ["收入", "进展"], notes], [2, "计划", ["下月目标"], ""]]);
  assert.ok(!JSON.stringify(copy).includes("private-"));
  await a.invoke(pptActions.update, { id: copyId, title: "项目复盘" });
  await host.closeProject(refA);
  assert.equal((await save()).object.id, copyId);
  assert.deepEqual((await a.invoke(pptActions.list, {})).items.map(item => item.title), ["项目复盘"]);
  await mover.invoke(publishingActions.withdraw, { version_uuid });
  await assert.rejects(mover.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  await assert.rejects(save(), { code: "placement.publish_withdrawn" });
  assert.equal((await read()).title, "项目复盘");
});

test("Form: versions, numbering and actor history move with the questionnaire", async t => {
  const f = await fixture(t, formKind);
  const { id } = (await f.a.invoke(formActions.create, { title: "First" })).form;
  const first = await f.as(f.refA, "agent-x", "agent").invoke(formActions.artifactPin, { subject_id: id });
  await f.move(f.refA, id, f.refB);
  assert.equal(openAssetBlobStore(f.home).record(first.artifact.version_uuid)?.partition_id, f.refB.project_id);
  assert.equal((await f.b.invoke(formActions.get, { id })).fixed_ordinal, 1);
  const replay = await f.b.invoke(formActions.artifactPin, { subject_id: id });
  assert.deepEqual([replay.artifact, replay.ordinal, replay.recovered], [first.artifact, 1, true]);
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  for (const [actor, audience, title] of [["owner", "user", "Second"], ["client", "mcp", "Third"], ["run", "workflow", "Fourth"]] as const) {
    await f.a.invoke(formActions.update, { id, title });
    const next = await f.as(f.refA, actor, audience).invoke(formActions.artifactPin, { subject_id: id });
    assert.equal(next.recovered, false);
  }
  await f.a.invoke(artifactsActions.browser, { reference: null, supported_types: [] });
  const line = ownerLineId(FORM_PLUGIN_ID, "form", id);
  assert.deepEqual((await f.versions(f.refA, line)).map(v => [v.version, v.title, v.created_by, v.owner_actor_id]), [
    [1, "First", "agent-x", LOCAL_PERSON_ACTOR_ID], [2, "Second", "owner", LOCAL_PERSON_ACTOR_ID],
    [3, "Third", "client", LOCAL_PERSON_ACTOR_ID], [4, "Fourth", "run", LOCAL_PERSON_ACTOR_ID],
  ]);
});

test("Form: publishing shares questions only, even when collecting, and saves an independent draft with new IDs", async t => {
  const { a, personal, mover, refA, host, home } = await fixture(t, formKind);
  const { id } = (await personal.invoke(formActions.create, { title: "报名" })).form;
  const subject = { kind: "form", id };
  const questions = [
    { id: "private-choice", title: "参会方式", type: "singleChoice" as const, required: true,
      options: [{ id: "private-here", label: "现场" }, { id: "private-remote", label: "远程" }] },
    { id: "private-note", title: "留言", type: "text" as const, required: false },
  ];
  await personal.invoke(formActions.update, { id, description: "  交流会  ", questions });
  const { form } = await personal.invoke(formActions.publish, { id });
  assert.ok(form.share_id);
  const { submission } = await personal.invoke(formActions.submit, { id, source: "fill",
    answers: { "private-choice": "现场", "private-note": "private-answer" }, request_id: "private-reply" });
  const publish = () => mover.invoke(publishingActions.publish, { subject, to_partition_ids: [refA.project_id] });
  const first = await publish();
  assert.equal(first.targets[0]!.error_code, null);
  const here = { project_id: refA.project_id, reference_id: first.targets[0]!.reference_id! };
  const version_uuid = first.publication.version.asset_uuid;
  assert.deepEqual((await personal.invoke(formActions.get, { id })).form, form);
  const stored = JSON.parse(new TextDecoder().decode(openAssetBlobStore(home).bytesSync(version_uuid)));
  assert.deepEqual(stored, { title: "报名", description: "  交流会  ", questions: [
    { title: "参会方式", type: "singleChoice", required: true, options: [{ label: "现场" }, { label: "远程" }] },
    { title: "留言", type: "text", required: false },
  ] });
  await personal.invoke(formActions.close, { id });
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, false);
  const replay = await publish();
  assert.deepEqual([replay.publication.version.asset_uuid, replay.targets[0]!.reference_id], [version_uuid, here.reference_id]);
  await personal.invoke(formActions.update, { id, questions: [{ ...questions[0], title: "哪里参会" }] });
  assert.equal((await mover.invoke(publishingActions.targets, { subject })).changed, true);
  const opened = await mover.invoke(publishingActions.open, here);
  assert.equal(opened.generic, false);
  assert.equal(opened.file.data, "# 报名\n\n  交流会  \n\n1. 参会方式（必填）\n   - 现场\n   - 远程\n2. 留言\n");
  assert.ok(!JSON.stringify(opened).includes(id));
  assert.deepEqual((await a.invoke(formActions.list, {})).items, []);
  const save = () => mover.invoke(publishingActions.saveCopy, { ...here, request_id: "save-form" });
  const { object: { id: copyId }, open } = await save();
  assert.deepEqual(open, { project_id: here.project_id, surface: FORM_PLUGIN_ID, id: copyId });
  const read = async () => (await a.invoke(formActions.get, { id: copyId })).form;
  const copy = await read();
  assert.notEqual(copyId, id);
  assert.deepEqual([copy.project_id, copy.title, copy.description, copy.status, copy.share_id, copy.source_text],
    [refA.project_id, "报名", "  交流会  ", "draft", null, undefined]);
  assert.deepEqual(copy.questions.map(q => [q.order, q.title, q.type, q.required, q.options?.map(o => o.label)]),
    [[1, "参会方式", "singleChoice", true, ["现场", "远程"]], [2, "留言", "text", false, undefined]]);
  assert.ok(!JSON.stringify(copy).includes("private-"));
  assert.deepEqual((await a.invoke(formActions.results, { id: copyId })).items, []);
  await assert.rejects(a.invoke(formActions.submit, { id: copyId, answers: { [copy.questions[0]!.id]: "远程" }, source: "fill" }),
    { code: "form.closed" });
  await a.invoke(formActions.update, { id: copyId, title: "项目问卷" });
  await host.closeProject(refA);
  assert.equal((await save()).object.id, copyId);
  assert.deepEqual((await a.invoke(formActions.list, {})).items.map(item => item.title), ["项目问卷"]);
  await mover.invoke(publishingActions.withdraw, { version_uuid });
  await assert.rejects(mover.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  await assert.rejects(save(), { code: "placement.publish_withdrawn" });
  assert.equal((await read()).title, "项目问卷");
  assert.deepEqual((await personal.invoke(formActions.results, { id })).items,
    [{ ...submission, title: "现场", answered: "参会方式：现场\n留言：private-answer" }]);
});

test("BSH-01 四家运行实例的固定版进入项目成果库并保留编辑稿", async t => {
  const h = await openTestHome(t), project = await h.createProject("Creative pins", [FORM_PLUGIN_ID, DATASET_PLUGIN_ID, PPT_PLUGIN_ID, PAGES_PLUGIN_ID]);
  const person = await h.host.localPersonContext(project.reference);
  const actions = bindActionClient(h.host.actionClient(project.reference), () => person);
  const read = (reference: { version_uuid: string }) => h.host.withProject(project.reference,
    ({ artifacts }) => artifacts.query.getArtifactVersion(project.project_id, reference));

  const { form } = await actions.invoke(formActions.create, { title: "报名" });
  const firstForm = await actions.invoke(formActions.artifactPin, { subject_id: form.id });
  assert.deepEqual([firstForm.ordinal, firstForm.recovered], [1, false]);
  const fixedForm = await actions.invoke(formActions.artifactPin, { subject_id: form.id });
  assert.deepEqual(fixedForm, { artifact: firstForm.artifact, ordinal: 1, recovered: true });
  const questionnaire = await read(fixedForm.artifact);
  assert.deepEqual([questionnaire?.version, questionnaire?.title, questionnaire?.content_ref], [1, "报名", firstForm.artifact.version_uuid]);
  assert.ok((await actions.invoke(formActions.artifactPreview, { artifact: questionnaire! })).data.includes("报名"));
  assert.equal((await actions.invoke(formActions.artifactCompare, { artifact: questionnaire! })).state, "same");

  const { dataset: createdTable } = await actions.invoke(datasetActions.create, { title: "分数" });
  await actions.invoke(datasetActions.update, { id: createdTable.id, columns: [{ id: "c1", name: "姓名", type: "text" }], rows: [] });
  assert.equal((await actions.invoke(datasetActions.snapshot, { id: createdTable.id, note: "编辑历史" })).version.note, "编辑历史");
  const pinnedTable = await actions.invoke(datasetActions.artifactPin, { subject_id: createdTable.id });
  assert.equal(pinnedTable.ordinal, 1);
  const fixedTable = await actions.invoke(datasetActions.artifactPin, { subject_id: createdTable.id });
  assert.deepEqual(fixedTable, { artifact: pinnedTable.artifact, ordinal: 1, recovered: true });
  const table = await read(fixedTable.artifact);
  assert.deepEqual([table?.version, table?.content_kind, table?.content_ref, table?.payload], [1, "reference", fixedTable.artifact.version_uuid, null]);
  assert.equal((await actions.invoke(datasetActions.artifactPreview, { artifact: table! })).data, "姓名");
  assert.deepEqual(await actions.invoke(datasetActions.artifactCompare, { artifact: table! }), { state: "same" });

  const { presentation } = await actions.invoke(pptActions.create, { title: "发布会" });
  const firstDeck = await actions.invoke(pptActions.artifactPin, { subject_id: presentation.id });
  assert.deepEqual([firstDeck.ordinal, firstDeck.recovered], [1, false]);
  const fixedPpt = await actions.invoke(pptActions.artifactPin, { subject_id: presentation.id });
  assert.deepEqual(fixedPpt, { artifact: firstDeck.artifact, ordinal: 1, recovered: true });
  const deck = await read(fixedPpt.artifact);
  assert.deepEqual([deck?.version, deck?.title, deck?.content_ref], [1, "发布会", firstDeck.artifact.version_uuid]);
  const preview = await actions.invoke(pptActions.artifactPreview, { artifact: deck! });
  assert.ok(preview.data.includes("发布会"));
  assert.equal((await actions.invoke(pptActions.artifactCompare, { artifact: deck! })).state, "same");

  const { document } = await actions.invoke(pagesActions.create, { title: "发布记录", markdown: "原始正文", goal_id: "goal-shipping" });
  const fixedPage = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  assert.equal(fixedPage.ordinal, 1);
  const samePage = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  assert.deepEqual(samePage, { artifact: fixedPage.artifact, ordinal: 1, recovered: true });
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
