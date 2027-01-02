// Publishing a Pages document from the personal space into projects, through the real Host (batch 111-1).
import { toldNow } from "./fixtures/told-now.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions, placementAttachActions, publishingActions, PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/services/placement";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSET_BLOBS_HOME_TABLES, openAssetBlobStore, openHomeSqliteDatabase, withHomeTransaction } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_NAME, AssistantStore, molisWorkHostProjectReference, openAssetBlob } from "@molis-ai/molis-work-app-local-host/testing";
import { PLACEMENT_LEDGER_ACCESS, PublishingService } from "@molis-ai/molis-work-service-placement";
import { createContextLedger, createContextLedgerSchema, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { goalsActions, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { todoActions, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { publishingProject } from "./fixtures/published-object.js";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { PACKAGE_NOTE_KIND, packageNotePermissions, packageNotes, publishingBundle } from "./fixtures/code-package-publishing.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function fixture(t: test.TestContext) {
  const { home, host, origin, controlToken, createProject } = await openTestHome(t);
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
  return { home, host, origin, controlToken, a, b, at, me, personal, personalRef, subject, publish, edit, document };
}

test("restarting the host cannot retarget a copy request or relabel an existing copy", async t => {
  const initial = await publishingProject(t, todoManifest);
  const publish = async (title: string) => {
    const { item } = await initial.personal.invoke(todoActions.create, { title, notes: "Notes for " + title });
    const { here, version_uuid } = await initial.publish("todo_item", item.id);
    return { ...here, version_uuid };
  };
  const first = await publish("First"), second = await publish("Second"), request_id = randomUUID();
  const original = await initial.me.invoke(publishingActions.saveCopy, { ...first, request_id });
  await assert.rejects(initial.me.invoke(publishingActions.saveCopy, { ...second, request_id }), { code: "actions.conflict" });
  await initial.close();
  await initial.host.close();

  const { host } = await openTestHome(t, { homeDirectory: initial.home });
  const person = await host.localPersonContext(initial.reference);
  const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...todoManifest.permissions.map(p => p.permission)])];
  const me = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
  const project = bindActionClient(host.actionClient(initial.reference), () => ({ ...person, project_id: initial.project_id, permissions }));
  await assert.rejects(me.invoke(publishingActions.saveCopy, { ...second, request_id }), { code: "actions.conflict" });
  const check = async (object: typeof original.object, title: string, referenceId: string) => {
    const { item } = await project.invoke(todoActions.get, { id: object.id });
    const { associations } = await me.invoke(placementActions.describe, { object });
    assert.deepEqual([item.title, item.notes], [title, "Notes for " + title]);
    assert.deepEqual(associations.filter(link => link.type === "copied_from").map(link => link.target.kind === "object" && link.target.object.id), [referenceId]);
  };
  await check(original.object, "First", first.reference_id);
  assert.deepEqual((await me.invoke(publishingActions.saveCopy, { ...first, request_id })).object, original.object);
  const other = await me.invoke(publishingActions.saveCopy, { ...second, request_id: randomUUID() });
  assert.notEqual(other.object.id, original.object.id);
  await check(other.object, "Second", second.reference_id);
  assert.equal((await project.invoke(todoActions.list, { view: "all" })).total, 2);
});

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
  const about = await at(a).invoke(placementActions.describe, { object: copy.object });
  const zh = pageTextForPacks("zh", chinesePagePacks());
  assert.deepEqual(about.associations.map(link => [link.type, link.label, link.target.kind === "object" && link.target.object]),
    [["copied_from", zh("workbench.index.saved-from-title", { title: "方案" }), { kind: PUSH_REFERENCE_KIND, id: here.reference_id, project_id: a.project_id }]]);

  assert.deepEqual(await me.invoke(publishingActions.withdraw, { version_uuid: second.publication.version.asset_uuid }), { withdrawn: [a.project_id], unfinished: [] });
  await assert.rejects(me.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "withdrawn");
  assert.match(JSON.stringify(await at(a).invoke(pagesActions.get, { id: copy.object.id })), /第二版正文/u, "the copy is the project's own");
  assert.match(JSON.stringify(await personal.invoke(pagesActions.get, { id: document.id })), /第二版正文/u, "the original is as it was");
  const { targets } = await me.invoke(publishingActions.targets, { subject });
  assert.deepEqual(targets.map(target => [target.state, target.settled, target.in_use]), [["withdrawn", true, true], ["published", true, false]]);
  const look = await me.invoke(publishingActions.preview, { subjects: [subject] });
  assert.ok(look.kinds.includes(PAGES_SUBJECT_KIND) && !look.kinds.includes("goal"), "what is on in the personal space can be published");
  assert.deepEqual([look.items[0]!.newest?.version.asset_uuid, look.items[0]!.changed], [first.publication.version.asset_uuid, true]);
  assert.deepEqual(look.projects.map(project => [project.title, project.turns_on]), [["Project A", []], ["Project B", [PAGES_PLUGIN_ID]]]);
  assert.deepEqual((await me.invoke(publishingActions.published, {})).published.map(item => [item.subject, item.projects]), [[subject, [a.project_id]]]);
  await assert.rejects(publish(b.project_id), { code: "placement.publish_plugin_off" });
});

test("the workbench asks through its own routes, as the person, with each action's own input", async t => {
  const { origin, controlToken, a, personalRef, subject, publish } = await fixture(t);
  const ask = (project: string, path: string, body: unknown = {}, method = "POST") => fetch(`${origin}/projects/${project}/api/publishing/${path}`, {
    method, headers: { "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  const said = async <T>(project: string, path: string, body?: unknown) => { const reply = await ask(project, path, body); assert.equal(reply.status, 200, `${path} ${await reply.clone().text()}`); return await reply.json() as T; };
  const { publication, targets: [sent] } = await publish(a.project_id), version_uuid = publication.version.asset_uuid, mine = personalRef.project_id, here = { project_id: a.project_id, reference_id: sent!.reference_id! };
  assert.equal((await said<{ projects: unknown[] }>(mine, "preview", { subjects: [subject] })).projects.length, 2);
  assert.equal((await said<{ published: unknown[] }>(mine, "published")).published.length, 1);
  assert.equal((await said<{ targets: unknown[] }>(mine, "targets", { subject })).targets.length, 1);
  assert.equal((await said<{ targets: unknown[] }>(mine, "publish", { subject, to_partition_ids: [a.project_id] })).targets.length, 1);
  assert.equal((await said<{ targets: unknown[] }>(mine, "resume", { version_uuid })).targets.length, 1);
  assert.equal((await said<{ references: unknown[] }>(a.project_id, "references", { project_id: a.project_id })).references.length, 1);
  assert.equal((await said<{ versions: unknown[] }>(a.project_id, "reference", here)).versions.length, 1);
  assert.match((await said<{ file: { data: string } }>(a.project_id, "open", here)).file.data, /第一版正文/u);
  assert.ok((await said<{ reference: unknown }>(a.project_id, "choose", { ...here, version_uuid })).reference);
  assert.ok((await said<{ open: unknown }>(a.project_id, "save-copy", { ...here, request_id: randomUUID() })).open);
  assert.deepEqual((await said<{ withdrawn: string[] }>(mine, "withdraw", { version_uuid })).withdrawn, [a.project_id]);
  assert.equal((await ask(mine, "preview", {}, "GET")).status, 405);
  assert.equal((await ask(mine, "preview", { subjects: "x" })).status, 400);
  assert.equal((await ask(mine, "unknown")).status, 404);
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
  // Where the person's things went is the person's to see.
  const subject = { kind: PAGES_SUBJECT_KIND, id: document.id }, client = at(a, { audience: "mcp", principal: { kind: "mcp_client", client_id: "c" } });
  for (const other of [assistant, client]) {
    await assert.rejects(other.invoke(publishingActions.preview, { subjects: [subject] }), { code: "actions.forbidden" });
    await assert.rejects(other.invoke(publishingActions.published, {}), { code: "actions.forbidden" });
    await assert.rejects(other.invoke(publishingActions.targets, { subject }), { code: "actions.forbidden" });
  }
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
  const told = () => { const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME); try { return toldNow(new AssistantStore(db).notices); } finally { db.close(); } };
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

test("P0-06 C-09 saveCopy cancelled or revoked while owner IPC is in flight writes zero derived edge to ContextLedger", async t => {
  const { home, host, a, publish } = await fixture(t);
  const sent = await publish(a.project_id);
  const referenceId = sent.targets[0]!.reference_id!;
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  createContextLedgerSchema(db as unknown as ContextLedgerDatabase);
  const ledger = createContextLedger(db as unknown as ContextLedgerDatabase, { authorize: () => true });
  const abort = new AbortController();
  let revoked = false;
  let beforeEffects = 0;
  let changedCalls = 0;

  // Drive PublishingService directly with a real ContextLedger + real project scope where the caller cancels mid-IPC.
  const person = await host.localPersonContext(a);
  const makeCaller = (signal: AbortSignal) => ({
    ...person,
    project_id: null,
    signal,
    beforeEffect: async () => {
      beforeEffects += 1;
      signal.throwIfAborted();
      if (revoked) throw Object.assign(new Error("revoked"), { code: "actions.forbidden" });
    },
    assert_authority_current: () => {
      signal.throwIfAborted();
      if (revoked) throw Object.assign(new Error("revoked"), { code: "actions.forbidden" });
    },
  });
  const caller = makeCaller(abort.signal);

  const base = host.placement!.publishing;
  const servicePorts = (base as unknown as { ports: ConstructorParameters<typeof PublishingService>[0] }).ports;
  const racingService = new PublishingService({
    ...servicePorts,
    scope: async partitionId => {
      const scoped = await servicePorts.scope(partitionId);
      return {
        caller: scoped.caller,
        client: {
          discover: scoped.client.discover.bind(scoped.client),
          discoverOne: scoped.client.discoverOne?.bind(scoped.client),
          invoke: async (nestedCaller, ref, input) => {
            const out = await scoped.client.invoke(nestedCaller, ref, input);
            // Cancel the outer call after the plugin IPC returns, right before PublishingService records `derived`.
            abort.abort();
            return out;
          },
        },
      };
    },
    derived: (object, from, derivedCaller) => {
      derivedCaller?.signal?.throwIfAborted();
      derivedCaller?.assert_authority_current?.();
      const { scope } = PLACEMENT_LEDGER_ACCESS;
      ledger.commands.put(PLACEMENT_LEDGER_ACCESS, {
        key: JSON.stringify(["saved_from", object.kind, object.id]),
        type: "placement.saved_from",
        cause: "placement.saved_copy",
        source: { module: "plugins", object_type: object.kind, id: object.id, version: null, scope, project_id: null },
        target: { module: "projects", object_type: "push_reference", id: JSON.stringify([from.reference_id, from.version_uuid]), version: null, scope, project_id: object.project_id },
      });
    },
    changed: () => { changedCalls += 1; },
  });

  await assert.rejects(
    racingService.saveCopy(caller, a.project_id, referenceId, randomUUID()),
    { name: "AbortError" },
  );
  assert.equal(beforeEffects, 2, "saveCopy must call beforeEffect both before and after owner.client.invoke");
  assert.deepEqual(ledger.query.list(PLACEMENT_LEDGER_ACCESS, { type: "placement.saved_from" }), [], "cancelled post-IPC saveCopy must write zero derived ledger rows");
  assert.equal(changedCalls, 0, "cancelled post-IPC saveCopy must not broadcast changed");
  assert.ok(home);

  // Also test revocation without AbortSignal abort.
  const abort2 = new AbortController();
  revoked = false;
  let invokeCount = 0;
  const revokingService = new PublishingService({
    ...servicePorts,
    scope: async partitionId => {
      const scoped = await servicePorts.scope(partitionId);
      return {
        caller: scoped.caller,
        client: {
          discover: scoped.client.discover.bind(scoped.client),
          discoverOne: scoped.client.discoverOne?.bind(scoped.client),
          invoke: async (nestedCaller, ref, input) => {
            invokeCount += 1;
            const out = await scoped.client.invoke(nestedCaller, ref, input);
            revoked = true;
            return out;
          },
        },
      };
    },
    derived: (object, from) => {
      const { scope } = PLACEMENT_LEDGER_ACCESS;
      ledger.commands.put(PLACEMENT_LEDGER_ACCESS, {
        key: JSON.stringify(["saved_from", object.kind, object.id]),
        type: "placement.saved_from",
        cause: "placement.saved_copy",
        source: { module: "plugins", object_type: object.kind, id: object.id, version: null, scope, project_id: null },
        target: { module: "projects", object_type: "push_reference", id: JSON.stringify([from.reference_id, from.version_uuid]), version: null, scope, project_id: object.project_id },
      });
    },
    changed: () => { changedCalls += 1; },
  });
  await assert.rejects(
    revokingService.saveCopy(makeCaller(abort2.signal), a.project_id, referenceId, randomUUID()),
    { code: "actions.forbidden" },
  );
  assert.equal(invokeCount, 1);
  assert.deepEqual(ledger.query.list(PLACEMENT_LEDGER_ACCESS, { type: "placement.saved_from" }), [], "revoked post-IPC saveCopy must write zero derived ledger rows");
  assert.equal(changedCalls, 0);
});

test("P1-08 moving a published personal item to a project leaves published fixed versions anchored in personal while carrying unpublished versions", async t => {
  const { home, host, a, me, personal, publish, edit, document } = await fixture(t);
  const c = (await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "Project C", actor_id: LOCAL_PERSON_ACTOR_ID });
    catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return created;
  }));
  const first = await publish(a.project_id);
  const publishedUuid = first.publication.version.asset_uuid;
  const referenceId = first.targets[0]!.reference_id!;

  // Edit and pin a second, UNPUBLISHED fixed version locally on the same document in personal space.
  await edit("未发布的本地固定版");
  const pinned = await personal.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const unpublishedUuid = pinned.artifact.version_uuid;
  assert.notEqual(unpublishedUuid, publishedUuid);

  // Move the original document from personal space into Project C.
  await me.invoke(placementActions.move, {
    object: { kind: PAGES_SUBJECT_KIND, id: document.id, project_id: PERSONAL_SPACE_PROJECT_ID },
    to_project_id: c.project_id,
  });

  const blobs = openAssetBlobStore(home);
  assert.equal(blobs.record(publishedUuid)?.partition_id, PERSONAL_SPACE_PROJECT_ID, "published fixed version must stay anchored in personal");
  assert.equal(blobs.record(unpublishedUuid)?.partition_id, c.project_id, "unpublished fixed version carries along to the target project");

  // Deleting Project C's blobs must NOT destroy the published version still referenced by Project A.
  withHomeTransaction(home, ASSET_BLOBS_HOME_TABLES, db => ASSET_BLOBS_HOME_TABLES.forgetProject!.forget(db, c.project_id, home));
  assert.equal(blobs.record(unpublishedUuid), null, "target project's own unpublished blob is removed on deletion");
  assert.equal(blobs.record(publishedUuid)?.partition_id, PERSONAL_SPACE_PROJECT_ID, "published blob survives deletion of the move target project");

  const opened = await me.invoke(publishingActions.open, { project_id: a.project_id, reference_id: referenceId });
  assert.match(opened.file.data, /第一版正文/u, "Project A still opens its published reference cleanly");
  assert.deepEqual(await me.invoke(publishingActions.withdraw, { version_uuid: publishedUuid }), { withdrawn: [a.project_id], unfinished: [] });
});

const flushTasks = () => new Promise<void>(resolve => setImmediate(resolve));

function clickEvent(target: unknown): Event {
  const event = new Event("click");
  Object.defineProperty(event, "target", { value: target });
  return event;
}

function publishingRealm(base: Record<string, unknown> & { document: Record<string, unknown> }) {
  base.document.documentElement ??= { lang: "zh" };
  const win = Object.assign(new EventTarget(), {
    innerWidth: 1200,
    innerHeight: 800,
    matchMedia: () => ({ matches: true }),
    document: base.document,
  });
  const realm = createContext({
    window: win,
    innerWidth: 1200,
    innerHeight: 800,
    AbortController,
    AbortSignal,
    Event,
    CustomEvent,
    fetch: () => new Promise(() => undefined),
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    dispatchEvent: win.dispatchEvent.bind(win),
    navigator: { locks: { request: () => new Promise(() => undefined) } },
    BroadcastChannel: class { addEventListener() {} postMessage() {} close() {} },
    ...base,
  });
  runInContext(pageTextScriptForPacks("zh", [shippedPagePack("workbench", "zh")]), realm);
  return { realm, win };
}

test("mountProjectReferences deduplicates concurrent show() loads, syncs live tabs after load, and retries after load failure", async () => {
  const makeTab = (id: string) => ({ dataset: { systemItem: id }, innerHTML: "" });
  const runCase = (failFirst: boolean) => {
    const scripts: Array<{ src: string; onload?: () => void; onerror?: () => void; removed: boolean; remove(): void }> = [];
    const tabA = makeTab("ref-a"), tabB = makeTab("ref-b");
    let liveTabs = [tabA];
    const doc = Object.assign(new EventTarget(), {
      body: { dataset: { projectId: "proj-1" } },
      head: { append(node: (typeof scripts)[number]) { scripts.push(node); } },
      createElement: () => {
        const node = { src: "", onload: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined, removed: false, remove() { node.removed = true; } };
        return node;
      },
      querySelector: (selector: string) => selector === '[data-system-view-owner="reference"]' ? {} : null,
      querySelectorAll: (selector: string) => selector === '[data-system-owner="reference"]' ? liveTabs : [],
    });
    let mountCalls = 0;
    const synced: Array<Array<{ id: string; root: unknown }>> = [];
    const { realm } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      CustomEvent,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      molisWorkRequest: async () => ({ references: [] }),
    });
    const mod = browserModule("publishing/personal", realm);
    mod.mountProjectReferences({
      route: (path: string) => path,
      changed() {},
      showToast() {},
      projectId: "proj-1",
      renderFilePreview: () => "",
      openCopy() {},
    });
    assert.equal(scripts.length, 1, "initial show starts loading publishing bundle once");

    // Tabs change before the async bundle resolves, and a second overlapping show() triggers via system-view-changed.
    liveTabs = [tabB];
    doc.dispatchEvent(new CustomEvent("molis-work:system-view-changed", { detail: { active: { owner: "reference", id: "ref-b" } } }));
    assert.equal(scripts.length, 1, "overlapping show() reuses the in-flight loader");

    const attachClient = () => {
      realm.molisWorkPublishing = {
        mountReferencePages: () => {
          mountCalls += 1;
          return {
            sync(tabs: Array<{ id: string; root: unknown }>) { synced.push(tabs); },
            read() {},
          };
        },
      };
    };
    if (failFirst) {
      scripts[0]!.onerror?.();
      return { doc, scripts, tabA, tabB, attachClient, getMountCalls: () => mountCalls, synced };
    }
    attachClient();
    scripts[0]!.onload?.();
    return { doc, scripts, tabA, tabB, attachClient, getMountCalls: () => mountCalls, synced };
  };

  const ok = runCase(false);
  await flushTasks();
  assert.equal(ok.getMountCalls(), 1, "concurrent show() calls must mount reference pages only once");
  assert.ok(ok.synced.length >= 1);
  for (const call of ok.synced) {
    assert.deepEqual(Array.from(call, tab => tab.id), ["ref-b"], "sync must receive live DOM tabs queried after await, not stale tabA");
    assert.equal(call[0]!.root, ok.tabB);
  }

  const failed = runCase(true);
  await flushTasks();
  assert.equal(failed.tabA.innerHTML, "", "removed tabA is untouched on load failure");
  assert.match(failed.tabB.innerHTML, /role="alert"/u, "live tabB receives load failure alert");
  assert.equal(failed.getMountCalls(), 0);
  // A subsequent show() must retry cleanly instead of staying stuck on a rejected cached promise.
  failed.doc.dispatchEvent(new CustomEvent("molis-work:system-view-changed", { detail: { active: { owner: "reference", id: "ref-b" } } }));
  assert.equal(failed.scripts.length, 2, "loader failure clears cached promise so retry loads again");
  failed.attachClient();
  failed.scripts[1]!.onload?.();
  await flushTasks();
  assert.equal(failed.getMountCalls(), 1);
  assert.deepEqual(Array.from(failed.synced.at(-1) ?? [], tab => tab.id), ["ref-b"]);
});

test("mountPublishWindow closing mid-send with a missing target awaits host.changed() before settling and keeps circle & reopen intact", async () => {
  const item = { kind: "pages_document", id: "doc-1", title: "方案" };
  const version = { asset_uuid: "ver-1", number: 1, snapshot: { title: "方案" } };
  const project = { project_id: "proj-a", title: "Project A", turns_on: [] as string[], references: [null] };

  async function startClosedMidSend(changedMode: "pending-reopen" | "reject" | "stale-empty" | "populate-unfinished") {
    let open = true;
    let closeCalls = 0;
    let flow = { state: "choosing", missing: 0 };
    let sentList: Array<{ subject: { kind: string; id: string }; latest: { version: typeof version }; projects: string[]; unfinished: boolean }> = [];
    const toasts: Array<{ text: unknown; options?: { action?: { label: string; onClick(): void } } }> = [];
    const publishDeferred = Promise.withResolvers<unknown>();
    const changedDeferred = Promise.withResolvers<void>();
    const root = Object.assign(new EventTarget(), {
      isConnected: false,
      innerHTML: "",
      scrollTop: 0,
      contains: () => false,
      querySelector: () => null,
    });
    const doc = Object.assign(new EventTarget(), {
      activeElement: null,
      querySelector: () => null,
    });
    const storage = new Map<string, string>();
    const { realm } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      Event,
      CustomEvent,
      AbortController,
      HTMLElement: class {},
      CSS: { escape: (value: string) => value },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      molisWorkRequest: Object.assign(async () => ({}), { show() {}, text: (error: unknown) => String(error) }),
      setTimeout,
      clearTimeout,
    });
    const toPublishMod = browserModule("publishing/ports", realm);
    const windowMod = browserModule("publishing/window", realm);
    const toPublish = toPublishMod.createToPublish(() => undefined);
    toPublish.put(item);
    toPublish.tick(project.project_id, true);

    let win!: { draw(): void; opened(): void; closed(): void };
    win = windowMod.mountPublishWindow(root, {
      route: (path: string) => path,
      kinds: () => ["pages_document"],
      openObject() {},
      showToast(text: unknown, options?: { action?: { label: string; onClick(): void } }) { toasts.push({ text, options }); },
      ask: (path: string) => {
        if (path === "preview") return Promise.resolve({ kinds: ["pages_document"], items: [{ subject: { kind: item.kind, id: item.id }, newest: null, changed: null, newest_in: [] }], projects: [project] });
        if (path === "publish") return publishDeferred.promise;
        return Promise.resolve({ targets: [] });
      },
      toPublish,
      sent: () => sentList,
      flow(next: typeof flow) { flow = next; },
      isOpen: () => open,
      reopen() {
        open = true;
        win.opened();
        win.draw();
      },
      close() {
        closeCalls += 1;
        open = false;
        win.closed();
      },
      changed: () => changedDeferred.promise,
    });
    win.opened();
    await flushTasks();

    // Start sending, then close the publish window while the publish request is still in flight.
    const sendBtn = { dataset: { publish: "send" }, closest: (selector: string) => selector === "[data-publish]" ? sendBtn : null };
    root.dispatchEvent(clickEvent(sendBtn));
    await flushTasks();
    assert.equal(flow.state, "sending");
    open = false;
    win.closed();

    // Publish finishes with one recorded-but-missing target while the window is closed.
    publishDeferred.resolve({
      publication: { version, published_at: "2026-12-17T00:00:00.000Z" },
      targets: [{ partition_id: project.project_id, reference_id: "ref-1", error_code: "placement.project_missing" }],
    });
    await flushTasks();

    assert.deepEqual({ ...flow }, { state: "sent", missing: 1 }, `${changedMode}: flow must stay sent with missing=1 until host.changed() settles`);
    assert.equal(toasts.length, 1);
    const lookAction = toasts[0]!.options?.action;
    assert.ok(lookAction, "toast includes a reopen action");

    if (changedMode === "pending-reopen") {
      // Clicking toast "看看" before host.changed() resolves must NOT close the window.
      lookAction.onClick();
      assert.equal(closeCalls, 0, "reopening before host.changed() resolves must keep window open");
      assert.match(root.innerHTML, /data-publish="deliver"/u, "reopened window shows missing delivery retry");
      sentList = [{ subject: { kind: item.kind, id: item.id }, latest: { version }, projects: [project.project_id], unfinished: true }];
      changedDeferred.resolve();
      await flushTasks();
      assert.equal(flow.state, "sent", "resolving host.changed() while window is open must not wipe the open result screen");
    } else if (changedMode === "reject") {
      changedDeferred.reject(new Error("list failed"));
      await flushTasks();
      assert.deepEqual({ ...flow }, { state: "sent", missing: 1 }, "failed host.changed() must retain sent/missing so circle never vanishes");
      lookAction.onClick();
      assert.equal(closeCalls, 0, "clicking toast after failed host.changed() must keep window open");
      assert.match(root.innerHTML, /data-publish="deliver"/u);
    } else if (changedMode === "stale-empty") {
      // Simulates personal.ts read() swallowing a network error and leaving sent stale without unfinished=true.
      changedDeferred.resolve();
      await flushTasks();
      assert.deepEqual({ ...flow }, { state: "sent", missing: 1 }, "stale sent without unfinished entry must retain sent/missing");
      lookAction.onClick();
      assert.equal(closeCalls, 0, "clicking toast when sent stayed stale must keep window open");
      assert.match(root.innerHTML, /data-publish="deliver"/u);
    } else {
      sentList = [{ subject: { kind: item.kind, id: item.id }, latest: { version }, projects: [project.project_id], unfinished: true }];
      changedDeferred.resolve();
      await flushTasks();
      assert.deepEqual({ ...flow }, { state: "choosing", missing: 0 }, "once host.sent() carries unfinished item, round settles cleanly");
      assert.equal(toPublish.items().length, 0, "recorded item leaves toPublish after host.changed() populates unfinished");
      lookAction.onClick();
      assert.equal(closeCalls, 0, "clicking toast after settlement sees unfinished entry and stays open");
    }
  }

  await startClosedMidSend("pending-reopen");
  await startClosedMidSend("reject");
  await startClosedMidSend("stale-empty");
  await startClosedMidSend("populate-unfinished");
});

function referencePageRoot() {
  const partNodes = new Map<string, { innerHTML: string; contains: () => boolean; querySelector: (sel: string) => unknown }>();
  for (const name of ["head", "strip", "text"]) {
    partNodes.set(name, { innerHTML: "", contains: () => false, querySelector: () => null });
  }
  const h1 = { textContent: "" };
  const problemNode = { textContent: "" };
  const root = Object.assign(new EventTarget(), {
    isConnected: true,
    visible: true,
    checkVisibility() { return this.visible; },
    parentElement: {},
    dataset: {} as Record<string, string>,
    innerHTML: "",
    querySelector: (selector: string) => {
      const part = /^\[data-part="(\w+)"\]$/u.exec(selector);
      if (part) return partNodes.get(part[1]!) ?? null;
      if (selector === "h1") return h1;
      if (selector === "[data-reference-problem]") return partNodes.get("text")!.innerHTML.includes("data-reference-problem") ? problemNode : null;
      return null;
    },
  });
  return { root, partNodes, problemNode };
}

test("mountReferencePages ignores stale async rejection when user switched to another version in look() or read()", async () => {
  const versions = [
    { version: { asset_uuid: "ver-1", number: 1, snapshot: { title: "方案" } }, published_at: "2026-12-17T00:00:00.000Z" },
    { version: { asset_uuid: "ver-2", number: 2, snapshot: { title: "方案" } }, published_at: "2026-12-17T01:00:00.000Z" },
    { version: { asset_uuid: "ver-3", number: 3, snapshot: { title: "方案" } }, published_at: "2026-12-17T02:00:00.000Z" },
  ];
  // Race 1: look(ver-2) is slow and rejects AFTER user switched to healthy ver-3.
  const openCalls = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>();
  const shownProblems: unknown[] = [];
  const doc = Object.assign(new EventTarget(), { activeElement: null, createElement: () => ({ innerHTML: "" }) });
  const { realm } = publishingRealm({
    document: doc as unknown as Record<string, unknown>,
    Event,
    AbortController,
    molisWorkRequest: Object.assign(async () => ({}), {
      show(node: { textContent: string }, error: unknown) {
        shownProblems.push(error);
        node.textContent = String(error);
      },
    }),
  });
  const mod = browserModule("publishing/reference", realm);
  const { root, partNodes } = referencePageRoot();
  const pages = mod.mountReferencePages({
    ask: (path: string, body: { version_uuid?: string }) => {
      if (path === "reference") return Promise.resolve({ reference: { reference_id: "ref-1", state: "newer_available", version: versions[0]!.version }, versions });
      if (path === "open") {
        const deferred = Promise.withResolvers<unknown>();
        openCalls.set(body.version_uuid!, deferred);
        return deferred.promise;
      }
      return Promise.resolve({});
    },
    projectId: "proj-1",
    renderFilePreview: (file: { data: string }) => `<p>${file.data}</p>`,
    showToast() {},
    openCopy() {},
    open() {},
    changed() {},
  });

  pages.sync([{ id: "ref-1", root }]);
  await flushTasks();
  openCalls.get("ver-1")!.resolve({ file: { media_type: "text/plain", data: "Body V1" } });
  await flushTasks();
  assert.match(partNodes.get("text")!.innerHTML, /Body V1/u);

  const clickLook = (versionUuid: string) => {
    const button = { dataset: { reference: "look", version: versionUuid }, closest: (sel: string) => sel === "[data-reference]" ? button : null };
    root.dispatchEvent(clickEvent(button));
  };

  clickLook("ver-2");
  await flushTasks();
  const slowV2 = openCalls.get("ver-2")!;
  clickLook("ver-3");
  await flushTasks();
  openCalls.get("ver-3")!.resolve({ file: { media_type: "text/plain", data: "Body V3" } });
  await flushTasks();
  assert.match(partNodes.get("text")!.innerHTML, /Body V3/u);

  // Now the slow ver-2 request fails: it must NOT overwrite healthy ver-3.
  slowV2.reject(new Error("ver-2 timed out"));
  await flushTasks();
  assert.match(partNodes.get("text")!.innerHTML, /Body V3/u, "stale look(ver-2) rejection must not overwrite healthy ver-3");
  assert.equal(shownProblems.length, 0);

  // Race 2: read() starts loading ver-1 slowly, user switches to ver-2 (succeeds), then read()'s ver-1 rejects.
  const { root: root2, partNodes: partNodes2 } = referencePageRoot();
  openCalls.clear();
  pages.sync([{ id: "ref-2", root: root2 }]);
  await flushTasks();
  const slowReadV1 = openCalls.get("ver-1")!;
  const lookV2Button = { dataset: { reference: "look", version: "ver-2" }, closest: (sel: string) => sel === "[data-reference]" ? lookV2Button : null };
  root2.dispatchEvent(clickEvent(lookV2Button));
  await flushTasks();
  openCalls.get("ver-2")!.resolve({ file: { media_type: "text/plain", data: "Body V2" } });
  await flushTasks();
  assert.match(partNodes2.get("text")!.innerHTML, /Body V2/u);

  slowReadV1.reject(new Error("ver-1 read failed"));
  await flushTasks();
  assert.match(partNodes2.get("text")!.innerHTML, /Body V2/u, "stale read(ver-1) rejection must not overwrite healthy ver-2");
  assert.equal(shownProblems.length, 0);
});

test("openSent skips anchor.focus() when closing a popover whose anchor is inert or inside an inert proxy", () => {
  const menus: Array<EventTarget & { style: Record<string, string>; offsetWidth: number; setAttribute(): void; showPopover(): void; remove(): void; querySelector(): null }> = [];
  const doc = {
    body: { append(node: (typeof menus)[number]) { menus.push(node); } },
    createElement: () => Object.assign(new EventTarget(), {
      className: "",
      ariaLabel: "",
      innerHTML: "",
      style: {} as Record<string, string>,
      offsetWidth: 100,
      setAttribute() {},
      showPopover() {},
      remove() {},
      querySelector: () => null,
    }),
  };
  const { realm, win } = publishingRealm({
    document: doc as unknown as Record<string, unknown>,
    Event,
    AbortController,
    molisWorkRequest: Object.assign(async () => ({}), { show() {} }),
  });
  const mod = browserModule("publishing/reference", realm);
  const host = { ask: () => new Promise(() => undefined), changed: async () => undefined, showToast() {} };
  const item = { kind: "pages_document", id: "doc-1", title: "方案" };
  const makeAnchor = (inert: boolean, insideInert: boolean) => {
    let focused = 0;
    return {
      inert,
      ownerDocument: { defaultView: win },
      getBoundingClientRect: () => ({ left: 10, right: 90, bottom: 40, width: 80, height: 24 }),
      closest: (selector: string) => selector === "[inert]" && insideInert ? {} : null,
      focus() { focused += 1; },
      focused: () => focused,
    };
  };

  const proxyAnchor = makeAnchor(false, true);
  mod.openSent(proxyAnchor, item, host);
  menus.at(-1)!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  assert.equal(proxyAnchor.focused(), 0, "anchor inside an inert iframe proxy must not receive focus");

  const directInert = makeAnchor(true, false);
  mod.openSent(directInert, item, host);
  menus.at(-1)!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  assert.equal(directInert.focused(), 0, "inert anchor must not receive focus");

  const liveAnchor = makeAnchor(false, false);
  mod.openSent(liveAnchor, item, host);
  menus.at(-1)!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  assert.equal(liveAnchor.focused(), 1, "active non-inert anchor receives focus on close");
});

test("P1-36 mountPublishWindow renders alert and retry without throwing when items is empty and preview fails", async () => {
  const version = { asset_uuid: "ver-1", number: 1, snapshot: { title: "遗留文档" } };
  const sentList = [{ subject: { kind: "pages_document", id: "doc-1" }, latest: { version }, projects: ["proj-a"], unfinished: true }];
  const shown: Array<{ node: unknown; error: unknown; fallback: string }> = [];
  const problemNode = { textContent: "", role: "alert" };
  const root = Object.assign(new EventTarget(), {
    isConnected: true,
    innerHTML: "",
    scrollTop: 0,
    contains: () => false,
    querySelector: (selector: string) => {
      if (selector === "[data-publish-problem]") return root.innerHTML.includes("data-publish-problem") ? problemNode : null;
      return null;
    },
  });
  const doc = Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null });
  const storage = new Map<string, string>();
  const { realm } = publishingRealm({
    document: doc as unknown as Record<string, unknown>,
    Event,
    CustomEvent,
    AbortController,
    HTMLElement: class {},
    CSS: { escape: (value: string) => value },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    molisWorkRequest: Object.assign(async () => ({}), {
      show(node: unknown, error: unknown, fallback: string) {
        shown.push({ node, error, fallback });
      },
      text: (error: unknown) => String(error),
    }),
    setTimeout,
    clearTimeout,
  });
  const toPublish = browserModule("publishing/ports", realm).createToPublish(() => undefined);
  const windowMod = browserModule("publishing/window", realm);
  let failPreview = true;
  const previewError = Object.assign(new Error("preview down"), { callId: "call-pub-1" });
  const win = windowMod.mountPublishWindow(root, {
    route: (path: string) => path,
    kinds: () => ["pages_document"],
    openObject() {},
    showToast() {},
    ask: (path: string) => {
      if (path === "preview") return failPreview ? Promise.reject(previewError) : Promise.resolve({ kinds: ["pages_document"], items: [], projects: [{ project_id: "proj-a", title: "Project A", turns_on: [], references: [] }] });
      return Promise.resolve({ targets: [] });
    },
    toPublish,
    sent: () => sentList,
    flow() {},
    isOpen: () => true,
    reopen() {},
    close() {},
    changed: async () => undefined,
  });
  win.opened();
  await flushTasks();
  assert.match(root.innerHTML, /data-publish-problem role="alert"/u, "alert renders even when items list is empty");
  assert.match(root.innerHTML, /data-publish="again"/u, "retry button renders alongside the alert");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.node, problemNode);
  assert.equal(shown[0]!.error, previewError);

  failPreview = false;
  const retryBtn = { dataset: { publish: "again" }, closest: (sel: string) => (sel === "[data-publish]" ? retryBtn : null) };
  root.dispatchEvent(clickEvent(retryBtn));
  await flushTasks();
  assert.doesNotMatch(root.innerHTML, /data-publish-problem/u, "alert clears once retry succeeds");
});

test("P1-36 publishing views ignore stale responses and rejections via latestRead", async () => {
  // 1. personal.ts: stale read() resolution/rejection cannot overwrite newer published list or unread flag.
  {
    const calls: Array<{ signal?: AbortSignal; deferred: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
    const circle = { hidden: true, innerHTML: "", ariaLabel: "", title: "", dataset: {} as Record<string, string> };
    const home = { hidden: true, innerHTML: "", dataset: {} as Record<string, string>, querySelector: () => null, append() {} };
    const doc = Object.assign(new EventTarget(), {
      activeElement: null,
      createElement: () => ({ className: "", type: "", textContent: "", title: "", dataset: {}, ariaLabel: "", innerHTML: "", append() {}, querySelector: () => ({ textContent: "" }) }),
      querySelector: (sel: string) => (sel === '[data-bar-menu="publish"]' ? circle : sel === '[data-bar-panel="publish"]' ? {} : sel === "[data-home-published]" ? home : null),
    });
    const timers: Array<() => void> = [];
    const readers = new Set<{ frame(frame: { kind: string; plugin_uuid?: string }): void }>();
    const streams = new Map<string, { catchUp(): void; readers: typeof readers; rendered: Set<unknown>; start(): void; stop(): void; reconnect(): void }>([
      [
        JSON.stringify(["molis-work-events", undefined, "/api/events"]),
        {
          readers,
          rendered: new Set(),
          catchUp() {},
          start() {},
          stop() {},
          reconnect() {},
        },
      ],
    ]);
    const { realm } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      Event,
      CustomEvent,
      AbortController,
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
      clearTimeout() {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      molisWorkRequest: (url: string, options: { signal?: AbortSignal }) => {
        if (url === "/api/events") return new Promise(() => undefined);
        const deferred = Promise.withResolvers<unknown>();
        calls.push({ signal: options.signal, deferred });
        return deferred.promise;
      },
    });
    (realm.window as { molisShellStreams?: unknown }).molisShellStreams = streams;
    const mod = browserModule("publishing/personal", realm);
    const personal = mod.mountPersonalPublishing({
      route: (path: string) => path,
      menus: { on() {}, isOpen: () => false, open() {}, close() {} },
      showToast() {},
      openObject: async () => true,
      kinds: () => ["pages_document"],
      changed() {},
    });
    // Trigger initial read (from 800ms timer), then trigger a newer read via shell invalidate frame.
    timers[0]!();
    assert.equal(calls.length, 1);
    const stale = calls[0]!;
    const [reader] = [...readers];
    assert.ok(reader, "personal publishing subscribed to shell events");
    reader.frame({ kind: "invalidate", plugin_uuid: "system.artifacts" });
    timers[1]!();
    assert.equal(calls.length, 2);
    assert.equal(stale.signal?.aborted, true, "newer personal read aborts the previous read");
    const fresh = calls[1]!;
    fresh.deferred.resolve({ published: [{ subject: { kind: "pages_document", id: "fresh" }, latest: { version: { asset_uuid: "v2", number: 2, snapshot: { title: "新" } } }, projects: ["p1"], unfinished: false }] });
    await flushTasks();
    stale.deferred.resolve({ published: [{ subject: { kind: "pages_document", id: "stale" }, latest: { version: { asset_uuid: "v0", number: 1, snapshot: { title: "旧" } } }, projects: ["p0"], unfinished: false }] });
    await flushTasks();
    stale.deferred.reject(new Error("late personal read failure"));
    await flushTasks();
    assert.equal(personal.published()?.[0]?.subject?.id, "fresh", "stale resolution or rejection must not overwrite newer sent list");
    assert.doesNotMatch(home.innerHTML, /role="alert"/u, "stale rejection must not flip unread alert on");
  }

  // 2. latestRead() contract directly: monotonic seq + abort previous + late rejection ignored.
  {
    const { realm } = publishingRealm({ document: {}, Event, AbortController });
    const ports = browserModule("publishing/ports", realm);
    const tracker = ports.latestRead();
    const first = tracker.begin();
    assert.equal(first.isCurrent(), true);
    assert.equal(first.signal.aborted, false);
    const second = tracker.begin();
    assert.equal(first.signal.aborted, true, "starting a newer read aborts the previous signal");
    assert.equal(first.isCurrent(), false, "superseded read is no longer current");
    assert.equal(second.isCurrent(), true);
    tracker.abort();
    assert.equal(second.signal.aborted, true);
    assert.equal(second.isCurrent(), false);
  }

  // 3. references.ts: overlapping read() aborts the earlier request and ignores its late rejection/resolution.
  {
    const calls: Array<{ signal?: AbortSignal; deferred: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
    const doc = Object.assign(new EventTarget(), {
      body: { dataset: { projectId: "proj-1" } },
      querySelector: (sel: string) => (sel === '[data-system-view-owner="reference"]' ? {} : null),
      querySelectorAll: () => [],
    });
    const timers: Array<() => void> = [];
    const { realm } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      Event,
      CustomEvent,
      AbortController,
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
      clearTimeout() {},
      molisWorkRequest: (url: string, options: { signal?: AbortSignal }) => {
        if (url === "/api/events") return new Promise(() => undefined);
        const deferred = Promise.withResolvers<unknown>();
        calls.push({ signal: options.signal, deferred });
        return deferred.promise;
      },
    });
    const mod = browserModule("publishing/personal", realm);
    const dir = mod.mountProjectReferences({
      route: (path: string) => path,
      changed() {},
      showToast() {},
      projectId: "proj-1",
      renderFilePreview: () => "",
      openCopy() {},
    });
    dir.shown();
    dir.shown();
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.signal?.aborted, true, "earlier references read is aborted");
    calls[1]!.deferred.resolve({
      references: [{ reference_id: "ref-new", state: "current", version: { asset_uuid: "v2", number: 2, snapshot: { title: "新引用" } } }],
    });
    await flushTasks();
    calls[0]!.deferred.reject(new Error("late failure"));
    await flushTasks();
    const groups = dir.groups();
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.rows.length, 1, "late failure must not append unreadable error row over fresh references");
    assert.equal(groups[0]!.rows[0]!.label, "新引用");
  }

  // 4. sent.ts: overlapping read() aborts the earlier request and ignores its late error.
  {
    const askCalls: Array<{ path: string; signal?: AbortSignal; deferred: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
    const menus: Array<EventTarget & { innerHTML: string; style: Record<string, string>; offsetWidth: number; isConnected: boolean; setAttribute(): void; showPopover(): void; remove(): void; querySelector(sel: string): unknown }> = [];
    const shownErrors: unknown[] = [];
    const errorNode = { textContent: "" };
    const doc = {
      body: { append(node: (typeof menus)[number]) { menus.push(node); } },
      createElement: () => Object.assign(new EventTarget(), {
        className: "",
        ariaLabel: "",
        innerHTML: "",
        style: {} as Record<string, string>,
        offsetWidth: 100,
        isConnected: true,
        setAttribute() {},
        showPopover() {},
        remove() {},
        querySelector: (sel: string) => (sel === "p" ? errorNode : null),
      }),
    };
    const { realm, win } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      Event,
      AbortController,
      CSS: { escape: (value: string) => value },
      molisWorkRequest: Object.assign(async () => ({}), {
        show(_node: unknown, error: unknown) { shownErrors.push(error); },
      }),
    });
    const mod = browserModule("publishing/reference", realm);
    const anchor = {
      inert: false,
      ownerDocument: { defaultView: win },
      getBoundingClientRect: () => ({ left: 10, right: 90, bottom: 40, width: 80, height: 24 }),
      closest: () => null,
      focus() {},
    };
    let onChanged: (() => Promise<void>) | null = null;
    mod.openSent(anchor, { kind: "pages_document", id: "doc-1", title: "方案" }, {
      ask: (path: string, _body: unknown, options?: { signal?: AbortSignal }) => {
        const deferred = Promise.withResolvers<unknown>();
        askCalls.push({ path, signal: options?.signal, deferred });
        return deferred.promise;
      },
      changed: async () => { onChanged = async () => undefined; },
      showToast() {},
    });
    assert.equal(askCalls.length, 2, "initial targets + preview");
    const staleTargets = askCalls[0]!, stalePreview = askCalls[1]!;
    // Simulate a resume action triggering a fresh read while initial read is still pending.
    const btn = { dataset: { sent: "resume", version: "ver-1" }, disabled: false, closest: (sel: string) => (sel === "[data-sent]" ? btn : null) };
    menus[0]!.dispatchEvent(clickEvent(btn));
    await flushTasks();
    const resumeCall = askCalls[2]!;
    assert.equal(resumeCall.path, "resume");
    resumeCall.deferred.resolve({ targets: [] });
    await flushTasks();
    assert.equal(onChanged !== null, true);
    assert.equal(staleTargets.signal?.aborted, true, "overlapping sent read aborts stale targets fetch");
    assert.equal(stalePreview.signal?.aborted, true, "overlapping sent read aborts stale preview fetch");
    const freshTargets = askCalls[3]!, freshPreview = askCalls[4]!;
    freshTargets.deferred.resolve({ targets: [{ partition_id: "p1", state: "published", settled: true, in_use: true, publication: { published_at: "2026-12-19T00:00:00.000Z", version: { asset_uuid: "ver-1", number: 1, snapshot: { title: "方案" } } } }] });
    freshPreview.deferred.resolve({ projects: [{ project_id: "p1", title: "Project Alpha", turns_on: [], references: [] }] });
    await flushTasks();
    assert.match(menus[0]!.innerHTML, /Project Alpha/u);
    staleTargets.deferred.reject(new Error("stale failure"));
    stalePreview.deferred.reject(new Error("stale preview failure"));
    await flushTasks();
    assert.match(menus[0]!.innerHTML, /Project Alpha/u, "stale rejection must not overwrite fresh sent dialog");
    assert.equal(shownErrors.length, 0);
  }

  // 5. window.ts: overlapping read() aborts the earlier preview request and ignores its late rejection.
  {
    const calls: Array<{ signal?: AbortSignal; deferred: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
    const root = Object.assign(new EventTarget(), {
      isConnected: true,
      innerHTML: "",
      scrollTop: 0,
      contains: () => false,
      querySelector: () => null,
    });
    const doc = Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null });
    const storage = new Map<string, string>();
    const { realm } = publishingRealm({
      document: doc as unknown as Record<string, unknown>,
      Event,
      CustomEvent,
      AbortController,
      HTMLElement: class {},
      CSS: { escape: (value: string) => value },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      molisWorkRequest: Object.assign(async () => ({}), { show() {}, text: (error: unknown) => String(error) }),
      setTimeout,
      clearTimeout,
    });
    const toPublish = browserModule("publishing/ports", realm).createToPublish(() => undefined);
    toPublish.put({ kind: "pages_document", id: "doc-1", title: "方案" });
    const win = browserModule("publishing/window", realm).mountPublishWindow(root, {
      route: (path: string) => path,
      kinds: () => ["pages_document"],
      openObject() {},
      showToast() {},
      ask: (_path: string, _body: unknown, options?: { signal?: AbortSignal }) => {
        const deferred = Promise.withResolvers<unknown>();
        calls.push({ signal: options?.signal, deferred });
        return deferred.promise;
      },
      toPublish,
      sent: () => [],
      flow() {},
      isOpen: () => true,
      reopen() {},
      close() {},
      changed: async () => undefined,
    });
    win.opened();
    assert.equal(calls.length, 1);
    const stale = calls[0]!;
    win.opened();
    assert.equal(calls.length, 2);
    assert.equal(stale.signal?.aborted, true, "overlapping window read aborts the previous preview request");
    calls[1]!.deferred.resolve({
      kinds: ["pages_document"],
      items: [{ subject: { kind: "pages_document", id: "doc-1" }, newest: null, changed: null, newest_in: [] }],
      projects: [{ project_id: "p-fresh", title: "Fresh Project", turns_on: [], references: [null] }],
    });
    await flushTasks();
    assert.match(root.innerHTML, /Fresh Project/u);
    stale.deferred.reject(new Error("late window error"));
    await flushTasks();
    assert.match(root.innerHTML, /Fresh Project/u, "late preview rejection must not overwrite fresh projects");
    assert.doesNotMatch(root.innerHTML, /data-publish-problem/u);
  }
});

function waitingPanel() {
  const item = { kind: "pages_document", id: "a", title: "方案" }, next = { kind: "goal", id: "b", title: "另一个目标" };
  const projects = ["p1", "p2"].map(project_id => ({ project_id, title: project_id, turns_on: [] }));
  const calls: Array<{ path: string; body: unknown; answer: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
  const request = (path: string, body: unknown) => {
    const answer = Promise.withResolvers<unknown>();
    calls.push({ path, body, answer });
    return answer.promise;
  };
  const found = { innerHTML: "", replaceChildren() { this.innerHTML = ""; } };
  const input = () => ({ value: "", disabled: false, focus() {}, matches: (selector: string) => selector === "[data-publish-name] input" });
  let showing = false, name: ReturnType<typeof input> | null = null, markup = "", state = "";
  const root = Object.assign(new EventTarget(), {
    isConnected: false, scrollTop: 0, contains: () => false,
    querySelector(selector: string) {
      if (selector === "[data-publish-name] input") return name;
      if (selector === "[data-publish-found]" && markup.includes("data-publish-found")) return found;
      return selector === "[data-publish-problem]" && markup.includes("data-publish-problem") ? {} : null;
    },
  });
  Object.defineProperty(root, "innerHTML", { get: () => markup, set(value: string) {
    markup = value;
    name = value.includes("data-publish-name") ? input() : null;
  } });
  const { realm } = publishingRealm({
    document: { activeElement: null, querySelector: () => null },
    HTMLElement: class {}, CSS: { escape: (value: string) => value },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    molisWorkRequest: Object.assign(request, { show() {}, text: String }),
    setTimeout: (run: () => void) => queueMicrotask(run), clearTimeout() {},
  });
  const toPublish = browserModule("publishing/ports", realm).createToPublish(() => { if (showing) win.draw(); });
  toPublish.put(item);
  const close = () => { showing = false; win.closed(); };
  const reopen = () => { showing = true; win.opened(); };
  const win = browserModule("publishing/window", realm).mountPublishWindow(root, {
    route: (path: string) => path, kinds: () => [item.kind, next.kind], openObject() {}, showToast() {}, ask: request,
    toPublish, sent: () => [], flow(flow: { state: string }) { state = flow.state; }, isOpen: () => showing, reopen, close, changed: async () => undefined,
  });
  const act = (type: string, target: unknown) => root.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: target }));
  const preview = async (existing = false) => {
    const reply = calls.at(-1)!;
    assert.equal(reply.path, "preview");
    const items = toPublish.items().map((subject: typeof item) => ({ subject, newest: null, newest_in: [], changed: null }));
    const ref = { state: "current", version: { asset_uuid: "earlier", snapshot: { ordinal: 1 } } };
    reply.answer.resolve({ kinds: [item.kind, next.kind], items, projects: projects.map(p => ({ ...p, references: items.map(() => existing ? ref : null) })) });
    await flushTasks();
  };
  reopen();
  return {
    item, next, toPublish, calls, close, reopen, preview, found, get name() { return name; },
    click: (publish: string, at?: string) => act("click", { dataset: { publish, at }, closest() { return this; } }),
    get state() { return state; }, get showsResume() { return markup.includes('data-publish="deliver"'); },
    type: (value: string) => act("input", { value, matches: (s: string) => s === "[data-publish-find]" }),
    enter: (value: string) => { name!.value = value; act("input", name); },
    submit: () => act("submit", { closest() { return this; }, querySelector: () => name }),
  };
}

test("waiting panel keeps the exact project draft across a failed preview, retry and reopen", async () => {
  const w = waitingPanel(), typed = "  备选  甲　/ 乙  ";
  w.click("name"); w.enter(typed);
  w.calls[0]!.answer.reject(new Error("offline")); await flushTasks();
  w.click("again"); await w.preview();
  assert.equal(w.name?.value, typed);
  w.close(); w.reopen(); await w.preview();
  assert.equal(w.name?.value, typed);
  w.submit();
  const create = w.calls.at(-1)!;
  assert.equal(create.path, "/api/settings/projects");
  assert.deepEqual(JSON.parse(JSON.stringify(create.body)), { body: { display_name: typed.trim() } });
  create.answer.reject(new Error("try creating again")); await flushTasks();
  assert.equal(w.name?.value, typed);
  assert.equal(w.name?.disabled, false);
  w.submit(); w.calls.at(-1)!.answer.resolve({ project: { project_id: "p2" } }); await flushTasks();
  await w.preview();
  assert.equal(w.name, null);
  assert.equal(w.toPublish.ticks().p2, true);
  assert.equal(w.calls.filter(call => call.path === "publish").length, 0);
});

test("waiting panel does not duplicate a project request when target changes redraw the name field", async () => {
  const w = waitingPanel();
  await w.preview();
  w.click("name"); w.enter("新项目"); w.submit();
  w.toPublish.tick("p1", true);
  w.submit();
  assert.equal(w.calls.filter(call => call.path === "/api/settings/projects").length, 1);
  assert.equal(w.name?.disabled, true);
  w.calls.at(-1)!.answer.reject(new Error("failed")); await flushTasks();
  assert.equal(w.name?.disabled, false);
  assert.equal(w.name?.value, "新项目");
});

test("waiting panel cannot apply a late project receipt to the next draft", async () => {
  const w = waitingPanel();
  await w.preview();
  w.click("name"); w.enter("先前输入"); w.submit();
  const create = w.calls.at(-1)!;
  w.toPublish.take(w.item); w.toPublish.put(w.next); w.reopen(); await w.preview();
  assert.equal(w.name?.value, undefined);
  w.click("name"); w.enter("新输入");
  create.answer.resolve({ project: { project_id: "p2" } }); await flushTasks();
  assert.equal(w.toPublish.ticks().p2, undefined);
  assert.equal(w.name?.value, "新输入");
});

test("waiting panel hides outdated candidates immediately and ignores replies from an earlier search", async () => {
  const w = waitingPanel();
  await w.preview();
  const query = async (value: string) => {
    w.type(value); await flushTasks();
    const last = w.calls.at(-1)!;
    assert.equal(last.path, "/api/search/references");
    return last.answer;
  };
  const result = (label: string) => ({ candidates: [{ ...w.next, label, plugin_title: "任务" }] });
  w.click("find");
  const early = await query("停留");
  w.close(); w.reopen(); await w.preview(); w.click("find");
  const recent = await query("当前");
  recent.resolve(result("当前方案")); await flushTasks();
  early.resolve(result("停留页面")); await flushTasks();
  assert.ok(w.found.innerHTML.includes("当前方案"));
  assert.ok(!w.found.innerHTML.includes("停留页面"));
  const latest = await query("改字");
  assert.ok(!w.found.innerHTML.includes("当前方案"));
  latest.resolve(result("改字后")); await flushTasks();
  assert.ok(w.found.innerHTML.includes("改字后"));
});

test("waiting panel keeps a manually excluded project when a refused publication is tried again", async () => {
  const w = waitingPanel();
  await w.preview(true);
  w.toPublish.tick("p2", false); w.click("send");
  w.calls.at(-1)!.answer.reject(new Error("refused")); await flushTasks();
  w.click("done"); w.reopen(); await w.preview(true); w.click("send");
  const sent = w.calls.filter(call => call.path === "publish");
  assert.deepEqual(sent.map(call => Array.from((call.body as { to_partition_ids: string[] }).to_partition_ids)), [["p1"], ["p1"]]);
});

test("waiting panel waits for the changed selection's own preview and retries only the read", async () => {
  const w = waitingPanel();
  await w.preview();
  w.toPublish.tick("p1", true);
  w.toPublish.put(w.next);
  const preview = w.calls.at(-1)!;
  w.click("send");
  preview.answer.reject(new Error("read failed")); await flushTasks();
  w.click("send");
  assert.equal(w.calls.filter(call => call.path === "publish").length, 0);
  w.click("again"); await w.preview();
  assert.equal(w.calls.filter(call => call.path === "publish").length, 0);
  w.click("send");
  const version = { asset_uuid: "a", snapshot: { title: w.item.title, ordinal: 1 } };
  w.calls.at(-1)!.answer.resolve({ publication: { version }, targets: [{ partition_id: "p1", reference_id: "r", error_code: null }] });
  await flushTasks();
  const sent = w.calls.filter(call => call.path === "publish");
  assert.deepEqual(sent.map(call => (call.body as { subject: { id: string } }).subject.id), [w.item.id, w.next.id]);
});

test("waiting panel keeps recorded delivery after stale history and retries only the original version", async () => {
  const w = waitingPanel();
  await w.preview();
  w.toPublish.tick("p1", true); w.click("send");
  const version = { asset_uuid: "recorded", snapshot: { title: w.item.title, ordinal: 1 } };
  const target = { partition_id: "p1", reference_id: "r", error_code: "placement.project_missing" };
  w.calls.at(-1)!.answer.resolve({ publication: { version }, targets: [target] }); await flushTasks();
  assert.ok(w.showsResume);
  // The personal space kept its earlier empty history after a failed read. Close after that read has finished.
  w.click("done"); w.reopen(); await flushTasks();
  assert.ok(w.showsResume);
  w.click("deliver", "0"); w.close(); await flushTasks();
  assert.equal(w.state, "sending");
  const retry = w.calls.at(-1)!;
  assert.equal(retry.path, "resume");
  assert.equal((retry.body as { version_uuid: string }).version_uuid, version.asset_uuid);
  retry.answer.resolve({ targets: [target] }); await flushTasks();
  w.reopen(); await flushTasks();
  assert.ok(w.showsResume);
  w.click("deliver", "0"); w.calls.at(-1)!.answer.resolve({ targets: [{ ...target, error_code: null }] }); await flushTasks();
  assert.equal(w.showsResume, false);
  w.click("done");
  assert.equal(w.toPublish.items().length, 0);
  assert.equal(w.calls.filter(call => call.path === "publish").length, 1);
});

async function publishedReferencePage() {
  const { root, partNodes, problemNode } = referencePageRoot();
  const versions = [3, 2, 1].map(ordinal => ({
    version: { asset_uuid: "v" + ordinal, snapshot: { title: "稿件 " + ordinal, ordinal } },
    published_at: "2026-12-17T00:00:00.000Z",
  }));
  const at = (n: number) => ({ reference: { reference_id: "r", state: n < 3 ? "newer_available" : "current", version: versions[3 - n]!.version }, versions });
  const calls: Array<{ path: string; body: { version_uuid?: string; request_id?: string }; answer: ReturnType<typeof Promise.withResolvers<unknown>> }> = [];
  const notices: Array<{ message: string; options?: { action?: { onClick(): void }; undo?: () => void } }> = [];
  const copies: string[] = [];
  const { realm } = publishingRealm({
    document: { activeElement: null, createElement: () => ({ innerHTML: "" }) },
    crypto: { randomUUID },
    molisWorkRequest: { show(node: typeof problemNode, error: Error) { node.textContent = error.message; } },
  });
  const pages = browserModule("publishing/reference", realm).mountReferencePages({
    ask(path: string, body: { version_uuid?: string; request_id?: string }) {
      const answer = Promise.withResolvers<unknown>();
      calls.push({ path, body, answer });
      return answer.promise;
    },
    projectId: "p", renderFilePreview: ({ data }: { data: string }) => data, changed() {}, open() {},
    showToast(message: string, options?: typeof notices[number]["options"]) { notices.push({ message, options }); },
    openCopy: ({ id }: { id: string }) => copies.push(id),
  });
  const click = (reference: string, version?: string) => root.dispatchEvent(clickEvent({ dataset: { reference, version }, closest() { return this; } }));
  const reply = async (path: string, value: unknown) => {
    const call = calls.at(-1)!;
    assert.equal(call.path, path); call.answer.resolve(value); await flushTasks();
  };
  const read = (n: number) => reply("open", { file: { data: "正文 " + n, media_type: "text/plain" } });
  const preview = async (n: number) => { click("look", "v" + n); await read(n); };
  pages.sync([{ root, id: "r" }]);
  await reply("reference", at(1)); await read(1);
  return { root, calls, click, reply, at, read, preview, notices, copies, pages, problemNode, html: (part: string) => partNodes.get(part)!.innerHTML };
}

test("project reference waits for a preview before switching and retries only the failed read", async () => {
  const p = await publishedReferencePage();
  p.click("look", "v2"); const open = p.calls.at(-1)!;
  p.click("switch");
  open.answer.reject(new Error("preview offline")); await flushTasks();
  p.click("switch");
  assert.equal(p.calls.filter(call => call.path === "choose").length, 0);
  assert.equal(p.problemNode.textContent, "preview offline");
  p.click("again"); await p.reply("reference", p.at(1)); await p.read(2);
  p.click("switch");
  assert.equal(p.calls.at(-1)!.body.version_uuid, "v2");
  await p.reply("choose", { reference: p.at(2).reference });
  await p.reply("reference", p.at(2));
  assert.ok(p.html("text").includes("正文 2"));
});

test("project reference describes the version it switched to when the follow-up read fails", async () => {
  const p = await publishedReferencePage();
  await p.preview(2);
  p.click("switch"); await p.reply("choose", { reference: p.at(2).reference });
  p.calls.at(-1)!.answer.reject(new Error("refresh offline")); await flushTasks();
  assert.equal(p.problemNode.textContent, "refresh offline");
  assert.ok(p.notices[0]!.message.includes("2"));
  assert.ok(p.html("head").includes("2"));
  p.click("again"); await p.reply("reference", p.at(2));
  assert.equal(p.calls.filter(call => call.path === "choose").length, 1);
  assert.ok(p.html("text").includes("正文 2"));
  p.notices[0]!.options!.undo!();
  assert.equal(p.calls.at(-1)!.body.version_uuid, "v1");
  await p.reply("choose", { reference: p.at(1).reference }); await p.reply("reference", p.at(1));
  assert.ok(p.html("text").includes("正文 1"));
});

test("project reference leaves a newer preview open while an earlier switch completes", async () => {
  const p = await publishedReferencePage();
  await p.preview(2);
  p.click("switch"); const switched = p.calls.at(-1)!;
  await p.preview(3);
  switched.answer.resolve({ reference: p.at(2).reference }); await flushTasks();
  await p.reply("reference", p.at(2));
  assert.ok(p.html("text").includes("正文 3"));
  assert.ok(p.html("strip").includes("2"));
  p.click("look");
  assert.ok(p.html("text").includes("正文 2"));
});

test("project reference keeps the copy receipt without navigating away from a later page", async () => {
  for (const move of ["close", "hide", "look", "stay"]) {
    const p = await publishedReferencePage();
    await p.preview(2);
    p.click("copy");
    const save = p.calls.at(-1)!;
    assert.equal(save.path, "save-copy");
    assert.equal(save.body.version_uuid, "v2");
    if (move === "close") p.pages.sync([]);
    if (move === "hide") p.root.visible = false;
    if (move === "look") await p.preview(3);
    save.answer.resolve({ open: { id: "copy" }, title: "副本" }); await flushTasks();
    assert.equal(p.notices.length, 1);
    if (move !== "stay") {
      assert.equal(p.copies.length, 0, move);
      p.notices[0]!.options!.action!.onClick();
    }
    assert.deepEqual(p.copies, ["copy"]);
  }
});

test("project reference uses one copy request per version across refresh and a lost reply", async () => {
  const p = await publishedReferencePage();
  p.click("copy");
  const first = p.calls.at(-1)!;
  p.pages.read(); await p.reply("reference", p.at(1));
  p.click("copy");
  assert.equal(p.calls.filter(call => call.path === "save-copy").length, 1);
  first.answer.reject(Object.assign(new Error("lost"), { code: "ui_host.outcome_unknown", recovery: "check_result" })); await flushTasks();
  p.click("copy");
  const retry = p.calls.at(-1)!;
  assert.equal(retry.path, "save-copy"); assert.notEqual(first, retry);
  assert.ok(first.body.request_id); assert.equal(retry.body.request_id, first.body.request_id);
  assert.equal(retry.body.version_uuid, first.body.version_uuid);
  retry.answer.reject(new Error("offline before retry")); await flushTasks();
  p.click("copy");
  assert.equal(p.calls.at(-1)!.body.request_id, first.body.request_id);
  await p.reply("save-copy", { open: { id: "copy" }, title: "副本" });
  assert.deepEqual(p.copies, ["copy"]);
});
