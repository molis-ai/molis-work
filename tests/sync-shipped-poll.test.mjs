import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';

// Install the counter before importing the Host so each package sees the same SQLite constructor.
test('T6 polls all declared shipped collections without reopening a library or rereading its conflict journal', { timeout: 180_000 }, async t => {
  const sqlite = createRequire(import.meta.url)('node:sqlite');
  const Original = sqlite.DatabaseSync;
  let sample;
  sqlite.DatabaseSync = class extends Original {
    constructor(...args) { super(...args); if (sample) sample.opens++; }
  };
  syncBuiltinESMExports();
  t.after(() => { sqlite.DatabaseSync = Original; syncBuiltinESMExports(); });
  for (const operation of ['get', 'all', 'iterate', 'run']) {
    const execute = sqlite.StatementSync.prototype[operation];
    sqlite.StatementSync.prototype[operation] = function (...args) {
      if (sample) {
        sample.statements++;
        if (/replica_conflicts/i.test(this.sourceSQL)) sample.journalReads++;
      }
      return execute.apply(this, args);
    };
    t.after(() => { sqlite.StatementSync.prototype[operation] = execute; });
  }

  const { BUILTIN_PLUGIN_CATALOG } = await import('@molis-ai/molis-work-app-workbench');
  const { syncOwnerPair } = await import('./fixtures/runtime-personal-sync.ts');
  const plugins = BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.sync?.collections.length);
  const { source, space } = await syncOwnerPair(t, plugins.map(entry => entry.manifest.plugin_uuid));
  const sync = source.sync;
  await sync.refreshCatalog();
  const selections = sync.status().collections.map(row => row.selection);
  for (const plugin of plugins) for (const collection of plugin.manifest.sync.collections) {
    assert.ok(selections.some(s => s.plugin_uuid === plugin.manifest.plugin_uuid && s.collection_id === collection.id), collection.id);
  }
  assert.ok(selections.some(row => row.collection_id === 'copies'));
  await sync.save({ spaceId: space.spaceId, revision: 0, selections });
  const measurements = [];
  // The settings page polls every five seconds: those seconds pass on the fake clock, so every timer the Host set that falls
  // due within them (an idle handle's close, the page-bus throttle) fires between the polls as it would on the wall clock.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (let poll = 0; poll < 3; poll++) {
    if (poll) t.mock.timers.tick(5000);
    sample = { opens: 0, statements: 0, journalReads: 0 };
    const start = performance.now(), status = await sync.settingsStatus();
    measurements.push({ ...sample, ms: performance.now() - start, selected: status.policy.selections.length });
    sample = undefined;
    assert.equal(status.policy.selections.length, selections.length);
    assert.deepEqual(status.unavailable, []);
    assert.deepEqual(status.collections.flatMap(row => row.failures), []);
  }
  t.diagnostic(JSON.stringify(measurements));
  assert.deepEqual(measurements.slice(1).map(row => [row.opens, row.journalReads]), [[0, 0], [0, 0]]);
});
