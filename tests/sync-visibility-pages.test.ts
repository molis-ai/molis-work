import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLocalPayloadProtection, createLazyFileSecretStore } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, initializeReplica, readReplicaConflictPage, replicaSchemaSql } from '@molis-ai/molis-work-sync-journal';
import { createSyncDocument } from '@molis-ai/molis-work-plugin-sdk';
import { createAtomicFileDocument } from '@molis-ai/molis-work-storage';

const KEY_UNAVAILABLE = { code: 'storage.local_payload_key_unavailable', text_key: 'workbench.sync-error.key-unavailable' };

test('T6 protected SQLite checks the current key before returning cached rows or totals', t => {
  const home = mkdtempSync(join(tmpdir(), 'protected-sync-page-'));
  const db = new DatabaseSync(join(home, 'owner.db'));
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  db.exec(replicaSchemaSql()); initializeReplica(db);
  const secrets = createLazyFileSecretStore(home), keyRef = 'system:test:sync-page';
  const protection = createLocalPayloadProtection({ authorize() {}, scope: 'test project', keyRef, secrets,
    hasProtectedData: () => Boolean(db.prepare('SELECT 1 FROM replica_conflicts LIMIT 1').get()) });
  let revokeAfterRead = false;
  const guarded = { ...protection, accessRevision() {
    const observed = protection.accessRevision!();
    if (revokeAfterRead) secrets.delete(keyRef);
    return observed;
  } };
  const replica = createSqliteReplica(db, { authorize() {}, protection: guarded, read: () => null, apply() { throw Error('conflict'); } });
  for (let i = 0; i < 112; i++) {
    replica.receive({ key: i === 110 ? '\uE000' : i === 111 ? '😀' : String(i), value: i, base: 0, revision: i + 1, operationId: String(i) });
  }
  const cursor = replica.cursor();
  const first = readReplicaConflictPage(replica)!;
  assert.equal(first.decisionCount, 112);
  const original = secrets.get(keyRef)!;
  const fullRead = t.mock.method(replica, 'conflicts', () => { throw Error('unexpected full scan on a warm page'); });
  const tail = readReplicaConflictPage(replica, first.nextConflict!)!.conflicts;
  assert.equal(tail.length, 12);
  assert.deepEqual(tail.slice(-2).map(row => row.key), ['😀', '\uE000']);
  secrets.delete(keyRef);
  assert.throws(() => readReplicaConflictPage(replica, first.nextConflict!), KEY_UNAVAILABLE);
  assert.throws(() => readReplicaConflictPage(replica), KEY_UNAVAILABLE);
  assert.equal(replica.cursor(), cursor);
  secrets.put(keyRef, original);
  assert.equal(readReplicaConflictPage(replica, first.nextConflict!)!.decisionCount, 112);
  revokeAfterRead = true;
  assert.throws(() => readReplicaConflictPage(replica, first.nextConflict!), KEY_UNAVAILABLE);
  assert.equal(fullRead.mock.callCount(), 0);
});

test('T6 an SDK document rebuilds only on data or visibility changes, including value-only revocation', t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-document-scope-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let permissions = 0, checks = 0;
  const document = createSyncDocument({ spaceId: 'personal', authorize() {}, visibilityRevision: () => String(permissions),
    storage: createAtomicFileDocument(join(home, 'items.json'), () => {}), initial: () => ({}), validate: () => ({}),
    observe: () => new Map(), read: () => null, apply() { throw Error('conflict'); },
    authorizeKey(_data, _key, value) {
      checks++;
      if (permissions && value === 'hidden') throw Object.assign(Error('revoked'), { kind: 'forbidden' });
    } });
  for (let i = 0; i < 209; i++) document.replica.receive({
    key: String(i).padStart(3, '0'), operationId: String(i), revision: i + 1, base: 0, value: i % 4 ? 'public' : 'hidden',
  });
  const cursor = document.replica.cursor(), initial = readReplicaConflictPage(document.replica)!;
  assert.equal(initial.decisionCount, 209);
  checks = 0;
  assert.equal(readReplicaConflictPage(document.replica, initial.nextConflict!)!.conflicts.length, 100);
  assert.equal(checks, 0);
  permissions++;
  const fresh = readReplicaConflictPage(document.replica, initial.nextConflict!)!;
  const remaining = readReplicaConflictPage(document.replica, fresh.nextConflict!)!;
  assert.equal(document.replica.cursor(), cursor);
  assert.equal(fresh.restarted, true);
  assert.deepEqual([fresh.decisionCount, fresh.waitingCount, fresh.conflicts.length, remaining.conflicts.length, remaining.nextConflict], [156, 0, 100, 56, null]);
  assert.ok([...fresh.conflicts, ...remaining.conflicts].every(row => Number(row.key) % 4));
});

test('T6 versioned Runtime SQLite owner renews visibility without a journal write or a warm GET database open', async t => {
  const { stdout } = await promisify(execFile)(process.execPath, ['tests/fixtures/sync-visibility-poll.mjs']);
  const row = JSON.parse(stdout);
  assert.deepEqual(row.opens, [0, 0]);
  assert.deepEqual(row.counts, [220, 165]);
  assert.equal(row.fullReadsOnWarmPages, 0);
  t.diagnostic(stdout.trim());
});
