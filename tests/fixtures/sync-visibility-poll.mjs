// Count the real Host and Owner DatabaseSync constructors in an isolated process.
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';

const sqlite = createRequire(import.meta.url)('node:sqlite'), Original = sqlite.DatabaseSync;
let opens = 0, scans = 0;
sqlite.DatabaseSync = class extends Original { constructor(...args) { super(...args); opens++; } };
syncBuiltinESMExports();
const home = mkdtempSync(join(tmpdir(), 'sync-scope-poll-'));
process.env.MOLIS_WORK_HOME = home;
process.env.MOLIS_WORK_SYNC_LOCAL = '1';
const { MolisWorkProjectCatalog } = await import('@molis-ai/molis-work-app-local-host');
const { createPersonalSync, createWebCatalogAccess, serveSpaceSync, runtimeSyncRegistration } = await import('@molis-ai/molis-work-app-local-host/testing');
const { bindRuntimeSyncCollection, syncNamespace } = await import('@molis-ai/molis-work-module-sync-replication');
const { personalStorageSpace, ensureStorageSpace } = await import('@molis-ai/molis-work-storage');
const { createSqliteReplica, replicaSchemaSql, initializeReplica } = await import('@molis-ai/molis-work-sync-journal');
const { createPersonalNotesSample } = await import('../../examples/personal-sync-plugin/plugin.ts');
const space = personalStorageSpace('http://127.0.0.1:8787', 'work', 'alice');
ensureStorageSpace(home, space);
const catalog = createWebCatalogAccess(home, options => MolisWorkProjectCatalog.open(options));
const db = new sqlite.DatabaseSync(':memory:');
const fetchLocal = globalThis.fetch;
let generation = 0, service, server, origin = 'http://localhost';
try {
  await catalog.warm();
  await catalog.withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: 'All collections', actor_id: 'alice' }));
  db.exec(replicaSchemaSql()); initializeReplica(db);
  const insert = db.prepare('INSERT INTO replica_conflicts(key,event,reason,waiting) VALUES(?,?,?,0)');
  for (let i = 0; i < 220; i++) {
    const key = String(i).padStart(3, '0');
    insert.run(key, JSON.stringify({ key, value: i % 4 ? 'public' : 'private' }), 'conflict');
  }
  const replica = createSqliteReplica(db, { authorize() {}, statusRevision() {
    return JSON.stringify([db.prepare('SELECT total_changes() AS n').get().n, generation]);
  }, authorizeKey(_key, value) {
    if (generation && value === 'private') throw Object.assign(Error('value revoked'), { kind: 'forbidden' });
  }, read: () => null, apply() {} });
  const conflicts = replica.conflicts;
  replica.conflicts = () => { scans++; return conflicts(); };
  const manifest = createPersonalNotesSample().definition.manifest, installed = {
    plugin_id: manifest.plugin_uuid, install_id: 'fixture', installation_generation: 1, version: manifest.version,
    state: 'running', grants: ['storage:private'],
  };
  const instance = { install_id: installed.install_id, active: () => true, contribution: { sync: [{ collection_id: 'notes', replica }] } };
  const binding = await bindRuntimeSyncCollection({ manifest: () => manifest, enabledPluginIds: () => [manifest.plugin_uuid], activeInstance: () => instance },
    manifest.plugin_uuid, 'notes', { authorize() {}, record: () => installed }, { activeOnly: true });
  assert.ok(binding);
  const registration = runtimeSyncRegistration(home, space.spaceId, [{ projectId: null, binding }], () => {});
  const lease = { accessToken: async () => 'fixture-only', signal: new AbortController().signal, assertCurrent() {},
    userId: 'alice', authOrigin: 'http://127.0.0.1:8787', applicationId: 'work' };
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(url).pathname, '/v1/policy'); assert.equal(init.method, 'PUT');
    return Response.json({ ...JSON.parse(init.body), revision: 1 });
  };
  service = await createPersonalSync(home, space, lease, catalog.withCatalog, lease.assertCurrent, async () => [registration], undefined, catalog.read);
  await service.refreshCatalog();
  const selections = service.status().collections.map(row => row.selection);
  // 110-2: partition enablement syncs as its own projects collection; 111-1: so does publishing; 121-3: so does what the person put on their home; 117-6: so does who the Assistant is to them. The platform rows plus notes are 21.
  assert.equal(selections.length, 21);
  await service.save({ spaceId: space.spaceId, revision: 0, selections });
  const namespace = syncNamespace(registration.selection);
  if (process.env.MOLIS_TEST_SYNC_HTTP === '1') {
    server = createServer((request, response) => serveSpaceSync({ request, response, url: new URL(request.url, origin), local: false, service: async () => service }));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  const get = async (path, query) => {
    const url = new URL(path, origin);
    if (query) url.search = new URLSearchParams(query).toString();
    if (server) {
      const response = await fetchLocal(url);
      assert.equal(response.status, 200);
      return response.json();
    }
    let code, data;
    await serveSpaceSync({ request: { method: 'GET' }, response: { writeHead(n) { code = n; }, end(body) { data = JSON.parse(body); } }, url, local: false, service: async () => service });
    assert.equal(code, 200, JSON.stringify(data));
    return data;
  };
  const info = async () => (await get('/api/sync')).collections.find(row => row.selection.plugin_uuid === manifest.plugin_uuid);
  const page = cursor => get('/api/sync/conflicts', { namespace, after: cursor.key, snapshot: cursor.snapshot, waiting: String(cursor.waiting) });
  const first = await info(), cursor = replica.cursor();
  const warmOpens = [], latencies = [];
  // The settings page polls every five seconds: those seconds pass on the fake clock, so every timer the Host set that falls
  // due within them (an idle handle's close, the page-bus throttle) fires between the polls as it would on the wall clock.
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (let i = 0; i < 2; i++) {
    mock.timers.tick(5000);
    opens = 0;
    const start = performance.now();
    assert.equal((await info()).decisionCount, 220);
    warmOpens.push(opens); latencies.push(performance.now() - start);
  }
  const before = scans;
  assert.equal((await page(first.nextConflict)).conflicts.length, 100);
  const warmScans = scans - before;
  generation++;
  const updated = await info();
  assert.equal(updated.decisionCount, 165);
  const restarted = await page(first.nextConflict), last = await page(restarted.nextConflict);
  assert.equal(restarted.restarted, true);
  assert.deepEqual([restarted.decisionCount, restarted.waitingCount, restarted.conflicts.length, last.conflicts.length, last.nextConflict], [165, 0, 100, 65, null]);
  assert.ok([...updated.conflicts, ...restarted.conflicts, ...last.conflicts].every(row => Number(JSON.parse(row.key)[1]) % 4));
  assert.equal(replica.cursor(), cursor);
  process.stdout.write(JSON.stringify({ selected: selections.length, opens: warmOpens, warmMs: latencies, fullReadsOnWarmPages: warmScans, counts: [first.decisionCount, updated.decisionCount], pagesAfterRevocation: [100, 65] }) + '\n');
} finally {
  mock.timers.reset();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  service?.close(); db.close(); await catalog.close(); sqlite.DatabaseSync = Original; syncBuiltinESMExports();
  rmSync(home, { recursive: true, force: true });
}
