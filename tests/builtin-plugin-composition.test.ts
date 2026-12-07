import assert from 'node:assert/strict';
import test from 'node:test';
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { withPageText } from "./fixtures/page-text.js";
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { ActionDefinition } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginRegistration } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import { BUILTIN_PLUGIN_CATALOG, HOST_FRAMED_SURFACES, clientPluginDirectory, createWorkbenchUiHost, pluginSurfaceClients, pluginWorkbenchClientAsset, pluginWorkbenchPacks, renderHomePluginPage, sanitizePluginDirectory, WORKBENCH_UI_SLOTS } from '@molis-ai/molis-work-app-workbench';
import { pluginOnDemandStylesheet, pluginSearchRows, pluginRecordRows } from '../apps/workbench/dist/plugin-workbench.js';
import { parsePluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import { projectDirectoryWords } from '@molis-ai/molis-work-ui-host';

const action: ActionDefinition = { capability_id: 'fixture.future.read', version: 1, operation: 'query',
  action: { title: 'Read', description: 'Read a fixture value', kind: 'query', effect: "read", scope: 'project', audiences: ['mcp'], permissions: ['fixture:read'], subject_kinds: [],
    input_schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
    output_schema: { type: 'string' } } };
function futurePlugin(): PluginRegistration {
  const id = '760f271d-1119-4e07-ad4c-bf38070f77d8', contribution = id + '.panel';
  return { project_plugin_id: 'future',
    manifest: { plugin_uuid: id, name: 'Future', kind: 'native',
      publisher: { publisher_id: 'fixture' }, entrypoints: [{ deployment: 'local', entrypoint: './index.js' }],
      permissions: [{ permission: 'fixture:read', reason: 'read fixture' }], actions: [action],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: {
        contributions: [contribution],
        search_row: { selector: '[data-future-id]', id_dataset: 'futureId' },
        views: [{ view_id: 'panel', slot: 'stage', title: 'Future', contribution_id: contribution }],
      } },
    workbench: { order: 0, contributions: [{ descriptor: { contribution_id: contribution, kind: 'primary-page', label: 'Future', slots: [],
      surfaces: [{ surface_id: 'panel', target_slot_id: 'workbench.main', format: 'declarative-html' }] },
      render: ({ model }) => `<article>${(model as { title: string }).title}</article>` }],
      stylesheet: '.future{color:red}', clientFactory: "api => api.mountPluginClient('future', api.projectId())" },
  };
}

test('one unknown bundled entry supplies actual UI mounting, ordered assets, client initialization and search bindings', () => {
  const entry = futurePlugin(), second: PluginRegistration = { ...entry, project_plugin_id: 'other', manifest: { ...entry.manifest, plugin_uuid: '0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb', ui: { contributions: [], views: [] } },
    workbench: { order: 20, contributions: [], stylesheet: '.other{color:blue}' } };
  const packs = pluginWorkbenchPacks([second, entry]);
  const host = createWorkbenchUiHost(packs);
  assert.equal(host.mount({ slot: WORKBENCH_UI_SLOTS.main, contribution: { contribution_id: '760f271d-1119-4e07-ad4c-bf38070f77d8.panel', surface: 'panel', model: { title: 'Mounted from one entry' } } }).html,
    '<article>Mounted from one entry</article>');
  assert.equal(pluginOnDemandStylesheet('future', packs), '.future{color:red}', 'its frame links them in a sheet of its own');
  assert.equal(pluginOnDemandStylesheet('other', packs), '.other{color:blue}');
  assert.deepEqual(pluginSearchRows(packs), [['future', '[data-future-id]', 'futureId']]);
  assert.deepEqual(pluginRecordRows(packs), []);
  const surfaceClient = pluginSurfaceClients(packs, [second, entry]).find(client => client.id === 'future');
  assert.equal(surfaceClient?.plugin_id, '760f271d-1119-4e07-ad4c-bf38070f77d8');
  const mounted: unknown[] = [];
  runInNewContext(`(${surfaceClient!.factory})({ mountPluginClient, projectId: () => 'project-1' })`, {
    mountPluginClient: (...args: unknown[]) => mounted.push(args),
  });
  assert.deepEqual(mounted.map(args => [...args as unknown[]]), [['future', 'project-1']]);
});

test('RAC-635 a built-in contribution is registered under the plugin its Manifest names, whatever the contribution itself says', () => {
  // Native UI is composed statically, not redeemed as a Runtime contribution; the platform fills the owner from the catalog entry's Manifest (PG-098).
  const ui = createWorkbenchUiHost().list();
  // The platform's own framed surface (the studio, 47-1 C) is composed the same way, under its Manifest's owner.
  const owners = new Map([...BUILTIN_PLUGIN_CATALOG, ...HOST_FRAMED_SURFACES].flatMap(entry => (entry.workbench?.contributions ?? []).map(item => [item.descriptor.contribution_id, entry.manifest.plugin_uuid] as const)));
  owners.set("io.molis.work.native.artifacts.browser.v1", "system.artifacts");
  owners.set("io.molis.work.native.artifacts.reference.v1", "system.artifacts");
  assert.ok(ui.length > 20, 'the catalog registers its contributions');
  for (const descriptor of ui) assert.equal(descriptor.plugin_id, owners.get(descriptor.contribution_id), descriptor.contribution_id);
  assert.equal(ui.find(entry => entry.contribution_id === 'io.molis.work.native.goals.proposal')?.plugin_id, '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891');
  // A contribution that names an owner of its own is refused, naming the plugin and the contribution; it is not overwritten with the Manifest's.
  const withOwner = (plugin_id: string) => BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id === 'todo' && entry.workbench
    ? { ...entry, workbench: { ...entry.workbench, contributions: entry.workbench.contributions.map(item => ({ ...item, descriptor: { ...item.descriptor, plugin_id } })) } } : entry);
  const first = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === 'todo')?.workbench?.contributions[0]?.descriptor.contribution_id;
  assert.ok(first);
  for (const claimed of ['bda5c243-89d0-4fdd-97a6-ef3ea0e941f1', 'e09bb1cc-e709-492a-a1f8-b27ed89514c8']) {
    assert.throws(() => pluginWorkbenchPacks(withOwner(claimed)), (error: Error) => error.message.includes('todo') && error.message.includes(first) && error.message.includes('plugin_id'), claimed);
  }
  const pack = pluginWorkbenchPacks().find(candidate => candidate.project_plugin_id === 'todo');
  assert.ok(pack?.contributions.length);
  for (const item of pack.contributions) assert.equal(item.descriptor.plugin_id, 'e09bb1cc-e709-492a-a1f8-b27ed89514c8');
  // SC-3 (PG-082): the Goal terminal pane is the workbench's own surface (apps/workbench/src/terminal/pane.ts), no longer a Work contribution.
  assert.equal(ui.find(entry => entry.contribution_id === 'io.molis.work.native.work.terminal.v1'), undefined);
});

test('RAC-635 no plugin source writes a plugin_id into a contribution declaration, in whatever order or shape', () => {
  const found: string[] = [];
  const named = (property: ts.ObjectLiteralElementLike) => {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property) && !ts.isMethodDeclaration(property)) return null;
    return ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : null;
  };
  const scan = (path: string) => {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const names = node.properties.map(named);
        if (names.includes('contribution_id') && names.includes('plugin_id')) found.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  };
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'dist') walk(path); continue; }
      if (entry.name.endsWith('.ts')) scan(path);
    }
  };
  const root = new URL('../plugins/native', import.meta.url).pathname;
  for (const plugin of readdirSync(root)) if (existsSync(join(root, plugin, 'src'))) walk(join(root, plugin, 'src'));
  assert.ok(found.length === 0, found.join('\n'));
  // The scan sees what the old adjacency regex missed: another property between the two, a shorthand, a quoted key, a different order.
  const probe = (text: string) => { const file = ts.createSourceFile('probe.ts', text, ts.ScriptTarget.Latest, true); let hit = false;
    const visit = (node: ts.Node) => { if (ts.isObjectLiteralExpression(node)) { const names = node.properties.map(named); if (names.includes('contribution_id') && names.includes('plugin_id')) hit = true; } ts.forEachChild(node, visit); };
    visit(file); return hit; };
  assert.ok(probe(`const a = { contribution_id: 'x', slot: 'main', plugin_id: 'p' };`));
  assert.ok(probe(`const a = { plugin_id, slot: 'main', contribution_id: 'x' };`));
  assert.ok(probe(`const a = { "plugin_id": 'p',\n contribution_id: 'x' };`));
  assert.ok(!probe(`const a = { contribution_id: 'x', slot: 'main' }; const b = { plugin_id: 'p' };`));
});

test('RAC-540 PG-070 every client is a bundle of its own: Git and Diff borrow nothing from Coding', () => {
  const clients = new Map(pluginSurfaceClients().map(client => [client.id, client]));
  for (const id of ['coding', 'git', 'diff']) {
    assert.equal(clients.get(id)?.bundle, id, `${id} is its own bundle`);
    assert.ok(pluginWorkbenchClientAsset(id), `the Host serves ${id}.js`);
  }
  for (const id of ['git', 'diff']) assert.notEqual(clients.get(id)?.factory, clients.get('coding')?.factory, `${id} has a client of its own`);
  for (const client of clients.values()) assert.equal(client.bundle, client.id, client.id);
  // Coding calls Git's client, so the page loads its bundle before it mounts Coding's; Coding's files face is its own (WMD-05).
  assert.deepEqual(clients.get('coding')?.assets, ['/assets/molis-work-plugins/git.js']);
});

test('RAC-541 W5-02-REG-08 a client gets the embeddable clients its Manifest names in ui.embedded_plugins, mounted as the plugin they belong to', () => {
  const entry = futurePlugin();
  const lentUuid = testPluginUuid('io.molis.work.lent');
  const at = (id: string, order: number, workbench: Omit<PluginRegistration['workbench'], 'order' | 'contributions'>, uiOverrides: Partial<PluginRegistration['manifest']['ui']> = {}): PluginRegistration =>
    ({ ...entry, project_plugin_id: id, manifest: { ...entry.manifest, plugin_uuid: testPluginUuid('io.molis.work.' + id), ui: { ...entry.manifest.ui, ...uiOverrides } }, workbench: { order, contributions: [], ...workbench } });
  const user = at('user', 1, { clientFactory: `host => host.clients[${JSON.stringify(lentUuid)}]({ root: "r" })` }, { embedded_plugins: [lentUuid] });
  const lent = at('lent', 2, { clientFactory: 'host => host.root + ":" + host.pluginId + ":" + host.pluginRoute("/x")' }, { views: [{ view_id: 'main', slot: 'navigator', title: 'Lent', embeddable: true }] });
  const packs = pluginWorkbenchPacks([lent, user]);
  const lentOwn = packs.find(pack => pack.project_plugin_id === 'lent');
  assert.ok(lentOwn?.clientFactory, 'the used plugin ships a bundle of its own');
  const used = packs.find(pack => pack.project_plugin_id === 'user');
  assert.deepEqual(used?.clientAssets, ['/assets/molis-work-plugins/lent.js'], 'its bundle is loaded before the user mounts');
  const factories: Record<string, unknown> = { lent: runInNewContext(`(${lentOwn?.clientFactory})`) };
  assert.equal(runInNewContext(`(${used?.clientFactory})({ root: 'page', route: path => '/p' + path })`, { molisWorkbenchPluginFactories: factories }), `r:${lentUuid}:/p/api/plugins/${lentUuid}/x`, 'it mounts with its own plugin\'s identity, never the user\'s');
  assert.throws(() => pluginWorkbenchPacks([user, { ...lent, workbench: { ...lent.workbench, clientFactory: undefined } }]), /user embeds lent, which has no clientFactory/);
  // The build: Coding declares Git in ui.embedded_plugins and Git declares embeddable: true; the workbench has no Coding-specific script.
  const gitUuid = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === 'git')!.manifest.plugin_uuid;
  assert.ok(BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === 'coding')?.manifest.ui.embedded_plugins?.includes(gitUuid));
  assert.ok(pluginWorkbenchPacks().find(pack => pack.project_plugin_id === 'git')?.clientFactory, 'git');
  assert.match(pluginWorkbenchClientAsset('coding') ?? '', new RegExp(`clients: \\{ "${gitUuid}": ports => .+ \\}`, 's'));
  assert.doesNotMatch(pluginWorkbenchClientAsset('coding') ?? '', /"files": ports =>/);
});

test('113-B1 installed and studio plugins declaring manifest.ui search_row, record_row, and style_features flow through the runtime directory identically to built-ins', () => {
  const manifest = parsePluginManifest({
    plugin_uuid: '3f59907d-56b0-42b7-b84c-8f052c44d38c',
    name: 'Vendor Tracker',
    kind: 'app',
    entrypoints: [{ deployment: 'local', entrypoint: './index.js' }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: ['vendor.tracker.stage'],
      search_row: { selector: '[data-vendor-item]', id_dataset: 'vendorItem' },
      record_row: { selector: '[data-vendor-row]', id_dataset: 'vendorRow' },
      style_features: ['detail-reading', 'not-a-real-feature', 'detail-reading'],
      views: [{ view_id: 'stage', slot: 'navigator', title: 'Tracker', contribution_id: 'vendor.tracker.stage' }],
    },
  });
  assert.deepEqual(manifest.ui.search_row, { selector: '[data-vendor-item]', id_dataset: 'vendorItem' });
  assert.deepEqual(manifest.ui.record_row, { selector: '[data-vendor-row]', id_dataset: 'vendorRow' });
  assert.deepEqual(manifest.ui.style_features, ['detail-reading'], 'unknown or duplicate style_features are dropped gently');
  const projected = projectDirectoryWords(manifest);
  const sanitized = sanitizePluginDirectory([{ id: 'vendor-tracker', plugin_id: manifest.plugin_uuid, chosen: false, ...projected }]);
  const clientDir = clientPluginDirectory(sanitized, ['vendor-tracker']);
  const entry = clientDir.find(item => item.id === 'vendor-tracker');
  assert.deepEqual(entry?.search_row, { selector: '[data-vendor-item]', id_dataset: 'vendorItem' });
  assert.deepEqual(entry?.record_row, { selector: '[data-vendor-row]', id_dataset: 'vendorRow' });
  assert.deepEqual(entry?.style_features, ['detail-reading']);
});

test('113-B1 C-05 malformed or overbroad manifest search_row/record_row selectors are dropped gently by parsePluginManifest, sanitizePluginDirectory, and renderHomePluginPage', () => {
  const badRows = [
    { selector: '[data-broken', id_dataset: 'itemId' },
    { selector: '*', id_dataset: 'itemId' },
    { selector: 'div', id_dataset: 'itemId' },
    { selector: '.row', id_dataset: 'itemId' },
    { selector: '[data-id], *', id_dataset: 'itemId' },
    { selector: 'div > [data-id]', id_dataset: 'itemId' },
    { selector: '[data-id]:has(*)', id_dataset: 'itemId' },
    { selector: `[data-${'a'.repeat(160)}]`, id_dataset: 'itemId' },
    { selector: '[data-ok]', id_dataset: 'bad-key' },
  ] as const;
  for (const bad of badRows) {
    const parsed = parsePluginManifest({
      plugin_uuid: '3f59907d-56b0-42b7-b84c-8f052c44d38c',
      name: 'Vendor Tracker',
      kind: 'app',
      entrypoints: [{ deployment: 'local', entrypoint: './index.js' }],
      permissions: [],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: {
        contributions: ['vendor.tracker.stage'],
        search_row: bad,
        record_row: bad,
        views: [{ view_id: 'stage', slot: 'navigator', title: 'Tracker', contribution_id: 'vendor.tracker.stage' }],
      },
    });
    assert.equal(parsed.ui.search_row, undefined, `parsePluginManifest drops unsafe search_row: ${bad.selector}/${bad.id_dataset}`);
    assert.equal(parsed.ui.record_row, undefined, `parsePluginManifest drops unsafe record_row: ${bad.selector}/${bad.id_dataset}`);
    const sanitized = sanitizePluginDirectory([{
      id: 'vendor-tracker',
      plugin_id: parsed.plugin_uuid,
      name: 'Vendor Tracker',
      chosen: false,
      ui: { views: [], search_row: bad, record_row: bad },
    }]);
    assert.equal(sanitized[0]?.ui.search_row, undefined, `sanitizePluginDirectory drops unsafe search_row: ${bad.selector}/${bad.id_dataset}`);
    assert.equal(sanitized[0]?.ui.record_row, undefined, `sanitizePluginDirectory drops unsafe record_row: ${bad.selector}/${bad.id_dataset}`);
  }
  const homeHtml = withPageText('en', [], () => renderHomePluginPage(
    {
      project_plugin_id: 'vendor-tracker',
      manifest: {
        name: 'Vendor Tracker',
        plugin_uuid: '3f59907d-56b0-42b7-b84c-8f052c44d38c',
        ui: {
          search_row: { selector: '[data-broken', id_dataset: 'itemId' },
          record_row: { selector: 'button.row[data-item-id="x"]', id_dataset: 'itemId' },
          style_features: ['detail-reading', 'invalid-feature' as never],
        },
      },
    },
    '<p>body</p>',
    null,
    'tok',
    { readText: (key) => key, htmlLang: () => 'en', accountRegistration: false },
  ));
  const cfgMatch = /<script type="application\/json" data-home-plugin-config>([\s\S]*?)<\/script>/u.exec(homeHtml);
  assert.ok(cfgMatch);
  const cfg = JSON.parse(cfgMatch[1]!) as { pack: { searchRow?: unknown; recordRow?: unknown; styleFeatures?: string[] } };
  assert.equal(cfg.pack.searchRow, undefined, 'renderHomePluginPage drops unsafe search_row');
  assert.deepEqual(cfg.pack.recordRow, { selector: 'button.row[data-item-id="x"]', idDataset: 'itemId' }, 'renderHomePluginPage keeps valid constrained row selector');
  assert.deepEqual(cfg.pack.styleFeatures, ['detail-reading'], 'renderHomePluginPage forwards sanitized style_features for installed Home plugins');
});

test('W5-02 / 113-B3 built-in catalog is sorted deterministically by plugin key with no catalog_order field', () => {
  const keys = BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id);
  assert.equal(new Set(keys).size, keys.length, 'no two registrations share a project key');
  assert.deepEqual(keys, [...keys].sort(), 'the derived catalog is sorted deterministically');
  for (const entry of BUILTIN_PLUGIN_CATALOG) assert.equal('catalog_order' in entry, false, `${entry.project_plugin_id} carries no retired catalog_order`);
});
