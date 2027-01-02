import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ShelfPart } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { shelfActions, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { SHELF_ACTION_PERMISSIONS } from "./shelf-direct-actions.js";

/**
 * Batch 113-4 ① removed `HomePluginHost` and mounted Shelf as a fixed platform part (`ShelfPart`).
 * Closing `ShelfPart` withdraws its actions, drops its live installation record, is idempotent, and refuses later `ready()`.
 */
test("RAC-1825 closing ShelfPart stops Shelf, withdraws its actions and is idempotent; a fresh Host starts it again", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "shelf-part-close-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const actions = new ActionService();
  const shelf = new ShelfPart({ home, actorId: LOCAL_PERSON_ACTOR_ID, registry: actions, client: actions });
  await shelf.ready();
  assert.equal(shelf.installation(shelfManifest.plugin_uuid)?.state, "running");
  assert.ok(shelf.contribution());
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SHELF_ACTION_PERMISSIONS };
  assert.ok((await actions.discover(caller)).some(view => view.capability_id === shelfActions.snapshot.capability_id));

  await shelf.close();
  await shelf.close();
  assert.equal(shelf.installation(shelfManifest.plugin_uuid), null);
  assert.deepEqual(shelf.records(), []);
  assert.equal(shelf.contribution(), null);
  assert.equal((await actions.discover(caller)).some(view => view.capability_id === shelfActions.snapshot.capability_id), false);
  await assert.rejects(shelf.ready(), { code: "actions.plugin_unavailable" });

  const restarted = new ShelfPart({ home, actorId: LOCAL_PERSON_ACTOR_ID, registry: actions, client: actions });
  try {
    await restarted.ready();
    assert.equal(restarted.installation(shelfManifest.plugin_uuid)?.state, "running");
  } finally { await restarted.close(); }
});

test("RAC-1826 closing ShelfPart while ready() is in flight releases the run once it settles", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "shelf-part-close-inflight-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const actions = new ActionService();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const shelf = new ShelfPart({ home, actorId: LOCAL_PERSON_ACTOR_ID, registry: actions, client: actions,
    recordEnabledConsent: async () => { entered.resolve(); await release.promise; } });
  const starting = shelf.ready();
  await entered.promise;
  const closing = shelf.close();
  release.resolve();
  await Promise.allSettled([starting, closing]);
  assert.equal(shelf.installation(shelfManifest.plugin_uuid), null);
  assert.deepEqual(shelf.records(), []);
  assert.equal(shelf.contribution(), null);
});
