import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { SecretStore } from './file-secret-store.js';

const localPayloadErrors = defineErrorCodes('storage', {
  local_payload_invalid: 'invalid', local_payload_key_unavailable: 'unavailable',
});
interface AeadInput { key: Uint8Array; aad: Uint8Array }
function checkAeadInput(input: AeadInput & {plaintext?:Uint8Array}): void {
  if (!(input.key instanceof Uint8Array) || input.key.byteLength !== 32) throw localPayloadErrors.local_payload_invalid('Invalid AEAD key', { key: 'common.error.invalid' });
  if (!(input.aad instanceof Uint8Array)) throw localPayloadErrors.local_payload_invalid('Invalid AEAD associated data', { key: 'common.error.invalid' });
  if (input.plaintext !== undefined && !(input.plaintext instanceof Uint8Array)) throw localPayloadErrors.local_payload_invalid('Invalid AEAD plaintext', { key: 'common.error.invalid' });
}
function decodeAeadPart(value: string | undefined): Buffer {
  if (value === undefined || !/^[A-Za-z0-9_-]*$/u.test(value)) throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' });
  const bytes=Buffer.from(value,'base64url');
  if(bytes.toString('base64url')!==value) throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' });
  return bytes;
}
/** Shared synchronous byte primitive. Each caller retains its own fixed format prefix and authenticated scope. */
export function sealLocalAead(prefix: string, input: AeadInput & {plaintext:Uint8Array}): string {
  checkAeadInput(input);
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',input.key,iv);
  cipher.setAAD(input.aad);
  const ciphertext=Buffer.concat([cipher.update(input.plaintext),cipher.final()]);
  return `${prefix}.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}
export function openLocalAead(prefix: string,input: AeadInput & {encrypted:string}): Uint8Array {
  checkAeadInput(input);
  if(typeof input.encrypted!=='string') throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' });
  const parts=input.encrypted.split('.');
  if(parts.length!==4||parts[0]!==prefix) throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' });
  const iv=decodeAeadPart(parts[1]),tag=decodeAeadPart(parts[2]),ciphertext=decodeAeadPart(parts[3]);
  if(iv.byteLength!==12||tag.byteLength!==16) throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' });
  try {
    const decipher=createDecipheriv('aes-256-gcm',input.key,iv);decipher.setAAD(input.aad);decipher.setAuthTag(tag);
    return new Uint8Array(Buffer.concat([decipher.update(ciphertext),decipher.final()]));
  } catch { throw localPayloadErrors.local_payload_invalid('Invalid AEAD sealed value', { key: 'common.error.invalid' }); }
}

const PREFIX="molis-work-local-payload-v1";
/** Technical encryption only. The owner fixes the key reference, scope and complete persisted-data predicate. */
export function createLocalPayloadProtection(options:{
  secrets:Pick<SecretStore,'get'|'createIfAbsent'>;
  keyRef:string;
  scope:string;
  authorize():void;
  hasProtectedData():boolean;
}):SyncLocalProtection {
  if(!options.keyRef.trim()||!options.scope.trim()) throw localPayloadErrors.local_payload_invalid('Local payload protection lacks a key reference or scope', { key: 'common.error.invalid' });
  const check=()=>options.authorize();
  const unavailable=():never=>{throw localPayloadErrors.local_payload_key_unavailable('Local sync key unavailable', { key: 'workbench.sync-error.key-unavailable' });};
  const identityRef=options.keyRef+':identity',fingerprint=(key:Uint8Array)=>createHash('sha256').update(key).digest('hex');
  const readState=()=>{
    check();
    let raw=options.secrets.get(options.keyRef);check();
    const identity=options.secrets.get(identityRef);check();
    if(identity!==null&&!/^[a-f0-9]{64}$/.test(identity))unavailable();
    // Another process can publish both entries between these reads. Once we see a
    // registration, accept only its matching key under the same, still present registration.
    if(raw===null&&identity!==null){
      raw=options.secrets.get(options.keyRef);check();
      const current=options.secrets.get(identityRef);check();
      if(current!==identity)unavailable();
    }
    const key=raw===null?null:Buffer.from(raw,'base64');
    if(key&&(key.length!==32||key.toString('base64')!==raw))unavailable();
    if(identity&&(!key||fingerprint(key)!==identity))unavailable();
    return {key,identity};
  };
  const keyForWrite=()=>{
    let state=readState();if(state.key&&state.identity)return state.key;
    const used=options.hasProtectedData();check();state=readState();if(state.key&&state.identity)return state.key;
    if(used)unavailable();
    if(!state.key){check();options.secrets.createIfAbsent(options.keyRef,randomBytes(32).toString('base64'));check();state=readState();}
    if(!state.key)return unavailable();
    check();options.secrets.createIfAbsent(identityRef,fingerprint(state.key));check();
    state=readState();if(!state.key||!state.identity)return unavailable();return state.key;
  };
  const aad=(binding:string)=>Buffer.from(JSON.stringify([PREFIX,options.scope,binding]),'utf8');
  return {
    accessRevision() {
      const { key, identity } = readState();
      if (!key || !identity) return unavailable();
      return createHash('sha256').update(JSON.stringify([PREFIX, options.scope, identity])).digest('base64url');
    },
    seal(plaintext,binding){
      check();const key=keyForWrite(),sealed=sealLocalAead(PREFIX,{key,aad:aad(binding),plaintext});check();return Buffer.from(sealed,'utf8');
    },
    open(sealed,binding){
      check();const {key,identity}=readState();if(!key||!identity)return unavailable();
      let encrypted:string;try{encrypted=new TextDecoder('utf-8',{fatal:true}).decode(sealed);}catch{throw localPayloadErrors.local_payload_invalid('Encrypted local payload is not UTF-8', { key: 'common.error.invalid' });}
      const value=openLocalAead(PREFIX,{key,aad:aad(binding),encrypted});check();return value;
    },
  };
}
