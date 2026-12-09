import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TEAM_ID_HEADER, type TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import { createPersonalSync } from '@molis-ai/molis-work-app-local-host';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { ensureStorageSpace, openBaselineHomeSqlite, personalConfigJournal, personalStorageSpace, teamStorageSpace } from '@molis-ai/molis-work-storage';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { prepareSyncTestHome } from './fixtures/runtime-personal-sync.js';

test('T2 personal configuration writes in a tenant Home never enqueue a private preference', t => {
  const root = mkdtempSync(join(tmpdir(), 'team-queues-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const issuer = 'https://auth.example';
  const journal = personalConfigJournal('person_settings', 'preferences', r => r+'.id');
  const baseline = {version: 1, schema: 'CREATE TABLE preferences(id TEXT PRIMARY KEY);' + journal.schema, upgrades: []};
  for (const space of [teamStorageSpace(issuer, 'work', 'a'), personalStorageSpace(issuer, 'work', 'alice')]) {
    const home = join(root, space.spaceId);
    ensureStorageSpace(home, space);
    const db = openBaselineHomeSqlite(home, 'owner', baseline);
    try {
      db.prepare('INSERT INTO preferences VALUES (?)').run('color');
      assert.equal(db.prepare('SELECT count(*) AS n FROM preferences').get()?.n, 1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM person_settings_replica_changes').get()?.n, space.kind === 'team' ? 0 : 1);
    } finally { db.close(); }
  }
});

test('T2 team catalog retains a local edit during downgrade and fences the owner on revoked seat', async t => {
  const home = mkdtempSync(join(tmpdir(), 'team-catalog-'));
  const before = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  const issuer = 'https://auth.example';
  const team = teamStorageSpace(issuer, 'work', 'engineering');
  ensureStorageSpace(home, team);
  prepareSyncTestHome(home);
  const catalog = await openMolisWorkProjectCatalog({homeDirectory: home});
  let revoked: TeamRevocationCode | undefined;
  const lease = {userId: 'alice', authOrigin: issuer, applicationId: 'work', signal: new AbortController().signal,
    assertCurrent() {}, accessToken: async () => 'test-bearer'};
  let observedReadOnly = false;
  const service = await createPersonalSync(home, team, lease, async (_, op) => op(catalog), () => {},
    async () => { throw new Error('private plugin discovery reached from team'); }, undefined, op => op(catalog),
    code => { revoked = code; }, () => { observedReadOnly = true; });
  t.after(() => {
    service?.close(); catalog.close(); rmSync(home, {recursive: true, force: true});
    if (before === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = before;
  });
  assert.ok(service);
  const project = await catalog.createProject({display_name: 'Design', actor_id: 'alice'});
  const selections = service.status().collections.map(c => c.selection);
  assert.deepEqual(selections.map(s => s.collection_id).sort(), ['guidance', 'projects', 'team_copy', 'team_copy_parts']);
  const projects = selections.find(s => s.collection_id === 'projects')!;
  const policy = {spaceId: team.spaceId, revision: 1, selections: [projects]};
  let readOnly = true, seat = true, seatKnown = true;
  const uploaded: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get(TEAM_ID_HEADER), 'engineering');
    if (!seatKnown) return Response.json({error: 'TEAM_SEAT_UNCONFIRMED'}, {status: 503});
    if (!seat) return Response.json({error: 'TEAM_SEAT_REVOKED'}, {status: 403});
    const path = new URL(String(input)).pathname;
    if (path === '/v1/round') return Response.json({format: 1, policy, readOnly, quota: {usedBytes: 0, limitBytes: 1000000},
      heads: [{namespace: syncNamespace(projects), revision: 0}]});
    if (path === '/v1/changes' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      const rows = body.changes ?? [body];
      for (const row of rows) uploaded.push(row.mutation.value);
      return Response.json(body.changes ? {receipts: rows.map(() => ({accepted: true, revision: 1}))} : {accepted: true, revision: 1});
    }
    if (path === '/v1/quota') return Response.json({usedBytes: 100, limitBytes: 1000000});
    throw new Error('unexpected test request '+path);
  });
  await service.run();
  assert.equal(service.status().error, null);
  assert.equal(service.status().collections.find(c => c.selection.collection_id === 'projects')!.pending, 1);
  assert.deepEqual(uploaded, []);
  observedReadOnly = false;
  seatKnown = false;
  await service.run();
  assert.ok(observedReadOnly);
  assert.equal(revoked, undefined);
  assert.equal(service.status().collections.find(c => c.selection.collection_id === 'projects')!.pending, 1);
  seatKnown = true;
  readOnly = false;
  await service.run();
  assert.equal(uploaded.length, 1);
  assert.equal((uploaded[0] as {project: {id: string}}).project.id, project.project_id);
  seat = false;
  await service.run();
  assert.equal(revoked, 'TEAM_SEAT_REVOKED');
  assert.throws(() => service.status(), /TEAM_SEAT_REVOKED/);
});
