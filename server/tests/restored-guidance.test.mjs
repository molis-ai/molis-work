import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';

const source = name => readFileSync(new URL('../src/sync/' + name, import.meta.url), 'utf8');
const [insert, page, restored] = ['insert_event.sql', 'change_page.sql', 'restored_guidance.sql'].map(source);
const catalog = '["io.molis.work.module.projects.v1","projects"]', guidance = '["system.project-guidance","guidance"]';
const key = id => JSON.stringify([id, 'project_guidance', id]);

function team(t, limit = 100_000) {
  const {db, sql} = openD1();
  t.after(() => sql.close());
  sql.prepare("INSERT INTO sync_policy VALUES('s',1,'{}',?,'[]')").run(JSON.stringify([catalog, guidance]));
  sql.prepare("INSERT INTO sync_quota VALUES('s',?)").run(limit);
  // The statements of `commit_batch` for one team catalog or guidance write.
  const write = async (namespace, itemKey, base, value, operation) => {
    const statements = [db.prepare(insert).bind('s', namespace, operation, itemKey, base, JSON.stringify(value), '[]', 1, operation, 'write', null, namespace === catalog ? 180 : null)];
    if (namespace === catalog && base > 0 && value !== null) statements.push(db.prepare(restored).bind('s', guidance, catalog, itemKey, base));
    await db.batch(statements);
    return sql.prepare('SELECT revision FROM sync_receipts WHERE operation=?').get(operation).revision;
  };
  const read = async after => (await db.prepare(page).bind('s', guidance, after, 21, 20, 2_097_152,
    JSON.stringify({live:Object.fromEntries(sql.prepare('SELECT project FROM team_live_projects').all().map(row=>[row.project,1])),all:{p:1,q:1}}), 1).all()).results.filter(row => row.revision !== null);
  return {sql, write, read, project: id => ({spaceId: 's', plugins: [], project: {id, title: id}})};
}

test('a device that read past the guidance of a trashed project gets it when the project comes back', async t => {
  const {sql, write, read, project} = team(t);
  const p = await write(catalog, 'p', 0, project('p'), 'p1');
  await write(guidance, key('p'), 0, {text: 'P'}, 'g1');
  await write(catalog, 'q', 0, project('q'), 'q1');
  const gone = await write(catalog, 'p', p, null, 'p2');
  await write(guidance, key('q'), 0, {text: 'Q'}, 'g2');
  const seen = await read(0);
  assert.deepEqual(seen.map(row => row.key), [key('q')]);
  await write(catalog, 'p', gone, project('p'), 'p3');
  const after = await read(seen.at(-1).revision);
  assert.deepEqual(after.map(row => [row.key, JSON.parse(row.value)]), [[key('p'), {text: 'P'}]]);
  // A replay of the restoring write, and an ordinary rename afterwards, add nothing.
  await write(catalog, 'p', gone, project('p'), 'p3');
  const head = sql.prepare("SELECT revision FROM sync_heads WHERE key='p'").get().revision;
  await write(catalog, 'p', head, {...project('p'), title: 'renamed'}, 'p4');
  assert.deepEqual(await read(after.at(-1).revision), []);
});

test('guidance that no longer applies does not come back with the project', async t => {
  const {sql, write, read, project} = team(t);
  const p = await write(catalog, 'p', 0, project('p'), 'p1');
  const g = await write(guidance, key('p'), 0, {text: 'P'}, 'g1');
  await write(guidance, key('p'), g, null, 'g2');
  const gone = await write(catalog, 'p', p, null, 'p2');
  const last = sql.prepare('SELECT MAX(revision) AS n FROM sync_events').get().n;
  await write(catalog, 'p', gone, project('p'), 'p3');
  assert.deepEqual(await read(last), []);
});

test('without room for the guidance the whole restore is refused, not half of it', async t => {
  const {sql, write, project} = team(t);
  const p = await write(catalog, 'p', 0, project('p'), 'p1');
  await write(guidance, key('p'), 0, {text: 'x'.repeat(500)}, 'g1');
  const gone = await write(catalog, 'p', p, null, 'p2');
  sql.exec("UPDATE sync_quota SET limit_bytes=(SELECT used_bytes FROM sync_usage)+200");
  await assert.rejects(write(catalog, 'p', gone, project('p'), 'p3'), /SYNC_QUOTA_EXCEEDED/);
  assert.notEqual(sql.prepare("SELECT deleted_at FROM sync_heads WHERE key='p'").get().deleted_at, null);
});
