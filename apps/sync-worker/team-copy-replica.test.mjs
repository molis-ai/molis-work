import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { bindPersonalSpaceAuthority, createPersonalSync, executeLocalProjectsCopy, installHostUiText,
  MolisWorkLocalHost, molisWorkHostProjectReference, previewLocalProjectsCopy, projectCopyContent } from '@molis-ai/molis-work-app-local-host';
import { artifactOriginalPath } from '@molis-ai/molis-work-module-artifacts';
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from '@molis-ai/molis-work-storage';
import { openWorker } from '../../scripts/bench-personal-sync/worker.mjs';
import { projectCopyPlugins, readProject, seedLocalProject, verifyProjectContent } from '../../tests/fixtures/project-copy-content.mjs';
import { prepareSyncTestHome } from '../../tests/fixtures/runtime-personal-sync.ts';
import { assertNoPrivateAssets, inspectHome, privateMarkers, seedPrivateAssets } from '../../tests/fixtures/team-private-assets.mjs';
import { assertColdCopy, assertFreshEditorReady, awaitCopyRestore } from '../../tests/fixtures/team-copy-staging.mjs';
import { discussionAuthority } from './fixtures/team-im.mjs';

test('a copied project restores from the compiled Worker to a clean member replica', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-copy-replica-')));
  const close = [], check = () => {};
  const issuer = 'https://auth.example.test';
  const team = teamStorageSpace(issuer, 'work', 'team1');
  const personal = personalStorageSpace(issuer, 'work', 'alice');
  const sourceHome = join(root, 'personal');
  const local = process.env.MOLIS_WORK_SYNC_LOCAL, origin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  delete process.env.MOLIS_WORK_SYNC_ORIGIN;
  t.after(async () => {
    try { for (const release of close.reverse()) await release(); }
    finally {
      if (local === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = local;
      if (origin !== undefined) process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
      rmSync(root, {recursive:true, force:true});
    }
  });
  installHostUiText();
  ensureStorageSpace(sourceHome, personal);
  close.push(bindPersonalSpaceAuthority(sourceHome, personal.spaceId, check));
  const bytes = Buffer.from('portable original'.repeat(4864)), file = join(root, 'release.bin');
  writeFileSync(file, bytes);
  const {project, digest} = await seedLocalProject(sourceHome, file);
  const original = readProject(sourceHome, project, digest);
  const markers = privateMarkers();
  await seedPrivateAssets(sourceHome, project, root, markers);
  const storageLimitBytes = 1024 * 1024;
  const {teamAuth} = discussionAuthority({storageLimitBytes});
  const worker = await openWorker((input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== '/api/v1/users/me') return teamAuth.member(request, Response);
    return Response.json({data:{user:{userId:request.headers.get('Authorization').slice(7), issuer}, session:{applicationId:'work'}}});
  }, issuer, 'work', {teamAuth});
  close.push(worker.close);
  worker.sql.exec(readFileSync(new URL('../../server/migrations/0003_team_memory.sql', import.meta.url), 'utf8'));
  const violations = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const req = new Request(input, init);
    try {
      assertNoPrivateAssets(markers, req.url, 'request URL');
      assertNoPrivateAssets(markers, JSON.stringify([...req.headers]), 'request headers');
      assertNoPrivateAssets(markers, Buffer.from(await req.arrayBuffer()), 'outgoing request');
    } catch (error) { violations.push(error.message); throw error; }
    return worker.request(input, init);
  });

  async function replica(userId) {
    const home = join(root, userId);
    ensureStorageSpace(home, team);
    prepareSyncTestHome(home);
    close.push(bindPersonalSpaceAuthority(home, team.spaceId, check));
    const host = new MolisWorkLocalHost({homeDirectory:home, completeText:null});
    close.push(() => host.close());
    const catalog = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
    const withCatalog = host.configurePersonalPlanning(home, catalog.withCatalog);
    await catalog.warm();
    const lease = {userId, authOrigin:issuer, applicationId:'work', signal:new AbortController().signal,
      assertCurrent:check, accessToken:async () => userId};
    const sync = await createPersonalSync(home, team, lease, withCatalog, check, undefined, undefined, catalog.read, check);
    close.push(() => sync.close());
    return {home, host, catalog, withCatalog, sync};
  }
  await t.test('server refuses a copy exceeding the granted tenant quota', async () => {
    const res = await fetch('https://sync.example.test/v1/team/copy-access', {
      method:'POST',headers:{Authorization:'Bearer alice','X-Molis-Team-Id':team.teamId,'Content-Type':'application/json'},
      body:JSON.stringify({bytes:storageLimitBytes+1,plugins:true}),
    });
    assert.equal(res.status,413);
    assert.equal((await res.json()).error,'SYNC_QUOTA_EXCEEDED');
  });
  const a = await replica('alice'), b = await replica('bob');
  const setup = await a.withCatalog({homeDirectory:a.home}, async catalog => {
    const p = await catalog.createProject({display_name:'Installed editors', actor_id:'alice'});
    for (const plugin_id of projectCopyPlugins) {
      if (!catalog.listProjectPlugins(p.project_id).includes(plugin_id)) {
        await catalog.addProjectPlugin({project_id:p.project_id, plugin_id, actor_id:'alice'});
      }
    }
    return p;
  });
  const reference = molisWorkHostProjectReference({projectId:setup.project_id, databasePath:setup.database_path});
  await a.host.withProject(reference, check, {activatePlugins:true});
  await t.test('first authorized editor snapshot initializes the board without private uploads',
    () => assertFreshEditorReady(a.host, reference, setup));
  await a.host.closeProject(reference);
  const options = {sourceHome, targetHome:a.home, targetSpaceId:team.spaceId, personalSourceSpaceId:personal.spaceId,
    sourceWithCatalog:withMolisWorkProjectCatalog, targetCatalog:a.catalog.read};
  const ctx = {...options, ...projectCopyContent(options), targetWithCatalog:a.withCatalog, actorId:'alice', authorize:check,
    team:{id:team.teamId, sourceSpaceId:personal.spaceId, admit:async (bytes,plugins)=>{
      const response=await fetch('https://sync.example.test/v1/team/copy-access',{method:'POST',headers:{Authorization:'Bearer alice','X-Molis-Team-Id':team.teamId,'Content-Type':'application/json'},body:JSON.stringify({bytes,plugins})});
      assert.equal(response.status,200,await response.clone().text());
      return response.json();
    }}};
  const projectIds = [project.project_id];
  const preview = await previewLocalProjectsCopy(ctx, projectIds);
  assert.deepEqual(preview.missingOwners, []);
  const result = await executeLocalProjectsCopy(ctx, {projectIds, fingerprint:preview.preview.fingerprint, operationId:'copy'});
  const id = result.receipt.plan.projects[0].targetId;
  const row = side => side.withCatalog({homeDirectory:side.home}, c => c.getProject(id));
  await t.test('owner opens forked content and original bytes', async () =>
    verifyProjectContent(readProject(a.home, await row(a), digest), original, bytes, {team:true}));
  const selections = a.sync.status().collections.map(r => r.selection);
  t.diagnostic('Registered team collections: ' + selections.map(r => r.collection_id).join(', '));
  await a.sync.save({spaceId:team.spaceId, revision:0, selections});
  await a.sync.run();
  await b.sync.run();
  for (const side of [a,b]) assert.equal(side.sync.status().error, null);
  await t.test('member receives the new project ID and title', async () => assert.equal((await row(b)).display_name, project.display_name));
  await t.test('cold copy is staged without a private grant or library',()=>assertColdCopy(b.home,id,digest));
  await t.test('member enables the project plugins locally and the pending copy resumes',async()=>{
    const project=await row(b);
    await b.withCatalog({homeDirectory:b.home},async c=>{
      for(const plugin_id of projectCopyPlugins)await c.addProjectPlugin({project_id:id,plugin_id,actor_id:'bob'});
    });
    const ref=molisWorkHostProjectReference({projectId:id,databasePath:project.database_path});
    await b.host.withProject(ref,check,{activatePlugins:true});
    await awaitCopyRestore(b.home,id);
  });
  await t.test('member restores plugin content, versions and links', async () =>
    verifyProjectContent(readProject(b.home, await row(b), digest), original, bytes, {team:true}));
  await t.test('member restores original bytes', () => assert.deepEqual(readFileSync(artifactOriginalPath(b.home, id, digest)), bytes));
  await t.test('ten source markers stay out of both team replicas and the sync service', async () => {
    const memory = await worker.request('https://sync.example.test/v1/team-memory', {headers:{Authorization:'Bearer bob','X-Molis-Team-Id':team.teamId}});
    assert.equal(memory.status, 200);
    assert.deepEqual((await memory.json()).entries, []);
    let visible = false;
    for (const {name} of worker.sql.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
      assert.match(name, /^\w+$/);
      const rows = JSON.stringify(worker.sql.prepare('SELECT * FROM "' + name + '"').all());
      assertNoPrivateAssets(markers, rows, name);
      if (name === 'sync_events') visible = rows.includes(id) && rows.includes(project.display_name);
    }
    assert.ok(visible);
    assert.deepEqual(violations, []);
    for (const side of [a,b]) inspectHome(side.home, (buffer, path) => assertNoPrivateAssets(markers, buffer, path));
    for (const [key, bytes] of worker.storedObjects()) {
      assertNoPrivateAssets(markers, key, 'R2 key');
      assertNoPrivateAssets(markers, Buffer.from(bytes), 'R2 object');
    }
  });
});
