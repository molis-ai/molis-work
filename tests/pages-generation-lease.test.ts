import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createPagesPlugin, generatePagesFromMaterials, pagesCollection, pagesManifest, PAGES_PLUGIN_ID, type PagesStore } from "@molis-ai/molis-work-plugin-pages";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";

const record = { request_id: "lease-1", project_id: "a", request_hash: "hash", status: "running" as const, document_id: null, inputs: [], instructions: "Keep", title: "Lease", error: null, updated_at: new Date().toISOString() };

test("a running generation from another process keeps its lease; an ended attempt of this process is taken over at once", t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-lease-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  try {
    const mine = store.beginGeneration(record);
    // Still in progress here: a second call is told it is still generating.
    assert.throws(() => store.beginGeneration(record), { code: "pages.unavailable", text_key: "pages.error.generation-busy" });
    const future = Date.parse(mine.updated_at) + 181_000;
    assert.equal(store.recoverExpiredGenerations(future), 0);
    const clock = t.mock.method(Date, "now", () => future);
    try { assert.throws(() => store.beginGeneration(record), { code: "pages.unavailable", text_key: "pages.error.generation-busy" }); }
    finally { clock.mock.restore(); }
    // This call ended without writing (cancelled or refused): the next call takes the request over.
    store.releaseGenerationAttempt(mine);
    const next = store.beginGeneration(record);
    assert.notEqual(next.updated_at, mine.updated_at);
    // An attempt this process never started (another process, or a restart) keeps the lease until it ages out.
    const foreign = new Date(Date.now() + 1000).toISOString();
    const db = openPartitionLibraryDatabase(home, record.project_id, PAGES_PLUGIN_ID);
    try { db.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?").run(foreign, foreign, "lease-1"); }
    finally { db.close(); }
    assert.throws(() => store.beginGeneration(record), { code: "pages.unavailable", text_key: "pages.error.generation-busy" });
    const aged = new Date(Date.now() - 181_000).toISOString();
    const again = openPartitionLibraryDatabase(home, record.project_id, PAGES_PLUGIN_ID);
    try { again.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?").run(aged, aged, "lease-1"); }
    finally { again.close(); }
    assert.equal(store.beginGeneration(record).status, "running");
  } finally { store.close(); }
});

test("releasing a reopened Home attempt cannot release the same request in another Home", t => {
  const homeA = mkdtempSync(join(tmpdir(), "pages-home-a-")), homeB = mkdtempSync(join(tmpdir(), "pages-home-b-"));
  t.after(() => { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); });
  t.mock.method(Date, "now", () => Date.parse("2026-09-28T12:00:00.000Z"));
  const first = openPagesStore(homeA, record.project_id), second = openPagesStore(homeB, record.project_id);
  const a = first.beginGeneration(record), b = second.beginGeneration(record);
  assert.equal(a.updated_at, b.updated_at);
  first.close();
  const reopened = openPagesStore(homeA, record.project_id);
  try {
    reopened.releaseGenerationAttempt(a);
    assert.throws(() => second.beginGeneration(record), { code: "pages.unavailable", text_key: "pages.error.generation-busy" });
    assert.notEqual(reopened.beginGeneration(record).updated_at, a.updated_at);
    assert.equal(second.generation(record.request_id)?.updated_at, b.updated_at);
  } finally { reopened.close(); second.close(); }
});

test("Pages renders its own generation failures on read and never shows an external message, even one spelled like its own words", async t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-language-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  const external = pageText("en", "pages")("pages.generate.empty-result");
  try {
    const stores = ownPartitionStores<PagesStore>(run => run(store)), caller = { beforeEffect: async () => {} };
    await assert.rejects(generatePagesFromMaterials(stores, caller, { ...record, request_id: "no-model" }),
      { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    await assert.rejects(generatePagesFromMaterials(stores, caller, { ...record, request_id: "too-large" },
      async () => ({ text: "x".repeat(1_500_000), validateResult() {} })),
      { code: "pages.body_too_large", text_key: "pages.error.body-too-large", text_args: { limit: 1_500_000 } });
    await assert.rejects(generatePagesFromMaterials(stores, caller, { ...record, request_id: "external" },
      async () => { throw new Error(external); }), { message: external });
    const interrupted = store.beginGeneration({ ...record, request_id: "interrupted" });
    store.releaseGenerationAttempt(interrupted);
  } finally { store.close(); }

  const reopened = openPagesStore(home, record.project_id);
  try {
    const ended = reopened.generation("interrupted")!;
    assert.equal(reopened.recoverExpiredGenerations(Date.parse(ended.updated_at) + 181_000), 1);
    for (const locale of ["zh", "en", "ja"] as const) {
      const word = pageText(locale, "pages");
      const receipts = withPagePacks(locale, [shippedPagePack("pages", locale)], () => reopened.generations().items);
      assert.deepEqual(Object.fromEntries(receipts.map(row => [row.request_id, row.error])), {
        "no-model": word("pages.generate.missing-model"), interrupted: word("pages.generate.interrupted"), external: word("pages.editor.could-not-write"),
        "too-large": word("pages.error.body-too-large", { limit: 1_500_000 }),
      });
      assert.ok(receipts.every(row => row.status === "failed" && !row.document_id && row.instructions === record.instructions && !("text_key" in row) && !("failure" in row)));
    }
  } finally { reopened.close(); }
});

test("RAC-1858: a failed generation's note keeps 500 whole characters, never half of one", t => {
  // failGeneration cuts the message it records at 500. One 🟢 is one character but two UTF-16 units.
  const home = mkdtempSync(join(tmpdir(), "pages-generation-fail-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  try {
    const wide = (count: number) => "🟢".repeat(count);
    const failed = (request_id: string, message: string) => {
      store.failGeneration(store.beginGeneration({ ...record, request_id }), message);
      return store.generation(request_id);
    };
    const whole = failed("fail-whole", wide(500));
    assert.equal(whole?.status, "failed");
    assert.equal(whole?.error, wide(500), "a note of exactly 500 characters is kept whole");
    assert.equal(failed("fail-cut", "错" + wide(500))?.error, "错" + wide(499), "a longer one is cut to its first 500 whole characters");
  } finally { store.close(); }
});

test("F-pm3-14: actions.configuration_changed writes no failed status (S-18) and releases the attempt lease for immediate retry", async t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-config-changed-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  const stores = ownPartitionStores<PagesStore>(run => run(store));
  const caller = { beforeEffect: async () => {} };
  try {
    const req1 = { ...record, request_id: "cfg-changed-during-model" };
    await assert.rejects(
      generatePagesFromMaterials(stores, caller, req1, async () => {
        throw new ActionError("actions.configuration_changed", "生成期间模型已切换", { text_key: "" });
      }),
      { code: "actions.configuration_changed" },
    );
    assert.equal(store.generation(req1.request_id)?.status, "running");
    assert.equal(store.list().length, 0);
    const recovered1 = await generatePagesFromMaterials(stores, caller, req1, async () => ({
      text: "Recovered after model switch",
      validateResult() {},
    }));
    assert.equal(recovered1.replayed, false);
    assert.equal(store.generation(req1.request_id)?.status, "completed");

    const req2 = { ...record, request_id: "cfg-changed-during-validate" };
    await assert.rejects(
      generatePagesFromMaterials(stores, caller, req2, async () => ({
        text: "Stale draft",
        validateResult() { throw new ActionError("actions.configuration_changed", "提交前模型已切换", { text_key: "" }); },
      })),
      { code: "actions.configuration_changed" },
    );
    assert.equal(store.generation(req2.request_id)?.status, "running");
    assert.equal(store.list().length, 1);
    const recovered2 = await generatePagesFromMaterials(stores, caller, req2, async () => ({
      text: "Recovered after commit validation refusal",
      validateResult() {},
    }));
    assert.equal(recovered2.replayed, false);
    assert.equal(store.generation(req2.request_id)?.status, "completed");
  } finally { store.close(); }
});

test("F-pm3-14: a refused write inside fail() still releases the attempt lease instead of locking retries for 180s", async t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-fail-write-refused-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  const stores = ownPartitionStores<PagesStore>(run => run(store));
  let checks = 0;
  const revokingCaller = {
    beforeEffect: async () => {
      checks += 1;
      // Call 1: beginGeneration write, Call 2: refusedEnds() inside fail(), Call 3: failGeneration write.
      if (checks === 3) throw new ActionError("actions.revoked", "Revoked", { text_key: "" });
    },
  };
  try {
    const req = { ...record, request_id: "fail-write-revoked" };
    await assert.rejects(
      generatePagesFromMaterials({ ...stores, write: run => stores.write(run, { before: revokingCaller.beforeEffect }) }, revokingCaller, req, async () => { throw new Error("model timeout"); }),
      { code: "actions.revoked" },
    );
    assert.equal(store.generation(req.request_id)?.status, "running");
    const recovered = await generatePagesFromMaterials(stores, { beforeEffect: async () => {} }, req, async () => ({
      text: "Recovered immediately after revoked failure write",
      validateResult() {},
    }));
    assert.equal(recovered.replayed, false);
    assert.equal(store.generation(req.request_id)?.status, "completed");
  } finally { store.close(); }
});

test("plugins-07: startup recovery marks lease-expired running generations as failed while preserving fresh running leases", async t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-startup-recovery-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  try {
    store.beginGeneration({ ...record, request_id: "expired-crash" });
    store.beginGeneration({ ...record, request_id: "active-fresh" });
  } finally { store.close(); }

  const aged = new Date(Date.now() - 181_000).toISOString();
  const db = openPartitionLibraryDatabase(home, record.project_id, PAGES_PLUGIN_ID);
  try {
    db.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?")
      .run(aged, aged, "expired-crash");
    const tx = {
      get: (sql: string, params: readonly (string | number | null)[] = []) => db.prepare(sql).get(...params) as Record<string, unknown> | undefined,
      all: (sql: string, params: readonly (string | number | null)[] = []) => db.prepare(sql).all(...params) as Record<string, unknown>[],
      run: (sql: string, params: readonly (string | number | null)[] = []) => db.prepare(sql).run(...params),
    };
    const adapter = {
      ...tx,
      async transaction<T>(run: (inner: typeof tx) => T): Promise<T> {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = run(tx);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    };
    const grants = pagesManifest.permissions.map(entry => entry.permission);
    const context = {
      project_id: record.project_id,
      grants,
      requireGrant(permission: string) {
        if (!grants.includes(permission)) throw new ActionError("actions.forbidden", `missing ${permission}`, { text_key: "" });
      },
      services: {
        database: adapter,
        fixedVersions: {},
        actions: { invoke: async () => ({}) },
      },
    } as unknown as PluginStartContext;
    await createPagesPlugin().start(context);

    const readGen = (id: string) => {
      const row = db.prepare("SELECT record_json FROM page_generations WHERE request_id = ?").get(id) as { record_json: string } | undefined;
      return JSON.parse(String(row?.record_json)) as { status: string; error: string | null };
    };
    const expired = readGen("expired-crash");
    const fresh = readGen("active-fresh");
    assert.equal(expired.status, "failed");
    assert.ok(expired.error && expired.error.length > 0, "expired crashed generation records an interruption message");
    assert.equal(fresh.status, "running");
    assert.equal(fresh.error, null);
  } finally { db.close(); }
});

test("plugins-07: lease-expired running generation does not block partition sync apply, while a fresh running lease still refuses with busy", t => {
  const home = mkdtempSync(join(tmpdir(), "pages-generation-sync-liveness-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openPagesStore(home, record.project_id);
  try {
    store.beginGeneration({ ...record, request_id: "crashed-before-sync" });
  } finally { store.close(); }

  const aged = new Date(Date.now() - 181_000).toISOString();
  const db = openPartitionLibraryDatabase(home, record.project_id, PAGES_PLUGIN_ID);
  try {
    db.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?")
      .run(aged, aged, "crashed-before-sync");
    const collection = pagesCollection(record.project_id).create(db, {
      spaceId: "space-test",
      actorId: "local-person",
      project: () => ({ id: record.project_id, title: "Test Space" }),
      canUploadProject: () => true,
      hasArtifact: () => true,
      authorize() {},
    });
    const nowIso = new Date().toISOString();
    const folderKey = JSON.stringify([record.project_id, "folder", "folder-synced"]);
    collection.apply(folderKey, {
      project: { id: record.project_id, title: "Test Space" },
      record: { id: "folder-synced", title: "Synced Folder", created_at: nowIso, updated_at: nowIso },
    });
    const inserted = db.prepare("SELECT title FROM folders WHERE id = ?").get("folder-synced") as { title?: string } | undefined;
    assert.equal(inserted?.title, "Synced Folder");

    // A fresh active running generation still blocks sync apply with `busy`.
    const freshIso = new Date().toISOString();
    db.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?")
      .run(freshIso, freshIso, "crashed-before-sync");
    assert.throws(
      () => collection.apply(folderKey, {
        project: { id: record.project_id, title: "Test Space" },
        record: { id: "folder-synced", title: "Blocked While Active", created_at: nowIso, updated_at: nowIso },
      }),
      (error: unknown) => error instanceof ActionError && error.code === "pages.sync_busy",
    );
  } finally { db.close(); }
});
