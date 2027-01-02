import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSchema, schemaQuery } from './check-d1-schema.mjs';
import { cloudFixture } from './testing.mjs';

test('D1 accepts the release query and detects a replaced retirement trigger before any cleanup', async t => {
  const { db } = await cloudFixture(t);
  const read = async () => compareSchema((await db.prepare(schemaQuery()).all()).results);
  const initial = await read();
  assert.equal(initial.ok, true, JSON.stringify(initial));
  await db.prepare('DROP TRIGGER retire_team_memory').run();
  await db.prepare(`CREATE TRIGGER retire_team_memory AFTER UPDATE OF cleared_at ON sync_lifecycle_notices
    BEGIN SELECT 1; END`).run();
  const result = await read();
  assert.equal(result.ok, false);
  assert.deepEqual(result.changed, ['trigger retire_team_memory']);
});
