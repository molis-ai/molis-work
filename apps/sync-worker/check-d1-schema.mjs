import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isMainScript } from '../../scripts/script-paths.mjs';

const directory = new URL('../../server/migrations/', import.meta.url);
const files = readdirSync(directory).filter(name => name.endsWith('.sql')).sort();

// Use one consistent snapshot. Include explicitly declared indexes, not autoindexes
// generated from constraints (those are already part of the table definition).
export function schemaQuery(withMigrations = false) {
  return `SELECT type, name, sql FROM sqlite_schema
WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
  AND NOT (type='table' AND name IN ('_cf_KV','_cf_METADATA','d1_migrations'))
UNION ALL SELECT 'version', 'sync_schema', CAST(version AS TEXT) FROM sync_schema`
    + (withMigrations ? `
UNION ALL SELECT 'migration', name, CAST(row_number() OVER (ORDER BY id) AS TEXT) FROM d1_migrations` : '');
}

function expectedRows(withMigrations) {
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of files) db.exec(readFileSync(new URL(file, directory), 'utf8'));
    const rows = db.prepare(schemaQuery()).all();
    if (withMigrations) {
      files.forEach((name, i) => rows.push({ type: 'migration', name, sql: String(i + 1) }));
    }
    return rows;
  } finally {
    db.close();
  }
}

// D1 clients can strip comments or reflow statements. Preserve quoted text,
// including embedded comment markers and repeated spaces in trigger literals.
function definition(sql) {
  const tokens = sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[\w$]+|\S/g);
  return JSON.stringify(tokens?.filter(token => !token.startsWith('--') && !token.startsWith('/*')));
}

export function compareSchema(rows, withMigrations = false) {
  const expected = expectedRows(withMigrations);
  const actual = new Map();
  for (const row of rows) {
    if (typeof row?.type !== 'string' || typeof row.name !== 'string' || typeof row.sql !== 'string') {
      throw new Error('Invalid D1 schema row');
    }
    const key = `${row.type} ${row.name}`;
    if (actual.has(key)) throw new Error('Duplicate D1 schema row');
    actual.set(key, row.sql);
  }
  const missing = [], changed = [];
  for (const { type, name, sql } of expected) {
    const key = `${type} ${name}`;
    if (!actual.has(key)) missing.push(key);
    else if (definition(sql) !== definition(actual.get(key))) changed.push(key);
    actual.delete(key);
  }
  const unexpected = [...actual.keys()].sort();
  return {
    ok: missing.length + changed.length + unexpected.length === 0,
    migrations: files, checkedMigrationHistory: withMigrations,
    expectedVersion: expected.find(row => row.type === 'version').sql,
    expectedObjects: expected.filter(row => row.type !== 'version' && row.type !== 'migration').length,
    missing: missing.sort(), changed: changed.sort(), unexpected,
  };
}

function readRows(args, query) {
  if (args.length === 1 && args[0] === '--stdin') {
    const result = JSON.parse(readFileSync(0, 'utf8'));
    if (!Array.isArray(result) || result.length !== 1 || result[0]?.success !== true || !Array.isArray(result[0].results)) {
      throw new Error('Expected one successful Wrangler --json query result');
    }
    return result[0].results;
  }
  if (args.length === 2 && args[0] === '--sqlite') {
    const db = new DatabaseSync(args[1], { readOnly: true });
    try {
      return db.prepare(query).all();
    } finally {
      db.close();
    }
  }
  throw new Error('Usage: node apps/sync-worker/check-d1-schema.mjs (--sql | --stdin | --sqlite FILE) [--with-migrations]');
}

if (isMainScript(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const withMigrations = args.at(-1) === '--with-migrations';
    if (withMigrations) args.pop();
    const query = schemaQuery(withMigrations);
    if (args.length === 1 && args[0] === '--sql') {
      console.log(query);
    } else {
      const report = compareSchema(readRows(args, query), withMigrations);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid Wrangler JSON' : error.message);
    process.exitCode = 2;
  }
}
