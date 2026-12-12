import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, nextPinnedVersion, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-ppt/contract";
import { pagesActions, PAGES_PLUGIN_ID, PAGES_ACTION_PERMISSIONS, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { formActions, FORM_PLUGIN_ID, FORM_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-form";
import { datasetActions, DATASET_PLUGIN_ID, DATASET_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-dataset";
import { pptActions, PPT_PLUGIN_ID, PPT_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-ppt";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { artifactsActions, ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";

// A document that was pinned in a project, moved away and moved back: its record starts counting fixed versions again
// (they stay with the old project), but the project's 成果库 still holds the earlier ones. The next pin must be a new
// version of what the document says now, never an old one handed back as "recovered".
const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
interface Kind {
  name: string;
  pluginId: string;
  subject: string;
  prefix: string;
  permissions: readonly string[];
  // The plugin's own actions, loosely typed: the four plugins share this shape and differ in names and record keys.
  create: any; update: any; get: any; promote: any;
  record: string;
  seed: (title: string) => object;
  edit: (title: string) => object;
}
const ppt = { pluginId: PPT_PLUGIN_ID, subject: PPT_SUBJECT_KIND, permissions: PPT_ACTION_PERMISSIONS };
const dataset = { pluginId: DATASET_PLUGIN_ID, subject: "dataset", permissions: DATASET_ACTION_PERMISSIONS };
const pages: Kind = { name: "Pages", pluginId: PAGES_PLUGIN_ID, subject: PAGES_SUBJECT_KIND, prefix: "pages-", permissions: PAGES_ACTION_PERMISSIONS, record: "document", seed: title => ({ title, body: body("first") }),
    edit: title => ({ title, body: body(title) }), create: pagesActions.create, update: pagesActions.update, get: pagesActions.get, promote: pagesActions.promote };
const kinds: Kind[] = [
  { name: "Form", pluginId: FORM_PLUGIN_ID, subject: "form", prefix: "form-", permissions: FORM_ACTION_PERMISSIONS, record: "form", seed: title => ({ title }),
    edit: title => ({ title }), create: formActions.create, update: formActions.update, get: formActions.get, promote: formActions.promote },
];

async function fixture(t: test.TestContext, kind: Pick<Kind, "pluginId" | "subject" | "permissions">) {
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

for (const kind of kinds) {
  test(`BSH-01 ${kind.name}: pinning after a move through another project and the personal space pins what it says now`, async t => {
    const f = await fixture(t, kind);
    const created = (await f.a.invoke(kind.create, kind.seed("First"))) as Record<string, any>;
    const id = created[kind.record].id as string, artifactId = kind.prefix + id;
    const first = await f.a.invoke(kind.promote, { id }) as any;
    assert.deepEqual([first.artifact.version, first.recovered], [1, false]);

    await f.move(f.refA, id, f.refB);
    await f.move(f.refB, id, f.personalRef);
    await f.move(f.personalRef, id, f.refA);
    const back = ((await f.a.invoke(kind.get, { id })) as Record<string, any>)[kind.record];
    assert.equal(back.artifact_version, 0, "the record does not claim a fixed version the move let go of");
    const edited = ((await f.a.invoke(kind.update, { id, ...kind.edit("Second"), expected_version: back.version })) as Record<string, any>)[kind.record];

    const second = await f.a.invoke(kind.promote, { id, expected_version: edited.version }) as any;
    assert.equal(second.recovered, false, "an earlier fixed version is not an interrupted pin");
    assert.equal(second.artifact.version, 2, "numbering continues after what the 成果库 already holds");
    assert.equal(second[kind.record].artifact_version, 2);
    const saved = await f.versions(f.refA, artifactId);
    assert.deepEqual(saved.map(version => version.version), [1, 2]);
    assert.equal(saved[0]!.title, "First", "the first fixed version stays as it was");
    assert.equal(saved[1]!.title, "Second", "the new version is the document as it is now");
    assert.equal(saved[1]!.supersedes_version, 1);

    // The next pin goes on from there.
    const third = await f.a.invoke(kind.promote, { id }) as any;
    assert.deepEqual([third.artifact.version, third.recovered], [3, false]);
  });

  test(`${kind.name}: a document an Agent, workflow or MCP client pinned stays pinnable by the person, also after a move away and back`, async t => {
    const f = await fixture(t, kind);
    const created = (await f.a.invoke(kind.create, kind.seed("First"))) as Record<string, any>;
    const id = created[kind.record].id as string, artifactId = kind.prefix + id;
    const agent = f.as(f.refA, "agent-x", "agent"), mcp = f.as(f.refA, "claude-code", "mcp"), workflow = f.as(f.refA, "workflow-events", "workflow");
    const pending = async () => (((await f.a.invoke(kind.get, { id })) as Record<string, any>)[kind.record].publication_pending ?? null);
    const edit = async (title: string) => (((await f.a.invoke(kind.update, { id, ...kind.edit(title), expected_version: (((await f.a.invoke(kind.get, { id })) as Record<string, any>)[kind.record]).version })) as Record<string, any>)[kind.record]);

    const away = async () => {
      await f.move(f.refA, id, f.refB);
      await f.move(f.refB, id, f.refA);
    };
    const pin = async (client: typeof f.a, title: string) => { const edited = await edit(title); return await client.invoke(kind.promote, { id, expected_version: edited.version }) as any; };

    assert.deepEqual([(await agent.invoke(kind.promote, { id, expected_version: created[kind.record].version }) as any).artifact.version], [1], "the Agent pins it first");
    // Away and back: the record counts no fixed version, the 成果库 holds the Agent's. The person's pin goes on from it.
    await away();
    const person = await pin(f.a, "Second");
    assert.deepEqual([person.artifact.version, person.recovered], [2, false]);
    assert.equal(await pending(), null, "a pin that went through leaves no pending publication");
    const byMcp = await pin(mcp, "Third");
    assert.deepEqual([byMcp.artifact.version, byMcp.recovered], [3, false]);
    // The other way round: the newest version is an MCP client's, the document goes away and back, the person pins.
    await away();
    const again = await pin(f.a, "Fourth");
    assert.deepEqual([again.artifact.version, again.recovered], [4, false]);
    assert.equal(await pending(), null);
    assert.equal((await pin(workflow, "Fifth")).artifact.version, 5);
    assert.equal(await pending(), null);
    // Nothing is stuck: the document can still be moved.
    await f.move(f.refA, id, f.refB);

    const saved = await f.versions(f.refA, artifactId);
    assert.deepEqual(saved.map(version => version.version), [1, 2, 3, 4, 5]);
    assert.deepEqual(saved.map(version => version.owner_actor_id), Array(5).fill(LOCAL_PERSON_ACTOR_ID), "a pinned document belongs to the person");
    assert.deepEqual(saved.map(version => version.created_by), ["agent-x", "owner", "claude-code", "owner", "workflow-events"], "who pinned it is recorded as its producer");
  });

  test(`${kind.name}: each project's fixed versions are numbered by what that project already holds`, async t => {
    const f = await fixture(t, kind);
    const id = ((await f.a.invoke(kind.create, kind.seed("In A"))) as Record<string, any>)[kind.record].id as string;
    await f.a.invoke(kind.promote, { id });
    await f.move(f.refA, id, f.refB);
    // B has no version of it yet: its line starts at 1, and the one in A stays in A.
    const inB = await f.b.invoke(kind.promote, { id }) as any;
    assert.deepEqual([inB.artifact.version, inB.recovered], [1, false]);
    await f.move(f.refB, id, f.refA);
    await f.move(f.refA, id, f.refB);
    // Back in B, where its version 1 already is.
    const again = await f.b.invoke(kind.promote, { id }) as any;
    assert.deepEqual([again.artifact.version, again.recovered], [2, false]);
    assert.deepEqual((await f.versions(f.refA, kind.prefix + id)).map(version => version.version), [1]);
    assert.deepEqual((await f.versions(f.refB, kind.prefix + id)).map(version => version.version), [1, 2]);
  });
}

test("W1-18-PIN-CURRENT-01 next pin retains a pending number and otherwise follows the current project line", () => {
  const head = (version: number, source_revision: number | null) => ({ version_uuid: crypto.randomUUID(), version, source_revision });
  assert.equal(nextPinnedVersion({ recorded: 0, pending: null, head: null }), 1, "first pin");
  assert.equal(nextPinnedVersion({ recorded: 3, pending: null, head: head(3, 7) }), 4, "everything in the 成果库 is recorded");
  assert.equal(nextPinnedVersion({ recorded: 2, pending: 3, head: head(3, 7) }), 3, "a pending pin keeps its number");
  assert.equal(nextPinnedVersion({ recorded: 0, pending: null, head: head(1, null) }), 2, "a source revision is not a pending pin; retain the written version and create the next one");
  assert.equal(nextPinnedVersion({ recorded: 0, pending: null, head: head(1, 4) }), 2, "a write that names its source revision was recorded once: the record was moved or restored");
  assert.equal(nextPinnedVersion({ recorded: 0, pending: null, head: head(3, 4) }), 4, "several unrecorded versions are never one interrupted pin");
  assert.equal(nextPinnedVersion({ recorded: 1, pending: null, head: head(5, null) }), 6);
});

test("Pages: a document's fixed versions move with it, readable where it is and nowhere it was, numbered on", async t => {
  const f = await fixture(t, pages);
  const id = ((await f.a.invoke(pagesActions.create, { title: "First", body: body("first") }))).document.id;
  const first = await f.a.invoke(pagesActions.promote, { id });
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
  const second = await f.b.invoke(pagesActions.promote, { id });
  assert.deepEqual([second.ordinal, second.recovered], [2, false], "numbering goes on");
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  assert.deepEqual(await listed(f.a), [[1, first.artifact.version_uuid], [2, second.artifact.version_uuid]].sort());
  assert.deepEqual(await listed(f.b), []);
  assert.equal((await f.a.invoke(pagesActions.promote, { id })).recovered, true, "nothing changed on the way, so there is nothing new to fix");
});

test("Dataset: fixed versions and actor history follow the table, unchanged pins reuse the same UUID", async t => {
  const f = await fixture(t, dataset);
  const { id } = (await f.a.invoke(datasetActions.create, { title: "First" })).dataset;
  const agent = f.as(f.refA, "agent-x", "agent");
  const first = await agent.invoke(datasetActions.promote, { id });
  await f.move(f.refA, id, f.refB);
  assert.equal(openAssetBlobStore(f.home).record(first.artifact.version_uuid)?.partition_id, f.refB.project_id);
  const here = await f.b.invoke(datasetActions.promote, { id });
  assert.deepEqual([here.artifact, here.ordinal, here.recovered], [first.artifact, 1, true]);
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  const line = ownerLineId(DATASET_PLUGIN_ID, "dataset", id);
  for (const [actor, audience, title] of [["owner", "user", "Second"], ["client", "mcp", "Third"], ["run", "workflow", "Fourth"]] as const) {
    await f.a.invoke(datasetActions.update, { id, title });
    const next = await f.as(f.refA, actor, audience).invoke(datasetActions.promote, { id });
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
  const copyId = (await save()).object.id;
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
  const first = await f.as(f.refA, "agent-x", "agent").invoke(pptActions.promote, { id });
  await f.move(f.refA, id, f.refB);
  assert.equal(openAssetBlobStore(f.home).record(first.artifact.version_uuid)?.partition_id, f.refB.project_id);
  assert.equal((await f.b.invoke(pptActions.get, { id })).fixed_ordinal, 1);
  const replay = await f.b.invoke(pptActions.promote, { id });
  assert.deepEqual([replay.artifact, replay.ordinal, replay.recovered], [first.artifact, 1, true]);
  await f.move(f.refB, id, f.personalRef);
  await f.move(f.personalRef, id, f.refA);
  for (const [actor, audience, title] of [["owner", "user", "Second"], ["client", "mcp", "Third"], ["run", "workflow", "Fourth"]] as const) {
    await f.a.invoke(pptActions.update, { id, title });
    const next = await f.as(f.refA, actor, audience).invoke(pptActions.promote, { id });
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
  const copyId = (await save()).object.id;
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
