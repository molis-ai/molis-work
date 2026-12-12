import {readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

// Exercise service-side D1 handlers against the same SQLite transaction as the WASM Worker.
export function openD1(record = () => {}) {
  const sql = new DatabaseSync(':memory:');
  const baselines = new URL('../../server/migrations/', import.meta.url);
  for (const file of readdirSync(baselines).filter(file => file.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, baselines), 'utf8'));
  }
  class Statement {
    constructor(query, args = []) { this.query = query; this.args = args; }
    bind(...args) { return new Statement(this.query, args); }
    execute() {
      const stmt = sql.prepare(this.query);
      const numbered = [...this.query.matchAll(/\?(\d+)/g)].map(match => match[1]);
      const args = numbered.length
        ? [Object.fromEntries(numbered.map(index => ['?' + index, this.args[Number(index) - 1]]))]
        : this.args.map(arg => arg instanceof ArrayBuffer ? new Uint8Array(arg) : arg);
      const results = stmt.all(...args).map(row => ({ ...row }));
      const changes = sql.prepare('SELECT changes() AS changes').get().changes;
      return { success: true, results, meta: { changes } };
    }
    async first(column) {
      record("first");
      const row = this.execute().results[0];
      return (column ? row?.[column] : row) ?? null;
    }
    async all() { record("all"); return this.execute(); }
    async run() { return this.all(); }
  }
  class D1Database {
    prepare(query) { return new Statement(query); }
    async batch(statements) {
      record('batch');
      sql.exec('BEGIN');
      try {
        const results = statements.map(stmt => stmt.execute());
        sql.exec('COMMIT');
        return results;
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    }
  }
  return {sql,db:new D1Database()};
}
