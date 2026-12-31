import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');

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
