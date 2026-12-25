import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');

// Check what the thin Worker forwards by parameter type. Rust owns the local binding names.
function forwardedTypes(entry, event) {
  const handler = entry.split('#[event(' + event + ')]')[1]?.match(/^\s*pub\s+async\s+fn\s+\w+\s*\(([^)]*)\)[^{]*\{([^}]*)\}/);
  assert.ok(handler, 'missing Worker event ' + event);
  const types = new Map(handler[1].split(',').map(field => field.trim().split(/\s*:\s*/)));
  const call = handler[2].trim().match(/^molis_work_server::(\w+)\s*\(([^()]*)\)\s*\.await;?$/);
  assert.ok(call, 'the Worker must delegate ' + event + ' directly to the server crate');
  assert.equal(call[1], event);
  return call[2].split(',').map(argument => argument.trim()).filter(Boolean).map(argument => types.get(argument));
}

test('sync: the Worker composes the server crate instead of owning storage', () => {
  assert.deepEqual(readdirSync(new URL('apps/sync-worker/src/', root)).sort(), ['lib.rs', 'realtime-worker.mjs']);
  const entry = read('apps/sync-worker/src/lib.rs');
  assert.deepEqual(forwardedTypes(entry, 'fetch'), ['Request', 'Env']);
  assert.deepEqual(forwardedTypes(entry, 'scheduled'), ['Env']);
  assert.doesNotMatch(entry, /\bmod\s|include!|\.prepare\(|\.d1\(|\.bucket\(/);
  assert.match(read('apps/sync-worker/Cargo.toml'), /molis-work-server = \{ path = "\.\.\/\.\.\/server" \}/);
  assert.doesNotMatch(read('server/src/sync/mod.rs'), /#\[event\(/);
});

test('sync: server owns build manifests and local IM belongs to its own module', () => {
  assert.match(read('server/Cargo.toml'), /\[lib\]\s+path = "src\/lib\.rs"/);
  assert.ok(existsSync(new URL('server/Cargo.lock', root)));
  assert.ok(existsSync(new URL('modules/local-collab/src/im/', root)));
  assert.equal(existsSync(new URL('server/sync/Cargo.toml', root)), false);
  assert.equal(existsSync(new URL('server/src/sync/Cargo.toml', root)), false);
  assert.equal(existsSync(new URL('server/package.json', root)), false);
  const {config, error} = ts.parseConfigFileTextToJson('tsconfig.json', read('modules/local-collab/tsconfig.json'));
  assert.equal(error, undefined);
  assert.deepEqual(config.include, ['src/**/*.ts']);
});

test('sync: deployment configs and D1 fixtures use the single server baseline', () => {
  const relative = '../../server/migrations';
  for (const file of ['wrangler.jsonc', 'wrangler.test.jsonc', 'wrangler.production.example.jsonc', 'wrangler.production.jsonc']) {
    const {config, error} = ts.parseConfigFileTextToJson(file, read(`apps/sync-worker/${file}`));
    assert.equal(error, undefined);
    assert.equal(config.d1_databases[0].migrations_dir, relative);
    assert.deepEqual(config.build.watch_dir, ['src', '../../server/src']);
    assert.deepEqual(
      readdirSync(new URL(`apps/sync-worker/${relative}`, root)).filter(name => name.endsWith('.sql')).sort(),
      ['0001_sync.sql', '0002_im.sql', '0003_team_memory.sql', '0004_team_approvals.sql', '0005_ai_gateway.sql'],
    );
  }
  // The fixtures apply the server's sorted migrations through one reader, which reads only the shared baseline directory.
  assert.ok(read('apps/sync-worker/testing.mjs').includes(`new URL('${relative}/'+file,import.meta.url)`));
  assert.ok(read('apps/sync-worker/testing.mjs').includes('export async function applyMigrations(db)'));
  assert.ok(read('apps/sync-worker/test.mjs').includes("import {applyMigrations} from './testing.mjs';"));
  assert.ok(read('apps/sync-worker/test.mjs').includes('await applyMigrations(db);'));
  assert.equal(existsSync(new URL('apps/sync-worker/migrations/0001_sync.sql', root)), false);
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
