import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog, desktopWorkbenchRendererPorts,
  NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-app-desktop";
import { createLocalWebCoreFactory } from "@molis-ai/molis-work-app-local-host";
import { LocalHostHttpClient, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { captureHostLog, type HostLogEntry, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createWebCatalogAccess } from "../apps/local-host/dist/web-catalog-access.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("health becomes ready after a transient catalog lock without a business request", { timeout: 20_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-web-startup-recovery-"));
  const initial = await openMolisWorkProjectCatalog({ homeDirectory: home });
  initial.close();
  const localHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // The first preparation meets a lock another process holds; the catalog itself is current.
  let locked = true;
  localHost.ensureWebCatalog(home, async options => {
    if (locked) { locked = false; throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }); }
    return openMolisWorkProjectCatalog(options);
  });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost, controlToken: "catalog-recovery-control-token-0123456789" });
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await localHost.close();
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const deadline = Date.now() + 3000;
  let health;
  do { health = await fetch(origin + "/health"); if (health.status === 200) break; await health.text(); await delay(30); } while (Date.now() < deadline);
  assert.equal(locked, false, "the first preparation met the lock");
  assert.equal(health.status, 200, "the Server must retry preparation independently of business traffic");
  assert.equal((await health.json()).status, "ok");
});

test("permanent catalog refusal is not retried, and closing cancels a queued transient retry", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-web-retry-lifecycle-"));
  try {
    // Busy as node:sqlite raises it: every failure is ERR_SQLITE_ERROR, SQLite's own code (5) beside it.
    for (const failure of [{ code: "storage.schema_version_mismatch" }, { code: "catalog.unknown_database" }, { code: "ERR_SQLITE_ERROR", errcode: 5 }]) {
      const { code } = failure;
      let opens = 0;
      const access = createWebCatalogAccess(home, async () => { opens++; throw Object.assign(new Error(code), failure); });
      await assert.rejects(access.warm(), { code });
      if ("errcode" in failure) await access.close();
      await delay(160);
      assert.equal(opens, 1, code);
      assert.equal(access.ready, false);
      await access.close();
    }
    // That the busy one stayed at one open is the close at work, not a retry never queued: left open, the same failure is tried again.
    let opens = 0;
    const left = createWebCatalogAccess(home, async () => { opens++; throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }); });
    await assert.rejects(left.warm(), { code: "ERR_SQLITE_ERROR" });
    await delay(160);
    assert.ok(opens > 1, `a busy catalog is tried again (${opens} opens)`);
    await left.close();
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("concurrent borrowers share preparation and a transient retry never replays their failed operations", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-web-preparation-retry-"));
  let opens = 0, effects = 0;
  const access = createWebCatalogAccess(home, options => {
    if (++opens === 1) return Promise.reject(Object.assign(new Error("held lock"), { code: "ERR_SQLITE_ERROR", errcode: 5 }));
    return openMolisWorkProjectCatalog(options);
  });
  try {
    const results = await Promise.allSettled([1, 2].map(() => access.withCatalog({ homeDirectory: home }, () => { effects++; })));
    assert.ok(results.every(result => result.status === "rejected"));
    // The retry opens a fresh Home, including its personal partition. Wait for it without starting another borrow.
    const deadline = Date.now() + 20_000;
    while (!access.ready && Date.now() < deadline) await delay(20);
    assert.equal(access.ready, true); assert.equal(opens, 2); assert.equal(effects, 0);
    await access.withCatalog({ homeDirectory: home }, () => { effects++; });
    assert.equal(opens, 2); assert.equal(effects, 1);
  } finally { await access.close(); await rm(home, { recursive: true, force: true }); }
});


test("SYS-39 an unhandled HTTP failure has a safe localized answer and a matching log diagnostic", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-web-error-"));
  const secret = "private material at /Users/example/notes";
  const localHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  localHost.ensureWebCatalog(home, async () => { throw new Error(secret); });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost, controlToken: "http-error-test-control-token-0123456789" });
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await localHost.close(); await rm(home, { recursive: true, force: true });
  });
  const entries: HostLogEntry[] = [], restore = captureHostLog(entries); t.after(restore);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/settings/models`, { headers: { "accept-language": "en", "x-molis-work-control-token": "http-error-test-control-token-0123456789" } });
  const body = await response.json();
  assert.equal(response.status, 500);
  assert.equal(body.error, "Couldn’t complete that right now. Please try again.");
  assert.equal(body.code, "actions.execution_failed");
  assert.ok(body.diagnostic_id);
  assert.equal(entries.find(entry => entry.event === "request_failed")?.call_id, body.diagnostic_id);
  assert.equal(JSON.stringify([body, entries]).includes(secret), false);
});


test("RAC-2918: a Web factory without openCatalog reuses its actual Host owner for HTTP Catalog operations", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-web-bound-fallback-"));
  const token = "catalog-fallback-test-control-token-0123456789";
  // This exercises the already selected Home's real Catalog owner, without an installation login wrapper.
  const create = createLocalWebCoreFactory({
    withCatalog: withMolisWorkProjectCatalog, desktopRenderer: desktopWorkbenchRendererPorts,
    cliAvailability: async () => ({}), nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT,
    ptyClientFilePath: () => "unused.js",
  });
  const server = create({ homeDirectory: home, controlToken: token });
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const web = new LocalHostHttpClient({ origin: `http://127.0.0.1:${address.port}`, controlToken: token });
  const project = await createProject(web, "No persistent Catalog port");
  const listed = await web.get<{ projects: Array<{ project_id: string; display_name: string }> }>("/api/settings/projects");
  assert.equal(listed.projects.find(row => row.project_id === project.project_id)?.display_name, "No persistent Catalog port");
  assert.throws(() => acquireStorageOwner(join(home, "agent-runtime")), { code: "storage.owner.busy" });
});
