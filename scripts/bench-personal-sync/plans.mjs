// Local planner inventory. Resolve SQL from the Rust source and include_str! files
// so a changed predicate or index is visible when repeating the baseline.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const dir = 'server/src/sync/';
const read = file => readFileSync(file, 'utf8');
const db = new DatabaseSync(':memory:');
db.exec(read('server/migrations/0001_sync.sql'));
const insertPolicy = db.prepare('INSERT INTO sync_policy(space,revision,json,namespaces) VALUES (?,1,?,?)');
const insertEvent = db.prepare('INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,fingerprint,policy_revision) VALUES (?,?,?,?,0,\'1\',\'[]\',?,1)');
for (let s = 0; s < 4; s++) {
  const space = 'space-' + s;
  const namespaces = ['["records"]', '["files"]'];
  insertPolicy.run(space, '{}', JSON.stringify(namespaces));
  db.prepare('INSERT INTO sync_quota VALUES (?,100000000)').run(space);
  for (let i = 0; i < 256; i++)
    insertEvent.run(space, namespaces[i % 2], 'op-' + i, 'key-' + i, 'hash-' + i);
  for (let i = 0; i < 32; i++) {
    const digest = i.toString(16).padStart(64, '0');
    db.prepare('INSERT INTO sync_blobs(space,digest,size) VALUES (?,?,100)').run(space, digest);
    db.prepare('INSERT INTO sync_gc_jobs(space,digest,generation) SELECT space,digest,generation FROM sync_blobs WHERE space=? AND digest=?').run(space, digest);
  }
}
db.exec('ANALYZE');
const predicate = (file, name) => {
  const match = read(dir + file).match(new RegExp('const ' + name + ': &str = "([^"]+)"'));
  assert.ok(match, name);
  return match[1];
};
const substitutions = {
  CASCADE_PARENT: predicate('maintenance.rs', 'CASCADE_PARENT'),
  selection: predicate('policy_store.rs', 'SELECT_ENABLED'),
};
console.log('# 个人同步本地 SQLite 执行计划\n');
console.log('4 空间、8 集合、1,024 个事件、128 个附件及 128 个 GC 作业。运行 ANALYZE 后采集。每行保留节点、父节点和 planner detail。\n');
// Allow traversal of a query's own materialized rows and the single selected policy's JSON.
const planErrors = [];
function assertIndexed(rows, location) {
  const intermediates = new Set(rows.flatMap(({detail}) =>
    detail.match(/^(?:MATERIALIZE|CO-ROUTINE) (\S+)/)?.slice(1) ?? []));
  for (const { detail } of rows) {
    if (detail.includes('AUTOMATIC')) planErrors.push(location + ': ' + detail);
    const scan = detail.match(/^SCAN (\S+)/);
    if (!scan || detail === 'SCAN CONSTANT ROW' || /^SCAN n (?:EXISTS )?VIRTUAL TABLE INDEX/.test(detail)) continue;
    if (!intermediates.has(scan[1])) planErrors.push(location + ': ' + detail);
  }
}
let count = 0;
for (const file of readdirSync(dir).sort()) {
  const source = read(dir + file);
  const statements = file.endsWith('.sql') ? [{ sql: source.trim(), line: 1 }] :
    [...source.matchAll(/"((?:SELECT|WITH|UPDATE|DELETE|INSERT)\s+[^"]+)"/g)].map(match => ({
      sql: match[1], line: source.slice(0, match.index).split('\n').length,
    }));
  for (const entry of statements) {
    const sql = entry.sql.replace(/\{(\w+)\}/g, (_, key) => {
      assert.ok(Object.hasOwn(substitutions, key), key);
      return substitutions[key];
    });
    const rows = db.prepare('EXPLAIN QUERY PLAN ' + sql).all();
    if (process.argv.includes('--assert-indexed') && ['maintenance.rs', 'quota.rs', 'blobs.rs', 'history.rs', 'retention.rs'].includes(file))
      assertIndexed(rows, file + ':' + entry.line);
    console.log('## ' + dir + file + ' · L' + entry.line + '\n');
    console.log('~~~text\n' + sql.split('\n')[0]);
    for (const row of rows) console.log(row.id, row.parent, row.detail);
    if (!rows.length) console.log('(no plan nodes)');
    console.log('~~~\n');
    count++;
  }
}
console.log('共 ' + count + ' 条 SQL。');
db.close();
assert.deepEqual(planErrors, []);
