// Run the compiled Rust service in an isolated JS realm. Local bindings record each
// awaited D1 operation and R2 read against the originating (possibly concurrent) request.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {openD1} from './d1.mjs';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

class DigestStream extends WritableStream {
  constructor(algorithm) {
    assert.equal(algorithm.toUpperCase(), 'SHA-256');
    const hash = createHash('sha256');
    const done = Promise.withResolvers();
    super({ write: bytes => hash.update(bytes), close: () => done.resolve(Uint8Array.from(hash.digest()).buffer) });
    this.digest = done.promise;
  }
}

export async function openWorker(auth, origin, application, { signed = false, subtle = crypto.subtle, clock = Date, afterObject, teamAuth, billing } = {}) {
  const trace = new AsyncLocalStorage();
  const calls = [];
  const {db, sql} = openD1(operation => {
    const current = trace.getStore();
    if (current) { current.operations.push(operation); current.d1++; }
  });
  class R2Bucket {
    objects = new Map();
    async put(key, body) {
      const bytes = await new Response(body).arrayBuffer();
      this.objects.set(key, bytes);
      trace.getStore().operations.push('put');
      await afterObject?.('put', sql);
      return { key, size: bytes.byteLength };
    }
    async head(key) {
      const bytes = this.objects.get(key);
      trace.getStore().operations.push('head');
      await afterObject?.('head', sql);
      return bytes ? { key, size: bytes.byteLength } : null;
    }
    async list({ prefix = '', limit = 1000, cursor = '' } = {}) {
      const keys = [...this.objects.keys()].filter(key => key.startsWith(prefix) && key > cursor).sort();
      const objects = keys.slice(0, limit).map(key => ({ key, size: this.objects.get(key).byteLength }));
      return { objects, truncated: keys.length > limit, cursor: objects.at(-1)?.key };
    }
    async delete(key) {
      await afterObject?.('delete', sql);
      for (const name of Array.isArray(key) ? key : [key]) this.objects.delete(name);
    }
    async get(key) {
      trace.getStore().r2Gets++;
      const bytes = this.objects.get(key);
      trace.getStore().operations.push('get');
      await afterObject?.('get', sql);
      return bytes ? new Response(bytes) : null;
    }
  }
  class Ratelimit { async limit() { return { success: true }; } }
  class Fetcher {
    constructor(handler) { this.handler = handler; }
    async fetch(request) { return this.handler(request, Response); }
  }
  class WorkerEntrypoint { constructor(env) { this.env = env; this.ctx = {}; } }
  const context = createContext({
    Request, Response, Headers, ReadableStream, WritableStream, TransformStream, URL, URLSearchParams,
    TextEncoder, TextDecoder, ArrayBuffer, Uint8Array, WebAssembly, AbortController, atob, btoa,
    Date: clock, crypto: { DigestStream, subtle }, console, queueMicrotask, setTimeout, clearTimeout, addEventListener() {}, fetch: auth,
  });
  const dist = new URL('../../apps/sync-worker/dist/', import.meta.url);
  const module = new SourceTextModule(readFileSync(new URL('rust-worker.js', dist), 'utf8'), { context });
  const wasm = new WebAssembly.Module(readFileSync(new URL('index_bg.wasm', dist)));
  await module.link(specifier => {
    if (specifier === 'cloudflare:workers')
      return new SyntheticModule(['WorkerEntrypoint'], function () { this.setExport('WorkerEntrypoint', WorkerEntrypoint); }, { context });
    assert.equal(specifier, './index_bg.wasm');
    return new SyntheticModule(['default'], function () { this.setExport('default', wasm); }, { context });
  });
  await module.evaluate();
  const teamBindings = teamAuth && {
    AuthInternal: new Fetcher(teamAuth.policy),
    AUTH_INTERNAL_SECRET: 'fixture-secret', BILLING_INTERNAL_SECRET:teamAuth.billingSecret ?? 'fixture-billing-secret',
    SYNC_PERMANENT_CLEANUP: 'enabled',
  };
  const worker = new module.namespace.default({ DB: db, FILES: new R2Bucket(), SYNC_RATE_LIMIT: new Ratelimit(), ...teamBindings,
    DEPLOYMENT_MODE: 'local', AUTH_ORIGIN: origin, APPLICATION_ID: application, SYNC_READ_AUTH: signed ? 'signed' : 'live', BILLING_ORIGIN: 'https://billing.example.test',
    BillingInternal: new Fetcher((request,Response) => new URL(request.url).searchParams.get('ownerKind') === 'TENANT'
      ? teamAuth.billing(request,Response)
      : billing ? billing(request,Response) : Response.json({data:{active:true,seatAssigned:true,entitlements:{syncEnabled:true,historyRetentionDays:'30',storageLimitBytes:'5368709120'}}})) });
  const request = async (url, init) => {
    const headers = new Headers(init.headers);
    if (init.body instanceof Uint8Array) headers.set('content-length', String(init.body.byteLength));
    const incoming = new Request(url, { ...init, headers });
    const route = incoming.method + ' ' + new URL(url).pathname;
    const entry = { route, d1: 0, r2Gets: 0, operations: [] };
    calls.push(entry);
    const response = await trace.run(entry, () => worker.fetch(incoming));
    const bytes = await response.arrayBuffer();
    entry.responseBytes = bytes.byteLength;
    entry.endMs = performance.now();
    return new Response([204, 304].includes(response.status) ? null : bytes, { status: response.status, headers: response.headers });
  };
  return { calls, db, sql, request, close: () => sql.close(), fetch: async (url, init) => {
    const response = await request(url, init);
    if (!response.ok) assert.fail(url + ' ' + response.status + ' ' + await response.text());
    return response;
  } };
}
