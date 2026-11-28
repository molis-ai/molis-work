import { platformErrorKind } from '@molis-ai/molis-work-contracts/platform/actions';
import type { DocumentAccess } from './sync-document.js';
import { canonicalDocumentValue, documentKey, type DocumentState } from './sync-document-state.js';
import { syncError } from './sync-errors.js';

function failureKind(error: unknown): unknown {
  if (!error || typeof error !== 'object') return undefined;
  const kind = 'kind' in error ? error.kind : undefined;
  return kind ?? ('code' in error && typeof error.code === 'string' ? platformErrorKind(error.code) : undefined);
}

/** Owner scope is checked without exporting a snapshot or reading external files. */
export function authorizeDocumentKey<T>(access:DocumentAccess<T>,state:DocumentState<T>,key:string,value?:unknown):void {
  documentKey(key);access.owner.authorize();access.owner.authorizeKey(state.data,key,value);access.owner.authorize();
}
/** Bound lists can omit inaccessible records, but never conceal a revoked account or a broken owner. */
export function documentKeyVisible<T>(access:DocumentAccess<T>,state:DocumentState<T>,key:string,value?:unknown):boolean {
  documentKey(key);access.owner.authorize();
  try { access.owner.authorizeKey(state.data,key,value); }
  catch(error) {
    access.owner.authorize();
    if (failureKind(error) === 'forbidden') return false;
    throw error;
  }
  access.owner.authorize();return true;
}

/** Read an authorized snapshot and check the returned value against the owner's scope before handing it out. */
export function documentRead<T>(access: DocumentAccess<T>, state: DocumentState<T>, key: string): unknown | null {
  try {
    authorizeDocumentKey(access, state, key);
    const value = access.owner.read(state.data, key);
    canonicalDocumentValue(value);
    authorizeDocumentKey(access, state, key, value);
    return structuredClone(value);
  } catch (error) {
    access.owner.authorize();
    const kind = failureKind(error);
    if (kind === 'unavailable') throw syncError('unavailable', '完整同步内容暂时不可用，原内容已保留', { sync_key: key });
    if (kind === 'forbidden') throw syncError('scope', '当前无权读取此同步内容，原内容已保留', { sync_key: key });
    throw syncError('invalid', error instanceof SyntaxError ? '同步内容格式无效，原内容已保留' : '无法读取完整同步内容，原内容已保留', { sync_key: key });
  }
}
