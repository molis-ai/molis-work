import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { SyncEvent } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { type AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import { DatabaseSync } from "node:sqlite";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { PPT_DATABASE, pptManifest, PPT_PLUGIN_ID, type PptStore } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { openPptStore as openPptSyncStore } from "./fixtures/plugin-sync-stores.js";

// W5-01-PPT-STORE-01: the unique declaration is the library in each partition (U2), and the narrow SQL port reads and writes through one store.
test("W5-01-PPT-STORE-01: one PPT declaration and one SQL port under the partition's library", async t => {
  assert.equal(pptManifest.databases?.partition, PPT_DATABASE);
  const home = await mkdtemp(join(tmpdir(), "ppt-store-"));
  const store = openPptStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PptStore>(run => run(store));
  const deck = await stores.write(current => current.create({ title: "Store port" }));
  assert.equal(stores.read(current => current.get(deck.id)).title, "Store port");
  assert.deepEqual(stores.read(current => current.list()).map(item => item.id), [deck.id]);
});

test("an edited slide keeps the extra fields it received and its id remains usable in personal sync", async t => {
  const home = await mkdtemp(join(tmpdir(), "ppt-slide-edit-"));
  const from = openPptStore(home, "a"), target = openPptStore(home, "b");
  t.after(async () => { from.close(); target.close(); await rm(home, { recursive: true, force: true }); });
  const deck = from.create({ title: "Workshop" }), slide = deck.slides[0]!;
  const { record } = from.exportRecord(deck.id);
  const extended = { ...slide, id: "🟢".repeat(80), future_layout: { kind: "split" } };
  const transferred = { ...record, slides_json: JSON.stringify([extended]) };
  const moved = target.putRecord(transferred, "move", deck.id);
  const changed = target.update(deck.id, { slides: [{ id: extended.id, notes: "First draft" }] });
  assert.deepEqual({ ...changed.slides[0] }, { ...extended, notes: "First draft", changed_at_version: moved.version + 1 });
  for (const id of ["", "  ", "🟢".repeat(81)]) {
    assert.throws(() => target.update(deck.id, { slides: [{ id, title: "Bad id" }] }), { code: "ppt.invalid" });
    assert.throws(() => target.putRecord({ ...record, slides_json: JSON.stringify([{ ...slide, id }]) }, "copy"), { code: "ppt.invalid" });
  }
  assert.deepEqual(target.get(deck.id), changed);
});

// W5-01-PPT-STORE-02: the production seam rolls back the deck and the receipt together when a copy or receive fails halfway.
test("W5-01-PPT-STORE-02: a failed copy or receive leaves no half deck or receipt", async t => {
  const home = await mkdtemp(join(tmpdir(), "ppt-store-rollback-"));
  const store = openPptStore(home, "a"), target = openPptStore(home, "b");
  const db = new DatabaseSync(partitionLibraryFile(home, "a", PPT_PLUGIN_ID)), targetDb = new DatabaseSync(partitionLibraryFile(home, "b", PPT_PLUGIN_ID));
  t.after(async () => { db.close(); targetDb.close(); store.close(); target.close(); await rm(home, { recursive: true, force: true }); });
  const source = store.create({ title: "Source" });
  // A copy into another partition is put there from the source's export: a put whose receipt fails leaves the target as it was.
  targetDb.exec("CREATE TRIGGER fail_copy BEFORE INSERT ON idempotency_records WHEN NEW.idempotency_key = 'copy-fail' BEGIN SELECT RAISE(ABORT, 'fixture copy failure'); END");
  assert.throws(() => target.putRecord(store.exportRecord(source.id).record, "copy-fail"), /fixture copy failure/u);
  assert.deepEqual(target.list(), []);
  assert.equal(Number((targetDb.prepare("SELECT COUNT(*) AS n FROM idempotency_records").get() as { n: number }).n), 0);
  db.exec("CREATE TRIGGER fail_receive BEFORE INSERT ON idempotency_records WHEN NEW.operation LIKE '%:receive' BEGIN SELECT RAISE(ABORT, 'fixture receive failure'); END");
  assert.throws(() => store.receive("r1", "From workflow", [{ title: "Slide", bullets: ["point"], notes: "" }]), /fixture receive failure/u);
  assert.deepEqual(store.list().map(item => item.id), [source.id]);
  const receipts = db.prepare("SELECT COUNT(*) AS n FROM idempotency_records").get() as { n: number };
  assert.equal(Number(receipts.n), 0);
});

// W5-01-PPT-STORE-03: the authority wait comes before the callback, so a refusal never enters the write.
test("W5-01-PPT-STORE-03: a refused wait does not enter the write", async t => {
  const home = await mkdtemp(join(tmpdir(), "ppt-store-refused-"));
  const store = openPptStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PptStore>(run => run(store));
  let entered = false;
  await assert.rejects(stores.write(() => { entered = true; return 0; }, { before: async () => { throw new Error("refused"); } }), /refused/u);
  assert.equal(entered, false);
  assert.deepEqual(store.list(), []);
});

// C14: PPT storage and personal-space sync keep full deck/slide titles, descriptions, notes, and >12 long bullets without cap rejection or truncation.
test("C14: PPT store and sync replication preserve content past the former 80/2000/12/200 caps", async t => {
  const root = await mkdtemp(join(tmpdir(), "ppt-c14-sync-"));
  const homeA = join(root, "a"), homeB = join(root, "b");
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  ensureStorageSpace(homeA, space);
  ensureStorageSpace(homeB, space);
  const storeA = openPptSyncStore(homeA, "personal");
  const storeB = openPptSyncStore(homeB, "personal");
  t.after(async () => { storeA.close(); storeB.close(); await rm(root, { recursive: true, force: true }); });
  const context: AggregateReplicaContext = {
    spaceId: space.spaceId, authorize() {}, canUploadProject: () => true,
    project: () => ({ title: "个人空间" }), hasArtifact: () => true,
  };
  const replicaA = storeA.replica(context), replicaB = storeB.replica(context);
  const wide = (n: number) => "🟢".repeat(n);
  const title = "标" + wide(120);
  const description = "说" + wide(2500);
  const slideTitle = "页" + wide(120);
  const bullets = Array.from({ length: 16 }, (_, index) => `要${index + 1}` + wide(240));
  const notes = "备" + wide(2500);
  const created = storeA.create({ title });
  const updated = storeA.update(created.id, { description, slides: [{ id: "s1", title: slideTitle, bullets, notes }] });
  assert.equal(updated.title, title);
  assert.equal(updated.description, description);
  assert.equal(updated.slides[0]!.title, slideTitle);
  assert.deepEqual(updated.slides[0]!.bullets, bullets);
  assert.equal(updated.slides[0]!.notes, notes);
  const mutation = replicaA.next();
  assert.ok(mutation);
  const event: SyncEvent = { ...mutation, revision: 1 };
  replicaA.acknowledge(mutation.key, mutation.operationId, event.revision);
  replicaB.receive(event);
  assert.deepEqual(replicaB.conflicts(), []);
  const synced = storeB.get(created.id);
  assert.equal(synced.title, title);
  assert.equal(synced.description, description);
  assert.equal(synced.slides[0]!.title, slideTitle);
  assert.deepEqual(synced.slides[0]!.bullets, bullets);
  assert.equal(synced.slides[0]!.notes, notes);
});
