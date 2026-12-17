// Publishing a Pages document from the personal space into projects, through the real Host (batch 111-1).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions, placementAttachActions, publishingActions, PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/services/placement";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSET_BLOBS_HOME_TABLES, openAssetBlobStore, openHomeSqliteDatabase, withHomeTransaction } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_NAME, AssistantStore, molisWorkHostProjectReference, openAssetBlob } from "@molis-ai/molis-work-app-local-host";
import { PLACEMENT_LEDGER_ACCESS, PublishingService } from "@molis-ai/molis-work-service-placement";
import { createContextLedger, createContextLedgerSchema, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { goalsActions, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { PACKAGE_NOTE_KIND, packageNotePermissions, packageNotes, publishingBundle } from "./fixtures/code-package-publishing.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";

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
  assert.deepEqual(about.associations.map(link => [link.type, link.label, link.target.kind === "object" && link.target.object.id]), [["copied_from", "另存自个人空间的「方案」", here.reference_id]]);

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
