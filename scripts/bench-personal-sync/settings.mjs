import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { SYNC_SETTINGS_CLIENT_SCRIPT } from '../../apps/workbench/dist/settings-sync.js';
import { conflictPage } from '../../modules/sync-replication/dist/progress.js';

class Element {
  children = []; dataset = {}; style = {}; listeners = {}; classList = { remove() {} }; isConnected = true;
  addEventListener(name, fn) { this.listeners[name] = fn; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  before(...nodes) { this.inserted = nodes; }
  remove() { this.isConnected = false; }
  getClientRects() { return [{}]; }
  contains() { return false; }
}

const conflicts = Array.from({ length: 101 }, (_, i) => ({ key: 'key-' + String(i).padStart(3, '0'), reason: 'conflicting edits' }));
const collections = Array.from({ length: 64 }, (_, i) => ({
  title: 'Collection ' + i, pending: 0, ...conflictPage(i ? [] : conflicts),
  selection: { plugin_id: '58428a6b-851a-40e2-93d3-8aae2772b3fd', publisher_id: 'example', publisher_signature: 'synthetic-only', collection_id: 'rows-' + i, schema_version: 1 },
}));
const state = { available: true, collections, policy: { spaceId: 'test', revision: 1, selections: collections.map(c => c.selection) },
  device: { automatic: false }, progress: { selected: 64, conflicts: 101 }, unavailable: [], running: false };
const first = collections[0];
const namespace = JSON.stringify(Object.values(first.selection));
const body = JSON.stringify(state);

async function sample() {
  const routes = [], elements = new Map();
  let tick, made = 0;
  const root = new Element();
  root.querySelector = selector => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  const document = Object.assign(new Element(), {
    querySelector: selector => selector === '[data-sync-settings]' ? root : null,
    createElement() { made++; return new Element(); },
  });
  const context = { document, URLSearchParams, t: { text: key => key },
    setInterval(fn, ms) { assert.equal(ms, 5000); tick = fn; },
    async molisWorkRequest(path, options) {
      routes.push(options.method + ' ' + path);
      if (path === '/api/sync') return JSON.parse(body);
      const url = new URL(path, 'http://localhost');
      assert.equal(url.pathname, '/api/sync/conflicts');
      assert.deepEqual(Object.fromEntries(url.searchParams), { namespace, after: first.nextConflict.key, waiting: 'false', snapshot: first.nextConflict.snapshot });
      return conflictPage(conflicts, first.nextConflict);
    },
  };
  const start = performance.now();
  runInNewContext(SYNC_SETTINGS_CLIENT_SCRIPT, context);
  await settle();
  const firstMs = performance.now() - start;
  assert.equal(root.querySelector('[data-sync-retry]').hidden, true);
  const nodes = made;
  const list = root.querySelector('[data-sync-conflicts]');
  assert.equal(list.children.length, 101);
  const button = list.children.at(-1);
  const begin = performance.now();
  tick();
  await settle();
  const pollMs = performance.now() - begin;
  const pollNodes = made - nodes;
  await button.listeners.click();
  await settle();
  assert.equal(button.isConnected, false);
  assert.equal(button.inserted.length, 1);
  assert.deepEqual(routes.slice(0, 2), ['GET /api/sync', 'GET /api/sync']);
  assert.equal(routes.length, 3);
  return { firstMs, pollMs, nodes, pollNodes, routes };
}
const rows = [];
for (let i = -5; i < 100; i++) {
  const row = await sample();
  if (i >= 0) rows.push(row);
}
function percentiles(key) {
  const values = rows.map(row => row[key]).sort((a, b) => a - b);
  return [values[49], values[94]];
}
console.log(JSON.stringify({ n: rows.length, first: percentiles('firstMs'), poll: percentiles('pollMs'),
  firstNodes: percentiles('nodes'), pollNodes: percentiles('pollNodes'), bytes: Buffer.byteLength(body),
  firstRows: first.conflicts.length, nextRows: 1, routes: rows[0].routes }));
