// Run the compiled Rust service in an isolated JS realm. Local bindings record each
// awaited D1 operation and R2 read against the originating (possibly concurrent) request.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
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

export async function openWorker(auth, origin, application, { signed = false, subtle = crypto.subtle, clock = Date, afterObject, teamAuth } = {}) {
  const sql = new DatabaseSync(':memory:');
  const trace = new AsyncLocalStorage();
  const calls = [];
  const baselines = new URL('../../server/migrations/', import.meta.url);
  for (const file of readdirSync(baselines).filter(file => file.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, baselines), 'utf8'));
  }
  class Statement {
    constructor(query, args = []) { this.query = query; this.args = args; }
    bind(...args) { return new Statement(this.query, args); }
    execute() {
      const stmt = sql.prepare(this.query);
      const numbered = [...this.query.matchAll(/\?(\d+)/g)].map(match => match[1]);
      const args = numbered.length
        ? [Object.fromEntries(numbered.map(index => ['?' + index, this.args[Number(index) - 1]]))]
        : this.args;
      const results = stmt.all(...args).map(row => ({ ...row }));
      const changes = sql.prepare('SELECT changes() AS changes').get().changes;
      return { success: true, results, meta: { changes } };
    }
    async first(column) {
      trace.getStore().operations.push("first");
      trace.getStore().d1++;
      const row = this.execute().results[0];
      return (column ? row?.[column] : row) ?? null;
    }
    async all() { trace.getStore().operations.push("all"); trace.getStore().d1++; return this.execute(); }
    async run() { return this.all(); }
  }
  class D1Database {
    prepare(query) { return new Statement(query); }
    async batch(statements) {
      trace.getStore().d1++;
      trace.getStore().operations.push('batch');
      sql.exec('BEGIN');
      try {
        const results = statements.map(stmt => stmt.execute());
        sql.exec('COMMIT');
        return results;
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    }
  }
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
    async delete(key) { this.objects.delete(key); }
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
    Date: clock, crypto: { DigestStream, subtle }, console, queueMicrotask, addEventListener() {}, fetch: auth,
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
    AUTH_INTERNAL_SECRET: 'fixture-secret',
    SYNC_PERMANENT_CLEANUP: 'enabled',
  };
  const worker = new module.namespace.default({ DB: new D1Database(), FILES: new R2Bucket(), SYNC_RATE_LIMIT: new Ratelimit(), ...teamBindings,
    DEPLOYMENT_MODE: 'local', AUTH_ORIGIN: origin, APPLICATION_ID: application, SYNC_READ_AUTH: signed ? 'signed' : 'live', BILLING_ORIGIN: 'https://billing.example.test',
    BillingInternal: new Fetcher((request,Response) => new URL(request.url).searchParams.get('ownerKind') === 'TENANT'
      ? teamAuth.billing(request,Response)
      : Response.json({data:{active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:5*2**30}}})) });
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
  return { calls, sql, request, close: () => sql.close(), fetch: async (url, init) => {
    const response = await request(url, init);
    if (!response.ok) assert.fail(url + ' ' + response.status + ' ' + await response.text());
    return response;
  } };
}
