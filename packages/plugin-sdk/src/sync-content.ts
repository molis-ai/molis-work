import { constants as bufferConstants } from "node:buffer";
import { createHash } from "node:crypto";
import { deflateRaw, deflateRawSync, inflateRaw } from "node:zlib";
import type { SyncBlobReference, SyncBlobSource, SyncContentCodec } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { promisify } from "node:util";
import { syncError } from "./sync-errors.js";

/** Run up to four parts at once, refilling each slot as soon as it becomes free. */
export async function transferSyncParts(
  count: number,
  transfer: (part: number, signal: AbortSignal) => Promise<void>,
  parent?: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let next = 0;

  async function worker() {
    while (!signal.aborted && next < count) {
      try {
        await transfer(next++, signal);
      } catch (error) {
        controller.abort(error);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, count) }, worker));
  signal.throwIfAborted();
}

const deflate = promisify(deflateRaw);

const inflate = promisify(inflateRaw);

const PART = 1024 * 1024, INLINE = 64 * 1024, COMPRESS_MIN = 4 * 1024;

/** [L5] Physical V8 single-Buffer ceiling (`buffer.constants.MAX_LENGTH`); account quota is enforced dynamically by the sync server. */
const V8_MAX_BUFFER_BYTES = bufferConstants.MAX_LENGTH;

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw syncError('invalid', 'sync.content_format_invalid');
  return value as Record<string, unknown>;
}

function reference(value: unknown): SyncBlobReference {
  const ref = object(value);
  if (Object.keys(ref).length !== 2 || typeof ref.digest !== 'string' || !/^[a-f0-9]{64}$/.test(ref.digest) || !Number.isSafeInteger(ref.size) || Number(ref.size) < 1) throw syncError('invalid', 'sync.content_reference_invalid');
  return { digest: ref.digest, size: Number(ref.size) };
}

async function inflateBounded(compressed: Uint8Array, expectedSize: number, expectedDigest: string): Promise<Buffer> {
  let raw: Buffer;
  try {
    raw = await inflate(compressed, { maxOutputLength: expectedSize });
  } catch {
    throw syncError('invalid', 'sync.decompression_failed');
  }
  if (raw.length !== expectedSize || hash(raw) !== expectedDigest) throw syncError('invalid', 'sync.content_checksum_failed');
  return raw;
}

export interface SyncJsonContentOptions {
  spaceId: string;
  authorize(): void;
  /** Only an owner's already portable business value, never a database or arbitrary filesystem. */
  project?(key: string, value: unknown, put: (bytes: Uint8Array) => SyncBlobReference): unknown;
  restore?(key: string, value: unknown, read: (reference: SyncBlobReference) => Promise<Uint8Array>): Promise<unknown>;
}

/** Shared content-addressed transport projection; ownership and semantic validation remain with the adapter. */
export function createSyncJsonContent(options: SyncJsonContentOptions): SyncContentCodec {
  const keyCheck = (key: string) => { options.authorize(); if (!key || key.length > 500) throw syncError('invalid', 'sync.asset_key_invalid'); };
  // Both encoder entry points share the exact same chunk boundaries and envelope decisions.
  function* project(key:string, input:unknown):Generator<Buffer, ReturnType<SyncContentCodec['encode']>, Buffer>{
    keyCheck(key); const blobs = new Map<string, SyncBlobSource>();
    const put = (bytes: Uint8Array): SyncBlobReference => {
      options.authorize(); if (!bytes.byteLength) throw syncError('invalid', 'sync.content_empty');
      const ref = { digest: hash(bytes), size: bytes.byteLength }; blobs.set(ref.digest, { ...ref, bytes }); return ref;
    };
    const value = options.project ? options.project(key, structuredClone(input), put) : input;
    const bytes = Buffer.from(JSON.stringify(value));
    const rawDigest = hash(bytes);
    const mustEnvelope = (value !== null && typeof value === 'object' && Object.hasOwn(value, 'sync_content'))
      || options.restore !== undefined;
    if (bytes.length <= INLINE && !blobs.size) {
      if (mustEnvelope) {
        const compressed = (yield bytes);
        const data = compressed.toString('base64');
        if (data.length <= INLINE * 2) {
          options.authorize();
          return { value: { sync_content: 1, encoding: 'deflate-raw' as const, spaceId: options.spaceId, key, size: bytes.length, digest: rawDigest, data }, blobs: [] };
        }
      } else {
        const compressed = bytes.length >= COMPRESS_MIN ? (yield bytes) : null;
        if (compressed && compressed.length < bytes.length) {
          const envelope = { sync_content: 1, encoding: 'deflate-raw' as const, spaceId: options.spaceId, key, size: bytes.length, digest: rawDigest, data: compressed.toString('base64') };
          if (Buffer.byteLength(JSON.stringify(envelope)) < Math.floor(bytes.length * 0.85)) {
            options.authorize();
            return { value: envelope, blobs: [] };
          }
        }
        options.authorize();
        return { value, blobs: [] };
      }
    }
    const compressedBuffers: Buffer[] = [];
    let compressedTotal = 0;
    for (let offset = 0; offset < bytes.length; offset += PART) {
      const slice = bytes.subarray(offset, offset + PART);
      const deflated = yield slice;
      if (!deflated.length || deflated.length > PART + 1024) {
        compressedTotal = bytes.length;
        break;
      }
      compressedTotal += deflated.length;
      compressedBuffers.push(deflated);
    }
    if (compressedTotal > 0 && compressedTotal < bytes.length && compressedBuffers.length === Math.ceil(bytes.length / PART)) {
      const parts: SyncBlobReference[] = [];
      for (const deflated of compressedBuffers) {
        parts.push(put(deflated));
      }
      options.authorize();
      return {
        value: { sync_content: 1, encoding: 'deflate-raw-chunks' as const, spaceId: options.spaceId, key, size: bytes.length, digest: rawDigest, parts },
        blobs: [...blobs.values()],
      };
    }
    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += PART) {
      parts.push(put(bytes.subarray(offset, offset + PART)));
    }
    options.authorize();
    return { value: { sync_content: 1, spaceId: options.spaceId, key, size: bytes.length, digest: rawDigest, parts }, blobs: [...blobs.values()] };
  }
  return {
    encode(key,input) {
      const projection=project(key,input);
      let part=projection.next();
      while(!part.done)part=projection.next(deflateRawSync(part.value,{level:6}));
      return part.value;
    },
    async encodeAsync(key,input) {
      const projection=project(key,input);
      let part=projection.next();
      while(!part.done){
        const compressed=await deflate(part.value,{level:6});
        options.authorize();
        part=projection.next(compressed);
      }
      return part.value;
    },
    async decode(key, input, read) {
      keyCheck(key);
      if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'sync_content')) {
        if (Buffer.byteLength(JSON.stringify(input)) > INLINE) throw syncError('limit', 'sync.chunk_manifest_missing');
        return input;
      }
      const wire = object(input), keys = Object.keys(wire).sort().join(',');
      if (wire.sync_content !== 1 || wire.spaceId !== options.spaceId || wire.key !== key) throw syncError('scope', 'sync.content_binding_mismatch');
      if (!Number.isSafeInteger(wire.size) || Number(wire.size) < 1 || Number(wire.size) > V8_MAX_BUFFER_BYTES || typeof wire.digest !== 'string' || !/^[a-f0-9]{64}$/.test(wire.digest)) throw syncError('invalid', 'sync.chunk_manifest_invalid');
      const checked = async (ref: SyncBlobReference) => {
        options.authorize(); const expected = reference(ref), bytes = await read(expected); options.authorize();
        if (bytes.byteLength !== expected.size || hash(bytes) !== expected.digest) throw syncError('invalid', 'sync.part_checksum_failed'); return bytes;
      };
      let bytes: Buffer;
      if (keys === 'data,digest,encoding,key,size,spaceId,sync_content') {
        if (wire.encoding !== 'deflate-raw' || Number(wire.size) > INLINE || typeof wire.data !== 'string' || !wire.data || wire.data.length > INLINE * 2) throw syncError('invalid', 'sync.compression_format_invalid');
        bytes = await inflateBounded(Buffer.from(wire.data, 'base64'), Number(wire.size), wire.digest);
      } else if (keys === 'digest,encoding,key,parts,size,spaceId,sync_content' || keys === 'digest,key,parts,size,spaceId,sync_content') {
        const compressed=Object.hasOwn(wire,'encoding'),size=Number(wire.size);
        if ((compressed && wire.encoding !== 'deflate-raw-chunks') || !Array.isArray(wire.parts) || wire.parts.length !== Math.ceil(size / PART)) throw syncError('invalid', 'sync.chunk_manifest_invalid');
        const partSize=(index:number)=>Math.min(PART,size-index*PART);
        const refs=wire.parts.map((part,index)=>{
          const ref=reference(part);
          if(compressed ? ref.size>PART+1024 : ref.size!==partSize(index))throw syncError('invalid','sync.chunk_size_invalid');
          return ref;
        });
        const chunks: Uint8Array[] = new Array(refs.length);
        await transferSyncParts(refs.length, async (index, signal) => {
          let raw = await checked(refs[index]!);
          signal.throwIfAborted();
          if (compressed) {
            try { raw = await inflate(raw, { maxOutputLength: partSize(index) }); }
            catch { throw syncError('invalid', 'sync.decompression_failed'); }
            if (raw.length !== partSize(index)) throw syncError('invalid', 'sync.chunk_size_invalid');
          }
          chunks[index] = raw;
        });
        bytes = Buffer.concat(chunks, size);
        if (hash(bytes) !== wire.digest) throw syncError('invalid', 'sync.content_checksum_failed');
      } else {
        throw syncError('scope', 'sync.content_binding_mismatch');
      }
      options.authorize();
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const restored = options.restore ? await options.restore(key, value, checked) : value;
      options.authorize(); return restored;
    },
  };
}

/** The owner declares its stable tuple and navigation target; a location never grants authority. */
export function syncTupleLocation(surface:string,project:boolean,index:number|undefined=undefined,itemTab=false):(key:string)=>string|null {
 return key=>{
  const parts:unknown=JSON.parse(key);if(!Array.isArray(parts)||parts.some(part=>typeof part!=='string'||part.length>500)||project&&parts.length!==3)return null;
  const base=project?'/projects/'+encodeURIComponent(String(parts[0]))+'/':'/',query=new URLSearchParams({openPlugin:surface});
  if(index!==undefined&&typeof parts[index]==='string')query.set(itemTab?'openItem':'openRecord',parts[index]);
  return base+'?'+query;
 };
}
