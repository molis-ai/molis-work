import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { installHostUiText } from '@molis-ai/molis-work-app-local-host';
import { modulesProjectsContract } from '@molis-ai/molis-work-contracts/modules/projects';
import { ProjectRecycle } from '@molis-ai/molis-work-module-projects';
import { GOALS_PLUGIN_ID } from '@molis-ai/molis-work-plugin-goals';
import { PAGES_PLUGIN_ID } from '@molis-ai/molis-work-plugin-pages';
import { TODO_PLUGIN_ID } from '@molis-ai/molis-work-plugin-todo';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { ChromeHarness } from '@molis-ai/molis-work-test-kit/browser';
import { projectPluginRevision } from '@molis-ai/molis-work-test-kit/local-host-http';
import { createMolisWorkWebServer } from '../desktop/launchers/web/server.ts';
import { accountPeer } from '../../tests/fixtures/account-peer.ts';
import { requiredHeadlessTestBrowser } from '../../tests/fixtures/dedicated-headless-browser.ts';
import { completeInstallationLogin } from '../../tests/fixtures/installation-login.ts';
import { prepareSyncTestHome, runtimePersonalSync } from '../../tests/fixtures/runtime-personal-sync.ts';
import { copyLocalProjectInBrowser } from './fixtures/project-copy-browser.mjs';
import {
  projectCopyPlugins as plugins, projectCopyTitle as projectTitle, readProject, seedLocalProject, verifyProjectContent,
} from '../../tests/fixtures/project-copy-content.mjs';
import { cloudFixture } from './testing.mjs';

const actorId = 'alice';
const noop = () => {};

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve('http://127.0.0.1:' + server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function requestHost(origin, initialToken) {
  let cookie = '', token = initialToken, sequence = 0;
  const request = async (path, { method = 'GET', headers, body } = {}) => {
    const response = await fetch(origin + path, {
      method, body, redirect: 'manual',
      headers: {
        Cookie: cookie, Origin: origin, 'content-type': 'application/json',
        'x-molis-work-control-token': token, 'x-molis-work-idempotency-key': 'sync-t03-http-' + (++sequence),
        ...Object.fromEntries(new Headers(headers)),
      },
    });
    if (response.headers.get('set-cookie')?.startsWith('molis-work-session=')) {
      cookie = response.headers.get('set-cookie').split(';')[0];
    }
    return response;
  };
  const json = async (path, body, expectedStatus = 200) => {
    const response = await request(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, expectedStatus, path + ' returned ' + text);
    return JSON.parse(text);
  };
  return { request, json, cookie: () => cookie, setToken(value) { token = value; } };
}

async function openPersonalCopyTarget(http, space, localHome) {
  assert.equal((await http.json('/api/personal/status')).identity, null);
  const login = await http.json('/api/personal/login', {});
  const callback = await completeInstallationLogin(http.request, login.loginUrl, 'alice@example.test');
  assert.equal(callback.status, 200, await callback.text());
  await http.json('/api/personal/space?kind=personal', {});
  assert.equal((await http.json('/api/spaces')).current.spaceId, space.spaceId);
  const personalHome = join(localHome, 'spaces', space.spaceId);
  http.setToken(readFileSync(join(personalHome, 'config/web-control-token'), 'utf8').trim());

  const setup = (await http.json('/api/settings/projects', { display_name: 'Installed tools', user_confirmed: true }, 201)).project;
  for (const plugin_id of plugins) {
    const expected_revision = await projectPluginRevision({ get: path => http.json(path) }, setup.project_id);
    await http.json('/api/settings/projects/' + setup.project_id + '/plugins', { plugin_id, expected_revision });
  }
  const setupPage = await http.request('/projects/' + setup.project_id + '/');
  assert.equal(setupPage.status, 200);
  await setupPage.arrayBuffer();
  return { personalHome, setup };
}

test('SYNC-T03 copy HTTP publishes one complete project after rollback and syncs into a second Home', async t => {
  installHostUiText();
  const root = mkdtempSync(join(tmpdir(), 'sync-t03-'));
  const localHome = join(root, 'device-a'), otherHome = join(root, 'device-b');
  const environment = ['MOLIS_WORK_ACCOUNT_CONFIG', 'MOLIS_WORK_SYNC_ORIGIN', 'MOLIS_WORK_SYNC_LOCAL'];
  const previous = environment.map(name => process.env[name]);
  for (const name of environment) delete process.env[name];
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = '';
  const peer = accountPeer(() => actorId);
  let web, sender, receiver;
  t.after(async () => {
    try {
      if (web) await close(web);
      await receiver?.close();
      await sender?.close();
      await close(peer.server);
    } finally {
      for (const [index, name] of environment.entries()) {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  const authOrigin = await listen(peer.server);
  const space = personalStorageSpace(authOrigin, 'work', actorId);
  const inputFile = join(root, 'release.bin');
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 17, 0x91);
  writeFileSync(inputFile, bytes);
  const { project, digest, decisionId } = await seedLocalProject(localHome, inputFile);
  const source = readProject(localHome, project, digest);
  assert.equal(source.decisions[0].decision_id, decisionId);

  const rootToken = 'sync-t03-root-control-0123456789';
  web = createMolisWorkWebServer({ homeDirectory: localHome, controlToken: rootToken });
  const origin = await listen(web);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(origin);
  const http = requestHost(origin, rootToken);
  const { personalHome, setup } = await openPersonalCopyTarget(http, space, localHome);

  const listed = await http.json('/api/sync/copy/projects');
  assert.deepEqual(listed.projects.map(row => row.display_name).sort(), ['Portable project', 'Unselected project']);
  assert.equal(listed.projects.find(row => row.display_name === projectTitle).project_id, project.project_id);
  const projectIds = [project.project_id], selection = { projectIds };
  const { preview, projects, missingOwners } = await http.json('/api/sync/copy/preview', selection);
  assert.deepEqual(preview.projectIds, projectIds);
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(missingOwners, []);
  assert.equal(preview.attachmentBytes, bytes.length);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].project_id, project.project_id);
  assert.equal(projects[0].display_name, projectTitle);
  const counts = Object.fromEntries(projects[0].content.map(row => [row.ownerId, row.objectCount]));
  assert.deepEqual(counts, {
    [modulesProjectsContract.contractId]: 1, [PAGES_PLUGIN_ID]: 2, [TODO_PLUGIN_ID]: 1, [GOALS_PLUGIN_ID]: 1,
    'system.artifacts': 2, 'system.project-guidance': 1, 'system.project-approvals': 1,
  });
  assert.equal(projects[0].content.find(row => row.ownerId === 'system.artifacts').attachmentBytes, bytes.length);
  assert.equal(preview.assetCount, Object.values(counts).reduce((total, count) => total + count, 0));

  const operationId = 'sync-t03-project-copy';
  const request = { ...selection, fingerprint: preview.fingerprint, operationId };
  // The recycle API lists active rows too. Publication failure must preserve every field of the preexisting list.
  const beforePublication = (await http.json('/api/settings/projects/recycle')).items;
  assert.deepEqual(beforePublication.map(row => [row.project_id, row.recycled]), [[setup.project_id, false]]);
  const realChange = ProjectRecycle.prototype.change;
  let interruptedProject;
  const fault = t.mock.method(ProjectRecycle.prototype, 'change', function (input, beforeEffect) {
    const result = realChange.call(this, input, beforeEffect);
    if (input.operation_id.startsWith('copy-publish:' + operationId + ':')) {
      interruptedProject = result.project_id;
      throw new Error('SYNC_T03_INTERRUPT_PUBLICATION');
    }
    return result;
  });
  const failed = await http.request('/api/sync/copy/execute', { method: 'POST', body: JSON.stringify(request) });
  assert.equal(failed.status, 409, await failed.text());
  fault.mock.restore();
  assert.ok(interruptedProject, 'the injected failure must run after the project was staged and publication began');
  const getProjectList = async () => (await http.json('/api/settings/projects')).projects.map(row => row.project_id).sort();
  assert.deepEqual(await getProjectList(), [setup.project_id], 'failed publication must not expose any partial project');
  assert.deepEqual((await http.json('/api/settings/projects/recycle')).items, beforePublication, 'the staged copy must not appear in user-visible trash');

  const retried = await http.json('/api/sync/copy/execute', request);
  assert.equal(retried.receipt.state, 'complete');
  assert.deepEqual(retried.receipt.plan.projects, [{ sourceId: project.project_id, targetId: interruptedProject, title: projectTitle }]);
  assert.deepEqual(await http.json('/api/sync/copy/execute', request), retried);
  assert.deepEqual(await getProjectList(), [interruptedProject, setup.project_id].sort());
  await close(web);
  web = undefined;
  assert.deepEqual(readProject(localHome, project, digest), source);

  // The public copy runs offline. Exercise the ordinary sync coordinator on that same personal Home.
  const cloud = await cloudFixture(t, { authOrigin, mode: 'local' });
  const syncOrigin = 'https://sync.example.test';
  process.env.MOLIS_WORK_SYNC_ORIGIN = syncOrigin;
  const networkFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) =>
    new URL(String(url)).origin === syncOrigin ? cloud.transport(url, options) : networkFetch(url, options));
  ensureStorageSpace(otherHome, space);
  prepareSyncTestHome(personalHome);
  prepareSyncTestHome(otherHome);
  const credentials = { authOrigin, accessToken: async () => actorId };
  sender = await runtimePersonalSync(personalHome, space, noop, credentials);
  receiver = await runtimePersonalSync(otherHome, space, noop, credentials);
  const readFrom = async (runtime, home) => {
    const row = await runtime.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(interruptedProject));
    return readProject(home, row, digest);
  };
  const copy = await readFrom(sender, personalHome);
  verifyProjectContent(copy, source, bytes);
  await sender.sync.run();
  const collections = ['approvals', 'documents', 'guidance', 'project_goals', 'projects', 'todo_items', 'versions'];
  const selections = sender.sync.status().collections.map(row => row.selection).filter(row => collections.includes(row.collection_id));
  assert.deepEqual(selections.map(row => row.collection_id).sort(), collections);
  await sender.sync.save({ ...sender.sync.policy(), selections });
  await sender.sync.run();
  assert.equal(sender.sync.status().error, null);
  assert.equal(sender.sync.status().progress.failures, 0);
  await receiver.sync.run();
  await receiver.withCatalog({ homeDirectory: otherHome }, catalog => {
    assert.equal(catalog.getProject(interruptedProject).display_name, projectTitle);
    for (const plugin_id of plugins) {
      if (!catalog.listProjectPlugins(interruptedProject).includes(plugin_id)) {
        catalog.addProjectPlugin({ project_id: interruptedProject, plugin_id, actor_id: actorId });
      }
    }
  });
  await receiver.openProjects();
  await receiver.sync.run();
  assert.equal(receiver.sync.status().error, null);
  assert.equal(receiver.sync.status().progress.failures, 0);
  const remote = await readFrom(receiver, otherHome);
  verifyProjectContent(remote, source, bytes);
  assert.deepEqual([remote.page.id, remote.todos[0].id, remote.histories, remote.guidance.entries[0].guidance_id, remote.rules[0].id],
    [copy.page.id, copy.todos[0].id, copy.histories, copy.guidance.entries[0].guidance_id, copy.rules[0].id]);
});

test('SYNC-T03 browser copies only the selected local project into the signed-in personal space', { timeout: 120_000 }, async t => {
  const executable = requiredHeadlessTestBrowser();
  installHostUiText();
  const root = mkdtempSync(join(tmpdir(), 'sync-t03-browser-'));
  const localHome = join(root, 'local');
  const syncOrigin = 'https://sync.example.test';
  const environment = {
    MOLIS_WORK_ACCOUNT_CONFIG: '', MOLIS_WORK_SYNC_ORIGIN: syncOrigin,
    MOLIS_WORK_SYNC_LOCAL: '', MOLIS_WORK_SECRET_BACKEND: 'file',
  };
  const previous = Object.entries(environment).map(([name, value]) => [name, process.env[name], value]);
  for (const [name, , value] of previous) process.env[name] = value;
  const peer = accountPeer(() => actorId);
  let web, browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        if (web) await close(web);
      } finally {
        try { await close(peer.server); }
        finally {
          for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });
  const authOrigin = await listen(peer.server);
  const space = personalStorageSpace(authOrigin, 'work', actorId);
  const inputFile = join(root, 'release.bin');
  const bytes = Buffer.from('T03 browser verifies the original attachment bytes.');
  writeFileSync(inputFile, bytes);
  const { project, digest, decisionId } = await seedLocalProject(localHome, inputFile);
  const source = readProject(localHome, project, digest);
  assert.equal(source.decisions[0].decision_id, decisionId);

  const rootToken = 'sync-t03-browser-control-0123456789';
  web = createMolisWorkWebServer({ homeDirectory: localHome, controlToken: rootToken });
  const origin = await listen(web);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(origin);
  const transport = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    // This is a local copy. The loopback Auth and all copy requests still reach their respective servers.
    if (target.origin === syncOrigin) throw new TypeError('Test cloud is offline');
    assert.ok(target.origin === origin || target.origin === authOrigin, 'all traffic stays in the test fixture');
    return transport(input, options);
  });
  const http = requestHost(origin, rootToken);
  const { personalHome, setup } = await openPersonalCopyTarget(http, space, localHome);
  const listPersonal = async () => (await http.json('/api/settings/projects')).projects;
  const listLocal = async () => (await http.json('/api/sync/copy/projects')).projects;
  const before = await listPersonal();
  assert.deepEqual(before.map(row => row.project_id), [setup.project_id]);
  const localProjects = await listLocal();
  assert.deepEqual(localProjects.map(row => row.display_name).sort(), [projectTitle, 'Unselected project']);

  browser = await ChromeHarness.start(join(root, 'browser'), { executable });
  const page = await browser.page();
  assert.match(http.cookie(), /^molis-work-session=.+/);
  await page.command('Network.enable');
  const cookie = await page.command('Network.setCookie', {
    name: 'molis-work-session', value: http.cookie().slice('molis-work-session='.length), url: origin, path: '/', httpOnly: true,
  });
  assert.equal(cookie.success, true);
  await copyLocalProjectInBrowser(page, {
    origin, projectId: project.project_id, title: projectTitle,
    contentTitles: ['Project', 'Pages', 'Goals', '待办', 'Artifacts'],
    beforeConfirm: async () => assert.deepEqual(await listPersonal(), before, 'preview must not publish a project'),
  });

  const after = await listPersonal();
  const copies = after.filter(row => row.project_id !== setup.project_id);
  assert.equal(copies.length, 1);
  const [copied] = copies;
  assert.equal(copied.display_name, projectTitle);
  assert.notEqual(copied.project_id, project.project_id);
  assert.deepEqual(await listLocal(), localProjects, 'the original local projects remain visible');
  await page.command('Page.navigate', { url: `${origin}/projects/${copied.project_id}/` });
  await page.wait(`document.body?.dataset.projectId === ${JSON.stringify(copied.project_id)}`);
  assert.equal(await page.evaluate('document.body.dataset.projectTitle'), projectTitle);

  await browser.close();
  browser = undefined;
  await close(web);
  web = undefined;
  assert.deepEqual(readProject(localHome, project, digest), source);
  const row = await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, catalog => catalog.getProject(copied.project_id));
  verifyProjectContent(readProject(personalHome, row, digest), source, bytes);
});
