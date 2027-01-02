import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareSchema, schemaQuery } from '../../apps/sync-worker/check-d1-schema.mjs';
import { openD1 } from '../../scripts/bench-personal-sync/d1.mjs';

const cli = fileURLToPath(new URL('../../apps/sync-worker/check-d1-schema.mjs', import.meta.url));
const migrations = new URL('../migrations/', import.meta.url);
const files = readdirSync(migrations).filter(file => file.endsWith('.sql')).sort();
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' });

test('a local snapshot can be checked repeatedly without changing it or creating a missing file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work d1 验收 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'work.sqlite');
  assert.equal(run(['--sqlite', path]).status, 2);
  assert.deepEqual(readdirSync(dir), []);
  const db = new DatabaseSync(path);
  try {
    for (const file of files) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  } finally {
    db.close();
  }
  const before = readFileSync(path);
  const first = run(['--sqlite', path]);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  assert.equal(run(['--sqlite', path]).stdout, first.stdout);
  assert.deepEqual(readFileSync(path), before);
});

test('a partially installed database fails even when its version is still 1', t => {
  const { sql } = openD1();
  t.after(() => sql.close());
  sql.exec(`
    DROP TABLE ai_daily_reconciliation;
    ALTER TABLE ai_usage_ledger DROP COLUMN tokenizer_sha256;
    DROP INDEX sync_lifecycle_due;
    DROP VIEW sync_visible_versions;
    DROP TRIGGER retire_team_votes;
    CREATE TRIGGER retire_team_votes AFTER UPDATE OF cleared_at ON sync_lifecycle_notices
      BEGIN SELECT 1; END;
    CREATE TRIGGER unexpected_write AFTER INSERT ON sync_usage BEGIN SELECT 1; END;
  `);
  const response = run(['--stdin'], JSON.stringify([{ success: true, results: sql.prepare(schemaQuery()).all() }]));
  assert.equal(response.status, 1, response.stderr);
  const report = JSON.parse(response.stdout);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ['index sync_lifecycle_due', 'table ai_daily_reconciliation', 'view sync_visible_versions']);
  assert.deepEqual(report.changed, ['table ai_usage_ledger', 'trigger retire_team_votes']);
  assert.deepEqual(report.unexpected, ['trigger unexpected_write']);
});

test('missing and incorrect version rows cannot be hidden by matching DDL', t => {
  const { sql } = openD1();
  t.after(() => sql.close());
  const read = () => compareSchema(sql.prepare(schemaQuery()).all());
  sql.exec('DELETE FROM sync_schema');
  assert.deepEqual(read().missing, ['version sync_schema']);
  sql.exec('PRAGMA ignore_check_constraints=ON; INSERT INTO sync_schema VALUES (2)');
  assert.deepEqual(read().changed, ['version sync_schema']);
});

test('the optional migration check detects missing files and execution in the wrong order', t => {
  const { sql } = openD1();
  t.after(() => sql.close());
  sql.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  const insert = sql.prepare('INSERT INTO d1_migrations(name) VALUES (?)');
  for (const file of files) insert.run(file);
  const query = run(['--sql', '--with-migrations']).stdout;
  const read = () => run(['--stdin', '--with-migrations'], JSON.stringify([{ success: true, results: sql.prepare(query).all() }]));
  assert.equal(read().status, 0);
  sql.exec('UPDATE d1_migrations SET id=-1 WHERE id=2');
  assert.equal(read().status, 1);
  sql.exec('DELETE FROM d1_migrations WHERE id=-1');
  assert.deepEqual(JSON.parse(read().stdout).missing, ['migration ' + files[1]]);
});

test('a failed, malformed, or ambiguous remote result is never accepted', () => {
  for (const input of ['invalid', '[]', '[{"success":false,"results":[]}]', '[{},{}]']) {
    assert.equal(run(['--stdin'], input).status, 2);
  }
});
