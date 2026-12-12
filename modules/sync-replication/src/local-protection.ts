import { homeSqlitePath, readSqliteStore, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type { SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { existsSync } from 'node:fs';
import { withSyncDatabase } from './database.js';
import { syncError } from './sync-errors.js';

/** The current local format pins the trusted owner's choice. Removing a port cannot downgrade saved bodies. */
export function pinSyncProtection(home:string,namespace:string,authorize:()=>void,protection?:SyncLocalProtection):void {
  authorize();withSyncDatabase(home,db=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      const protectedMode=protection?1:0;
      const row=db.prepare('SELECT protected FROM sync_payload_modes WHERE namespace=?').get(namespace);
      if(row&&row.protected!==protectedMode)throw syncError('scope','sync.protection_changed');
      if(!row)db.prepare('INSERT INTO sync_payload_modes VALUES (?,?)').run(namespace,protectedMode);
      authorize();db.exec('COMMIT');
    }catch(error){rollbackPreservingError(error, () => db.exec('ROLLBACK'));throw error;}
  });
}

/** Public technical predicate for the key owner; never reads or decrypts another owner's business records. */
export function hasProtectedSyncPayloads(home:string,namespace:string):boolean {
  const file=homeSqlitePath(home,'sync');
  if(!existsSync(file))return false;
  return readSqliteStore(file,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_payload_modes'").get())return false;
    return !!db.prepare(`SELECT 1 FROM sync_payload_modes WHERE namespace=? AND protected=1 AND
    (EXISTS(SELECT 1 FROM sync_blob_parts WHERE namespace=?) OR
     EXISTS(SELECT 1 FROM sync_failures WHERE namespace=? AND event IS NOT NULL))`).get(namespace,namespace,namespace);
  });
}
