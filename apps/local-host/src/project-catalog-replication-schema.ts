import {createTeamProjectTitleDraftSchema,installProjectReplicationJournal,installPartitionEnablementJournal} from '@molis-ai/molis-work-module-projects';
import { type SqliteDatabase } from '@molis-ai/molis-work-storage';
import type {StorageSpace} from '@molis-ai/molis-work-contracts/platform/storage';
import { replicaSchemaSql, replicaMarkSql, initializeReplica, namespacedReplicaDatabase, type ReplicaInputValue } from '@molis-ai/molis-work-sync-journal';
import { borrowedReplicaDatabase } from '@molis-ai/molis-work-module-sync-replication';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';

export const partitionEnablementJournal=(db:SqliteDatabase)=>namespacedReplicaDatabase(borrowedReplicaDatabase({exec:sql=>db.exec(sql),prepare:sql=>db.prepare<ReplicaInputValue[]>(sql)}),'partition_enablement');
export const projectCatalogJournal=(db:SqliteDatabase)=>namespacedReplicaDatabase(borrowedReplicaDatabase({exec:sql=>db.exec(sql),prepare:sql=>db.prepare<ReplicaInputValue[]>(sql)}),'project_catalog');
/** Fresh catalog baseline only. Normal opens never create tables or restore missing journal state. */
export function createProjectCatalogReplicationSchema(db:SqliteDatabase,kind:StorageSpace['kind']){
  db.exec(replicaSchemaSql('project_catalog'));initializeReplica(projectCatalogJournal(db));
  if (kind === 'team') createTeamProjectTitleDraftSchema(db);
  installProjectReplicationJournal(db,(key,condition)=>replicaMarkSql(key,kind!=='local'?`(${condition}) AND ${key}<>'${PERSONAL_SPACE_PROJECT_ID.replaceAll("'","''")}'`:'0=1','project_catalog'),kind==='team');
  // The person's enablement list (V4) is its own kind: personal space included, since it never creates or admits a partition.
  db.exec(replicaSchemaSql('partition_enablement'));initializeReplica(partitionEnablementJournal(db));
  installPartitionEnablementJournal(db,key=>replicaMarkSql(key,kind==='personal'?'1=1':'0=1','partition_enablement'));
}
