import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');

test('sync: deployment configs and D1 fixtures use the single server baseline', () => {
  const relative = '../../server/migrations';
  for (const file of ['wrangler.jsonc', 'wrangler.test.jsonc', 'wrangler.production.example.jsonc', 'wrangler.production.jsonc']) {
    const {config, error} = ts.parseConfigFileTextToJson(file, read(`apps/sync-worker/${file}`));
    assert.equal(error, undefined);
    assert.equal(config.d1_databases[0].migrations_dir, relative);
    assert.deepEqual(config.build.watch_dir, ['src', '../../server/src']);
    // Applied in the order of their numbers: none is missing and no two share one.
    const migrations = readdirSync(new URL(`apps/sync-worker/${relative}`, root)).filter(name => name.endsWith('.sql')).sort();
    assert.deepEqual(migrations.map(name => Number(/^(\d{4})_/.exec(name)?.[1])), migrations.map((_, index) => index + 1), migrations.join(', '));
  }
});

test('sync: production deployment targets existing resources and preserves runtime variables', () => {
  const {config, error} = ts.parseConfigFileTextToJson('wrangler.production.jsonc', read('apps/sync-worker/wrangler.production.jsonc'));
  assert.equal(error, undefined);
  assert.equal(config.name, 'molis-work-production');
  assert.equal(config.account_id, '200c8682734af6babc8d4ae4afaff221');
  assert.equal(config.main, 'dist/index.js');
  assert.equal(config.keep_vars, true);
  assert.equal(Object.hasOwn(config, 'vars'), false, 'never override dashboard Auth with placeholders');
  assert.deepEqual(config.d1_databases, [{
    binding: 'DB', database_name: 'molis-work-server-db-production',
    database_id: 'b10b81c2-24de-4345-abfc-539555173982',
    migrations_dir: '../../server/migrations',
  }]);
  assert.deepEqual(config.r2_buckets, [{binding: 'FILES', bucket_name: 'molis-work-server-files-production'}]);
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.triggers.crons, [], 'maintenance remains disabled before cloud acceptance');
  assert.equal(config.observability.enabled, true);
  assert.equal(config.observability.logs.enabled, true);
  assert.equal(config.observability.logs.head_sampling_rate, 1);
  assert.equal(config.observability.traces.enabled, false);
  assert.equal(config.observability.issues.enabled, true);
});
