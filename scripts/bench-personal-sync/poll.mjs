// Run in its own process so the constructor counter includes opens inside every owner.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const sqlite = createRequire(import.meta.url)('node:sqlite');
const original = sqlite.DatabaseSync;
let opens = [];
sqlite.DatabaseSync = class extends original {
  constructor(file, ...options) {
    const start = performance.now();
    super(file, ...options);
    opens.push({ file: basename(String(file)), ms: performance.now() - start });
  }
};
syncBuiltinESMExports();
const home = mkdtempSync(join(tmpdir(), 'sync-status-baseline-'));
process.env.MOLIS_WORK_HOME = home;
process.env.MOLIS_WORK_SYNC_LOCAL = '1';
let setup = true;
globalThis.fetch = async (url, init) => {
  assert.ok(setup && init.method === "PUT" && new URL(url).pathname === "/v1/policy");
  return Response.json({ ...JSON.parse(init.body), revision: 1 });
};
const { ensureStorageSpace, personalStorageSpace } = await import('@molis-ai/molis-work-storage');
const { MolisWorkProjectCatalog } = await import('@molis-ai/molis-work-app-local-host');
const { createWebCatalogAccess, createPersonalSync } = await import('@molis-ai/molis-work-app-local-host/testing');
const { serveSpaceSync } = await import('../../apps/local-host/dist/space-sync-http.js');
const space = personalStorageSpace('http://127.0.0.1:8787', 'work', 'alice');
ensureStorageSpace(home, space);
const catalog = createWebCatalogAccess(home, options => MolisWorkProjectCatalog.open(options));
let service;
try {
  await catalog.warm();
  await catalog.withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Sync baseline", actor_id: "alice" }));
  const lease = { accessToken: async () => "synthetic-only", signal: new AbortController().signal, assertCurrent() {}, userId: 'alice', authOrigin: 'http://127.0.0.1:8787', applicationId: 'work' };
  service = await createPersonalSync(home, space, lease, catalog.withCatalog, lease.assertCurrent, undefined, undefined, catalog.read);
  assert.ok(service);
  const selected = service.status().collections.map(c => c.selection).filter(s => ["projects", "approvals", "guidance"].includes(s.collection_id));
  assert.ok(selected.length >= 2);
  await service.save({ spaceId: space.spaceId, revision: 0, selections: selected });
  setup = false;
  const n = Number(process.env.POLLS || 20);
  assert.ok(Number.isSafeInteger(n) && n > 0);
  const epoch = performance.now();
  for (let i = 0; i <= n; i++) {
    await wait(Math.max(0, epoch + i * 5000 - performance.now()));
    opens = [];
    let status, json;
    const response = { writeHead(code) { status = code; }, end(body) { json = body; } };
    const start = performance.now();
    await serveSpaceSync({ request: { method: 'GET' }, url: new URL('http://localhost/api/sync'), local: false, response, service: async () => service });
    const ms = performance.now() - start;
    const data = JSON.parse(json);
    assert.equal(status, 200); assert.ok(data.available && data.collections.length > 0);
    console.log(JSON.stringify({ poll: i, ms, openMs: opens.reduce((sum, open) => sum + open.ms, 0),
      opens: opens.map(open => open.file), collections: data.collections.length, selected: data.policy.selections.length, bytes: Buffer.byteLength(json) }));
  }
} finally {
  service?.close(); await catalog.close();
  sqlite.DatabaseSync = original; syncBuiltinESMExports();
  rmSync(home, { recursive: true, force: true });
}
