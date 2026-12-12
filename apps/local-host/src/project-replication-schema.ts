import { artifactReplicationJournalSql, processItemReplicationJournalSql } from '@molis-ai/molis-work-module-artifacts';
import { replicaSchemaSql, replicaMarkSql } from '@molis-ai/molis-work-sync-journal';

const journal = (namespace: string) => replicaSchemaSql(namespace)
  + `\nINSERT OR IGNORE INTO ${namespace}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));`;
const mark = (namespace: string) => (key: string) => replicaMarkSql(key).replace(/\breplica_/gu, namespace + '_replica_');

const PROCESS_ITEMS_TRIGGERS_SQL = processItemReplicationJournalSql(mark('process_items'));

/** Platform owners form the current project baseline, before any mutation. */
export const PROJECT_REPLICATION_SCHEMA_SQL = [
  journal('artifacts'), journal('process_items'),
  artifactReplicationJournalSql(mark('artifacts')),
  PROCESS_ITEMS_TRIGGERS_SQL,
].join('\n');
