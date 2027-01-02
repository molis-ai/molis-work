import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeSqliteOwnerBoundary } from '@molis-ai/molis-work-storage';

test('Home owner boundary executes ordinary SQL but refuses foreign tables and connection controls', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id TEXT PRIMARY KEY, body TEXT); CREATE TABLE private_data(value TEXT);');
    const execute = nativeSqliteOwnerBoundary(db, new Set(['records']), new Map());
    const run = (sql: string, mode: 'read' | 'write' = 'read') => execute(sql, [], mode, () => db.prepare(sql).all());
    run("INSERT INTO records VALUES('one','body')", 'write');
    assert.equal(run('SELECT count(*) AS n FROM records')[0]!.n, 1);
    assert.equal(run('SELECT rowid FROM records LIMIT 1').length, 1);
    assert.equal(run('SELECT EXISTS(SELECT 1 FROM records) AS present')[0]!.present, 1);
    assert.equal(run('WITH selected AS(SELECT * FROM records)SELECT body FROM selected')[0]!.body, 'body');
    assert.deepEqual(run("SELECT value FROM json_each('[1,2]')").map(row => row.value), [1,2]);
    for (const sql of ['SELECT * FROM private_data', 'SELECT count(*) FROM private_data', 'SELECT count(*) FROM sqlite_schema', 'SELECT * FROM sqlite_schema', "UPDATE records SET body='changed'", 'PRAGMA user_version', "ATTACH ':memory:' AS extra", 'CREATE TABLE extra(id)', "SELECT load_extension('/tmp/extension')", 'WITH RECURSIVE r(x)AS(SELECT 1 UNION ALL SELECT x+1 FROM r WHERE x<4)SELECT * FROM r']) {
      assert.throws(() => run(sql), { code: "ERR_SQLITE_ERROR", message: /not authorized|is prohibited/ });
    }
    assert.equal(run('SELECT body FROM records')[0]!.body, 'body');
    // Host operations recover their own authority after a refusal.
    assert.equal(db.prepare('SELECT count(*) AS n FROM private_data').get()!.n, 0);
  } finally { db.close(); }
});

test('only the exact complete-baseline trigger can write a technical journal; CTE origin spoofing and tampering are rejected', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id TEXT); CREATE TABLE journal(value TEXT); CREATE TABLE secret(value TEXT); CREATE TRIGGER sync_owner_track AFTER INSERT ON records BEGIN INSERT INTO journal VALUES(NEW.id); END;');
    const expected = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='sync_owner_track'").get()!.sql);
    const execute = nativeSqliteOwnerBoundary(db, new Set(['records']), new Map([['sync_owner_track',expected]]));
    const run = (sql: string, mode: 'read' | 'write') => execute(sql, [], mode, () => db.prepare(sql).all());
    run("INSERT INTO records VALUES('one')", 'write');
    assert.equal(db.prepare('SELECT value FROM journal').get()!.value, 'one');
    assert.throws(() => run('SELECT * FROM journal', 'read'), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.throws(() => run('WITH "sync_owner_track" AS(SELECT * FROM secret) SELECT * FROM "sync_owner_track"', 'read'), { code: "actions.forbidden" });
    db.exec('DROP TRIGGER sync_owner_track; CREATE TRIGGER sync_owner_track AFTER INSERT ON records BEGIN INSERT INTO secret VALUES(NEW.id); END;');
    assert.throws(() => run("INSERT INTO records VALUES('two')", 'write'), { code: "actions.forbidden" });
    assert.equal(db.prepare('SELECT count(*) AS n FROM records').get()!.n, 1);
  } finally { db.close(); }
});

test('a closed table is refused to the text that names it, a declared trigger included, and not to what SQLite looks up for a reference', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON; CREATE TABLE trips(id TEXT PRIMARY KEY); CREATE TABLE entries(id TEXT PRIMARY KEY, trip TEXT REFERENCES trips(id)); CREATE TABLE entries_2(id TEXT PRIMARY KEY); CREATE TRIGGER both_ways AFTER INSERT ON entries_2 BEGIN INSERT INTO entries(id) VALUES(NEW.id); END; INSERT INTO trips VALUES(\'one\'); INSERT INTO entries VALUES(\'a\', NULL);');
    const asked: string[] = [], closed = (table: string, sql: string) => { if (table !== 'entries') return undefined; asked.push(sql); return /\bentries\b/u.test(sql) ? new Error('closed') : undefined; };
    const trigger = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='both_ways'").get()!.sql), boundary = nativeSqliteOwnerBoundary(db, new Set(['trips','entries','entries_2']), new Map(), new Map([['both_ways', trigger]]), closed);
    const run = (sql: string) => boundary(sql, [], /^SELECT/u.test(sql) ? 'read' : 'write', () => db.prepare(sql).all());
    for (const sql of ['SELECT count(*) FROM entries', 'SELECT trips.id FROM trips JOIN entries ON entries.trip = trips.id', "DELETE FROM entries WHERE id = 'a'"]) assert.throws(() => run(sql), { message: 'closed' }, sql);
    assert.throws(() => run("INSERT INTO entries_2 VALUES('b')"), { message: 'closed' });
    assert.equal(asked.at(-1), trigger);
    run("DELETE FROM trips WHERE id = 'one'");
    assert.deepEqual([asked.at(-1), db.prepare('SELECT count(*) AS n FROM trips').get()!.n, db.prepare('SELECT count(*) AS n FROM entries').get()!.n], ["DELETE FROM trips WHERE id = 'one'", 0, 1]);
  } finally { db.close(); }
});

test("what a later version left is reached by SQLite itself and by the platform's own trigger, and by no statement that names it", () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`PRAGMA foreign_keys = ON; CREATE TABLE trips(id TEXT PRIMARY KEY); CREATE TABLE entries_2(id TEXT PRIMARY KEY, trip TEXT REFERENCES trips(id) ON DELETE CASCADE); CREATE TABLE journal(value TEXT);
      CREATE TRIGGER sync_later_track AFTER DELETE ON trips BEGIN INSERT INTO journal VALUES(OLD.id); END; INSERT INTO trips VALUES('one'), ('two'), ('three'); INSERT INTO entries_2 VALUES('a', 'one'), ('b', 'two')`);
    const was = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='sync_later_track'").get()!.sql), count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n;
    const boundary = (left?: Parameters<typeof nativeSqliteOwnerBoundary>[5]) => { const execute = nativeSqliteOwnerBoundary(db, new Set(['trips']), new Map(), new Map(), undefined, left); return (sql: string) => execute(sql, [], /^SELECT/u.test(sql) ? 'read' : 'write', () => db.prepare(sql).all()); };
    const refused = { code: "ERR_SQLITE_ERROR", message: /not authorized|is prohibited/ }, left = { tables: ['Entries_2'], triggers: new Map([['sync_later_track', was]]) };
    assert.throws(() => boundary()("DELETE FROM trips WHERE id = 'one'"), refused);
    const run = boundary(left);
    run("DELETE FROM trips WHERE id = 'one'");
    assert.deepEqual([count('trips'), count('entries_2'), count('journal')], [2, 1, 1]);
    for (const sql of ['SELECT count(*) FROM entries_2', 'SELECT * FROM "ENTRIES_2"', "DELETE FROM entries_2", "INSERT INTO entries_2 VALUES('c', 'two')", 'SELECT trips.id FROM trips JOIN [entries_2] ON trip = trips.id', 'SELECT * FROM \uFEFFentries_2', 'DELETE FROM \uFEFFentries_2', "DELETE FROM trips WHERE id IN (SELECT trip FROM entries_2)", 'SELECT * FROM journal']) assert.throws(() => run(sql), refused, sql);
    assert.throws(() => run('WITH sync_later_track AS(SELECT 1) SELECT * FROM sync_later_track'), { code: "actions.forbidden" });
    // Another trigger by that name is nobody's.
    db.exec('DROP TRIGGER sync_later_track; CREATE TRIGGER sync_later_track AFTER DELETE ON trips BEGIN DELETE FROM journal; END;');
    assert.throws(() => run("DELETE FROM trips WHERE id = 'two'"), refused);
    assert.deepEqual([count('trips'), count('entries_2'), count('journal')], [2, 1, 1]);
  } finally { db.close(); }
});

test('declared business triggers retain owner access without acquiring technical-table privileges', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id TEXT); CREATE TABLE deleted(id TEXT); CREATE TABLE journal(value TEXT); CREATE TRIGGER remember_delete AFTER DELETE ON records BEGIN INSERT INTO deleted VALUES(OLD.id); END; INSERT INTO records VALUES(\'one\');');
    const business = new Map([['remember_delete',String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='remember_delete'").get()!.sql)]]);
    let execute = nativeSqliteOwnerBoundary(db, new Set(['records','deleted']), new Map(), business);
    execute('DELETE FROM records', [], 'write', () => db.prepare('DELETE FROM records').run());
    assert.equal(db.prepare('SELECT id FROM deleted').get()!.id, 'one');
    db.exec('DROP TRIGGER remember_delete; CREATE TRIGGER remember_delete AFTER INSERT ON records BEGIN INSERT INTO journal VALUES(NEW.id); END;');
    business.set('remember_delete',String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='remember_delete'").get()!.sql));
    execute = nativeSqliteOwnerBoundary(db, new Set(['records','deleted']), new Map(), business);
    assert.throws(() => execute("INSERT INTO records VALUES('two')", [], 'write', () => db.prepare("INSERT INTO records VALUES('two')").run()), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.equal(db.prepare('SELECT count(*) AS n FROM journal').get()!.n, 0);
  } finally { db.close(); }
});

test('null-schema count and rowid reads never borrow an owner name from an attached or temporary table', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO records VALUES(1,\'owner\');');
    const boundary=nativeSqliteOwnerBoundary(db,new Set(['records']),new Map());
    const run=(sql:string)=>boundary(sql,[],'read',()=>db.prepare(sql).all());
    assert.equal(run('SELECT count(*) AS n FROM records')[0]!.n,1);
    assert.equal(run('SELECT id FROM records LIMIT 1')[0]!.id,1);
    db.exec("ATTACH ':memory:' AS other;CREATE TABLE other.records(id INTEGER PRIMARY KEY);INSERT INTO other.records VALUES(2);");
    assert.throws(()=>run('SELECT count(*) FROM other.records'), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.throws(()=>run('SELECT count(*) FROM records'),{code:'ERR_SQLITE_ERROR',message:/not authorized/},'ambiguous null-schema names fail closed');
    assert.equal(run('SELECT count(*) AS n FROM main.records')[0]!.n,1);
    db.exec('DETACH other;CREATE TEMP TABLE records(id INTEGER PRIMARY KEY);INSERT INTO temp.records VALUES(3);');
    assert.throws(()=>run('SELECT count(*) FROM records'), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.throws(()=>run('SELECT id FROM records LIMIT 1'), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.throws(()=>run('SELECT count(*) FROM temp.records'), { code: "ERR_SQLITE_ERROR", errcode: 23 });
    assert.equal(run('SELECT count(*) AS n FROM main.records')[0]!.n,1);
  } finally {db.close();}
});

test('live schema inspection has bounded query cost as trusted triggers grow, and still rejects a subsequent change', t => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id TEXT); CREATE TABLE journal(value TEXT);');
    for (let index = 0; index < 64; index++) db.exec(`CREATE TRIGGER sync_track_${index} AFTER INSERT ON records BEGIN INSERT INTO journal VALUES(NEW.id); END;`);
    const expected = new Map((db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger'").all() as {name:string;sql:string}[]).map(row => [row.name,row.sql]));
    const boundary = nativeSqliteOwnerBoundary(db, new Set(['records']), expected);
    const prepare = db.prepare.bind(db); let queries = 0;
    t.mock.method(db, 'prepare', (sql: string) => { queries++; return prepare(sql); });
    const read = () => boundary('SELECT count(*) AS n FROM records', [], 'read', () => db.prepare('SELECT count(*) AS n FROM records').get());
    assert.equal(read()!.n, 0);
    assert.ok(queries <= 4, `a single read must not issue a metadata query per trigger (${queries} queries)`);
    t.diagnostic(`SQL calls for one owner read with 64 trusted triggers: ${queries}`);
    db.exec('DROP TRIGGER sync_track_63');
    assert.throws(read, {code:'actions.forbidden'}, 'the next read inspects the live schema; it cannot reuse stale trust');
  } finally { db.close(); }
});

test('live schema inspection refuses foreign tables with case-variant JSON table-function names', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE records(id TEXT);');
    const boundary = nativeSqliteOwnerBoundary(db, new Set(['records']), new Map());
    const read = (sql: string) => boundary(sql, [], 'read', () => db.prepare(sql).all());
    for (const name of ['JSON_EACH', 'Json_Tree']) {
      db.exec(`CREATE TABLE ${name}(value TEXT); INSERT INTO ${name} VALUES('foreign secret');`);
      assert.throws(() => read(`SELECT value FROM ${name}`), { code: "ERR_SQLITE_ERROR", errcode: 23 });
      assert.throws(() => read(`SELECT count(*) FROM ${name}`), { code: "ERR_SQLITE_ERROR", errcode: 23 });
      db.exec(`DROP TABLE ${name}`);
    }
    assert.deepEqual(read("SELECT value FROM json_each('[1,2]')").map(row => row.value), [1,2]);
  } finally { db.close(); }
});

test('B-03 C-10: the schema read is kept only while schema_version stays; another connection\'s change is refused on the next statement', t => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-boundary-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'plugin.db');
  const db = new DatabaseSync(file), other = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE records(id TEXT); CREATE TABLE journal(value TEXT); CREATE TABLE secret(value TEXT); CREATE TRIGGER sync_owner_track AFTER INSERT ON records BEGIN INSERT INTO journal VALUES(NEW.id); END;');
    const expected = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='sync_owner_track'").get()!.sql);
    const boundary = nativeSqliteOwnerBoundary(db, new Set(['records']), new Map([['sync_owner_track', expected]]));
    const prepare = db.prepare.bind(db); let schemaReads = 0;
    t.mock.method(db, 'prepare', (sql: string) => { if (sql.includes('main.sqlite_schema')) schemaReads++; return prepare(sql); });
    const write = (id: string) => boundary(`INSERT INTO records VALUES('${id}')`, [], 'write', () => db.prepare(`INSERT INTO records VALUES('${id}')`).run());
    const read = (sql: string) => boundary(sql, [], 'read', () => db.prepare(sql).all());
    write('one'); write('two'); read('SELECT id FROM records');
    assert.equal(schemaReads, 1, 'an unchanged schema is read once');
    // A table that shadows a JSON table function, made by another connection, is foreign on the very next statement.
    other.exec("CREATE TABLE json_each(value TEXT); INSERT INTO json_each VALUES('foreign secret');");
    assert.throws(() => read('SELECT value FROM json_each'), {code: 'ERR_SQLITE_ERROR', message: /prohibited|not authorized/}, 'SQLite\'s own authorizer refuses it');
    other.exec('DROP TABLE json_each; DROP TRIGGER sync_owner_track; CREATE TRIGGER sync_owner_track AFTER INSERT ON records BEGIN INSERT INTO secret VALUES(NEW.id); END;');
    assert.throws(() => write('three'), {code: 'actions.forbidden'}, 'a replaced trusted trigger is seen at once');
    assert.throws(() => write('four'), {code: 'actions.forbidden'}, 'a schema that failed the check is not kept');
    assert.equal(other.prepare('SELECT count(*) AS n FROM secret').get()!.n, 0);
    assert.equal(other.prepare('SELECT count(*) AS n FROM records').get()!.n, 2);
  } finally { db.close(); other.close(); }
});
