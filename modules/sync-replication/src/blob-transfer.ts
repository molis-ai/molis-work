import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_BLOB_CHUNK_BYTES as CHUNK, SYNC_BLOB_MAX_PARTS as MAX_PARTS, type SyncBlobReference, type SyncBlobSource, type SyncEvent, type SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { transferSyncParts } from '@molis-ai/molis-work-plugin-sdk';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SyncRegistration } from './index.js';
import { pinSyncProtection, withSyncDatabase } from './database.js';
import { syncError } from './sync-errors.js';

const MAX_PART_SIZE = 4 * 1024 * 1024 + 4096;
const HEX = /^[a-f0-9]{64}$/u;
const PART = /^(?:[0-9]|1[0-9]|2[0-3])$/u;
const TEMP = /^\.[a-f0-9-]{36}$/u;

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hasFsCode = (error: unknown, code: string) => typeof error === 'object' && error !== null && 'code' in error && error.code === code;
const missing = (error: unknown) => hasFsCode(error, 'ENOENT');

function safePath(home: string, segments: readonly string[], create: boolean) {
  let current = realpathSync(home);
  for (const segment of segments) {
    current = join(current, segment);
    if (create) {
      try { mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if (!hasFsCode(error, 'EEXIST')) throw error; }
    }
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) return null;
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(current) !== current) throw syncError('scope', 'sync.cache_directory_invalid');
  }
  return current;
}

function blobFiles(home: string, namespace: string, authorize: () => void) {
  const namespaceKey = createHash('sha256').update(namespace).digest('hex');
  const prefix = ['sync', 'staging', 'v1', namespaceKey];
  const root = (digest: string, create = false) => {
    authorize();
    if (!HEX.test(digest)) throw syncError('invalid', 'sync.attachment_digest_invalid');
    return safePath(home, [...prefix, digest], create);
  };
  const parts = (digest: string): number[] => {
    const directory = root(digest);
    return directory ? readdirSync(directory).filter(name => PART.test(name)).map(Number).sort((a, b) => a - b) : [];
  };
  const read = (digest: string, part: number) => {
    const directory = root(digest);
    if (!directory || !PART.test(String(part))) return null;
    let fd: number;
    try { fd = openSync(join(directory, String(part)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (missing(error)) return null; throw error; }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size <= 64 || stat.size > 64 + MAX_PART_SIZE) return null;
      const stored = readFileSync(fd);
      const checksum = stored.subarray(0, 64).toString('ascii'), bytes = stored.subarray(64);
      authorize();
      return HEX.test(checksum) ? { checksum, bytes } : null;
    } finally { closeSync(fd); }
  };
  const release = (digest: string, includeTemporary = false) => {
    const directory = root(digest);
    if (!directory) return;
    const names = readdirSync(directory).filter(name => PART.test(name) || (includeTemporary && TEMP.test(name)));
    for (const name of names) {
      authorize();
      try { unlinkSync(join(directory, name)); } catch (error) { if (!missing(error)) throw error; }
    }
    try { rmdirSync(directory); } catch (error) {
      // Leave a concurrent writer's temporary file and retry on a later pass.
      if (!missing(error) && !hasFsCode(error, 'ENOTEMPTY')) throw error;
    }
  };
  return {
    parts,
    read,
    write(digest: string, part: number, checksum: string, bytes: Uint8Array) {
      if (!PART.test(String(part)) || !HEX.test(checksum) || bytes.length === 0 || bytes.length > MAX_PART_SIZE) throw syncError('invalid', 'sync.cache_format_invalid');
      const directory = root(digest, true)!;
      const temp = join(directory, '.' + randomUUID());
      const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      try {
        try { writeFileSync(fd, checksum, 'ascii'); writeFileSync(fd, bytes); } finally { closeSync(fd); }
        authorize();
        renameSync(temp, join(directory, String(part)));
      } finally {
        try { unlinkSync(temp); } catch (error) { if (!missing(error)) throw error; }
      }
    },
    release,
    reap(except: string, olderThan: number) {
      const directory = safePath(home, prefix, false);
      if (!directory) return;
      const entries = readdirSync(directory, { withFileTypes: true });
      let checked = 0;
      for (const entry of entries) {
        if (entry.name === except || !entry.isDirectory() || !HEX.test(entry.name)) continue;
        authorize();
        const candidate = join(directory, entry.name), info = lstatSync(candidate, { throwIfNoEntry: false });
        if (info?.isDirectory() && info.mtimeMs < olderThan) release(entry.name, true);
        if (++checked === 32) break;
      }
    },
  };
}

function blobCache(home: string, namespace: string, authorize: () => void, protection?: SyncLocalProtection) {
  pinSyncProtection(home, namespace, authorize, protection);
  const db = <T>(run: (connection: import('node:sqlite').DatabaseSync) => T): T => {
    authorize();
    return withSyncDatabase(home, connection => { const result = run(connection); authorize(); return result; });
  };
  const binding = (ref: SyncBlobReference, part: number, checksum: string) => JSON.stringify(['blob_part', namespace, ref.digest, ref.size, part, checksum]);
  const files = protection ? null : blobFiles(home, namespace, authorize);
  return {
    parts(ref: SyncBlobReference) {
      files?.reap(ref.digest, Date.now() - 86_400_000);
      const saved = db(c => c.prepare('SELECT part FROM sync_blob_parts WHERE namespace=? AND digest=? ORDER BY part').all(namespace, ref.digest).map(row => Number(row.part)));
      return [...new Set([...saved, ...(files?.parts(ref.digest) ?? [])])].sort((a, b) => a - b);
    },
    read(ref: SyncBlobReference, part: number) {
      const file = files?.read(ref.digest, part);
      if (file) return file;
      const row = db(c => c.prepare('SELECT checksum,bytes FROM sync_blob_parts WHERE namespace=? AND digest=? AND part=?').get(namespace, ref.digest, part));
      if (!row) return null;
      if (typeof row.checksum !== 'string' || !(row.bytes instanceof Uint8Array)) throw syncError('invalid', 'sync.cache_format_invalid');
      const { checksum } = row, bytes = protection ? protection.open(row.bytes, binding(ref, part, checksum)) : row.bytes;
      authorize();
      if (!(bytes instanceof Uint8Array)) throw syncError('invalid', 'sync.cache_protection_failed');
      return { checksum, bytes };
    },
    write(ref: SyncBlobReference, part: number, checksum: string, bytes: Uint8Array) {
      if (files) { files.write(ref.digest, part, checksum, bytes); return; }
      authorize();
      const stored = protection ? protection.seal(bytes, binding(ref, part, checksum)) : bytes;
      authorize();
      if (!(stored instanceof Uint8Array) || !stored.length) throw syncError('invalid', 'sync.cache_protection_failed');
      db(c => c.prepare('INSERT INTO sync_blob_parts VALUES (?,?,?,?,?) ON CONFLICT(namespace,digest,part) DO UPDATE SET checksum=excluded.checksum,bytes=excluded.bytes').run(namespace, ref.digest, part, checksum, stored));
    },
  };
}

export function blobPartsDigest(size: number, checksums: readonly string[]): string {
  return createHash('sha256').update(`molis-blob-parts:v1\n${size}\n${checksums.join('\n')}\n`).digest('hex');
}

export function blobReference(input: unknown): SyncBlobReference {
  if (!input || typeof input !== 'object' || !('digest' in input) || !('size' in input) || typeof input.digest !== 'string' || !HEX.test(input.digest) || !Number.isSafeInteger(input.size) || Number(input.size) < 1 || Number(input.size) > MAX_PARTS * CHUNK) {
    throw syncError('invalid', 'sync.attachment_reference_invalid');
  }
  return { digest: input.digest, size: Number(input.size) };
}

interface Receipt extends SyncBlobReference { ready: boolean; parts: { part: number; checksum: string }[] }
export interface BlobChannel {
  assert(): void;
  json<T>(route: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  binary(route: string, body?: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
  onProgress?(delta: { done: number; total: number }): void;
}

export function isBlobBudgetExhausted(error: unknown): boolean {
  return error instanceof ActionError && error.code === 'sync_replication.sync_busy' && error.details?.sync_resume === true;
}

/** One cycle has a bounded request budget; D1 receipts and local parts survive a process restart. */
export function blobTransfer(home: string, channel: BlobChannel, budget: { remaining: number } = { remaining: 32 }) {
  const take = () => { channel.assert(); if (budget.remaining-- <= 0) throw syncError('busy', 'sync.attachment_pending', { sync_resume: true }); };
  const db = <T>(run: (db: import('node:sqlite').DatabaseSync) => T) => { channel.assert(); return withSyncDatabase(home, run); };
  const status = async (namespace: string, reference: SyncBlobReference, reserve: boolean, signal?: AbortSignal) => {
    take();
    const receipt = reserve
      ? await channel.json<Receipt>('/v1/blobs/reserve', { namespace, ...reference }, signal)
      : await channel.json<Receipt>('/v1/blobs/status?' + new URLSearchParams({ namespace, digest: reference.digest }), undefined, signal);
    signal?.throwIfAborted();
    channel.assert();
    if (receipt.digest !== reference.digest || receipt.size !== reference.size || typeof receipt.ready !== 'boolean' || !Array.isArray(receipt.parts) || receipt.parts.length > MAX_PARTS) throw syncError('invalid', 'sync.attachment_response_invalid');
    const seen = new Set<number>();
    for (const part of receipt.parts) {
      if (!Number.isSafeInteger(part.part) || part.part < 0 || part.part >= Math.ceil(reference.size / CHUNK) || seen.has(part.part) || !HEX.test(part.checksum)) throw syncError('invalid', 'sync.attachment_response_invalid');
      seen.add(part.part);
    }
    return receipt;
  };
  async function upload(namespace: string, operation: string, source: SyncBlobSource, parent?: AbortSignal) {
    parent?.throwIfAborted();
    const reference = blobReference(source);
    if (source.bytes.byteLength !== reference.size || hash(source.bytes) !== reference.digest) throw syncError('invalid', 'sync.attachment_checksum_failed');
    if (db(connection => connection.prepare('SELECT 1 FROM sync_blob_uploads WHERE namespace=? AND operation=? AND digest=?').get(namespace, operation, reference.digest))) return;
    const remember = () => db(connection => connection.prepare('INSERT OR IGNORE INTO sync_blob_uploads VALUES (?,?,?)').run(namespace, operation, reference.digest));
    const receipt = await status(namespace, reference, true, parent);
    if (receipt.ready) { remember(); return; }
    const count = Math.ceil(reference.size / CHUNK), checksums = new Array<string>(count);
    channel.onProgress?.({ done: 0, total: reference.size });
    await transferSyncParts(count, async (part, signal) => {
      const bytes = source.bytes.subarray(part * CHUNK, (part + 1) * CHUNK), checksum = hash(bytes), existing = receipt.parts.find(p => p.part === part);
      checksums[part] = checksum;
      if (existing) {
        if (existing.checksum !== checksum) throw syncError('conflict', 'sync.attachment_part_conflict');
        channel.onProgress?.({ done: bytes.byteLength, total: 0 });
        return;
      }
      take();
      await channel.binary('/v1/blobs/chunk?' + new URLSearchParams({ namespace, digest: reference.digest, part: String(part) }), bytes, signal);
      signal.throwIfAborted();
      channel.assert();
      channel.onProgress?.({ done: bytes.byteLength, total: 0 });
    }, parent);
    take();
    await channel.json('/v1/blobs/complete', { namespace, digest: reference.digest, partsDigest: blobPartsDigest(reference.size, checksums) }, parent);
    parent?.throwIfAborted();
    channel.assert();
    remember();
  }
  return {
    release(namespace: string, references: SyncBlobReference[]) {
      const files = blobFiles(home, namespace, () => channel.assert());
      for (const reference of references) {
        const ref = blobReference(reference);
        files.release(ref.digest);
        db(connection => connection.prepare('DELETE FROM sync_blob_parts WHERE namespace=? AND digest=?').run(namespace, ref.digest));
      }
    },
    forget(namespace: string, operation: string) {
      db(connection => connection.prepare('DELETE FROM sync_blob_uploads WHERE namespace=? AND operation=?').run(namespace, operation));
    },
    upload,
    async uploadAll(namespace: string, operation: string, sources: SyncBlobSource[]) {
      // Large files use all four slots internally. Independent single-part files share the window.
      if (sources.some(source => source.size > CHUNK) || new Set(sources.map(s => s.digest)).size !== sources.length) {
        for (const source of sources) await upload(namespace, operation, source);
        return;
      }
      await transferSyncParts(sources.length, (i, signal) => upload(namespace, operation, sources[i]!, signal));
    },
    async download(namespace: string, input: SyncBlobReference, protection?: SyncLocalProtection): Promise<Uint8Array> {
      const reference = blobReference(input);
      const cache = blobCache(home, namespace, () => channel.assert(), protection), cachedParts = cache.parts(reference);
      const count = Math.ceil(reference.size / CHUNK);
      const expectedSize = (part: number) => Math.min(CHUNK, reference.size - part * CHUNK);
      const corrupt = () => syncError('invalid', 'sync.cache_checksum_failed');
      if (protection && cachedParts.some(part => !Number.isSafeInteger(part) || part < 0 || part >= count)) throw corrupt();
      const cached = (part: number) => {
        const saved = cache.read(reference, part);
        if (!saved) return null;
        if (saved.bytes.byteLength === expectedSize(part) && hash(saved.bytes) === saved.checksum) return saved;
        if (protection) throw corrupt();
        return null;
      };
      const assemble = () => {
        const result = Buffer.allocUnsafe(reference.size);
        for (let part = 0; part < count; part++) {
          const saved = cached(part);
          if (!saved) return null;
          result.set(saved.bytes, part * CHUNK);
        }
        channel.assert();
        return hash(result) === reference.digest ? result : null;
      };
      if (cachedParts.length === count && cachedParts.every((part, i) => part === i)) {
        const result = assemble();
        if (result) return result;
      }
      const receipt = await status(namespace, reference, false);
      if (!receipt.ready || receipt.parts.length !== count) throw syncError('invalid', 'sync.attachment_not_ready');
      channel.onProgress?.({ done: 0, total: reference.size });
      await transferSyncParts(receipt.parts.length, async (part, signal) => {
        const expected = receipt.parts.find(p => p.part === part)!, size = expectedSize(part);
        const saved = cached(part);
        if (saved?.checksum === expected.checksum) { channel.onProgress?.({ done: size, total: 0 }); return; }
        take();
        const bytes = await channel.binary('/v1/blobs/chunk?' + new URLSearchParams({ namespace, digest: reference.digest, part: String(part) }), undefined, signal);
        signal.throwIfAborted();
        channel.assert();
        if (bytes.byteLength !== size || hash(bytes) !== expected.checksum) throw syncError('invalid', 'sync.attachment_checksum_failed');
        cache.write(reference, part, expected.checksum, bytes);
        channel.onProgress?.({ done: size, total: 0 });
      });
      const result = assemble();
      if (!result) throw syncError('invalid', 'sync.attachment_checksum_failed');
      return result;
    },
  };
}

export async function decodeContent(registration: SyncRegistration, event: SyncEvent & { attachments?: SyncBlobReference[] }, read: (ref: SyncBlobReference) => Promise<Uint8Array>): Promise<SyncEvent> {
  const declared = event.attachments ?? [];
  if (!Array.isArray(declared) || declared.length > 2000) throw syncError('invalid', 'sync.attachment_reference_invalid');
  const allowed = declared.map(blobReference);
  let value = event.value;
  if (!registration.content || event.value === null) {
    if (allowed.length) throw syncError('unsupported', 'sync.attachments_unsupported');
  } else try {
    value = await registration.content.decode(event.key, event.value, reference => {
      const ref = blobReference(reference);
      if (!allowed.some(a => a.digest === ref.digest && a.size === ref.size)) throw syncError('scope', 'sync.attachment_undeclared');
      return read(ref);
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw syncError('invalid', 'sync.content_format_invalid');
    throw error;
  }
  return { operationId: event.operationId, key: event.key, base: event.base, revision: event.revision, value };
}
