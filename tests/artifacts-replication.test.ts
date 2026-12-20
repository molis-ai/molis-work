import type {PortableArtifact} from "@molis-ai/molis-work-module-artifacts";
import type {TestContext} from "node:test";
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import {ASSET_BLOBS_HOME_TABLES,openAssetBlobStore,registerHomeTables} from '@molis-ai/molis-work-storage';
import {ARTIFACTS_PLUGIN_ID,ArtifactsModule,importArtifactDocument,createArtifactsSchema,createArtifactReplication,createArtifactSyncContent,libraryBodyOf,libraryBodyUuid,mergeFixedVersionExtras,splitFixedVersionBundle,type ArtifactsSqliteDatabase,type LibraryBodyStore} from '@molis-ai/molis-work-module-artifacts';
import {libraryAssets} from './fixtures/artifacts.js';
import {keepLibraryVersion,libraryHome} from './fixtures/library-versions.js';

// The asset store's table, as the Host's list registers it (`apps/local-host/src/home-stores.ts`), for the library-kept bodies below.
registerHomeTables(ASSET_BLOBS_HOME_TABLES);

function fixture(t:TestContext,board='project-shared',now=()=> '2026-09-30T00:00:00.000Z'){
  const db=openTestSqlite(':memory:');t.after(()=>db.close());db.pragma('foreign_keys=ON');
  db.exec('CREATE TABLE project_root(project_id TEXT PRIMARY KEY); CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT);');
  db.prepare('INSERT INTO project_root VALUES (?)').run(board);createArtifactsSchema(db as ArtifactsSqliteDatabase);
  let active=true;
  const options={eventCursor:(projectId:string)=>Number((db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM events WHERE project_id=?').get(projectId) as {cursor:number}).cursor),appendEvent:()=>Number(db.prepare('INSERT INTO events(project_id) VALUES (?)').run(board).lastInsertRowid),now};
  const owner=new ArtifactsModule({db:db as ArtifactsSqliteDatabase,...options});
  const context={spaceId:'space-alice',projectId:board,authorize:()=>{if(!active)throw new Error('REVOKED');}};
  const replication=createArtifactReplication(db as ArtifactsSqliteDatabase,context,options);
  // Each fixture is a device with its own Home, whose asset store keeps the bodies of the 成果库's versions (batch 111-3b).
  const home=libraryHome(t);
  const publish=(version=1,payload:unknown={title:'Report',text:'Full content'})=>keepLibraryVersion(home,owner,{
    project_id:board,artifact_id:'artifact',version,actor_id:'user-alice',artifact_type_id:'d91a8c21-a846-4afb-8463-25cf375569c2',schema_version:1,origin:{kind:'imported',file_name:'report.json'},title:'Report',media_type:'application/json',
    producer:{plugin_id:'db155760-96b5-4c7f-aa1c-ce05ad88f8c4',binding_signature:'publisher-binding'},payload,
    ...(version>1?{supersedes_version:version-1}:{})});
  return {db,owner,replication,publish,context,options,home,revoke:()=>active=false};
}

/** A Home's asset store as the 成果库's sync codec takes it, the way the Host hands it over (`apps/local-host/src/personal-artifact-sync.ts`). */
function bodiesOf(home:string):LibraryBodyStore{
  const assets=openAssetBlobStore(home);
  return {record:uuid=>assets.record(uuid),stream:uuid=>assets.stream(uuid),put:(input,write)=>assets.put(input,write),release:uuids=>{assets.release(ARTIFACTS_PLUGIN_ID,uuids);}};
}

test('portable Artifact round-trip preserves identities, all fixed versions, timestamps and archive state',async t=>{
  const a=fixture(t,'project-shared'),b=fixture(t,'project-shared');
  const {version_uuid}=(await a.publish()).artifact;await a.publish(2,{title:'Second',text:'Retained version'});
  a.owner.commands.archiveVersion({project_id:'project-shared',version_uuid,actor_id:'user-alice'});
  const payload=a.replication.read('artifact')!;b.replication.apply(JSON.parse(JSON.stringify(payload)));
  assert.deepEqual(b.replication.read('artifact'),payload);
  b.replication.apply(payload);assert.equal(b.owner.query.listArtifactVersions('project-shared','artifact').length,2);
  assert.equal(b.owner.query.getArtifactVersion('project-shared',{version_uuid})?.lifecycle_state,'archived');
});
test('same fixed version cannot be overwritten, and incomplete remote bundles cannot discard local versions',async t=>{
  const a=fixture(t),b=fixture(t);await a.publish();await b.publish(1,{different:true});
  assert.throws(()=>b.replication.apply(a.replication.read('artifact')),{ code: "artifacts.artifact.version_conflict", kind: "invalid", text_key: "workbench.artifacts.error.version-conflict", details: { artifact_id: "artifact", version: 1 } });
  const c=fixture(t);await c.publish();await c.publish(2);
  assert.throws(()=>c.replication.apply(a.replication.read('artifact')),{ code: "artifacts.sync_invalid", kind: "invalid", text_key: "workbench.artifacts.error.history-incomplete" });
  assert.equal(c.owner.query.listArtifactVersions('project-shared','artifact').length,2);
});
test('tampering, missing supersession, foreign scope and nonportable content fail atomically',async t=>{
  const a=fixture(t),b=fixture(t);await a.publish();await a.publish(2);const value=a.replication.read('artifact')!;
  for(const mutate of [
    (p:PortableArtifact)=>p.spaceId='space-bob',
    (p:PortableArtifact)=>p.versions[1].payload={tampered:true},
    (p:PortableArtifact)=>p.versions[1].supersedes_version=99,
    (p:PortableArtifact)=>Reflect.set(p.versions[1],'scope','team_project'),
    // A 成果库 row is a reference to the body it keeps (batch 111-3b): one that claims inline content is not a library row.
    (p:PortableArtifact)=>Reflect.set(p.versions[1],'content_kind','inline'),
  ]){const candidate=structuredClone(value);mutate(candidate);assert.throws(()=>b.replication.apply(candidate), { code: "artifacts.sync_invalid" });assert.equal(b.replication.read('artifact'),null);}
  // Body text is the person's own: a line such as `file: foo.ts` is content, not a local file the sync depends on.
  const plain=fixture(t),peer=fixture(t);await plain.publish(1,{note:'file: foo.ts\nblob: x'});peer.replication.apply(plain.replication.read('artifact')!);assert.deepEqual(peer.replication.read('artifact'),plain.replication.read('artifact'));
});
test('revocation at final commit rolls back both versions and owner journal',async t=>{
  const a=fixture(t),b=fixture(t);await a.publish();const value=a.replication.read('artifact')!;
  let calls=0;
  const target=createArtifactReplication(b.db as ArtifactsSqliteDatabase,{...b.context,authorize:()=>{if(++calls===4)throw new Error('REVOKED');}},b.options);
  assert.throws(()=>target.apply(value),/REVOKED/);
  assert.equal(b.replication.read('artifact'),null);assert.equal((b.db.prepare('SELECT COUNT(*) AS n FROM events').get() as {n:number}).n,0);
});

test('state imports use owner journal once and reject forged archive owners or divergent history',async t=>{
  const a=fixture(t),b=fixture(t);
  const {version_uuid}=(await a.publish()).artifact;b.replication.apply(a.replication.read('artifact'));
  const before=Number((b.db.prepare('SELECT COUNT(*) AS n FROM events').get() as {n:number}).n);
  a.owner.commands.markUnavailable({project_id:'project-shared',version_uuid,actor_id:'user-alice',reason:'Original content unavailable'});
  a.owner.commands.archiveVersion({project_id:'project-shared',version_uuid,actor_id:'user-alice'});
  const value=a.replication.read('artifact')!;b.replication.apply(value);b.replication.apply(value);
  assert.equal((b.db.prepare('SELECT COUNT(*) AS n FROM events').get() as {n:number}).n,before+2);
  const forged=structuredClone(value);forged.versions[0].archived_by='another-user';assert.throws(()=>b.replication.apply(forged),{ code: "artifacts.sync_invalid", kind: "invalid", text_key: "common.error.invalid" });
  const divergent=structuredClone(value);divergent.versions[0].archived_at='2026-09-30T01:00:00.000Z';assert.throws(()=>b.replication.apply(divergent),{ code: "artifacts.sync_invalid", kind: "invalid", text_key: "workbench.artifacts.error.archive-conflict" });
  assert.deepEqual(b.replication.read('artifact'), value);
});

test('F-modules-server-04 artifact archived by homeOwner or local person round-trips cleanly and preserves archived_by',async t=>{
  const a=fixture(t,'project-shared'),b=fixture(t,'project-shared');
  const homeOwner='local-person';
  const aOwner=new ArtifactsModule({db:a.db as ArtifactsSqliteDatabase,...a.options,homeOwner});
  const bRepl=createArtifactReplication(b.db as ArtifactsSqliteDatabase,{...b.context,homeOwner},b.options);
  const {artifact:{version_uuid}}=await keepLibraryVersion(a.home,aOwner,{
    project_id:'project-shared',artifact_id:'artifact',version:1,actor_id:'plugin-writer',artifact_type_id:'d91a8c21-a846-4afb-8463-25cf375569c2',schema_version:1,
    origin:{kind:'imported',file_name:'report.json'},title:'Report',media_type:'application/json',
    producer:{plugin_id:'db155760-96b5-4c7f-aa1c-ce05ad88f8c4',binding_signature:'publisher-binding'},
    payload:{title:'Report',text:'Body'},
  });
  aOwner.commands.archiveVersion({project_id:'project-shared',version_uuid,actor_id:homeOwner});
  const payload=createArtifactReplication(a.db as ArtifactsSqliteDatabase,{...a.context,homeOwner},a.options).read('artifact')!;
  bRepl.apply(JSON.parse(JSON.stringify(payload)));
  const restored=b.owner.query.getArtifactVersion('project-shared',{version_uuid});
  assert.equal(restored?.lifecycle_state,'archived');
  assert.equal(restored?.archived_by,homeOwner);
});

test('the same file imported on different dates converges without masking a different snapshot', async t => {
  const projectId = 'project-shared', actorId = 'user-alice';
  const now = () => new Date().toISOString();
  const a = fixture(t, projectId, now), b = fixture(t, projectId, now), c = fixture(t, projectId, now);
  // One store stands for the three devices' own: the same file saved anywhere is the same body under the same UUID.
  const home = await mkdtemp(join(tmpdir(), 'molis-import-converge-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const save = (artifacts: ArtifactsModule, content: string) => importArtifactDocument(
    { source: 'file', filename: 'report.txt', source_id: 'report', content },
    { projectId, actorId, ownerActorId: actorId, artifacts, routePrefix: '/projects/current', assets: libraryAssets(home),
      readExternal: async () => assert.fail('unexpected external read'), readHtml: () => assert.fail('unexpected HTML') },
  );
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-30T00:00:00.000Z') });
  const first = await save(a.owner, 'Original');
  const snapshot = a.replication.read(first.artifact_id)!;
  t.mock.timers.tick(86_400_000);
  const second = await save(b.owner, 'Original');
  assert.equal(second.artifact_id, first.artifact_id);
  assert.equal(b.owner.query.latestArtifactVersion(projectId, second.artifact_id)?.created_at, '2026-10-01T00:00:00.000Z');
  b.replication.apply(snapshot);
  b.replication.apply(snapshot);
  assert.deepEqual(b.replication.read(first.artifact_id), snapshot);

  const other = await save(c.owner, 'Changed');
  assert.equal(other.artifact_id, first.artifact_id);
  const before = c.replication.read(other.artifact_id);
  assert.throws(() => c.replication.apply(snapshot), { code: 'artifacts.artifact.version_conflict' });
  assert.deepEqual(c.replication.read(other.artifact_id), before);
});

test('P1-09 data-11 & data-12: fixed-version artifacts accept extra unknown fields, converge across differing import timestamps, and support explicit remote replace', async t => {
  const a = fixture(t, 'project-shared');
  const b = fixture(t, 'project-shared');
  const bLater = { ...b.options, now: () => '2026-10-05T12:34:56.000Z' };
  const bOwnerLater = new ArtifactsModule({ db: b.db as ArtifactsSqliteDatabase, ...bLater });

  // Two devices independently import the same deterministic artifact & content at different timestamps.
  await a.publish(1, { title: 'Shared', text: 'Identical bytes' });
  await keepLibraryVersion(b.home, bOwnerLater, {
    project_id: 'project-shared', artifact_id: 'artifact', version: 1, actor_id: 'user-alice',
    artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2', schema_version: 1,
    origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report', media_type: 'application/json',
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4', binding_signature: 'publisher-binding' },
    payload: { title: 'Shared', text: 'Identical bytes' },
  });
  const payloadA = a.replication.read('artifact')!;
  b.replication.apply(payloadA);
  assert.deepEqual(b.replication.read('artifact'), payloadA, 'same deterministic artifact imported at different times converges cleanly');

  // Extra unknown fields on bundle, identity, and versions pass splitFixedVersionBundle and round-trip via mergeFixedVersionExtras.
  const extended = {
    ...payloadA,
    futureBundle: 'v2',
    identity: { ...payloadA.identity, futureIdentity: 7 },
    versions: payloadA.versions.map(v => ({ ...v, futureVersion: { tag: 'next' } })),
  };
  const split = splitFixedVersionBundle(extended, b.context, true);
  assert.deepEqual(split.extras, { bundle: { futureBundle: 'v2' }, identity: { futureIdentity: 7 }, versions: { '1': { futureVersion: { tag: 'next' } } } });
  assert.deepEqual(mergeFixedVersionExtras(split.bundle, split.extras), extended);
  b.replication.apply(extended);

  // Attached sync content codec tolerates extra unknown keys on the attachment envelope & body reference objects. A 成果库 line travels as
  // format 2, each version's kept body its attachment; a device that does not keep the body yet reads it from the attachment.
  const big = fixture(t, 'project-shared'), receiver = fixture(t, 'project-shared');
  await big.publish(1, { title: 'Big', text: 'x'.repeat(70_000) });
  const bigKey = JSON.stringify(['project-shared', 'artifact', 'artifact']);
  const codec = createArtifactSyncContent('space-alice', { authorize: () => {}, bodies: bodiesOf(big.home) });
  const encoded = await codec.encodeAsync!(bigKey, { project: { id: 'project-shared', title: 'P' }, artifact: big.replication.read('artifact')! });
  assert.equal(encoded.blobs.length, 1);
  const wireWithExtras = structuredClone(encoded.value as { project: Record<string, unknown>; artifact: { format: number; versions: Array<{ payload: { body: Record<string, unknown>; file: null; extraEnvelope?: boolean } }> } });
  assert.equal(wireWithExtras.artifact.format, 2);
  wireWithExtras.artifact.versions[0]!.payload.extraEnvelope = true;
  wireWithExtras.artifact.versions[0]!.payload.body.extraRef = 'ok';
  const receiving = createArtifactSyncContent('space-alice', { authorize: () => {}, bodies: bodiesOf(receiver.home) });
  const decoded = await receiving.decode(bigKey, wireWithExtras, async ref => encoded.blobs.find(b => b.digest === ref.digest)!.bytes) as { artifact: PortableArtifact };
  // Decoded, the line is in the stored encoding again: rows that reference the bodies, now kept by the receiving device.
  assert.equal(decoded.artifact.format, 1);
  assert.deepEqual(decoded.artifact.versions.map(version => version.payload), [null]);
  assert.equal(openAssetBlobStore(receiver.home).record(decoded.artifact.versions[0]!.content_ref!)?.local, true);

  // Conflicting content at the same version still refuses apply(), while explicit replace() ("use remote") converges atomically.
  const conflictA = fixture(t, 'project-shared');
  const conflictB = fixture(t, 'project-shared');
  await conflictA.publish(1, { title: 'Remote v1' });
  await conflictA.publish(2, { title: 'Remote v2' });
  await conflictB.publish(1, { title: 'Local divergent v1' });
  const remoteBundle = conflictA.replication.read('artifact')!;
  assert.throws(() => conflictB.replication.apply(remoteBundle), { code: "artifacts.artifact.version_conflict", kind: "invalid", text_key: "workbench.artifacts.error.version-conflict", details: { artifact_id: "artifact", version: 1 } });
  conflictB.replication.replace(remoteBundle);
  assert.deepEqual(conflictB.replication.read('artifact'), remoteBundle);
  assert.equal(conflictB.owner.query.listArtifactVersions('project-shared', 'artifact').length, 2);
});

test('two devices that keep the same file in the 成果库 name the same body, converge through sync and download nothing; another file is held apart', async t => {
  const projectId = 'project-shared', key = JSON.stringify([projectId, 'artifact', 'artifact']);
  // One device: its library, its Home's asset store, and the 成果库's sync codec over that store.
  const device = async (now: () => string) => {
    const f = fixture(t, projectId, now), home = await mkdtemp(join(tmpdir(), 'molis-library-sync-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const store = openAssetBlobStore(home), codec = createArtifactSyncContent('space-alice', { authorize: () => {}, bodies: bodiesOf(home) });
    // A writer of library-kept versions names the version by what it is, so the same file is the same version UUID on every device.
    const keep = async (payload: unknown, version_uuid: string) => {
      const body = libraryBodyOf({ project_id: projectId, version_uuid, artifact_id: 'artifact' }, payload);
      await store.put(body.asset);
      return f.owner.commands.registerVersion({ project_id: projectId, artifact_id: 'artifact', version: 1, version_uuid, actor_id: 'user-alice',
        artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2', schema_version: 1, origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report',
        media_type: 'application/json', producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4', binding_signature: 'publisher-binding' }, content: body.content }).artifact;
    };
    return { ...f, store, codec, keep };
  };
  const a = await device(() => '2026-09-30T00:00:00.000Z'), b = await device(() => '2026-10-01T00:00:00.000Z'), c = await device(() => '2026-10-02T00:00:00.000Z');
  const same = randomUUID(), file = { title: 'Shared', text: 'Identical bytes' };
  const [onA, onB] = [await a.keep(file, same), await b.keep(file, same)];
  assert.equal(onA.content_ref, libraryBodyUuid(projectId, same));
  assert.equal(onB.content_ref, onA.content_ref, 'both devices derive the same body name');
  const snapshot = a.replication.read('artifact')!;
  const wire = await a.codec.encodeAsync!(key, { project: { id: projectId, title: 'P' }, artifact: snapshot });
  assert.equal(wire.blobs.length, 1);
  const served = async (ref: { digest: string }) => wire.blobs.find(blob => blob.digest === ref.digest)!.bytes;
  const onArrival = await b.codec.decode(key, wire.value, async () => assert.fail('the body B already keeps is not downloaded')) as { artifact: PortableArtifact };
  b.replication.apply(onArrival.artifact);
  b.replication.apply(onArrival.artifact);
  assert.deepEqual(b.replication.read('artifact'), snapshot, 'the same version kept on two dates is one version');

  // Another file under the same version is a version of its own: its body is kept on arrival, ready for the person's choice, and the row
  // conflicts until they choose the remote one.
  const other = await c.keep({ title: 'Changed' }, randomUUID());
  const arrived = await c.codec.decode(key, wire.value, served) as { artifact: PortableArtifact };
  assert.equal(c.store.record(onA.content_ref!)?.local, true);
  assert.throws(() => c.replication.apply(arrived.artifact), { code: 'artifacts.artifact.version_conflict' });
  assert.deepEqual(c.replication.read('artifact')!.versions.map(version => version.content_ref), [other.content_ref]);
  c.replication.replace(arrived.artifact);
  assert.deepEqual(c.replication.read('artifact')!.versions.map(version => version.version_uuid), [same]);
});

test('the library journal carries a library-kept reference and still refuses every other reference', t => {
  const a = fixture(t), b = fixture(t), version_uuid = randomUUID();
  const body = libraryBodyOf({ project_id: 'project-shared', version_uuid, artifact_id: 'artifact' }, { title: 'Kept', text: 'Body' });
  const register = (artifact_id: string, content: Parameters<typeof a.owner.commands.registerVersion>[0]['content'], uuid?: string) => a.owner.commands.registerVersion({
    project_id: 'project-shared', artifact_id, version: 1, ...(uuid ? { version_uuid: uuid } : {}), actor_id: 'user-alice', artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2',
    schema_version: 1, origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report', media_type: 'application/json',
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4', binding_signature: 'publisher-binding' }, content });
  register('artifact', body.content, version_uuid);
  const snapshot = a.replication.read('artifact')!;
  assert.deepEqual(snapshot.versions.map(version => [version.content_kind, version.content_ref, version.payload]), [['reference', body.content.content_ref, null]]);
  b.replication.apply(snapshot);
  assert.deepEqual(b.replication.read('artifact'), snapshot);
  for (const [what, change] of [
    ['an owner-kept reference', { content_ref: version_uuid }],
    ['the body of the same version in another project', { content_ref: libraryBodyUuid('project-elsewhere', version_uuid) }],
    ['the body carried inline as well', { payload: { title: 'Kept', text: 'Body' } }],
    ['a digest not written as the 成果库 writes one', { content_digest: snapshot.versions[0]!.content_digest.toUpperCase() }],
    ['no size', { size_bytes: 0 }],
  ] as const) {
    const candidate = structuredClone(snapshot);
    Object.assign(candidate.versions[0]!, change);
    assert.throws(() => splitFixedVersionBundle(candidate, b.context, true), { code: 'artifacts.sync_invalid' }, what);
  }
  // The placeholder a restored bundle registers for content it did not bring keeps its rule: its line does not travel.
  register('restored', { kind: 'reference', content_ref: 'unavailable://restored', digest: body.content.digest, size_bytes: body.content.size_bytes, available: false });
  assert.throws(() => a.replication.read('restored'), { code: 'artifacts.sync_invalid' });
});

test('PR-27 / P0-26: decode rechecks local presence under the line lock, pushes after put, and rolls back only assets staged by this call on revocation (PCSYNC-18)', async t => {
  const sender = fixture(t), receiver = fixture(t);
  const { artifact: published } = await sender.publish(1, { title: 'Locked', text: 'Bytes' });
  const key = JSON.stringify(['project-shared', 'artifact', 'artifact']);
  const wire = await createArtifactSyncContent('space-alice', { authorize: () => {}, bodies: bodiesOf(sender.home) }).encodeAsync!(key, {
    project: { id: 'project-shared', title: 'Board' }, artifact: sender.replication.read('artifact')!,
  });
  const served = async (ref: { digest: string; size: number }) => wire.blobs.find(blob => blob.digest === ref.digest && blob.size === ref.size)!.bytes;
  const targetAssets = bodiesOf(receiver.home);

  // (1) Revocation after put completes (before the row exists): rollback releases only what this call staged (S-126 PCSYNC-18).
  let revoked = false;
  const releasedAfterRevoke: string[][] = [];
  const codecRevoke = createArtifactSyncContent('space-alice', {
    authorize: () => { if (revoked) throw new Error('REVOKED'); },
    bodies: {
      record: uuid => targetAssets.record(uuid),
      stream: uuid => targetAssets.stream(uuid),
      put: async (input, write) => { await targetAssets.put(input, write); revoked = true; },
      release: uuids => { releasedAfterRevoke.push([...uuids]); targetAssets.release(uuids); },
    },
  });
  await assert.rejects(() => codecRevoke.decode!(key, wire.value, served), /REVOKED/);
  assert.deepEqual(releasedAfterRevoke, [[published.content_ref!]], 'PCSYNC-18: revocation rolls back uncommitted blobs staged by this call');
  assert.equal(Boolean(targetAssets.record(published.content_ref!)?.local), false);

  // (2) Non-revocation failure on put: an asset that never completed put is NOT released, and already-local asset under lock is skipped.
  const other = fixture(t);
  const otherAssets = bodiesOf(other.home);
  const releasedOnDiskFail: string[][] = [];
  const putCalls: string[] = [];
  const codecDiskFail = createArtifactSyncContent('space-alice', {
    authorize: () => {},
    bodies: {
      record: uuid => otherAssets.record(uuid),
      stream: uuid => otherAssets.stream(uuid),
      put: async (input) => { putCalls.push(input.asset_uuid); throw new Error('DISK_FULL'); },
      release: uuids => { releasedOnDiskFail.push([...uuids]); otherAssets.release(uuids); },
    },
  });
  await assert.rejects(() => codecDiskFail.decode!(key, wire.value, served), /DISK_FULL/);
  assert.deepEqual(putCalls, [published.content_ref!]);
  assert.deepEqual(releasedOnDiskFail, [], 'failed put must not release an asset this call did not persist');

  // (3) Already-local asset discovered under withLibraryLine lock skips put and release.
  const third = fixture(t);
  const thirdAssets = bodiesOf(third.home);
  let raceInjected = false;
  const thirdPuts: string[] = [];
  const thirdReleased: string[][] = [];
  const codecRace = createArtifactSyncContent('space-alice', {
    authorize: () => {},
    bodies: {
      record: uuid => thirdAssets.record(uuid),
      stream: uuid => thirdAssets.stream(uuid),
      put: async input => { thirdPuts.push(input.asset_uuid); },
      release: uuids => { thirdReleased.push([...uuids]); },
    },
  });
  await codecRace.decode!(key, wire.value, async ref => {
    const bytes = await served(ref);
    if (!raceInjected) {
      raceInjected = true;
      await thirdAssets.put({
        asset_uuid: published.content_ref!, owner: ARTIFACTS_PLUGIN_ID, partition_id: 'project-shared',
        object_id: 'artifact', media_type: 'application/json', content: bytes,
      }, { beforeEffect: () => {} });
    }
    return bytes;
  });
  assert.deepEqual(thirdPuts, [], 'asset committed before entering line lock must not be overwritten');
  assert.deepEqual(thirdReleased, [], 'skipped asset must never be released');
});
