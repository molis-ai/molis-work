import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const [record, clear] = ['record_denials.sql', 'clear_denials.sql'].map(source);

function member(t) {
  const {db, sql} = openD1();
  t.after(() => sql.close());
  const run = async (statement, scopes) => (await db.prepare(statement).bind('s', 'u', JSON.stringify(scopes)).run()).meta.changes;
  return {
    refuse: (...scopes) => run(record, scopes),
    lift: (...scopes) => run(clear, scopes),
    versions: () => Object.fromEntries(sql.prepare('SELECT scope,version FROM team_revocations').all().map(row => [row.scope, row.version])),
    // The write of a check that began when the counters read `versions`.
    commit: versions => db.prepare('INSERT INTO team_access_guard(proof) VALUES(?)')
      .bind(JSON.stringify({space: 's', userId: 'u', versions: {membership: 0, ...versions}})).run(),
  };
}

test('a member whose role never allows a scope writes nothing after the first request', async t => {
  const f = member(t);
  assert.equal(await f.refuse('policy.manage', 'work.sync.purge'), 2);
  const first = f.versions();
  for (let request = 0; request < 3; request++) assert.equal(await f.refuse('policy.manage', 'work.sync.purge'), 0);
  assert.deepEqual(f.versions(), first);
  assert.equal(await f.refuse('policy.manage', 'write'), 1, 'a new refusal is written, the standing one is not');
});

test('a refusal after a scope was given back still stops the write admitted in between', async t => {
  const f = member(t);
  await f.refuse('write');
  // Admitted again: the record is cleared first, then the check reads the counters and asks the authority.
  assert.equal(await f.lift('write'), 1);
  const admitted = f.versions();
  await f.commit({write: admitted.write});
  // Another request, begun while the old refusal was still on record, is refused now. It must count up.
  assert.equal(await f.refuse('write'), 1);
  await assert.rejects(f.commit({write: admitted.write}), /TEAM_ACCESS_CHANGED/);
});
