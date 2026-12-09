import { assertSqliteBaselineTriggers } from './sqlite-baseline-inspection.js';
import type { SqliteBaselineDatabase } from './sqlite-baseline.js';

/** Team owners may save local-only data, but those writes must never enter a private sync queue.
 * Return the exact Storage definitions so verified plugin statements can run these guards too. */
export function restrictTeamReplicaQueues(db: SqliteBaselineDatabase, allowedJournals: readonly string[] = []): ReadonlyMap<string,string> {
  const guards = new Map<string,string>();
  const rows = db.prepare(`SELECT q.name, g.name AS installed FROM sqlite_schema q
    LEFT JOIN sqlite_schema g ON g.type='trigger' AND g.name='team_exclude_' || q.name
    WHERE q.type='table' AND q.name GLOB '*_replica_changes'`).all() as {name:string;installed:string|null}[];
  for (const {name,installed} of rows) {
    const match = /^([a-z][a-z0-9_]*)_replica_changes$/.exec(name);
    if (!match || allowedJournals.includes(match[1]!)) continue;
    const trigger = 'team_exclude_' + name;
    const body = `${trigger} BEFORE INSERT ON ${name} BEGIN SELECT RAISE(IGNORE); END`;
    if (!installed) db.exec('CREATE TRIGGER IF NOT EXISTS ' + body);
    guards.set(trigger, 'CREATE TRIGGER ' + body);
  }
  assertSqliteBaselineTriggers(db, guards);
  return guards;
}
