/** Team replica files are created per account. Business owners may still save local-only
 * preferences there. Their transaction must never append those changes to a sync journal. */
export function restrictTeamReplicaQueues(db: {
  exec(sql: string): unknown;
  prepare(sql: string): { all(): unknown[] };
}, allowedJournals: readonly string[] = []): void {
  const rows = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB '*_replica_changes'").all() as {name: string}[];
  for (const {name} of rows) {
    const match = /^([a-z][a-z0-9_]*)_replica_changes$/.exec(name);
    if (!match || allowedJournals.includes(match[1]!)) continue;
    // The guard persists with the bound SQLite file so a second owner connection
    // sees the same policy, including when its business write uses a different driver.
    db.exec(`CREATE TRIGGER IF NOT EXISTS team_exclude_${name} BEFORE INSERT ON ${name} BEGIN SELECT RAISE(IGNORE); END;`);
  }
}
