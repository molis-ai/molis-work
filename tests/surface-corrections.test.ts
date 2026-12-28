import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceCorrectionInput, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createSurfaceCorrections, surfaceConfigOwner } from "@molis-ai/molis-work-service-surfaces";
import { positionCorrection } from "../apps/local-host/dist/surface-position-offers.js";

const user = { actor_id: "first", audience: "user", principal: { kind: "human", entry: "workbench" } } as const;
const slot = { kind: "plugin-slot", plugin_id: "owner:part", slot_id: "surface" } as const;
const subject = { kind: "record:part", id: "one" };
const empty = { revision: "0", corrections: [] };
const now = () => "2026-11-08T00:00:00.000Z";
const active = { beforeEffect: async () => undefined, current: () => undefined };
const choose = (slot: SurfaceSlot, expected_revision = "0"): SurfaceCorrectionInput => ({
  slot, expected_revision, correction: "form", form: "row",
});

test("SCS-10 persists separate form, pin and remove choices, with one revision per actor and slot", async t => {
  const directory = mkdtempSync(join(tmpdir(), "surface-corrections-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "first.db");
  const first = new LocalProjectDatabase(path);
  const other = new LocalProjectDatabase(join(directory, "other.db"));
  try {
    const store = createSurfaceCorrections(first.db, user);
    const otherSubject = { kind: "record", id: "part:one" };
    const otherSlot = { ...slot, plugin_id: "owner", slot_id: "part:surface" };
    assert.deepEqual(store.read(slot), empty);
    assert.deepEqual(await store.correct(choose(slot), active, now), { corrections_revision: "1" });
    assert.deepEqual(await store.correct({ ...choose(slot, "1"), form: "card" }, active, now), { corrections_revision: "2" });
    assert.deepEqual(await store.correct({ ...choose(slot, "2"), subject }, active, now), { corrections_revision: "3" });
    assert.deepEqual(await store.correct({ slot, expected_revision: "3", correction: "pin", subject, position: 0 }, active, now), { corrections_revision: "4" });
    assert.deepEqual(await store.correct({ slot, expected_revision: "4", correction: "remove", subject: otherSubject }, active, now), { corrections_revision: "5" });

    const otherActor = createSurfaceCorrections(first.db, { ...user, actor_id: "second" });
    const otherProject = createSurfaceCorrections(other.db, user);
    const plugin = createSurfaceCorrections(first.db, { ...user, audience: "plugin" });
    const delegated = createSurfaceCorrections(first.db, { ...user, delegated_by: "plugin-uuid-1" });
    const sceneBound = createSurfaceCorrections(first.db, { ...user, judgment_use: { use_id: "scene-1" } });
    const pluginPage = createSurfaceCorrections(first.db, { ...user, principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000001" } });
    const withCallingPlugin = createSurfaceCorrections(first.db, { ...user, calling_plugin_uuid: "00000000-0000-4000-8000-000000000001" });
    const withPluginInstall = createSurfaceCorrections(first.db, { ...user, plugin_install_id: "install-1" });
    const withCallingInstall = createSurfaceCorrections(first.db, { ...user, calling_install_id: "install-2" });
    const withHostPlugin = createSurfaceCorrections(first.db, { ...user, host_plugin: { plugin_id: "p1", install_id: "i1", actor_id: "a1", project_id: null, declaration: { manifest: {} as never }, assertActive: () => {} } });
    const withDelegatedAction = createSurfaceCorrections(first.db, { ...user, delegated_action: { capability_id: "notes.read", provider_id: "notes" } });
    for (const isolated of [otherActor, otherProject, plugin, delegated, sceneBound, pluginPage, withCallingPlugin, withPluginInstall, withCallingInstall, withHostPlugin, withDelegatedAction]) {
      assert.deepEqual(isolated.read(slot), empty);
    }
    assert.deepEqual(store.read(otherSlot), empty);
    for (const forbidden of [plugin, delegated, sceneBound, pluginPage, withCallingPlugin, withPluginInstall, withCallingInstall, withHostPlugin, withDelegatedAction]) {
      await assert.rejects(forbidden.correct(choose(slot), active, now), { code: "actions.forbidden" });
    }
    assert.deepEqual(await otherActor.correct(choose(slot), active, now), { corrections_revision: "1" });
    assert.deepEqual(await otherProject.correct(choose(slot), active, now), { corrections_revision: "1" });
    assert.deepEqual(await store.correct(choose(otherSlot), active, now), { corrections_revision: "1" });
  } finally {
    first.close();
    other.close();
  }

  const reopened = new LocalProjectDatabase(path);
  try {
    assert.deepEqual(createSurfaceCorrections(reopened.db, user).read(slot), {
      revision: "5",
      corrections: [
        { subject: { kind: "record", id: "part:one" }, correction: "remove", form: null, position: null },
        { subject, correction: "pin", form: null, position: 0 },
        { subject, correction: "form", form: "row", position: null },
        { correction: "form", form: "card", position: null },
      ],
    });
  } finally { reopened.close(); }
});

test("SCS-10 single-user corrections advance revision without CAS refusal while revoked or cancelled commands write nothing", async t => {
  const directory = mkdtempSync(join(tmpdir(), "surface-corrections-fence-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = new LocalProjectDatabase(join(directory, "project.db"));
  try {
    const store = createSurfaceCorrections(database.db, user);
    const waiting = Promise.withResolvers<void>();
    const delayed = store.correct({ ...choose(slot), form: "card" }, { ...active, beforeEffect: () => waiting.promise }, now);
    await store.correct(choose(slot), active, now);
    waiting.resolve();
    assert.deepEqual(await delayed, { corrections_revision: "2" });

    const abort = new AbortController();
    const cancelled = store.correct(choose(slot, "2"), {
      ...active, current: () => abort.signal.throwIfAborted(),
    }, now);
    abort.abort();
    await assert.rejects(cancelled, { name: "AbortError" });

    let authorized = true;
    await assert.rejects(store.correct(choose(slot, "2"), {
      ...active,
      current: () => { if (!authorized) throw new ActionError("actions.forbidden", "Authority was revoked", { text_key: "" }); },
    }, () => { authorized = false; return now(); }), { code: "actions.forbidden" });
    assert.deepEqual(store.read(slot), {
      revision: "2", corrections: [{ correction: "form", form: "card", position: null }],
    });
  } finally { database.close(); }
});

test("IUI-06 resets the current object's choices or the whole position without rolling back the revision", async t => {
  const directory = mkdtempSync(join(tmpdir(), "surface-corrections-reset-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "project.db"), database = new LocalProjectDatabase(path);
  try {
    const store = createSurfaceCorrections(database.db, user);
    const next = (expected_revision: string, input: Omit<SurfaceCorrectionInput, "slot" | "expected_revision">) =>
      store.correct({ slot, expected_revision, ...input }, active, now);
    await next("0", { correction: "form", form: "card" });
    await next("1", { correction: "form", subject, form: "row" });
    await next("2", { correction: "remove", subject });
    assert.deepEqual(await next("3", { correction: "reset", subject }), { corrections_revision: "4" });
    assert.deepEqual(store.read(slot), { revision: "4", corrections: [{ correction: "form", form: "card", position: null }] });
    await next("4", { correction: "pin", subject, position: 0 });
    assert.deepEqual(store.read(slot).corrections, [
      { correction: "pin", subject, form: null, position: 0 },
      { correction: "form", form: "card", position: null },
    ]);
    const paused = Promise.withResolvers<void>();
    const old = store.correct({ slot, expected_revision: "5", correction: "remove", subject }, { ...active, beforeEffect: () => paused.promise }, now);
    await next("5", { correction: "reset" });
    paused.resolve();
    assert.deepEqual(await old, { corrections_revision: "7" });
    assert.deepEqual(store.read(slot), { revision: "7", corrections: [{ subject, correction: "remove", form: null, position: null }] });
    let valid = true;
    const fence = Promise.withResolvers<void>();
    const refused = store.correct({ slot, expected_revision: "7", correction: "reset", subject }, { ...active, beforeEffect: () => fence.promise,
      current: () => { if (!valid) throw new ActionError("actions.forbidden", "Authority was revoked", { text_key: "" }); } }, now);
    valid = false; fence.resolve();
    await assert.rejects(refused, { code: "actions.forbidden" });
    assert.deepEqual(store.read(slot), { revision: "7", corrections: [{ subject, correction: "remove", form: null, position: null }] });
    await next("7", { correction: "form", form: "row" });
    await next("8", { correction: "remove", subject }); // Updates an existing row; it is newer than both reset markers.
    await next("9", { correction: "reset", subject });
    await next("10", { correction: "pin", subject, position: 0 });
    assert.deepEqual(createSurfaceCorrections(database.db, { ...user, actor_id: "second" }).read(slot), empty);
    assert.deepEqual(store.read({ ...slot, slot_id: "neighbor" }), empty);
  } finally { database.close(); }
  const reopened = new LocalProjectDatabase(path);
  try {
    assert.deepEqual(createSurfaceCorrections(reopened.db, user).read(slot), { revision: "11", corrections: [
      { correction: "pin", subject, form: null, position: 0 },
      { correction: "form", form: "row", position: null },
    ] });
  } finally { reopened.close(); }
});

test("Surfaces correction succeeds without or with stale expected_revision and positionCorrection allows omitting expected_revision", async t => {
  const dir = mkdtempSync(join(tmpdir(), "surface-corrections-cas-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const surfDb = new LocalProjectDatabase(join(dir, "surfaces.db"));
  t.after(() => surfDb.close());
  const surfStore = createSurfaceCorrections(surfDb.db, user);
  const testSlot = { kind: "plugin-slot" as const, plugin_id: "p1", slot_id: "s1" };
  assert.deepEqual(await surfStore.correct({ slot: testSlot, correction: "form", form: "row" }, active, () => "2026-12-08T00:00:00.000Z"), { corrections_revision: "1" });
  assert.deepEqual(await surfStore.correct({ slot: testSlot, expected_revision: "0", correction: "form", form: "card" }, active, () => "2026-12-08T00:00:00.000Z"), { corrections_revision: "2" });
  assert.deepEqual(positionCorrection({ correction: "reset" }), { correction: "reset" });
});

test("an in-flight correction keeps the original object and intent", async t => {
  const dir = mkdtempSync(join(tmpdir(), "surface-corrections-object-"));
  const database = new LocalProjectDatabase(join(dir, "surfaces.db"));
  t.after(() => { database.close(); rmSync(dir, { recursive: true, force: true }); });
  const store = createSurfaceCorrections(database.db, user);
  const first = { ...subject };
  const change: SurfaceCorrectionInput = { slot, correction: "remove", subject: first };
  const ready = Promise.withResolvers<void>();
  const saved = store.correct(change, { ...active, beforeEffect: () => ready.promise }, now);
  first.id = "another";
  change.correction = "reset";
  ready.resolve();
  await saved;
  assert.deepEqual(store.read(slot).corrections, [{ subject, correction: "remove", form: null, position: null }]);
});

test("a received revision outside the local range leaves existing corrections intact", async t => {
  const dir = mkdtempSync(join(tmpdir(), "surface-revision-"));
  const database = new LocalProjectDatabase(join(dir, "surfaces.db"));
  t.after(() => { database.close(); rmSync(dir, { recursive: true, force: true }); });
  const store = createSurfaceCorrections(database.db, user);
  await store.correct(choose(slot), active, now);
  const owner = surfaceConfigOwner(database.db as unknown as ReplicaDatabase, "project", user.actor_id);
  const before = owner.read()!;
  const incoming = [{ ...before[0], revision: Number.MAX_SAFE_INTEGER }];
  assert.throws(() => owner.apply(JSON.stringify(["project", "surface_corrections", "project"]), incoming), { code: "actions.input_invalid" });
  assert.deepEqual(owner.read(), before);
});
