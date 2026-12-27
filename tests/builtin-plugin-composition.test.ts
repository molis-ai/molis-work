import { releasePage } from "./fixtures/release-pages.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { withPageText } from "./fixtures/page-text.js";
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { ActionDefinition } from '@molis-ai/molis-work-contracts/platform/actions';
import type { HostSurfaceRegistration } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import { HOST_FRAMED_SURFACES, createWorkbenchUiHost, pluginWorkbenchClientAsset, pluginWorkbenchPacks, renderHomePluginPage, sanitizePluginDirectory } from '@molis-ai/molis-work-app-workbench';
import { clientPluginDirectory, pluginSurfaceClients, WORKBENCH_UI_SLOTS } from '@molis-ai/molis-work-app-workbench/testing';
import { pluginOnDemandStylesheet } from '../apps/workbench/dist/plugin-workbench.js';
import { parsePluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import { projectDirectoryWords } from '@molis-ai/molis-work-ui-host';

const action: ActionDefinition = { capability_id: 'fixture.future.read', operation: 'query',
  action: { title: 'Read', description: 'Read a fixture value', kind: 'query', effect: "read", scope: 'project', audiences: ['mcp'], permissions: ['fixture:read'], subject_kinds: [],
    input_schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
    output_schema: { type: 'string' } } };
function futurePlugin(): HostSurfaceRegistration {
  const id = '760f271d-1119-4e07-ad4c-bf38070f77d8', contribution = id + '.panel';
  const entry = {
    descriptor: { contribution_id: contribution, kind: 'primary-page' as const, label: 'Future', slots: [],
      surfaces: [{ surface_id: 'workbench', target_slot_id: 'workbench.main', format: 'declarative-html' as const }] },
    get render(): never { return assert.fail("the registry cannot read a plugin renderer"); },
  };
  return { manifest: { plugin_uuid: id, name: 'Future',
      publisher: { publisher_id: 'fixture' }, entrypoints: [{ deployment: 'local', entrypoint: './index.js' }],
      permissions: [{ permission: 'fixture:read', reason: 'read fixture' }], actions: [action],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: {
        contributions: [contribution],
        search_row: { selector: '[data-future-id]', id_dataset: 'futureId' },
        views: [{ view_id: 'panel', slot: 'stage', title: 'Future', contribution_id: contribution }],
      } },
    workbench: { order: 0, contributions: [entry],
      stylesheet: '.future{color:red}', clientFactory: new URL('./fixtures/future-client.mjs', import.meta.url) },
  };
}

test('one unknown bundled entry supplies actual UI mounting, ordered assets, client initialization and search bindings', async () => {
  const entry = futurePlugin(), second: HostSurfaceRegistration = { ...entry, manifest: { ...entry.manifest, plugin_uuid: '0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb', ui: { contributions: [], views: [] } },
    workbench: { order: 20, contributions: [], stylesheet: '.other{color:blue}' } };
  const packs = pluginWorkbenchPacks([second, entry]);
  const host = createWorkbenchUiHost(packs);
  assert.throws(() => host.mount({ slot: WORKBENCH_UI_SLOTS.main, contribution: {
    contribution_id: entry.manifest.ui.contributions[0]!, surface: 'workbench', model: {},
  } }), { code: 'ui_host.surface_invalid' });
  assert.equal(pluginOnDemandStylesheet(entry.manifest.plugin_uuid, packs), '.future{color:red}', 'its frame links them in a sheet of its own');
  assert.equal(pluginOnDemandStylesheet(second.manifest.plugin_uuid, packs), '.other{color:blue}');
  assert.equal(pluginSurfaceClients(packs).some(client => client.id === entry.manifest.plugin_uuid), false);
  assert.equal(pluginWorkbenchClientAsset(entry.manifest.plugin_uuid, packs), null);
  assert.ok(entry.workbench.clientFactory);
  const page = await import(entry.workbench.clientFactory.href);
  const root = { textContent: "" };
  page.default({ root, view: { initial: { data: { title: "Mounted from one entry" } } } });
  assert.equal(root.textContent, "Mounted from one entry");
});

test('RAC-635 a built-in contribution is registered under the plugin its Manifest names, whatever the contribution itself says', () => {
  const shell = createWorkbenchUiHost().list();
  const plugins = new Set(PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid));
  assert.deepEqual(shell.filter(entry => plugins.has(entry.plugin_id)), []);
  const ui = createWorkbenchUiHost(pluginWorkbenchPacks([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES])).list();
  // The platform's own framed surface (the studio, 47-1 C) is composed the same way, under its Manifest's owner.
  const owners = new Map([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES].flatMap(entry => (entry.workbench?.contributions ?? []).map(item => [item.descriptor.contribution_id, entry.manifest.plugin_uuid] as const)));
  owners.set("io.molis.work.native.artifacts.browser.v1", "system.artifacts");
  owners.set("io.molis.work.native.artifacts.reference.v1", "system.artifacts");
  assert.ok(ui.length > 20, 'the catalog registers its contributions');
  for (const descriptor of ui) assert.equal(descriptor.plugin_id, owners.get(descriptor.contribution_id), descriptor.contribution_id);
  assert.equal(ui.find(entry => entry.contribution_id === 'io.molis.work.goals.stage')?.plugin_id, '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891');
  // A contribution that names an owner of its own is refused, naming the plugin and the contribution; it is not overwritten with the Manifest's.
  const withOwner = (plugin_id: string) => PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid === builtinPluginUuid("todo") && entry.workbench
    ? { ...entry, workbench: { ...entry.workbench, contributions: entry.workbench.contributions.map(item => ({ ...item, descriptor: { ...item.descriptor, plugin_id } })) } } : entry);
  const first = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("todo"))?.workbench?.contributions[0]?.descriptor.contribution_id;
  assert.ok(first);
  for (const claimed of ['bda5c243-89d0-4fdd-97a6-ef3ea0e941f1', 'e09bb1cc-e709-492a-a1f8-b27ed89514c8']) {
    assert.throws(() => pluginWorkbenchPacks(withOwner(claimed)), (error: Error) => error.message.includes(builtinPluginUuid("todo")) && error.message.includes(first) && error.message.includes('plugin_id'), claimed);
  }
  const pack = pluginWorkbenchPacks(PAGE_REGISTRATIONS).find(candidate => candidate.plugin_uuid === builtinPluginUuid("todo"));
  assert.ok(pack?.contributions.length);
  for (const item of pack.contributions) assert.equal(item.descriptor.plugin_id, 'e09bb1cc-e709-492a-a1f8-b27ed89514c8');
  // SC-3 (PG-082): the Goal terminal pane is the workbench's own surface (apps/workbench/src/terminal/pane.ts), no longer a Work contribution.
  assert.equal(ui.find(entry => entry.contribution_id === 'io.molis.work.native.work.terminal.v1'), undefined);
});

test('BL-host-surface-stage-owner the shipped packs carry the platform framed surfaces; a catalog passed in is composed as given', () => {
  const ids = (packs: readonly { plugin_uuid: string }[]) => new Set(packs.map(pack => pack.plugin_uuid));
  const framed = HOST_FRAMED_SURFACES.filter(entry => entry.workbench).map(entry => entry.manifest.plugin_uuid);
  assert.ok(framed.length, 'the platform ships a framed surface with a workbench pack');
  const shipped = ids(pluginWorkbenchPacks());
  for (const id of framed) assert.ok(shipped.has(id), `${id} is composed with the shipped packs`);
  const pluginsOnly = ids(pluginWorkbenchPacks(PAGE_REGISTRATIONS));
  for (const id of framed) assert.equal(pluginsOnly.has(id), false, `${id} is not added to a catalog that does not list it`);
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
  for (const id of ['coding', 'git', 'diff'].map(builtinPluginUuid)) {
    assert.equal(clients.has(id), false);
    assert.equal(pluginWorkbenchClientAsset(id), null);
    assert.ok(releasePage(id).client, id);
  }
  for (const id of ["git", "diff"].map(builtinPluginUuid))
    assert.notEqual(releasePage(id).client, releasePage(builtinPluginUuid("coding")).client, id);
  const { framePolicy } = browserModule("plugin-frame/frame-io", { URL });
  const origin = "http://127.0.0.1:4173";
  for (const client of clients.values()) {
    assert.equal(client.bundle, client.id, client.id);
    const directives = (framePolicy(origin, client) as string).split("; ").map(entry => entry.split(" "));
    const scripts = directives.find(([kind]) => kind === "script-src")?.slice(1);
    assert.deepEqual(scripts, [
      origin + "/assets/molis-work-plugin-frame.js", origin + "/assets/molis-work-composer.js",
      origin + "/assets/molis-work-rich-text.js", origin + "/desktop/pty-client.js",
      origin + "/assets/molis-work-plugins/" + client.id + ".js",
    ], `${client.id} allows no foreign plugin bundle`);
  }
});

test('RAC-541 C-10 every plugin renders in its own isolated frame without cross-plugin client injection', () => {
  const gitUuid = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("git"))!.manifest.plugin_uuid;
  assert.ok(releasePage(gitUuid).client, 'git ships its own client bundle');
  assert.doesNotMatch(releasePage(builtinPluginUuid("coding")).client!, new RegExp(`clients: \\{ "${gitUuid}":`, 's'), 'Coding no longer receives spliced Git client factory');
  assert.doesNotMatch(releasePage(builtinPluginUuid("coding")).client!, /"files": ports =>/);
});

test('113-B1 installed and studio plugins declaring manifest.ui search_row, record_row, and style_features flow through the runtime directory identically to built-ins', () => {
  const manifest = parsePluginManifest({
    plugin_uuid: '3f59907d-56b0-42b7-b84c-8f052c44d38c',
    name: 'Vendor Tracker',
    entrypoints: [{ deployment: 'local', entrypoint: './index.js' }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: ['vendor.tracker.stage'],
      search_row: { selector: '[data-vendor-item]', id_dataset: 'vendorItem' },
      record_row: { selector: '[data-vendor-row]', id_dataset: 'vendorRow' },
      style_features: ['detail-reading', 'notices', 'charts', 'composition', 'resting-state', 'not-a-real-feature', 'detail-reading'],
      views: [{ view_id: 'stage', slot: 'navigator', title: 'Tracker', contribution_id: 'vendor.tracker.stage' }],
    },
  });
  assert.deepEqual(manifest.ui.search_row, { selector: '[data-vendor-item]', id_dataset: 'vendorItem' });
  assert.deepEqual(manifest.ui.record_row, { selector: '[data-vendor-row]', id_dataset: 'vendorRow' });
  assert.deepEqual(manifest.ui.style_features, ['detail-reading', 'notices', 'charts', 'composition', 'resting-state'], 'unknown or duplicate style_features are dropped gently while keeping A4 opt-in features');
  const projected = projectDirectoryWords(manifest);
  const sanitized = sanitizePluginDirectory([{ plugin_id: manifest.plugin_uuid, ...projected }]);
  const clientDir = clientPluginDirectory(sanitized, ['vendor-tracker']);
  const entry = clientDir.find(item => item.id === manifest.plugin_uuid);
  assert.deepEqual(entry?.search_row, { selector: '[data-vendor-item]', id_dataset: 'vendorItem' });
  assert.deepEqual(entry?.record_row, { selector: '[data-vendor-row]', id_dataset: 'vendorRow' });
  assert.deepEqual(entry?.style_features, ['detail-reading', 'notices', 'charts', 'composition', 'resting-state']);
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
      plugin_id: parsed.plugin_uuid,
      name: 'Vendor Tracker',
      ui: { views: [], search_row: bad, record_row: bad },
    }]);
    assert.equal(sanitized[0]?.ui.search_row, undefined, `sanitizePluginDirectory drops unsafe search_row: ${bad.selector}/${bad.id_dataset}`);
    assert.equal(sanitized[0]?.ui.record_row, undefined, `sanitizePluginDirectory drops unsafe record_row: ${bad.selector}/${bad.id_dataset}`);
  }
  const homeHtml = withPageText('en', [], () => renderHomePluginPage(
    {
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

test('W5-02 / 113-B3 built-in catalog is sorted deterministically by package name with no catalog_order field', () => {
  const keys = PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);
  assert.equal(new Set(keys).size, keys.length, 'no two registrations share a UUID');
  const packages = PAGE_REGISTRATIONS.map(entry => entry.package_name);
  assert.deepEqual(packages, [...packages].sort(), 'the derived catalog is sorted deterministically');
  for (const entry of PAGE_REGISTRATIONS) assert.equal('catalog_order' in entry, false, `${entry.manifest.plugin_uuid} carries no retired catalog_order`);
});
