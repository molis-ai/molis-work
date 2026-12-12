// Publishing a Pages document from the personal space into projects, through the real Host (batch 111-1).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementAttachActions, publishingActions, PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/services/placement";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_NAME, AssistantStore, molisWorkHostProjectReference, openAssetBlob } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { goalsActions, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { PACKAGE_NOTE_KIND, packageNotePermissions, packageNotes, publishingBundle } from "./fixtures/code-package-publishing.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function fixture(t: test.TestContext) {
  const { home, host, createProject } = await openTestHome(t);
  const a = (await createProject("Project A", [PAGES_PLUGIN_ID])).reference, b = (await createProject("Project B", [GOALS_PLUGIN_ID])).reference;
  const space = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  const person = await host.localPersonContext(a);
  const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])];
  const at = (ref: typeof a, more: Partial<ActionCallContext> = {}) => bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id, permissions, ...more }));
  const personal = at(personalRef), me = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
  const { document } = await personal.invoke(pagesActions.create, { title: "方案", body: body("第一版正文") });
  const subject = { kind: PAGES_SUBJECT_KIND, id: document.id };
  const publish = (...to: string[]) => me.invoke(publishingActions.publish, { subject, to_partition_ids: to });
  const edit = async (text: string) => {
    const { document: current } = await personal.invoke(pagesActions.get, { id: document.id });
    await personal.invoke(pagesActions.update, { id: document.id, body: body(text), read_version: current.version });
  };
  return { home, host, a, b, at, me, personal, subject, publish, edit, document };
}

test("a document published to a project opens there, gets a new version, is saved as a copy and is withdrawn", async t => {
  const { a, b, at, me, personal, subject, publish, edit, document } = await fixture(t);
  const first = await publish(a.project_id);
  assert.deepEqual(first.targets.map(target => target.error_code), [null]);
  const here = { project_id: a.project_id, reference_id: first.targets[0]!.reference_id! };
  assert.deepEqual((await publish(a.project_id)).publication.version.asset_uuid, first.publication.version.asset_uuid, "unchanged, it is the same version");

  const opened = await me.invoke(publishingActions.open, here);
  assert.equal(opened.generic, false);
  assert.match(opened.file.data, /第一版正文/u);
  const { references } = await me.invoke(publishingActions.references, { project_id: a.project_id });
  assert.equal(references.length, 1);
  assert.ok(!JSON.stringify([references, opened]).includes(document.id), "the project is not told which document it is");

  const changed = async () => (await me.invoke(publishingActions.targets, { subject })).changed;
  assert.equal(await changed(), false);
  await edit("第二版正文");
  assert.equal(await changed(), true, "the original says something else than what was published");
  const second = await publish(a.project_id);
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第一版正文/u, "it stays on the version it had");
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "newer_available");
  await me.invoke(publishingActions.choose, { ...here, version_uuid: second.publication.version.asset_uuid });
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第二版正文/u);
  assert.match((await me.invoke(publishingActions.open, { ...here, version_uuid: first.publication.version.asset_uuid })).file.data, /第一版正文/u, "the earlier one still opens");

  const request_id = randomUUID();
  const copy = await me.invoke(publishingActions.saveCopy, { ...here, request_id }), again = await me.invoke(publishingActions.saveCopy, { ...here, request_id });
  assert.equal(again.object.id, copy.object.id, "the same request makes one copy");
  assert.equal(copy.object.project_id, a.project_id);

  assert.deepEqual(await me.invoke(publishingActions.withdraw, { version_uuid: second.publication.version.asset_uuid }), { withdrawn: [a.project_id], unfinished: [] });
  await assert.rejects(me.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "withdrawn");
  assert.match(JSON.stringify(await at(a).invoke(pagesActions.get, { id: copy.object.id })), /第二版正文/u, "the copy is the project's own");
  assert.match(JSON.stringify(await personal.invoke(pagesActions.get, { id: document.id })), /第二版正文/u, "the original is as it was");
  const { targets } = await me.invoke(publishingActions.targets, { subject });
  assert.deepEqual(targets.map(target => [target.state, target.settled]), [["withdrawn", true], ["published", true]]);
  await assert.rejects(publish(b.project_id), { code: "placement.publish_plugin_off" });
});

test("deleting the original leaves what was published, and a project's AI reads only what is its own", async t => {
  const { a, b, at, me, personal, publish, document } = await fixture(t);
  const sent = await me.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, to_partition_ids: [a.project_id, b.project_id], enable_plugin: true });
  assert.deepEqual(sent.targets.map(target => target.error_code), [null, null], "the plugin was turned on where it was off");
  await personal.invoke(pagesActions.delete, { id: document.id });
  const here = { project_id: a.project_id, reference_id: sent.targets[0]!.reference_id! }, there = { project_id: b.project_id, reference_id: sent.targets[1]!.reference_id! };
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第一版正文/u);
  const assistant = at(a, { audience: "agent", principal: { kind: "assistant" } });
  assert.match((await assistant.invoke(publishingActions.open, here)).file.data, /第一版正文/u);
  await assert.rejects(assistant.invoke(publishingActions.open, there), { code: "placement.reference_missing" });
  await assert.rejects(assistant.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, to_partition_ids: [a.project_id] }), { code: "placement.publish_not_allowed" });
  await assert.rejects(publish(a.project_id), { code: "pages.not_found" }, "there is nothing left to fix a new version of");
});

test("an installed package publishes the same way: large content whole, a new version, a copy, and a withdrawal", async t => {
  const h = await openTestHome(t), project = await createPackageProject(h, "Notes");
  await project.install(publishingBundle());
  const space = await h.host.ensureWebCatalog(h.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: h.home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: PACKAGE_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: PERSONAL_SPACE_PROJECT_ID });
  const projectRef = await testProjectReference(h.host, h.home)(project.project_id);
  const person = await h.host.localPersonContext(projectRef);
  const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...packageNotePermissions])];
  const notes = (ref: typeof personalRef) => (capability_id: string, input: object) => h.host.actionClient(ref).invoke({ ...person, project_id: ref.project_id, permissions }, { capability_id, provider_id: PACKAGE_PLUGIN_ID }, input);
  const me = bindActionClient(h.host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
  const publish = () => me.invoke(publishingActions.publish, { subject: { kind: PACKAGE_NOTE_KIND, id: "note-1" }, to_partition_ids: [project.project_id] });

  const long = "长".repeat(150_000) + "完";
  await notes(personalRef)(packageNotes.save, { id: "note-1", text: long });
  const first = await publish();
  assert.deepEqual(first.targets.map(target => target.error_code), [null]);
  const here = { project_id: project.project_id, reference_id: first.targets[0]!.reference_id! };
  assert.equal((await me.invoke(publishingActions.targets, { subject: { kind: PACKAGE_NOTE_KIND, id: "note-1" } })).changed, false);
  const opened = await me.invoke(publishingActions.open, here);
  assert.deepEqual([opened.generic, opened.file.data === long], [false, true], "more than 256 KiB is read whole");
  assert.deepEqual(opened.related, [null]);
  assert.ok(!JSON.stringify(opened).includes("private-peer"));
  await notes(personalRef)(packageNotes.save, { id: "private-peer", text: "Related note" });
  const peer = await me.invoke(publishingActions.publish, { subject: { kind: PACKAGE_NOTE_KIND, id: "private-peer" }, to_partition_ids: [project.project_id] });
  const linked = (await me.invoke(publishingActions.open, here)).related?.[0];
  assert.equal(linked?.reference_id, peer.targets[0]!.reference_id);
  assert.equal((await me.invoke(publishingActions.open, { ...here, reference_id: linked!.reference_id })).file.data, "Related note");
  await me.invoke(publishingActions.withdraw, { version_uuid: peer.publication.version.asset_uuid });
  assert.deepEqual((await me.invoke(publishingActions.open, here)).related, [null]);
  await notes(personalRef)(packageNotes.save, { id: "note-1", text: "第二版" });
  const second = await publish();
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "newer_available");
  await me.invoke(publishingActions.choose, { ...here, version_uuid: second.publication.version.asset_uuid });
  const save = () => me.invoke(publishingActions.saveCopy, { ...here, request_id: "copy-1" });
  const copy = await save();
  assert.deepEqual(copy.open, { project_id: project.project_id, surface: PACKAGE_PLUGIN_ID, id: copy.object.id });
  assert.deepEqual(await save(), copy);
  assert.deepEqual(await notes(projectRef)(packageNotes.list, {}), [{ id: "copy-1", text: "第二版" }]);

  // Turned off in the project, what was published still opens, as it was kept.
  await project.disable(PACKAGE_PLUGIN_ID);
  const plain = await me.invoke(publishingActions.open, here);
  assert.equal(plain.generic, true);
  assert.deepEqual(JSON.parse(plain.file.data), { text: "第二版", links: [peer.publication.lineage_id] });
  await assert.rejects(me.invoke(publishingActions.saveCopy, { ...here, request_id: "copy-2" }), { code: "placement.publish_plugin_off" });
  await me.invoke(publishingActions.withdraw, { version_uuid: second.publication.version.asset_uuid });
  await assert.rejects(me.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  // An object with no revision of its own can be told apart from what was published, and a read under way stops with the withdrawal.
  assert.equal((await me.invoke(publishingActions.targets, { subject: { kind: PACKAGE_NOTE_KIND, id: "note-1" } })).changed, true);
  const reader = openAssetBlob({ homeDirectory: h.home, permissions: () => h.host.permissions!.service }, { ...person, project_id: project.project_id, audience: "agent", principal: { kind: "assistant" } }, first.publication.version.asset_uuid);
  const original = await me.invoke(publishingActions.open, { ...here, version_uuid: first.publication.version.asset_uuid });
  assert.deepEqual(JSON.parse(original.file.data), { text: long, links: [peer.publication.lineage_id] }, "the other version stays");
  await assert.rejects(async () => { for await (const _ of reader.stream()) await me.invoke(publishingActions.withdraw, { version_uuid: first.publication.version.asset_uuid }); }, { code: "actions.forbidden" });
});

test("what the Assistant publishes is told to the person, with the project by name", async t => {
  const { home, host, a, me, subject } = await fixture(t);
  const person = await host.localPersonContext(a), personal = { kind: "partition" as const, partitionId: PERSONAL_SPACE_PROJECT_ID };
  const assistant = { ...person, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "agent" as const, principal: { kind: "assistant" as const }, beforeEffect: async () => {} };
  const publish = () => host.placement!.publishing.publish(assistant, { subject, to_partition_ids: [a.project_id] });
  await assert.rejects(publish(), { code: "placement.publish_not_allowed" });
  await host.permissions!.service.patchToggle(person, { scope: personal, subjectKey: "assistant", capability: capability.spacePush(a.project_id), enabled: true });
  const sent = await publish();
  assert.deepEqual(sent.targets.map(target => target.error_code), [null]);
  assert.equal((await me.invoke(publishingActions.references, { project_id: a.project_id })).references.length, 1);
  const told = () => { const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME); try { return new AssistantStore(db).openNotices(LOCAL_PERSON_ACTOR_ID); } finally { db.close(); } };
  for (let wait = 0; wait < 50 && !told().length; wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
  const [notice] = told();
  assert.deepEqual(notice!.text, { owner: "workbench", key: "workbench.assistant-notice.published", args: [{ name: "title", kind: "text", text: "方案" }, { name: "project", kind: "text", text: "Project A" }] });
});

test("a Goal related to a reference keeps it when the reference moves to a new version, and reads the version it points at", async t => {
  const { b: project, me, host, subject, edit } = await fixture(t), send = () => me.invoke(publishingActions.publish, { subject, to_partition_ids: [project.project_id], enable_plugin: true });
  const base: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] };
  const permissions = [...new Set((await host.inspectActions(base, project)).flatMap(view => view.action.permissions))];
  const goals = bindActionClient(host.actionClient(project), () => ({ ...base, permissions }));
  const { goal } = await goals.invoke(goalsActions.create, { title: "写完方案", outcome: "方案定稿", idempotency_key: "goal-1" });
  const first = await send(), reference_id = first.targets[0]!.reference_id!;
  const object = { kind: PUSH_REFERENCE_KIND, id: reference_id, project_id: project.project_id }, target = { kind: "goal", id: goal.goal_id };
  await goals.invoke(placementAttachActions.attach, { object, project_id: project.project_id, target });
  const related = async () => (await goals.invoke(goalsActions.attachList, { subject: { kind: object.kind, id: object.id } })).targets;
  assert.deepEqual(await related(), [target]);
  await edit("第二版正文");
  const second = await send();
  await me.invoke(publishingActions.choose, { project_id: project.project_id, reference_id, version_uuid: second.publication.version.asset_uuid });
  assert.deepEqual(await related(), [target]);
  const read = await goals.invoke(publishingActions.subject, { subject_id: reference_id });
  assert.match(read.content, /第二版正文/u);
  await me.invoke(publishingActions.withdraw, { version_uuid: second.publication.version.asset_uuid });
  const gone = await goals.invoke(publishingActions.subject, { subject_id: reference_id });
  assert.deepEqual([gone.title, gone.content], ["方案", ""], "withdrawn, only what it was called remains");
  assert.deepEqual(await related(), [target]);
});

test("a copy being saved stops with the call that asked for it", async t => {
  const { a, me, publish, at } = await fixture(t);
  const sent = await publish(a.project_id), here = { project_id: a.project_id, reference_id: sent.targets[0]!.reference_id! };
  const before = (await at(a).invoke(pagesActions.list, {})).items.length, call = new AbortController();
  call.abort();
  await assert.rejects(me.invoke(publishingActions.saveCopy, { ...here, request_id: randomUUID() }, { signal: call.signal, beforeEffect: async () => call.signal.throwIfAborted() }), { name: "AbortError" });
  assert.equal((await at(a).invoke(pagesActions.list, {})).items.length, before);
});
