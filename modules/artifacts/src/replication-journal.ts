import { ARTIFACT_TABLES, PROCESS_ITEM_TABLES, type ArtifactsSqliteDatabase, type VersionStoreTables } from './repository.js';

/** Technical journal operations are injected; the owner chooses its business tables and stable key. */
export function installArtifactReplicationJournal(db: ArtifactsSqliteDatabase, mark: (keyExpression: string) => string, seed: (projectId: string, artifactId: string) => void): void {
  installVersionJournal(db, ARTIFACT_TABLES, 'artifacts', 'artifact', mark, seed);
}
export function installProcessItemReplicationJournal(db: ArtifactsSqliteDatabase, mark: (keyExpression: string) => string, seed: (projectId: string, artifactId: string) => void): void {
  installVersionJournal(db, PROCESS_ITEM_TABLES, 'process_items', 'process_item', mark, seed);
}
function portableLibraryVersionSql(alias: string): string {
  // Only library-kept versions travel (`fixed-version-replication-shape.ts`): owner-kept rows (`content_ref = version_uuid`)
  // and restored `unavailable://` placeholders never enter the personal sync journal.
  return `${alias}.content_kind='reference' AND ${alias}.content_ref IS NOT NULL AND ${alias}.content_ref<>${alias}.version_uuid AND ${alias}.content_ref NOT GLOB 'unavailable://*'`;
}

function hasPortableLibraryVersionSql(tables: VersionStoreTables, row: string): string {
  // A line has a non-empty self-contained portable closure iff it has at least one portable root (`supersedes_version IS NULL`).
  return `EXISTS (SELECT 1 FROM ${tables.versions} v WHERE v.artifact_id=${row}.artifact_id AND v.visibility='${tables.visibility}' AND v.supersedes_version IS NULL AND ${portableLibraryVersionSql('v')})`;
}

function installVersionJournal(db: ArtifactsSqliteDatabase, tables: VersionStoreTables, namespace: string, kind: string,
  mark: (keyExpression: string) => string, seed: (projectId: string, artifactId: string) => void): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(namespace + '_sync_identity_insert')) return;
    const seedFilter = tables.library
      ? ` AND ${hasPortableLibraryVersionSql(tables, tables.identities)}`
      : '';
    for (const row of db.prepare('SELECT project_id,artifact_id FROM ' + tables.identities + ' WHERE visibility=? AND kept_by_owner=0' + seedFilter + ' ORDER BY artifact_id').all(tables.visibility) as { project_id: string; artifact_id: string }[]) seed(row.project_id, row.artifact_id);
    db.exec(versionJournalSql(tables, namespace, kind, mark));
  }).immediate();
}

/** The current complete platform baseline uses the owner projection shared with journal construction. */
export function artifactReplicationJournalSql(mark: (keyExpression: string) => string): string {
  return versionJournalSql(ARTIFACT_TABLES, 'artifacts', 'artifact', mark);
}
export function processItemReplicationJournalSql(mark: (keyExpression: string) => string): string {
  return versionJournalSql(PROCESS_ITEM_TABLES, 'process_items', 'process_item', mark);
}
function versionJournalSql(tables: VersionStoreTables, namespace: string, kind: string, mark: (keyExpression: string) => string): string {
  const statements: string[] = [];
  for (const [table, label] of [[tables.identities, 'identity'], [tables.versions, 'version']]) {
    for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = operation === 'DELETE' ? 'OLD' : 'NEW';
      const matchVisibility = `${row}.visibility='${tables.visibility}'`;
      const project = table === tables.identities
        ? row + '.project_id'
        : `(SELECT project_id FROM ${tables.identities} WHERE artifact_id=${row}.artifact_id AND visibility='${tables.visibility}')`;
      // Cascading parent deletion is represented by the identity tombstone, not a child with a missing project.
      // A line that only indexes versions their owner keeps is rebuilt from the owner on each device (batch 111): it is not a fact to replicate.
      // Restored `unavailable://` placeholders (and versions whose `supersedes_version` chain depends on them) likewise do not travel,
      // so identity INSERT/UPDATE and version INSERT/UPDATE require at least one portable root on the line.
      const shared = table === tables.identities
        ? `${row}.kept_by_owner=0${tables.library && operation !== 'DELETE' ? ` AND ${hasPortableLibraryVersionSql(tables, row)}` : ''}`
        : `NOT EXISTS (SELECT 1 FROM ${tables.identities} WHERE artifact_id=${row}.artifact_id AND visibility='${tables.visibility}' AND kept_by_owner=1)${tables.library ? ` AND ${portableLibraryVersionSql(row)}${operation !== 'DELETE' ? ` AND ${hasPortableLibraryVersionSql(tables, row)}` : ''}` : ''}`;
      const when = table === tables.identities ? ` WHEN ${matchVisibility} AND ${shared}` : ` WHEN ${matchVisibility} AND ${project} IS NOT NULL AND ${shared}`;
      statements.push('CREATE TRIGGER ' + namespace + '_sync_' + label + '_' + operation.toLowerCase()
        + ' AFTER ' + operation + ' ON ' + table + when + ' BEGIN ' + mark("json_array(" + project + ",'" + kind + "'," + row + '.artifact_id)') + ' END;');
    }
  }
  return statements.join('\n');
}
