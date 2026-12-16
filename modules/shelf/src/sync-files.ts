import type {SyncDocumentStorage} from '@molis-ai/molis-work-plugin-sdk';
import path from 'node:path';
import { shelfErrors } from './errors.js';
import { shelfFileDigest, shelfFolderDigest } from './file-hash.js';
import { diskName } from './item-names.js';
import { shelfSyncRelative, type ShelfPortableFile, type ShelfPortableItem, type ShelfPortableRecord } from './sync-shape.js';

type Files = NonNullable<SyncDocumentStorage['files']>;
export function shelfPortableHash(record: Pick<ShelfPortableRecord,'kind'>, files: readonly ShelfPortableFile[]): string {
  if (!files.length) return '';
  if (record.kind !== 'folder') return files[0]!.digest;
  return shelfFolderDigest(files);
}
export function shelfPortableBytes(file: ShelfPortableFile): Buffer {
  if (typeof file.data !== 'string') throw shelfErrors.invalid_file('Incomplete file restore', { key: 'common.error.invalid' });
  const bytes = Buffer.from(file.data,'base64');
  if (bytes.byteLength !== file.size || shelfFileDigest(bytes) !== file.digest) throw shelfErrors.hash_changed('Synced file size or digest mismatch', { key: 'common.error.invalid' });
  return bytes;
}
export function readShelfPortableFiles(port: Files, relative: string, record: ShelfPortableRecord & { reference_only?: boolean }): ShelfPortableFile[] {
  if (!relative) {
    if (record.reference_only === true && record.copy_hash === '') return [];
    if (record.copy_hash !== '' || record.size_bytes !== 0) throw shelfErrors.invalid_file('Shelf item has no source path', { key: 'common.error.invalid' });
    return [];
  }
  const entries = record.kind === 'folder' ? record.children.map(child=>({ relative: child.relative, source: path.join(relative,child.relative), size: child.size_bytes }))
    : [{ relative: record.name, source: relative, size: record.size_bytes }];
  const files = entries.map(entry => {
    if(!shelfSyncRelative(entry.source))throw shelfErrors.path_invalid("File path outside the current Shelf item", { key: "common.error.invalid" });
    let bytes: Buffer;
    try {
      const stat=port.stat(entry.source);
      if(!stat)throw shelfErrors.sync_unavailable('Shelf sync source is missing', { key: 'workbench.shelf.error.sync-unavailable' });
      if(stat.kind!=='file'||stat.size!==entry.size||stat.size>(record.kind==='folder'?64:32)*1024*1024)
        throw shelfErrors.hash_changed('Shelf sync source type or size changed', { key: 'workbench.shelf.error.sync-changed' });
      const data=port.read(entry.source);
      if(!data)throw shelfErrors.sync_unavailable('Shelf sync source could not be read', { key: 'workbench.shelf.error.sync-unavailable' });
      bytes=Buffer.from(data);
    } catch(error) {
      if(error&&typeof error==='object'&&'code' in error&&['ENOENT','EACCES','EPERM'].includes(String(error.code)))
        throw shelfErrors.sync_unavailable('Shelf sync source inaccessible', { key: 'workbench.shelf.error.sync-unavailable' });
      throw error;
    }
    return { relative: entry.relative, digest: shelfFileDigest(bytes), size: bytes.byteLength, data: bytes.toString('base64') };
  });
  if(shelfPortableHash(record,files)!==record.copy_hash)throw shelfErrors.hash_changed('Shelf copy changed outside the catalog', { key: 'workbench.shelf.error.sync-changed' });
  return files;
}

/** Stage complete bytes before the catalog can reference them; an existing version is verified, never overwritten. */
function immutable(port: Files, relative: string, bytes: Buffer): void {
  if(!shelfSyncRelative(relative))throw shelfErrors.path_invalid('File path outside the current Shelf item', { key: 'common.error.invalid' });
  if(port.stat(relative)){
    const existing=port.read(relative);
    if(!existing||shelfFileDigest(existing)!==shelfFileDigest(bytes))throw shelfErrors.hash_changed('Saved Shelf version has different bytes', { key: 'workbench.sync-error.copy-target-changed' });
    return;
  }
  port.create(relative,bytes);
}
export function stageShelfPortableFiles(port: Files, item: ShelfPortableItem, authorize:()=>void): string {
  const { record,files }=item;
  if(shelfPortableHash(record,files)!==record.copy_hash)throw shelfErrors.hash_changed('Shelf file manifest digest mismatch', { key: 'common.error.invalid' });
  // Verify every body before any destination path is created.
  const bodies=files.map(file=>({file,bytes:shelfPortableBytes(file)}));authorize();
  if(!files.length)return '';
  const base=path.join('files',record.item_id,'versions',record.copy_hash,diskName(record.name));
  for(const {file,bytes}of bodies){authorize();immutable(port,record.kind==='folder'?path.join(base,file.relative):base,bytes);}
  authorize();return base;
}
