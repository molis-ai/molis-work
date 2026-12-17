import fs from 'node:fs';
import path from 'node:path';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { atomicWriteFileSync } from './atomic-write.js';
import { withFileLock } from './file-lock.js';

const errors = defineErrorCodes('storage', { document_invalid: 'invalid' });
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Opaque owner document. The trusted composition chooses the path; no business format or Home discovery here. */
export function createAtomicFileDocument(filename: string, authorize: () => void, options: { durable?: boolean } = {}): {
  read(): string | null;
  revision(): string;
  compareAndSet(expected: string | null, value: string): boolean;
  compareAndSetChecked(expected:string|null,value:string,validate:()=>void):boolean;
  withReadLock<R>(read:(current:string|null)=>R):R;
} {
  const target = path.resolve(filename), lock = target + '.lock.sqlite';
  const regular = (name: string) => {
    try {
      const stat = fs.lstatSync(name);
      if (!stat.isFile() || stat.isSymbolicLink()) throw errors.document_invalid('Document path is not a regular file', { key: 'common.error.invalid' });
      return true;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const read = () => {
    authorize(); if (!regular(target)) return null;
    try { return utf8.decode(fs.readFileSync(target)); }
    catch (error) {
      if (error instanceof TypeError) throw errors.document_invalid('Document contains invalid UTF-8', { key: 'common.error.invalid' });
      throw error;
    }
  };
  const replace=(expected:string|null,value:string,validate?:()=>void)=>{
    authorize();
    if ((expected !== null && typeof expected !== 'string') || typeof value !== 'string') throw errors.document_invalid('Invalid document value', { key: 'common.error.invalid' });
    if(utf8.decode(Buffer.from(value,'utf8'))!==value)throw errors.document_invalid('Document contains invalid Unicode', { key: 'common.error.invalid' });
    regular(lock);
    return withFileLock(lock,()=>{
      authorize();if(read()!==expected)return false;validate?.();authorize();atomicWriteFileSync(target,value,options);return true;
    });
  };
  return {
    read, revision() {
      authorize();
      const st = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (!st) return 'absent';
      if (!st.isFile()) throw errors.document_invalid('Document path is not a regular file', { key: 'common.error.invalid' });
      return [st.dev, st.ino, st.size, st.ctimeNs, st.mtimeNs].join('/');
    }, compareAndSet:(expected,value)=>replace(expected,value),
    compareAndSetChecked:(expected,value,validate)=>replace(expected,value,validate),
    withReadLock(inspect){authorize();regular(lock);return withFileLock(lock,()=>{const result=inspect(read());authorize();return result;});},
  };
}
