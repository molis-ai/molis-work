import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { PluginHostExecutor, molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {executeLocalProjectsCopy,handleProjectRecycleHttp,listCopyableLocalProjects,previewLocalProjectsCopy,ProjectDeletionService,type LocalProjectsCopyContext} from '@molis-ai/molis-work-app-local-host/testing';

test('PCSYNC-OPT-15 foundation: copies project structure offline, rejects account changes, and replays without touching source files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'molis-opt15-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localHome = join(root, 'local'), personalHome = join(root, 'personal');
  ensureStorageSpace(localHome);
  const personal = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(personalHome, personal);

  const longTitle = '本地项目一 '.repeat(40).trimEnd() + '末尾';
  const p1 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: longTitle, actor_id: 'local-user' }));
  const p2 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: '本地项目二', actor_id: 'local-user' }));
  const p3 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: '未选项目三', actor_id: 'local-user' }));
  const sourceSnapshot1 = readFileSync(p1.database_path);
  const sourceSnapshot2 = readFileSync(p2.database_path);

  let active = true;
  const ctx = {
    sourceHome: localHome,
    targetHome: personalHome,
    targetSpaceId: personal.spaceId,
    actorId: 'alice',
    sourceWithCatalog: withMolisWorkProjectCatalog,
    targetWithCatalog: withMolisWorkProjectCatalog,
    authorize() { if (!active) throw new Error('ACCOUNT_SWITCHED'); },
  };

  const listed = await listCopyableLocalProjects(localHome, withMolisWorkProjectCatalog, ctx.authorize);
  assert.deepEqual(listed.map(p => p.project_id).sort(), [p1.project_id, p2.project_id, p3.project_id].sort());

  const preview = await previewLocalProjectsCopy(ctx, [p1.project_id, p2.project_id]);
  assert.equal(preview.targetSpaceId, personal.spaceId);
  assert.equal(preview.projects.length, 2);
  assert.equal(preview.preview.assetCount, 2);
  assert.ok(preview.preview.savedBytes > 0);
  assert.deepEqual(preview.preview.blockers, []);

  // Account switch rejects stale copy execution before touching target
  active = false;
  await assert.rejects(() => executeLocalProjectsCopy(ctx, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' }), /ACCOUNT_SWITCHED/);
  active = true;

  // Execute offline (no network/sync service needed)
  const first = await executeLocalProjectsCopy(ctx, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' });
  assert.equal(first.status, 'local_ready_pending_sync');
  assert.equal(first.receipt.state, 'complete');
  assert.equal(first.receipt.plan.projects.length, 2);
  for (const mapping of first.receipt.plan.projects) {
    assert.notEqual(mapping.targetId, mapping.sourceId, 'copied projects receive independent target identities');
  }

  // S-122: a completed copy can be replayed even if the source project is no longer available.
  const replay = await executeLocalProjectsCopy({
    ...ctx, sourceWithCatalog: () => assert.fail('a completed copy must not reopen the source catalog'),
  }, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' });
  assert.deepEqual(replay.receipt, first.receipt);

  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const targetProjects = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(targetProjects.length, 2, 'only the two selected projects were published; retry created no duplicates');
    assert.deepEqual(targetProjects.map(p => p.display_name).sort(), [longTitle, '本地项目二'].sort());
  });

  // Original local projects and their database bytes remain untouched
  assert.deepEqual(readFileSync(p1.database_path), sourceSnapshot1);
  assert.deepEqual(readFileSync(p2.database_path), sourceSnapshot2);
});

test('PCSYNC-OPT-15 S-122: atomic hidden staging never exposes partial copies, reconciles exact plugin list, and recovers on retry', async t => {
  const root = mkdtempSync(join(tmpdir(), 'molis-opt15-atomic-stage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localHome = join(root, 'local');
  const personalHome = join(root, 'personal');
  ensureStorageSpace(localHome);
  const personal = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(personalHome, personal);

  // Create a local project, remove the default-enabled plugin (`schedule`), and add an optional plugin (`goals`).
  const sourceProject = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, async c => {
    const p = await c.createProject({ display_name: '精确插件清单项目', actor_id: 'local-user' });
    c.removeProjectPlugin({ project_id: p.project_id, plugin_id: builtinPluginUuid('schedule'), actor_id: 'local-user' });
    c.addProjectPlugin({ project_id: p.project_id, plugin_id: builtinPluginUuid('goals'), actor_id: 'local-user' });
    c.setPartitionPluginDisabled(p.project_id, builtinPluginUuid('goals'), 'local-user', true);
    return p;
  });
  const expectedPlugins = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.listProjectPlugins(sourceProject.project_id));
  assert.equal(expectedPlugins.includes(builtinPluginUuid('schedule')), false);
  assert.equal(expectedPlugins.includes(builtinPluginUuid('goals')), true);

  let failOnce = true;
  const ctx: LocalProjectsCopyContext = {
    sourceHome: localHome,
    targetHome: personalHome,
    targetSpaceId: personal.spaceId,
    actorId: 'alice',
    sourceWithCatalog: withMolisWorkProjectCatalog,
    targetWithCatalog: withMolisWorkProjectCatalog,
    async extraSources() {
      const owner = {
        kinds: Object.freeze(['fb185d28-6996-4d55-9447-a661a2655d5f:item']),
        read: () => null,
        snapshot: (projectId: string) => [{ key: JSON.stringify([projectId, 'item']), value: { ok: true } }],
        references: () => [],
        fork: (asset: { key: string; value: unknown }, identity: { targetProjectId: string }) => ({ key: JSON.stringify([identity.targetProjectId, 'item']), value: asset.value }),
        apply() {
          if (failOnce) {
            failOnce = false;
            throw new Error('INTERRUPTED_DURING_STAGE');
          }
        },
      };
      return { sources: [{ ownerId: 'fb185d28-6996-4d55-9447-a661a2655d5f', owner }], close() {} };
    },
    extraTarget(ownerId: string) {
      if (ownerId !== 'fb185d28-6996-4d55-9447-a661a2655d5f') return null;
      return {
        owner: {
          kinds: Object.freeze(['fb185d28-6996-4d55-9447-a661a2655d5f:item']),
          read: () => null,
          snapshot: () => [],
          references: () => [],
          fork: (asset: { key: string; value: unknown }) => asset,
          apply() {
            if (failOnce) {
              failOnce = false;
              throw new Error('INTERRUPTED_DURING_STAGE');
            }
          },
        },
        close() {},
      };
    },
    authorize() {},
  };

  const preview = await previewLocalProjectsCopy(ctx, [sourceProject.project_id]);
  // First attempt fails after staging: staged target project MUST remain hidden (never in listProjects()).
  await assert.rejects(
    () => executeLocalProjectsCopy(ctx, { projectIds: [sourceProject.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-atomic-stage' }),
    /INTERRUPTED_DURING_STAGE/,
  );
  let stagedTargetId = '';
  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const visible = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(visible.length, 0, 'S-122 interrupted copy never exposes a partial project in listProjects()');
    const recycled = c.recycle.list();
    assert.equal(recycled.length, 1, 'staged project stays hidden in recycle state');
    stagedTargetId = recycled[0]!.project_id;
  });

  // P2-7: interrupted hidden staged copy must NOT appear in GET /api/settings/projects/recycle
  // and must be rejected on GET/POST /api/settings/projects/:id/recycle and changeRecycled with 409 actions.conflict.
  const recyclePorts = { isPanelAlive: () => false, isProjectBusy: () => false, async releaseProject() {} };
  const recycleServer = createServer((req, res) => {
    void handleProjectRecycleHttp(req, res, new URL(req.url!, 'http://127.0.0.1'), personalHome, withMolisWorkProjectCatalog, recyclePorts)
      .then(handled => { if (!handled) { res.statusCode = 404; res.end(); } });
  });
  await new Promise<void>(resolve => recycleServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => recycleServer.close(() => resolve())));
  const recycleOrigin = `http://127.0.0.1:${(recycleServer.address() as { port: number }).port}`;

  const listWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/recycle`);
  assert.equal(listWhileStaged.status, 200);
  assert.deepEqual((await listWhileStaged.json()).items, [], 'P2-7: recycle bin list omits unfinished staged copy projects');

  const inspectWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/${encodeURIComponent(stagedTargetId)}/recycle`);
  assert.equal(inspectWhileStaged.status, 409);
  assert.equal((await inspectWhileStaged.json()).code, 'actions.conflict');

  const restoreWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/${encodeURIComponent(stagedTargetId)}/recycle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recycled: false, operation_id: 'manual-premature-restore' }),
  });
  assert.equal(restoreWhileStaged.status, 409);
  assert.equal((await restoreWhileStaged.json()).code, 'actions.conflict');

  await assert.rejects(
    new ProjectDeletionService(withMolisWorkProjectCatalog, recyclePorts).changeRecycled(personalHome, {
      project_id: stagedTargetId, actor_id: 'alice', operation_id: 'direct-premature-restore', recycled: false,
    }, () => {}),
    { code: 'actions.conflict' },
  );

  // Idempotent retry completes, reconciles exact plugin membership, and publishes atomically.
  const finished = await executeLocalProjectsCopy(ctx, { projectIds: [sourceProject.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-atomic-stage' });
  assert.equal(finished.receipt.state, 'complete');
  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const visible = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(visible.length, 1);
    const copiedId = visible[0]!.project_id;
    assert.deepEqual(c.listProjectPlugins(copiedId), expectedPlugins, 'copied project matches source plugins exactly without excess defaults');
    assert.deepEqual(c.disabledPartitionPlugins(copiedId), [builtinPluginUuid("goals")]);
  });

  // Once published, the copied project is visible in the recycle settings endpoint normally.
  const listAfterPublish = await fetch(`${recycleOrigin}/api/settings/projects/recycle`);
  assert.equal(listAfterPublish.status, 200);
  const afterItems = (await listAfterPublish.json()).items as Array<{ project_id: string; recycled: boolean }>;
  assert.ok(afterItems.some(item => item.project_id === stagedTargetId && item.recycled === false));
});

test("PCSYNC-OPT-15 projects keep plugin membership and switches when copied across spaces", async t => {
  const root = mkdtempSync(join(tmpdir(), "molis-copy-off-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourceHome = join(root, "local"), targetHome = join(root, "personal");
  ensureStorageSpace(sourceHome);
  const personal = personalStorageSpace("https://auth.example.test", "work", "alice");
  ensureStorageSpace(targetHome, personal);
  const source = await withMolisWorkProjectCatalog({ homeDirectory: sourceHome }, async catalog => {
    const project = await catalog.createProject({ display_name: "本机  新项目 📝", actor_id: "local-user" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "local-user" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("todo"), actor_id: "local-user" });
    return project;
  });
  const select = [source.project_id];
  const ctx = { sourceHome, targetHome, targetSpaceId: personal.spaceId, actorId: "alice",
    sourceWithCatalog: withMolisWorkProjectCatalog, targetWithCatalog: withMolisWorkProjectCatalog, authorize() {} };
  const previous = await previewLocalProjectsCopy(ctx, select);
  const goals = builtinPluginUuid("goals"), schedule = builtinPluginUuid("schedule");
  const read = (homeDirectory: string, id: string) => withMolisWorkProjectCatalog({ homeDirectory }, catalog => ({
    members: catalog.listProjectPlugins(id), enabled: catalog.enabledPartitionPlugins(id), disabled: catalog.disabledPartitionPlugins(id),
  }));
  await withMolisWorkProjectCatalog({ homeDirectory: sourceHome }, catalog => {
    for (const plugin of [goals, schedule]) assert.equal(catalog.setPartitionPluginDisabled(source.project_id, plugin, "local-user", true), true);
  });
  const initial = await read(sourceHome, source.project_id);
  assert.deepEqual(initial.disabled, [goals, schedule].sort());
  const preview = await previewLocalProjectsCopy(ctx, select);
  const request = { projectIds: select, fingerprint: preview.preview.fingerprint, operationId: "remember-switches" };
  assert.notEqual(previous.preview.fingerprint, request.fingerprint);
  await assert.rejects(executeLocalProjectsCopy(ctx, { ...request, fingerprint: previous.preview.fingerprint }), { code: "placement.copy_stale" });
  await withMolisWorkProjectCatalog({ homeDirectory: targetHome }, catalog => {
    assert.deepEqual(catalog.listProjects(), []);
    assert.deepEqual(catalog.recycle.list(), []);
  });
  const copied = await executeLocalProjectsCopy(ctx, request);
  const targetId = copied.receipt.plan.projects[0]!.targetId;
  const actual = await read(targetHome, targetId);
  const project = await withMolisWorkProjectCatalog({ homeDirectory: targetHome }, catalog => catalog.getProject(targetId));
  await t.test("opening the copy activates only plugins that were on", async t => {
    const starts: string[] = [];
    const start = PluginHostExecutor.prototype.start;
    t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<typeof start>) {
      starts.push(args[0].manifest.plugin_uuid);
      return start.apply(this, args);
    });
    const { host, request } = await serveHomeRuntime(t, { homeDirectory: targetHome });
    const page = await request(`/projects/${targetId}/`);
    assert.equal(page.status, 200, await page.clone().text());
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: targetId });
    const states = () => host.withProject(reference, async runtime => Promise.all([goals, schedule, builtinPluginUuid("todo")].map(async id => {
      const platform = await runningPluginPlatform(runtime.store, targetId, id);
      const state = platform?.supervisor.state(id);
      return state?.code ?? state?.status;
    })));
    assert.deepEqual(await states(), ["plugin.revoked", "plugin.revoked", "running"]);
    assert.equal(starts.includes(goals) || starts.includes(schedule), false);
    const enable = await request(`/api/settings/projects/${targetId}/plugins`, { method: "POST", body: { plugin_id: schedule } });
    assert.equal(enable.status, 200, await enable.clone().text());
    assert.deepEqual(await states(), ["plugin.revoked", "running", "running"]);
    assert.equal(starts.includes(goals), false);
  });
  assert.deepEqual(actual, initial);
  assert.deepEqual(await read(sourceHome, source.project_id), initial);
});
