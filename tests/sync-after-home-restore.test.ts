// A Home goes back to a snapshot while `sync/` and the server stay where they are (HOME-DATA §7). What the person edits afterwards must
// still reach the server: a new upload never reuses the identity of one the server already answered, and an item the server holds a newer
// copy of becomes a conflict to decide, not a queue that stops.
import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHomeSnapshot, personalConfigRegistrations, personalDocumentRegistrations, restoreHomeSnapshot, syncDocumentFiles } from "@molis-ai/molis-work-app-local-host/testing";
import type { SyncEvent, SyncMutation } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { SpaceSyncPolicy } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { createFunctionsService, type FunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { hashBytes, openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES } from "@molis-ai/molis-work-module-shelf/surface";
import { PersonalSync, syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { createAtomicFileDocument, ensureStorageSpace, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { syncRoundResponse } from "./fixtures/sync-round.js";
import { openTestShelfFiles, testShelfRoot } from "./shelf-direct-actions.js";

/** The server's own rules (`server/migrations/0001_sync.sql`): a used operation id with other content, or an old base, is refused. */
function syncServer(policy: SpaceSyncPolicy) {
  const events: (SyncEvent & { namespace: string; attachments: unknown[] })[] = [], refused: string[] = [];
  type Change = { namespace: string; mutation: SyncMutation; attachments: unknown[] };
  const head = (namespace: string, key: string) => events.findLast(event => event.namespace === namespace && event.key === key);
  const take = ({ namespace, mutation, attachments }: Change): { accepted: true; revision: number } | string => {
    const prior = events.find(event => event.namespace === namespace && event.operationId === mutation.operationId);
    if (prior) return JSON.stringify([prior.key, prior.base, prior.value]) === JSON.stringify([mutation.key, mutation.base, mutation.value])
      ? { accepted: true, revision: prior.revision } : "IDEMPOTENCY_CONFLICT";
    if ((head(namespace, mutation.key)?.revision ?? 0) !== mutation.base) return "SYNC_CONFLICT";
    events.push({ ...mutation, namespace, attachments, revision: events.length + 1 });
    return { accepted: true, revision: events.length };
  };
  const wire = ({ namespace: _namespace, ...event }: (typeof events)[number]) => event;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input)), namespace = url.searchParams.get("namespace")!;
    if (url.pathname === "/v1/round") return syncRoundResponse(policy, selection => events.findLast(event => event.namespace === syncNamespace(selection))?.revision ?? 0);
    if (url.pathname === "/v1/quota") return Response.json({ limitBytes: 100_000_000, usedBytes: 0 });
    if (url.pathname === "/v1/policy") return Response.json(policy);
    const body = init?.method === "POST" ? JSON.parse(String(init.body)) : undefined;
    if (url.pathname === "/v1/history/pin") return Response.json({ accepted: true, revision: body.revision });
    assert.equal(url.pathname, "/v1/changes");
    if (body) {
      const saved = [...events], replies = (body.changes as Change[] | undefined ?? [body as Change]).map(take), refusal = replies.find(reply => typeof reply === "string");
      if (refusal) { events.splice(0, events.length, ...saved); refused.push(refusal as string); return Response.json({ error: refusal }, { status: 409 }); }
      return Response.json(body.changes ? { receipts: replies } : replies[0]);
    }
    const key = url.searchParams.get("key");
    if (key !== null) { const current = head(namespace, key); return Response.json({ spaceId: policy.spaceId, namespace, key, event: current ? wire(current) : null }); }
    return Response.json({ events: events.filter(event => event.namespace === namespace && event.revision > Number(url.searchParams.get("after"))).map(wire), more: false });
  };
  return { fetch, refused, current: (namespace: string, key: string) => head(namespace, key)?.value };
}

/** One signed-in Home with the Host's own registration of one collection. Every use opens it anew, as a restarted app does. */
async function device(t: TestContext, owner: "judgment_rules" | "copies") {
  const area = realpathSync(mkdtempSync(join(tmpdir(), "sync-after-restore-"))), home = join(area, "home"), saved = join(area, "snapshot");
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(area, { recursive: true, force: true }); });
  mkdirSync(home);
  const { spaceId } = ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "work", "alice"));
  const catalog = (() => { throw new Error("this collection reads no project"); }) as never;
  let policy: SpaceSyncPolicy = { spaceId, revision: 1, selections: [] };
  const registration = () => [
    ...personalConfigRegistrations({ home, spaceId, actor: "alice", authorize() {}, catalog, selected: () => policy }),
    ...personalDocumentRegistrations(home, spaceId, "alice", () => {}),
  ].find(row => row.selection.collection_id === owner)!;
  policy = { ...policy, selections: [registration().selection] };
  const namespace = syncNamespace(policy.selections[0]!), server = syncServer(policy);
  const sync = async <T>(use: (client: PersonalSync) => T | Promise<T>): Promise<T> => {
    const client = new PersonalSync({ home, spaceId, endpoint: "https://sync.example.test", registrations: [registration()], fetch: server.fetch,
      authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return "test"; } } });
    try { return await use(client); } finally { await client.close(); }
  };
  return {
    home, spaceId, namespace, server, sync,
    /** One round, and how the settings page then sees the collection. */
    run: () => sync(async client => {
      await client.run();
      const { error, collections: [collection] } = client.status();
      return { error, pending: collection!.pending, conflicts: collection!.conflicts.map(row => row.key), failures: collection!.failures };
    }),
    async snapshot() { releaseHeldHomeSqlite(home); await createHomeSnapshot({ homeDirectory: home, destination: saved }); },
    async restore() { releaseHeldHomeSqlite(home); await restoreHomeSnapshot({ homeDirectory: home, source: saved }); },
  };
}
const settled = { error: null, pending: 0, conflicts: [], failures: [] };

const rules = <T>(home: string, use: (service: FunctionsService) => T): T => {
  const service = createFunctionsService({ home, provider: NO_JUDGE });
  try { return use(service); } finally { service.close(); }
};
const shelf = (home: string, spaceId: string) => {
  const root = testShelfRoot(home), authorize = () => {};
  mkdirSync(root, { recursive: true });
  return openShelfService(root, openTestShelfFiles(home), {}, undefined, { spaceId, authorize,
    storage: { ...createAtomicFileDocument(join(root, SHELF_DOCUMENT_PATH), authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize) } });
};

test("a rule made after a Home restore uploads, although the device already uploaded others after the snapshot", { timeout: 60_000 }, async t => {
  const f = await device(t, "judgment_rules");
  rules(f.home, service => service.create({ name: "Before the snapshot" }));
  assert.deepEqual(await f.run(), settled);
  await f.snapshot();
  const lost = rules(f.home, service => service.create({ name: "After the snapshot" }));
  assert.deepEqual(await f.run(), settled);
  await f.restore();

  const made = rules(f.home, service => { assert.throws(() => service.get(lost.id), { code: "functions.not_found" }); return service.create({ name: "After the restore" }); });
  assert.deepEqual(await f.run(), settled);
  assert.deepEqual(f.server.refused, []);
  assert.equal((f.server.current(f.namespace, made.id) as { data: { name: string } }).data.name, "After the restore");
});

test("a rule edited on both sides of a Home restore becomes a conflict to decide, and the rest keeps uploading", { timeout: 60_000 }, async t => {
  const f = await device(t, "judgment_rules");
  const rule = rules(f.home, service => service.create({ name: "Original" }));
  assert.deepEqual(await f.run(), settled);
  await f.snapshot();
  rules(f.home, service => service.update(rule.id, { name: "Changed after the snapshot" }));
  assert.deepEqual(await f.run(), settled);
  assert.deepEqual(await f.run(), settled, "this device has read its own change back: its stream cursor is past it");
  await f.restore();

  const other = rules(f.home, service => { service.update(rule.id, { name: "Changed after the restore" }); return service.create({ name: "Another rule" }); });
  assert.deepEqual(await f.run(), { ...settled, pending: 1, conflicts: [rule.id] });
  assert.ok(f.server.current(f.namespace, other.id), "the item in conflict does not hold the others back");
  await f.sync(async client => {
    const view = client.inspectConflict(f.namespace, rule.id)!;
    assert.equal((view.remote as { data: { name: string } }).data.name, "Changed after the snapshot");
    await client.resolve(f.namespace, rule.id, "local", view.revision, view.state);
  });
  assert.deepEqual(await f.run(), settled);
  assert.equal((f.server.current(f.namespace, rule.id) as { data: { name: string } }).data.name, "Changed after the restore");
});

test("Shelf copies hidden, added and changed around a Home restore reach the server the same way", { timeout: 60_000 }, async t => {
  const f = await device(t, "copies"), key = (id: string) => JSON.stringify(["item", id]);
  // Emptied before the first round, so the copy has no attachment to transfer.
  const admit = async (filename: string) => {
    const item = await shelf(f.home, f.spaceId).admitText("text", filename);
    return shelf(f.home, f.spaceId).writeCopy(item.item_id, "", hashBytes(Buffer.from("text")));
  };
  const kept = await admit("kept");
  assert.deepEqual(await f.run(), settled);
  await f.snapshot();
  await shelf(f.home, f.spaceId).hide(kept.item_id);
  assert.deepEqual(await f.run(), settled);
  assert.deepEqual(await f.run(), settled);
  await f.restore();

  const added = await admit("added");
  assert.deepEqual(await f.run(), settled);
  assert.ok(f.server.current(f.namespace, key(added.item_id)));
  await shelf(f.home, f.spaceId).hide(kept.item_id);
  assert.deepEqual((await f.run()).conflicts, [key(kept.item_id)]);
});
