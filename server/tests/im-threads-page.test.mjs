import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';

const page = readFileSync(new URL('../src/im/threads_page.sql', import.meta.url), 'utf8');

test('topics page newest first, and the cursor skips none that share a second', async t => {
  const {db, sql} = openD1();
  t.after(() => sql.close());
  sql.exec(`INSERT INTO im_rooms(id,tenant_id,project_id,title,created_by,created_at,updated_at) VALUES('r','t','p','Room','a',1,1),('other','t','q','Other','a',1,1)`);
  const add = (id, room, at) => sql.prepare('INSERT INTO im_threads(id,room_id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, room, id, 'a', at, at);
  for (let n = 0; n < 7; n++) add('t' + n, 'r', 10 + Math.floor(n / 3));
  add('elsewhere', 'other', 99);
  const seen = [];
  let before = [null, null];
  for (;;) {
    const {results} = await db.prepare(page).bind('r', ...before, 3).all();
    if (!results.length) break;
    seen.push(...results.map(row => row.id));
    before = [results.at(-1).createdAt, results.at(-1).id];
  }
  assert.deepEqual(seen, ['t6', 't5', 't4', 't3', 't2', 't1', 't0']);
  const plan = sql.prepare('EXPLAIN QUERY PLAN ' + page.replace(/\?\d/gu, 'NULL')).all().map(row => row.detail).join('\n');
  assert.match(plan, /ix_im_threads_room_created/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
