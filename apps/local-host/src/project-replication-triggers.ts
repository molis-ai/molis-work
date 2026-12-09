import { partitionOfDatabasePath, PROJECT_GUIDANCE_JOURNAL } from '@molis-ai/molis-work-module-projects';
import { PERSONAL_SPACE_PROJECT_ID } from './personal-space.js';
import { readDatabaseSpace, restrictTeamReplicaQueues, sqliteBaselineTriggers, assertSqliteBaselineTriggers } from '@molis-ai/molis-work-storage';
import type { PluginDatabaseConnection } from './plugin-database-client.js';
import { PROJECT_DATABASE_BASELINE } from './project-database-schema.js';

export function teamProjectQueueTriggers(db:PluginDatabaseConnection,path:string):ReadonlyMap<string,string> {
  if (readDatabaseSpace(db)?.kind !== 'team') return new Map();
  const partition = partitionOfDatabasePath(path);
  return restrictTeamReplicaQueues(db, partition && partition.partitionId !== PERSONAL_SPACE_PROJECT_ID ? [PROJECT_GUIDANCE_JOURNAL] : []);
}

let expected: ReadonlyMap<string, string> | undefined;
/** Current platform triggers are checked read-only. Missing or changed triggers never cause an in-place schema repair. */
export function projectReplicationTriggers(db: PluginDatabaseConnection): ReadonlyMap<string, string> {
  expected ??= sqliteBaselineTriggers(PROJECT_DATABASE_BASELINE.schema);
  assertSqliteBaselineTriggers(db, expected);
  return expected;
}
