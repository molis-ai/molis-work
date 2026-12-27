import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonalSync, createWebCatalogAccess, ProjectDeletionService } from '@molis-ai/molis-work-app-local-host/testing';
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { personalSyncFixture } from './fixtures/personal-sync-coordinator.js';

// 110-2 ③: a partition's enablement records are metadata beside its catalog record. With only the catalog selected they stay pending
// here, and a recycle or restore received from another device must still apply (PCSYNC-OPT-14 on the real Worker).
test('a received recycle and restore apply while the enablement list is not selected', async t => {
  const f = personalSyncFixture(t);
  const local = process.env.MOLIS_WORK_SYNC_LOCAL; process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  t.after(() => { if (local === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = local; });
  t.mock.method(globalThis, 'fetch', f.transport);
  const owner = f.space.ownerUserId!;
  const project = await withMolisWorkProjectCatalog({ homeDirectory: f.homes[0]! }, c => c.createProject({ display_name: 'Catalog only', actor_id: owner }));
  const check = () => {};
  const lease = { userId: owner, applicationId: 'work', authOrigin: 'http://127.0.0.1:8787', signal: new AbortController().signal, assertCurrent: check, accessToken: async () => 'token' };
  const pair = await Promise.all(f.homes.map(async home => {
    const access = createWebCatalogAccess(home, openMolisWorkProjectCatalog); await access.warm();
    const deletion = new ProjectDeletionService(access.withCatalog, { isPanelAlive: () => false, isProjectBusy: () => false, async releaseProject() {} });
    const sync = (await createPersonalSync(home, f.space, lease, access.withCatalog, check, undefined, deletion, access.read))!;
    return { home, access, deletion, sync };
  }));
  t.after(async () => { for (const item of pair) { item.sync.close(); await item.access.close(); } });
  const [a, b] = pair as [typeof pair[number], typeof pair[number]];
  const catalog = a.sync.status().collections.find(c => c.selection.plugin_uuid === 'io.molis.work.module.projects.v1' && c.selection.collection_id === 'projects')!.selection;
  const errors = () => pair.map(item => item.sync.status().error);
  const recycled = (item: typeof a) => item.access.withCatalog({ homeDirectory: item.home }, c => c.recycle.isRecycled(project.project_id));
  await a.sync.save({ ...a.sync.policy(), selections: [catalog] }); await a.sync.run(); await b.sync.run();
  assert.deepEqual(errors(), [null, null]);

  await a.deletion.changeRecycled(a.home, { project_id: project.project_id, recycled: true, actor_id: owner, operation_id: 'recycle-a' }, check);
  await a.sync.run(); await b.sync.run();
  assert.deepEqual(errors(), [null, null]);
  assert.equal(await recycled(b), true);

  await b.deletion.changeRecycled(b.home, { project_id: project.project_id, recycled: false, actor_id: owner, operation_id: 'restore-b' }, check);
  await b.sync.run(); await a.sync.run();
  assert.deepEqual(errors(), [null, null]);
  assert.equal(await recycled(a), false);

  // The other direction: the device that made the partition (its own enablement records pending) takes a recycle from the other one.
  await b.deletion.changeRecycled(b.home, { project_id: project.project_id, recycled: true, actor_id: owner, operation_id: 'recycle-b' }, check);
  await b.sync.run(); await a.sync.run();
  assert.deepEqual(errors(), [null, null]);
  assert.equal(await recycled(a), true);
});
