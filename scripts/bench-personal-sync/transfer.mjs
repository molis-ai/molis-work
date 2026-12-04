import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { createSqliteReplica, ensureStorageSpace, initializeReplica, personalStorageSpace, queueReplicaChange, replicaSchemaSql } from '@molis-ai/molis-work-storage';
import { openAccount } from './account.mjs';
import { openWorker } from './worker.mjs';

const scenario = process.argv[2];
assert.ok(['idle', 'write40', 'blob20'].includes(scenario));
const samples = Number(process.env.SAMPLES || 20);
const rtt = Number(process.env.AUTH_RTT_MS || 25);
assert.ok(Number.isSafeInteger(samples) && samples > 0 && Number.isSafeInteger(rtt) && rtt >= 0);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const selection = { plugin_id: '58428a6b-851a-40e2-93d3-8aae2772b3fd', publisher_id: 'example', publisher_signature: 'synthetic-only', collection_id: 'records', schema_version: 1 };

async function measure() {
  const account = await openAccount(rtt);
  const space = personalStorageSpace(account.config.authOrigin, account.config.applicationId, 'alice');
  const cloud = await openWorker(account.workerAuth, account.config.authOrigin, account.config.applicationId);
  const home = mkdtempSync(join(tmpdir(), 'bench-personal-sync-'));
  const db = new DatabaseSync(':memory:');
  let client;
  try {
    ensureStorageSpace(home, space);
    db.exec(replicaSchemaSql() + 'CREATE TABLE records(key TEXT PRIMARY KEY, value TEXT)');
    initializeReplica(db);
    const save = db.prepare('INSERT OR REPLACE INTO records VALUES (?,?)');
    const read = db.prepare('SELECT value FROM records WHERE key=?');
    const replica = createSqliteReplica(db, { authorize() {}, read: key => read.get(key)?.value ?? null, apply: (key, value) => save.run(key, value) });
    const bytes = scenario === 'blob20' ? Buffer.alloc(20_000_000, 97) : null;
    const ref = bytes && { size: bytes.length, digest: sha(bytes) };
    let decoded = 0;
    const content = ref && {
      encode: () => ({ value: ref, blobs: [{ ...ref, bytes }] }),
      async decode(_key, value, download) {
        assert.equal(sha(await download(value)), ref.digest);
        decoded++;
        return ref.digest;
      },
    };
    client = new PersonalSync({ home, spaceId: space.spaceId, endpoint: 'https://sync.example.test', authority: account.authority,
      fetch: cloud.fetch, registrations: [{ selection, title: 'Records', async refresh() {}, async prepare() {}, withReplica: run => run(replica), content }] });
    await client.save({ spaceId: space.spaceId, revision: 0, selections: [selection] });
    await client.run();
    assert.equal(client.status().error, null);
    const writes = scenario === 'write40' ? 40 : scenario === 'blob20' ? 1 : 0;
    for (let i = 0; i < writes; i++) {
      save.run('key-' + i, ref?.digest ?? 'x'.repeat(1022));
      queueReplicaChange(db, 'key-' + i);
    }
    account.calls.length = 0;
    cloud.calls.length = 0;
    const start = performance.now();
    await client.run();
    const ms = performance.now() - start;
    const state = client.status();
    const more = state.error?.includes('本轮仍有内容待同步') && writes === 40;
    if (!more) assert.equal(state.error, null);
    assert.equal(state.progress.pending, 0);
    assert.equal(state.progress.failures, 0);
    assert.equal(replica.cursor(), writes);
    assert.equal(decoded, 0);
    const routes = {};
    let responseBytes = 0;
    for (const call of cloud.calls) {
      responseBytes += call.responseBytes;
      const row = routes[call.route] ??= { requests: 0, d1: 0, r2Gets: 0 };
      row.requests++; row.d1 += call.d1; row.r2Gets += call.r2Gets;
    }
    assert.equal(routes['POST /v1/changes']?.requests ?? 0, Math.ceil(writes / 20));
    const auth = {};
    for (const path of account.calls) auth[path] = (auth[path] ?? 0) + 1;
    const complete = cloud.calls.find(call => call.route === "POST /v1/blobs/complete");
    const uploadMs = complete ? complete.endMs - start : ms;
    const settleStart = performance.now();
    if (more) {
      await client.run();
      assert.equal(client.status().error, null);
    }
    const settleMs = more ? performance.now() - settleStart : 0;
    const settleAuth = account.calls.length - Object.values(auth).reduce((sum, n) => sum + n, 0);
    let downloadMs;
    if (ref) {
      const peerHome = join(home, 'peer');
      ensureStorageSpace(peerHome, space);
      const peerDb = new DatabaseSync(':memory:');
      let peer, restored;
      try {
        peerDb.exec(replicaSchemaSql());
        initializeReplica(peerDb);
        const target = createSqliteReplica(peerDb, { authorize() {}, read: () => restored ?? null,
          apply: (_key, value) => { restored = value; } });
        peer = new PersonalSync({ home: peerHome, spaceId: space.spaceId, endpoint: 'https://sync.example.test',
          authority: account.authority, fetch: cloud.fetch, registrations: [{ selection, title: 'Records',
            async refresh() {}, async prepare() {}, withReplica: run => run(target), content }] });
        const downloadStart = performance.now();
        await peer.run();
        downloadMs = performance.now() - downloadStart;
        assert.equal(peer.status().error, null);
        assert.equal(target.cursor(), 1);
        assert.equal(decoded, 1);
        assert.equal(restored, ref.digest);
        assert.equal(cloud.calls.filter(call => call.route === 'GET /v1/blobs/chunk').length, 5);
      } finally { peer?.close(); peerDb.close(); }
    }
    return { ms, uploadMs, downloadMs, settleMs, settleAuth,
      auth, routes, responseBytes, more: Boolean(more) };
  } finally {
    client?.close(); db.close(); cloud.close(); await account.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const measured = [];
let failures = 0;
for (let i = -1; i < samples; i++) {
  try {
    const result = await measure();
    if (i >= 0) measured.push(result);
  } catch (error) {
    failures++;
    console.error({ scenario, sample: i, error });
  }
}
function percentiles(key) {
  const sorted = measured.map(row => row[key]).sort((a, b) => a - b);
  return [.5, .95].map(p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
}
if (measured.length) {
  const counts = measured.map(({ auth, routes, more, settleAuth }) => ({ auth, routes, more, settleAuth }));
  for (const count of counts) assert.deepEqual(count, counts[0]);
  console.log(JSON.stringify({ scenario, samples: measured.length, failures, rtt, p50p95ms: percentiles("ms"),
    uploadThroughCompleteMs: scenario === "blob20" ? percentiles("uploadMs") : undefined,
    peerDownloadMs: scenario === "blob20" ? percentiles("downloadMs") : undefined,
    settleMs: counts[0].more ? percentiles("settleMs") : undefined,
    responseBytes: [Math.min(...measured.map(row => row.responseBytes)), Math.max(...measured.map(row => row.responseBytes))], ...counts[0] }));
}
if (failures) process.exitCode = 1;
