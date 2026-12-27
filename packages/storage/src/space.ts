import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { StorageSpace, SpaceAssetRef } from '@molis-ai/molis-work-contracts/platform/storage';
import { openSqliteConnection, type SqliteDatabase } from './sqlite-connection.js';

export type { StorageSpace, SpaceAssetRef };
const FILE = 'storage-space.json';
// Apply the same descriptor read budget before publishing the file.
const SPACE_METADATA_BYTES = 4096;
const SPACE_TABLE_DEFINITION = 'molis_storage_space (singleton INTEGER PRIMARY KEY CHECK(singleton=1), space_id TEXT NOT NULL, descriptor TEXT NOT NULL)';
export const STORAGE_SPACE_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS ${SPACE_TABLE_DEFINITION};`;

function validate(value: StorageSpace): StorageSpace {
  if (!value || typeof value.spaceId!=='string' || !/^space_[a-zA-Z0-9_-]+$/.test(value.spaceId)) throw new Error('SPACE_METADATA_INVALID');
  if (value.kind === 'local') {
    if (value.ownerUserId !== null || value.teamId !== null || value.issuer !== null || value.applicationId !== null) throw new Error('SPACE_METADATA_INVALID');
  } else if (value.kind === 'team') {
    const { applicationId, issuer, ownerUserId, teamId } = value;
    if (ownerUserId !== null || typeof issuer !== 'string' || !issuer.trim() || typeof applicationId !== 'string' || !applicationId.trim()
      || typeof teamId !== 'string' || !teamId.trim() || value.spaceId !== teamSpaceId(issuer, applicationId, teamId)) throw new Error('SPACE_METADATA_INVALID');
  } else {
    const { applicationId, issuer, ownerUserId } = value;
    if (value.kind !== 'personal' || value.teamId !== null ||
        typeof issuer !== 'string' || !issuer.trim() || typeof applicationId !== 'string' || !applicationId.trim() ||
        typeof ownerUserId !== 'string' || !ownerUserId.trim() || value.spaceId !== personalSpaceId(issuer, applicationId, ownerUserId)) {
      throw new Error('SPACE_METADATA_INVALID');
    }
  }
  return Object.freeze({spaceId:value.spaceId,kind:value.kind,ownerUserId:value.ownerUserId,teamId:value.teamId,issuer:value.issuer,applicationId:value.applicationId});
}

/** Stable across devices; never based on mutable names, emails or OS paths. */
function personalSpaceId(issuer: string, applicationId: string, userId: string): string {
  const key = JSON.stringify([issuer, applicationId, userId]);
  return 'space_' + createHash('sha256').update(key).digest('hex');
}

export function personalStorageSpace(issuer: string, applicationId: string, userId: string): StorageSpace {
  return validate({spaceId:personalSpaceId(issuer, applicationId, userId),kind:'personal',ownerUserId:userId,teamId:null,issuer,applicationId});
}

function teamSpaceId(issuer: string, applicationId: string, teamId: string): string {
  const key = JSON.stringify([issuer, applicationId, 'TENANT', teamId]);
  return 'space_' + createHash('sha256').update(key).digest('hex');
}

/** Team facts share an identity across member replicas, each in its own Home. */
export function teamStorageSpace(issuer: string, applicationId: string, teamId: string): StorageSpace {
  return validate({spaceId:teamSpaceId(issuer,applicationId,teamId),kind:'team',ownerUserId:null,teamId,issuer,applicationId});
}

/** A Home is one immutable ownership scope. Existing Homes become local in place. */
export function ensureStorageSpace(home: string, expected?: StorageSpace): StorageSpace {
  const requested = expected && validate(expected);
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const file=path.join(home,FILE);
  const value=requested ?? {spaceId:'space_'+randomUUID(),kind:'local',ownerUserId:null,teamId:null,issuer:null,applicationId:null};
  // Publish a fully written file atomically without replacing a competing owner.
  if (!fs.existsSync(file)) {
    const contents=JSON.stringify(value)+'\n';
    if(Buffer.byteLength(contents)>SPACE_METADATA_BYTES)throw new Error('SPACE_METADATA_INVALID');
    const temp=path.join(home,`.space-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp,contents,{flag:'wx',mode:0o600});
      try { fs.linkSync(temp,file); } catch(error) { if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error; }
    } finally { if(fs.existsSync(temp))fs.unlinkSync(temp); }
  }
  const stored=readStorageSpace(home);if(!stored)throw new Error('SPACE_METADATA_INVALID');
  if(requested && JSON.stringify(stored)!==JSON.stringify(requested))throw new Error('SPACE_OWNERSHIP_MISMATCH');
  return stored;
}

/** Existing ownership only. Copy previews never create a Home descriptor. */
export function readStorageSpace(home:string):StorageSpace|null {
 const file=path.join(home,FILE);let fd:number;
 try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ENOENT')return null;throw error;}
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>SPACE_METADATA_BYTES)throw new Error('SPACE_METADATA_INVALID');return validate(JSON.parse(fs.readFileSync(fd,'utf8')));}finally{fs.closeSync(fd);}
}

export interface SpaceDatabase {
  exec(sql:string):unknown;
  prepare(sql:string):{get(...args:unknown[]):unknown;run(...args:unknown[]):unknown};
}

/** Read existing ownership without assigning or changing the database's space. */
export function readDatabaseSpace(db: SpaceDatabase): StorageSpace | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='molis_storage_space'").get()) return null;
  const row = db.prepare('SELECT space_id,descriptor FROM molis_storage_space WHERE singleton=1').get() as { space_id: string; descriptor: string } | undefined;
  if (!row) return null;
  const space = validate(JSON.parse(row.descriptor));
  if (row.space_id !== space.spaceId) throw new Error('SPACE_METADATA_INVALID');
  return space;
}

/** Normalized ownership for every record/version/blob reference owned by this store.
 * Never enumerate business tables or relabel a database from another space.
 */
export function bindDatabaseSpace(db:SpaceDatabase,space:StorageSpace):void {
  const owner = validate(space);
  const descriptor = JSON.stringify(owner);
  const verify = () => {
    const row = db.prepare('SELECT space_id,descriptor FROM molis_storage_space WHERE singleton=1').get() as
      { space_id: string; descriptor: string } | undefined;
    if (row && (row.space_id !== owner.spaceId || row.descriptor !== descriptor)) throw new Error('SPACE_OWNERSHIP_MISMATCH');
    return row !== undefined;
  };
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='molis_storage_space'").get() && verify()) return;
  db.exec(STORAGE_SPACE_SCHEMA_SQL);
  db.prepare('INSERT INTO molis_storage_space VALUES (1,?,?) ON CONFLICT(singleton) DO NOTHING').run(owner.spaceId, descriptor);
  if (!verify()) throw new Error('SPACE_OWNERSHIP_MISMATCH');
}

export function spaceAssetRef(space:StorageSpace,owner:string,assetId:string,projectId?:string):SpaceAssetRef {
  validate(space);
  if(!owner || !assetId)throw new Error('ASSET_ID_REQUIRED');
  return {spaceId:space.spaceId,owner,assetId,...(projectId?{projectId}:{})};
}

interface CatalogReader {prepare(sql:string):{get():unknown}}
const probeErrors=defineErrorCodes('storage',{catalog_probe_busy:'conflict'});
export function catalogOwner(db:CatalogReader):string|null {
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalog_meta'").get())return null;
  const row=db.prepare("SELECT value FROM catalog_meta WHERE key = 'owner'").get() as {value:unknown}|undefined;
  return typeof row?.value==='string'?row.value:null;
}
function catalogVersion(db:CatalogReader):number {
  const row=db.prepare("SELECT value FROM catalog_meta WHERE key = 'schema_version'").get() as {value:unknown}|undefined;
  return Number(row?.value);
}
/** The catalog's version, read only. No catalog table, or no version in it, reads as 0: no version at all, which only an open can judge. */
export function catalogSchemaVersion(db:CatalogReader):number {
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalog_meta'").get())return 0;
  const version=catalogVersion(db);
  return Number.isInteger(version)?version:0;
}
function fileState(filename:string){
  const stat=fs.statSync(filename,{bigint:true});
  return {stamp:[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'),wal:fs.existsSync(filename+'-wal'),shm:fs.existsSync(filename+'-shm'),journal:fs.existsSync(filename+'-journal')};
}
/** Early refusal only; the normal writer must still validate its own live owner/version before business effects.
 * A closed WAL file is inspected without creating sidecars. A live WAL is read normally, never ignored by immutable mode.
 * Partial journals or a change during a closed-file observation are refused, not repaired or checkpointed.
 */
export function inspectCatalogFile(filename:string):{owner:string|null;version:number}{
  const before=fileState(filename);
  if(before.journal||before.wal!==before.shm)throw probeErrors.catalog_probe_busy('Catalog journal is not ready', { key: 'workbench.storage.error.catalog-busy' });
  const uri=pathToFileURL(filename);uri.searchParams.set('mode','ro');if(!before.wal)uri.searchParams.set('immutable','1');
  // A live WAL reader opens the way the resident catalog connection does, so closing it leaves that connection's locks alone;
  // immutable reads take no locks at all, and are only for closed files.
  const db=before.wal?openSqliteConnection(filename,{readonly:true,fileMustExist:true}):new DatabaseSync(uri.href,{readOnly:true,allowExtension:false});let result:{owner:string|null;version:number};
  try{db.exec('BEGIN');const owner=catalogOwner(db);result={owner,version:owner===null?Number.NaN:catalogVersion(db)};db.exec('COMMIT');}finally{db.close();}
  const after=fileState(filename);
  if(after.stamp!==before.stamp||after.journal||after.wal!==before.wal||after.shm!==before.shm)throw probeErrors.catalog_probe_busy('Catalog changed during inspection', { key: 'workbench.storage.error.catalog-busy' });
  return result;
}

/** Existing local catalog schema metadata; the Host supplies identity and baseline schema version. */
export class LocalCatalogMetadata {
  constructor(private readonly db: SqliteDatabase) {}
  create(): void {
    this.db.exec(`CREATE TABLE catalog_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }
  initialize(owner: string, version: number): void {
    this.db.prepare("INSERT INTO catalog_meta (key, value) VALUES (?, ?)").run("owner", owner);
    this.db.prepare("INSERT INTO catalog_meta (key, value) VALUES (?, ?)").run("schema_version", String(version));
  }
  owner(): string | null {
    return catalogOwner(this.db);
  }
  version(): number {
    return catalogVersion(this.db);
  }
  setVersion(version: number): void {
    this.db.prepare("UPDATE catalog_meta SET value = ? WHERE key = 'schema_version'").run(String(version));
  }

  setOwner(owner: string): void {
    const changed = Number(this.db.prepare("UPDATE catalog_meta SET value = ? WHERE key = 'owner'").run(owner).changes);
    if (changed === 0) this.db.prepare("INSERT INTO catalog_meta (key, value) VALUES (?, ?)").run("owner", owner);
  }
}
