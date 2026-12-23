import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { blueprintProvider } from "@molis-ai/molis-work-service-blueprints";
import { memorySettingHandlers } from "@molis-ai/molis-work-service-memory";
import { createSurfaceCorrections, SurfaceCompositionService, type SurfaceComposePorts } from "@molis-ai/molis-work-service-surfaces";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { isMemoryPerson } from "../apps/local-host/dist/memory/memory-effect.js";
import { isPersonCaller, assertPersonCaller } from "../horizontal/observation/dist/access.js";
import { isPersonalCaller, assertPersonalCaller } from "../horizontal/sessions/dist/runtime-view.js";
import { bindShelfPreferences } from "../modules/shelf/dist/surface/device-preferences.js";

const FAKE_HOST_PLUGIN: NonNullable<ActionCallContext["host_plugin"]> = {
  plugin_id: "00000000-0000-4000-8000-000000000001",
  install_id: "install-host",
  actor_id: "plugin:00000000-0000-4000-8000-000000000001",
  project_id: "project-1",
  declaration: { manifest: {} as never },
  assertActive: () => {},
};

const baseCaller = (extra: Partial<ActionCallContext> = {}): ActionExecutionContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  project_id: "project-1",
  permissions: [],
  beforeEffect: async () => {},
  ...extra,
});

const POLLUTED_FIELDS: ReadonlyArray<readonly [string, Partial<ActionCallContext>]> = [
  ["plugin_install_id", { plugin_install_id: "install-1" }],
  ["calling_install_id", { calling_install_id: "install-2" }],
  ["host_plugin", { host_plugin: FAKE_HOST_PLUGIN }],
  ["delegated_action", { delegated_action: { capability_id: "notes.read", provider_id: "notes" } }],
  ["calling_plugin_uuid", { calling_plugin_uuid: "00000000-0000-4000-8000-000000000002" }],
  ["delegated_by", { delegated_by: "00000000-0000-4000-8000-000000000003" }],
  ["scene_binding", { scene_binding: { scene_id: "scene-1", binding_id: "binding-1" } }],
];

test("PR-01 isDirectLocalPerson sites reject plugin_install_id, calling_install_id, host_plugin, delegated_action, and non-local actors", async t => {
  const home = mkdtempSync(join(tmpdir(), "pr01-local-person-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // 1. apps/local-host/src/memory/memory-effect.ts (isMemoryPerson)
  assert.equal(isMemoryPerson(baseCaller()), true);
  assert.equal(isMemoryPerson(baseCaller({ actor_id: "other-user" })), false);
  for (const [label, extra] of POLLUTED_FIELDS) {
    assert.equal(isMemoryPerson(baseCaller(extra)), false, `isMemoryPerson must reject ${label}`);
  }

  // 2. horizontal/blueprints/src/index.ts (blueprintProvider -> assertAdopter)
  const provider = blueprintProvider({
    home,
    locale: () => "en",
    access: async () => { throw new Error("unexpected access call"); },
    packs: () => { throw new Error("unexpected packs call"); },
    projectExists: async () => false,
    ensureProject: async () => {},
    notify: () => {},
  });
  const library = provider.handlers.find(h => h.capability_id === blueprintActions.library.capability_id)!;
  await assert.rejects(async () => await library.handle(baseCaller({ actor_id: "other-user" }), {}), { code: "actions.forbidden" });
  for (const [label, extra] of POLLUTED_FIELDS) {
    await assert.rejects(
      async () => await library.handle(baseCaller(extra), {}),
      { code: "actions.forbidden" },
      `blueprintProvider must reject ${label}`,
    );
  }

  // 3. horizontal/memory/src/preferences.ts (memorySettingHandlers)
  const stubLedger = {
    transaction: <T>(run: () => T) => run(),
    prefs: () => null,
    prefsNote: () => null,
    savePrefsNote: () => {},
  } as unknown as MemoryLedgerPort;
  const [readPrefs] = memorySettingHandlers(stubLedger, () => {});
  assert.equal(readPrefs!.availability!(baseCaller()).available, true);
  assert.equal(readPrefs!.availability!(baseCaller({ actor_id: "other-user" })).available, false);
  for (const [label, extra] of POLLUTED_FIELDS) {
    assert.equal(readPrefs!.availability!(baseCaller(extra)).available, false, `memory preferences availability must reject ${label}`);
    await assert.rejects(
      async () => await readPrefs!.handle(baseCaller(extra), { keys: [] }),
      { code: "memory.forbidden" },
      `memory preferences handle must reject ${label}`,
    );
  }

  // 4. horizontal/observation/src/access.ts (isPersonCaller / assertPersonCaller)
  assert.equal(isPersonCaller(baseCaller()), true);
  assert.equal(isPersonCaller(baseCaller({ actor_id: "other-user" })), false);
  assert.throws(() => assertPersonCaller(baseCaller({ actor_id: "other-user" })), { code: "observation.forbidden" });
  for (const [label, extra] of POLLUTED_FIELDS) {
    assert.equal(isPersonCaller(baseCaller(extra)), false, `observation isPersonCaller must reject ${label}`);
    assert.throws(() => assertPersonCaller(baseCaller(extra)), { code: "observation.forbidden" }, `assertPersonCaller must reject ${label}`);
  }
});

test("PR-01 isDirectPerson sites reject plugin_install_id, calling_install_id, host_plugin, and delegated_action", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pr01-direct-person-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 5. horizontal/sessions/src/runtime-view.ts (isPersonalCaller / assertPersonalCaller)
  assert.equal(isPersonalCaller(baseCaller({ actor_id: "custom-human" })), true);
  for (const [label, extra] of POLLUTED_FIELDS) {
    assert.equal(isPersonalCaller(baseCaller(extra)), false, `sessions isPersonalCaller must reject ${label}`);
    assert.throws(() => assertPersonalCaller(baseCaller(extra)), { code: "actions.forbidden" }, `assertPersonalCaller must reject ${label}`);
  }

  // 6. horizontal/surfaces/src/composition.ts (SurfaceCompositionService.compose home slot)
  const composer = new SurfaceCompositionService();
  const makeComposePorts = (caller: ActionCallContext): SurfaceComposePorts => ({
    caller,
    catalog: () => [],
    corrections: { read: () => ({ revision: "0", corrections: [] }), correct: async () => ({ corrections_revision: "0" }) },
    current: () => {},
    beforeEffect: async () => {},
    discover: () => ({ views: [], retain: () => () => {} }),
    values: async () => ({ items: [] }),
    subject: { read: async () => null } as never,
    attention: () => [],
    relations: () => [],
  });
  for (const [label, extra] of POLLUTED_FIELDS) {
    await assert.rejects(
      () => composer.compose({ slot: { kind: "home", plugin_id: "home", slot_id: "main" } }, makeComposePorts(baseCaller(extra))),
      { code: "actions.forbidden" },
      `SurfaceCompositionService home must reject ${label}`,
    );
  }

  // 7. horizontal/surfaces/src/stores.ts (createSurfaceCorrections)
  const db = new LocalProjectDatabase(join(dir, "surfaces.db"));
  t.after(() => db.close());
  const slot = { kind: "plugin-slot" as const, plugin_id: "owner", slot_id: "main" };
  for (const [label, extra] of POLLUTED_FIELDS) {
    const store = createSurfaceCorrections(db.db, baseCaller(extra));
    assert.deepEqual(store.read(slot), { revision: "0", corrections: [] }, `createSurfaceCorrections read must isolate ${label}`);
    await assert.rejects(
      () => store.correct({ slot, expected_revision: "0", correction: "form", form: "row" }, { beforeEffect: async () => {}, current: () => {} }, () => "2026-12-20T00:00:00.000Z"),
      { code: "actions.forbidden" },
      `createSurfaceCorrections correct must reject ${label}`,
    );
  }

  // 8. modules/shelf/src/surface/device-preferences.ts (bindShelfPreferences)
  const shelfHandlers = bindShelfPreferences(
    { install_id: "shelf", installation_generation: "1" } as never,
    () => { throw new Error("unexpected shelf store access"); },
    () => {},
  );
  const shelfRead = shelfHandlers.find(h => h.capability_id === "shelf.preferences.read")!;
  assert.equal(shelfRead.availability!(baseCaller({ actor_id: "custom-human" })).available, true);
  for (const [label, extra] of POLLUTED_FIELDS) {
    assert.equal(shelfRead.availability!(baseCaller(extra)).available, false, `shelf preferences availability must reject ${label}`);
    await assert.rejects(
      async () => await shelfRead.handle(baseCaller(extra), { keys: [] }),
      { code: "actions.forbidden" },
      `shelf preferences handle must reject ${label}`,
    );
  }
});
