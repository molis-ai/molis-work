// Publishing between one person's devices (batch 111-1): the personal space's record travels and each device carries it out itself.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID as PERSONAL } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { artifactSyncSelection, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { publishingRows, referenceIdOf } from "@molis-ai/molis-work-service-placement";
import { withPartitionLibrary } from "../apps/local-host/dist/publishing-record.js";
import { publishingLibrarySql, publishingReplica, PUBLISHING_JOURNAL } from "../apps/local-host/dist/publishing-replica.js";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { borrowedReplicaDatabase } from "@molis-ai/molis-work-module-sync-replication";
import { syncOwnerPair } from "./fixtures/runtime-personal-sync.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
type Device = Awaited<ReturnType<typeof syncOwnerPair>>["source"];
const documents = { plugin_uuid: PAGES_PLUGIN_ID, collection_id: "documents" };

async function devices(t: TestContext) {
  const pair = await syncOwnerPair(t, [PAGES_PLUGIN_ID]);
  const wrap = async (device: Device) => {
    const space = await device.withCatalog({ homeDirectory: device.home }, async catalog => {
      const personal = await catalog.ensurePersonalSpace();
      if (!catalog.listProjectPlugins(PERSONAL).includes(PAGES_PLUGIN_ID)) await catalog.addProjectPlugin({ project_id: PERSONAL, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
      return personal;
    });
    await device.openProjects();
    const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: PERSONAL });
    const person = await device.host.localPersonContext(personalRef);
    const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])];
    const me = bindActionClient(device.host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
    const personal = bindActionClient(device.host.actionClient(personalRef), () => ({ ...person, project_id: PERSONAL, permissions }));
    return { device, me, personal, project: device.project().project_id, home: device.home,
      publish: (id: string) => me.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id }, to_partition_ids: [device.project().project_id] }),
      references: async () => (await me.invoke(publishingActions.references, { project_id: device.project().project_id })).references,
      open: (reference_id: string) => me.invoke(publishingActions.open, { project_id: device.project().project_id, reference_id }),
      async sync() {
        await device.sync.run();
        const status = device.sync.status();
        assert.equal(status.error, null);
        for (const collection of status.collections) assert.deepEqual([collection.failures, collection.conflicts], [[], []], JSON.stringify(collection.selection));
        await device.host.placement!.publishing.settle();
      } };
  };
  const a = await wrap(pair.source), b = await wrap(pair.target);
  await pair.source.sync.save({ ...pair.source.sync.policy(), selections: [artifactSyncSelection, documents] });
  return { a, b };
}

test("a version published on one device opens on the other, and a withdrawal there takes it back here", async t => {
  const { a, b } = await devices(t);
  const { document } = await a.personal.invoke(pagesActions.create, { title: "方案", body: body("第一版正文") });
  const sent = await a.publish(document.id);
  assert.equal(sent.targets[0]!.error_code, null);
  await a.sync(); await b.sync();
  const [reference] = await b.references();
  assert.equal(reference!.reference_id, sent.targets[0]!.reference_id);
  assert.match((await b.open(reference!.reference_id)).file.data, /第一版正文/u, "this device gave the read itself, from the personal space's record");

  // What the person sees of the original on this device names the version, and is what they withdraw by.
  const { targets } = await b.me.invoke(publishingActions.targets, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id } });
  assert.deepEqual(targets.map(target => [target.partition_id, target.state]), [[b.project, "published"]]);
  await b.me.invoke(publishingActions.withdraw, { version_uuid: targets[0]!.publication.version.asset_uuid });
  await b.sync(); await a.sync();
  assert.equal((await a.references())[0]!.state, "withdrawn");
  await assert.rejects(a.open(reference!.reference_id), { code: "placement.publish_withdrawn" });
  assert.equal(a.device.host.permissions!.service.assetPublishing.readable(a.project, sent.publication.version.asset_uuid), false);
});

test("two devices publishing apart keep both versions on one reference", async t => {
  const { a, b } = await devices(t);
  const { document } = await a.personal.invoke(pagesActions.create, { title: "方案", body: body("起初") });
  await a.sync(); await b.sync();
  const edit = async (side: typeof a, text: string) => {
    const { document: current } = await side.personal.invoke(pagesActions.get, { id: document.id });
    await side.personal.invoke(pagesActions.update, { id: document.id, body: body(text), read_version: current.version });
  };
  const first = await a.publish(document.id);
  // The other device publishes other words before it has heard of the first.
  await edit(b, "另一台的内容");
  const second = await b.publish(document.id);
  assert.equal(second.targets[0]!.reference_id, first.targets[0]!.reference_id, "both work out the same reference");
  await a.device.sync.run(); await b.device.sync.run(); await a.device.sync.run(); await b.device.sync.run();
  for (const side of [a, b]) {
    await side.device.host.placement!.publishing.settle();
    const references = await side.references();
    assert.equal(references.length, 1);
    const { versions } = await side.me.invoke(publishingActions.reference, { project_id: side.project, reference_id: references[0]!.reference_id });
    assert.deepEqual(new Set(versions.map(item => item.version.asset_uuid)), new Set([first.publication.version.asset_uuid, second.publication.version.asset_uuid]));
    for (const { version } of versions) {
      const opened = await side.me.invoke(publishingActions.open, { project_id: side.project, reference_id: references[0]!.reference_id, version_uuid: version.asset_uuid });
      assert.ok(opened.file.data.length > 0);
    }
  }
  assert.equal((await a.references())[0]!.version.asset_uuid, (await b.references())[0]!.version.asset_uuid, "and point at the same one");
});

test("S-publishing PUB-07 a reference arriving with a project opens nothing of the personal space, also for the person", async t => {
  const { a, b } = await devices(t);
  const { document } = await b.personal.invoke(pagesActions.create, { title: "私事", body: body("没有发布过的内容") });
  const { artifact } = await b.personal.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const lineage = "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb", reference_id = referenceIdOf(lineage, a.project), at = "2026-12-12T00:00:00.000Z";
  // Someone who can write the project names the person's unpublished version in it.
  withPartitionLibrary(a.home, a.project, true, db => {
    db.prepare("INSERT INTO push_references VALUES (?, ?, ?, ?, ?, NULL)").run(reference_id, lineage, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND, artifact.version_uuid);
    db.prepare("INSERT INTO push_reference_versions VALUES (?, ?, ?, ?, NULL)").run(reference_id, artifact.version_uuid, JSON.stringify({ title: "看看这个", type: "pages.document", at }), at);
  });
  await a.sync(); await b.sync();
  assert.equal((await b.references()).length, 1, "it arrived");
  await assert.rejects(b.open(reference_id), { code: "placement.reference_unreadable" });
  await assert.rejects(b.me.invoke(publishingActions.saveCopy, { project_id: b.project, reference_id, request_id: "copy-1" }), { code: "placement.reference_unreadable" });
  assert.equal(b.device.host.permissions!.service.assetPublishing.readable(b.project, artifact.version_uuid), false);
});

test("a choice made on one device stands, also when the other registers the versions late", async t => {
  const { a, b } = await devices(t);
  const { document } = await a.personal.invoke(pagesActions.create, { title: "方案", body: body("第一版正文") });
  const first = await a.publish(document.id), here = { project_id: a.project, reference_id: first.targets[0]!.reference_id! };
  const { document: current } = await a.personal.invoke(pagesActions.get, { id: document.id });
  await a.personal.invoke(pagesActions.update, { id: document.id, body: body("第二版正文"), read_version: current.version });
  const second = await a.publish(document.id);
  // This device hears only what was published, and registers the versions itself, after the choice was made.
  const personal = withPartitionLibrary(a.home, PERSONAL, false, db => [first, second].map(sent => publishingRows(db).target(a.project, sent.publication.version.asset_uuid)!));
  await a.me.invoke(publishingActions.choose, { ...here, version_uuid: second.publication.version.asset_uuid });
  withPartitionLibrary(b.home, PERSONAL, true, db => { for (const row of personal) publishingRows(db).putTarget(row); });
  assert.equal(await b.device.host.placement!.publishing.settle(), 0);
  assert.equal((await b.references())[0]!.version.asset_uuid, first.publication.version.asset_uuid, "no one has chosen here yet");
  await a.sync(); await b.sync(); await a.sync(); await b.sync();
  for (const side of [a, b]) assert.equal((await side.references())[0]!.version.asset_uuid, second.publication.version.asset_uuid);
});

test("P1-08 cascade withdrawal during replica applying=1 enqueues sync changes so cloud never keeps unwithdrawn sibling targets", t => {
  const spaceId = "space-cascade";
  const versionUuid = "11111111-1111-4111-8111-111111111111";
  const lineageId = "22222222-2222-4222-8222-222222222222";
  const publishedAt = "2026-12-12T00:00:00.000Z";
  const withdrawnAt = "2026-12-12T01:00:00.000Z";
  const snapshotJson = JSON.stringify({ title: "Doc", type: "pages.document", at: publishedAt });
  const targetKey = (partition: string) => JSON.stringify([PERSONAL, PUBLISHING_JOURNAL, "target", `${partition} ${versionUuid}`]);
  const makeTarget = (partition: string, withdrawn: string | null) => ({
    space_id: spaceId,
    project_id: PERSONAL,
    partition_id: partition,
    version_uuid: versionUuid,
    lineage_id: lineageId,
    owner: PAGES_PLUGIN_ID,
    object_kind: PAGES_SUBJECT_KIND,
    snapshot_json: snapshotJson,
    published_at: publishedAt,
    published_by: LOCAL_PERSON_ACTOR_ID,
    withdrawn_at: withdrawn,
  });

  const makeDevice = () => {
    const db = openTestSqlite(":memory:");
    t.after(() => db.close());
    db.exec(publishingLibrarySql(`'${PERSONAL}'`));
    const replica = publishingReplica(borrowedReplicaDatabase({ exec: sql => db.exec(sql), prepare: sql => db.prepare(sql) }), PERSONAL, spaceId, () => {});
    return { db, replica };
  };

  // Direction 1: Device A already has (project-a, v1, withdrawn) synced, then receives concurrent unwithdrawn (project-b, v1) during applying=1.
  const deviceA = makeDevice();
  deviceA.replica.receive({ key: targetKey("project-a"), operationId: "devA:1", base: 0, revision: 1, value: makeTarget("project-a", withdrawnAt) });
  assert.equal(deviceA.replica.counts().pending, 0);
  deviceA.replica.receive({ key: targetKey("project-b"), operationId: "devB:1", base: 0, revision: 2, value: makeTarget("project-b", null) });
  assert.equal(publishingRows(deviceA.db).target("project-b", versionUuid)?.withdrawn_at, withdrawnAt);
  const uploadA = deviceA.replica.next();
  assert.ok(uploadA, "cascaded withdrawal of incoming sibling target must be queued for upload");
  assert.equal(uploadA.key, targetKey("project-b"));
  assert.equal((uploadA.value as { withdrawn_at: string | null }).withdrawn_at, withdrawnAt);
  deviceA.replica.acknowledge(uploadA.key, uploadA.operationId, 3);
  assert.equal(deviceA.replica.counts().pending, 0);

  // Direction 2: Device B already has (project-b, v1, unwithdrawn) synced, then receives (project-a, v1, withdrawn) during applying=1.
  const deviceB = makeDevice();
  deviceB.replica.receive({ key: targetKey("project-b"), operationId: "devB:1", base: 0, revision: 2, value: makeTarget("project-b", null) });
  assert.equal(deviceB.replica.counts().pending, 0);
  deviceB.replica.receive({ key: targetKey("project-a"), operationId: "devA:1", base: 0, revision: 3, value: makeTarget("project-a", withdrawnAt) });
  assert.equal(publishingRows(deviceB.db).target("project-b", versionUuid)?.withdrawn_at, withdrawnAt);
  const uploadB = deviceB.replica.next();
  assert.ok(uploadB, "cascaded withdrawal of pre-existing sibling target must be queued for upload");
  assert.equal(uploadB.key, targetKey("project-b"));
  assert.equal((uploadB.value as { withdrawn_at: string | null }).withdrawn_at, withdrawnAt);
  deviceB.replica.acknowledge(uploadB.key, uploadB.operationId, 4);
  assert.equal(deviceB.replica.counts().pending, 0);

  // Convergence check: receiving the already-withdrawn update back queues zero further changes (no ping-pong).
  deviceA.replica.receive({ key: targetKey("project-b"), operationId: "devB:2", base: 3, revision: 4, value: makeTarget("project-b", withdrawnAt) });
  assert.equal(deviceA.replica.counts().pending, 0);
});
