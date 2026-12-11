import { shareReplicaTriggerDefinitions } from './replica-triggers.js';
import type {ReplicaDatabase,ReplicaInputValue,ReplicaOutputValue} from '@molis-ai/molis-work-sync-journal';
import {syncError} from '@molis-ai/molis-work-sync-journal';

interface BorrowedConnection {
  exec(sql:string):unknown;
  prepare(sql:string):{get(...args:ReplicaInputValue[]):unknown;all(...args:ReplicaInputValue[]):unknown[];run(...args:ReplicaInputValue[]):unknown};
}
function row(value:unknown):Record<string,ReplicaOutputValue> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.values(value).some(v=>v!==null&&!['string','number','bigint'].includes(typeof v)&&!(v instanceof Uint8Array)))throw syncError('invalid','sync.journal_row_invalid');
  return value as Record<string,ReplicaOutputValue>;
}
/** One checked bridge for borrowed SQLite drivers whose result type is unknown. No owner tables are inspected. */
export function borrowedReplicaDatabase(db:BorrowedConnection):ReplicaDatabase {
  const adapter: ReplicaDatabase = {exec:sql=>db.exec(sql),prepare(sql){const s=db.prepare(sql);return {
    get(...args){const value=s.get(...args);return value===undefined?undefined:row(value);},
    all:(...args)=>s.all(...args).map(row),run:(...args)=>s.run(...args),
  };}};
  shareReplicaTriggerDefinitions(db, adapter);
  return adapter;
}

