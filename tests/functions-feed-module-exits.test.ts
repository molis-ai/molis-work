import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PLATFORM_PLUGIN_REGISTRATIONS, seedSceneRules, withFunctionsService } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { SYSTEM_HOME_DOCK_FUNCTION_KEY } from "@molis-ai/molis-work-contracts/modules/functions";
import { SYSTEM_INBOX_ADMIT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-inbox";
import type { ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import * as feedModule from "@molis-ai/molis-work-plugin-feed/store";
import * as functionsModule from "@molis-ai/molis-work-module-judgment-rules";
import { completeDeclaredRuleTargetsIn, createFunctionsService, isReadyToEvaluate } from "@molis-ai/molis-work-module-judgment-rules";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { HOME_DOCK } from "./fixtures/home-dock-scene.js";

const REPOSITORY_NAME = /(?:Repository|Store)$/;
const ROOT = new URL("../", import.meta.url);

async function withHome<T>(run: (home: string) => Promise<T> | T): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "functions-feed-exits-"));
  try { return await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}

// BFTC-01: the Feed and Inbox declarations come from the catalog; the Host rule uses the shared, manually maintained test input.
/** The provider the rules below are declared by: one stand-in for the Host and the shipped plugins, since these tests read what is seeded, not who declared it. */
const DECLARING_PROVIDER = { provider_id: "27b2633f-0945-489b-a4b0-8f49094c4183", title: "测试", kind: "system" } as const;
const shippedScenes = (): ActionSceneDefinition[] => [...BUILTIN_PLUGIN_CATALOG.flatMap(entry => entry.manifest.action_scenes ?? []), HOME_DOCK];
/** The subject offers the shipped plugins register on the Host, as `registeredSubjectOffers` reads them: each under its plugin as provider (BL-531). */
const offerSources = (entries: readonly BuiltinPluginEntry[]): NonNullable<Parameters<typeof seedSceneRules>[4]> => entries.flatMap(entry => (entry.manifest.actions ?? [])
  .filter(definition => definition.action.subject_offer_choices?.length)
  .map(definition => ({ provider_id: entry.manifest.plugin_uuid, capability_id: definition.capability_id, action: definition.action })));
const shippedOffers = () => offerSources(PLATFORM_PLUGIN_REGISTRATIONS as unknown as BuiltinPluginEntry[]);

test("RAC-170 the Feed entry exports no Repository or Store, and no second evidence-content store", () => {
  assert.deepEqual(Object.keys(feedModule).filter(name => REPOSITORY_NAME.test(name)), []);
  assert.equal("createFeedEvidenceContentStore" in feedModule, false);
});

test("RAC-171 the Functions entry exports no Repository or Store; the service opens its library and closes it", async () => {
  assert.deepEqual(Object.keys(functionsModule).filter(name => REPOSITORY_NAME.test(name)), []);
  for (const name of ["openFunctionsStore", "FunctionsStore", "seedDeclaredRules", "seedBuiltinFunctions"]) assert.equal(name in functionsModule, false, name);
  await withHome(home => {
    const first = createFunctionsService({ home, credential: () => null });
    const created = first.createChoice({ name: "kept" });
    first.close();
    const second = createFunctionsService({ home, credential: () => null });
    try { assert.equal(second.get(created.id).name, "kept"); } finally { second.close(); }
  });
});

test("RAC-172 the Home rule is seeded with the targets the Inbox declaration gives, as when its provider id was written out", async () => {
  await withHome(home => {
    // How the targets were written before they were found by declaration: the one Inbox provider, spelled out.
    const pinned = (offer_id: string) => subjectOfferChoiceKey({ capability_id: "inbox.actions.prepare", provider_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1" },
      { offer_id, title: offer_id, action: { capability_id: "inbox.entry.status" } });
    seedSceneRules(home, DECLARING_PROVIDER, shippedScenes(), { env: {}, credential: () => null }, shippedOffers());
    withFunctionsService(home, service => {
      assert.deepEqual({ ...service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)!.scene_map },
        { [INBOX_DONE_OPTION_ID]: pinned(INBOX_DONE_OPTION_ID), [INBOX_DISMISS_OPTION_ID]: pinned(INBOX_DISMISS_OPTION_ID) });
      for (const key of [SYSTEM_INBOX_ADMIT_FUNCTION_KEY, SYSTEM_INBOX_NEXT_FUNCTION_KEY]) {
        assert.deepEqual({ ...service.getByKey(key)!.scene_map }, {}, `${key} uses behavior ids, not offer keys`);
      }
    }, { env: {}, credential: () => null });
  });
});

test("RAC-172 neither the Functions Module nor its Host file names a plugin id", async () => {
  const files = (await readdir(new URL("modules/judgment-rules/src/", ROOT))).map(name => `modules/judgment-rules/src/${name}`);
  for (const file of [...files, "apps/local-host/src/judgment-rules-host.ts"]) {
    assert.doesNotMatch(await readFile(new URL(file, ROOT), "utf8"), /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/, `${file} names a plugin id`);
  }
});

const declaredRules = () => shippedScenes().map(scene => ({ declarer: DECLARING_PROVIDER.provider_id, scene_id: scene.scene_id, rule: scene.default_rule! }));

test("the last join can leave and return without replacing the rule or its samples", async () => {
  await withHome(home => withFunctionsService(home, service => {
    const declaration = { declarer: DECLARING_PROVIDER.provider_id, scene_id: HOME_DOCK.scene_id, joined: true, rule: HOME_DOCK.default_rule! };
    const key = declaration.rule.function_key;
    service.seedDeclaredRules([declaration]);
    const original = service.addSample(service.getByKey(key)!.id, { input: "My example" });
    const empty = { ...declaration, rule: { ...declaration.rule, subject_kinds: [], options: [] } };
    assert.deepEqual(completeDeclaredRuleTargetsIn(home, [empty], () => ({})), [key]);
    const withdrawn = service.getByKey(key)!;
    assert.deepEqual(withdrawn.criteria, []);
    assert.deepEqual(withdrawn.subject_kinds, []);
    assert.equal(isReadyToEvaluate(withdrawn), false);
    assert.deepEqual(completeDeclaredRuleTargetsIn(home, [declaration], () => ({})), [key]);
    const restored = service.getByKey(key)!;
    assert.equal(restored.id, original.id);
    assert.equal(restored.config_hash, original.config_hash);
    assert.deepEqual(restored.samples, original.samples);
    assert.equal(isReadyToEvaluate(restored), true);

    const personal = service.create({ name: "My rule", function_key: "my_rule" });
    const collision = { ...declaration, rule: { ...declaration.rule, function_key: personal.function_key } };
    service.seedDeclaredRules([collision]);
    assert.deepEqual(completeDeclaredRuleTargetsIn(home, [collision], () => ({})), []);
    assert.deepEqual(service.getByKey(personal.function_key), personal);
  }));
});

test("RAC-173 a rule that is already there keeps its stored targets, and the resolver is asked only for rules it writes", async () => {
  await withHome(home => {
    const asked: string[] = [];
    const open = () => {
      const service = createFunctionsService({ home, credential: () => null });
      service.seedDeclaredRules(declaredRules(), rule => { asked.push(`${rule.function_key}@${rule.scene_id}`); return {}; });
      return service;
    };
    open().close();
    assert.deepEqual(asked.sort(), [`${SYSTEM_HOME_DOCK_FUNCTION_KEY}@home.dock`, `${SYSTEM_INBOX_ADMIT_FUNCTION_KEY}@feed.capture`, `${SYSTEM_INBOX_NEXT_FUNCTION_KEY}@inbox.next`].sort());
    asked.length = 0;
    open().close();
    assert.deepEqual(asked, [], "a rule already written is not asked about again");

    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    db.prepare("UPDATE functions SET scene_map_json = ? WHERE function_key = ?").run('{"inbox.done":"offer.mine"}', SYSTEM_HOME_DOCK_FUNCTION_KEY);
    db.close();
    withFunctionsService(home, service => {
      assert.deepEqual({ ...service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)!.scene_map }, { "inbox.done": "offer.mine" });
    }, { env: {}, credential: () => null });
  });
});

test("RAC-173 the resolver is given each rule's scene, subject kinds and option keys", async () => {
  await withHome(home => {
    const seen = new Map<string, unknown>();
    const service = createFunctionsService({ home, credential: () => null });
    service.seedDeclaredRules([{ declarer: DECLARING_PROVIDER.provider_id, scene_id: "home.dock", recommendation_source: "subject-offers", rule: HOME_DOCK.default_rule! }], rule => { seen.set(rule.function_key, rule); return {}; });
    service.close();
    assert.deepEqual(seen.get(SYSTEM_HOME_DOCK_FUNCTION_KEY), { function_key: SYSTEM_HOME_DOCK_FUNCTION_KEY, scene_id: "home.dock", recommendation_source: "subject-offers",
      subject_kinds: ["inbox_entry"], option_keys: [INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID] });
  });
});

/** RAC-176: an offer id two registered declarations answer to is left unmapped rather than guessed (PG-010's ambiguity branch). */
test("RAC-176 an offer id that two declarations answer to is left unmapped, not guessed", async () => {
  const inbox = PLATFORM_PLUGIN_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === "41df8c2c-f1c7-4cd6-8f20-e59848760bc1") as BuiltinPluginEntry | undefined;
  assert.ok(inbox, "the Inbox plugin is in the built-in catalog");
  const offers = inbox.manifest.actions?.find(definition => definition.capability_id === "inbox.actions.prepare");
  assert.ok(offers?.action.subject_offer_choices?.some(choice => choice.offer_id === INBOX_DONE_OPTION_ID), "Inbox declares the Home rule's done option");
  const second: BuiltinPluginEntry = { ...inbox, manifest: { ...inbox.manifest, plugin_uuid: "8763c28d-5a5a-4581-a8b0-caba05d683dd" } };
  await withHome(home => {
    seedSceneRules(home, DECLARING_PROVIDER, [HOME_DOCK], { env: {}, credential: () => null }, offerSources([inbox, second]));
    withFunctionsService(home, service => {
      assert.deepEqual({ ...service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)!.scene_map }, {},
        "the done and dismiss offers are declared twice, so neither target is picked");
    }, { env: {}, credential: () => null });
  });
});

/**
 * A rule a plugin declared for its scene is kept as declared, as on the merge-base: no caller changes or deletes it
 * (`functions.declared_fixed`), so it is never deleted and written back by the next seeding, and a person who wants it different saves a
 * rule of their own. A trial and samples stay open on it. `declared_by` names the declarer; a rule someone wrote has none.
 */
test("a declared rule names its declarer and is neither changed nor deleted; a person's own rule is", async () => {
  await withHome(home => {
    const service = createFunctionsService({ home, credential: () => null });
    try {
      service.seedDeclaredRules(declaredRules(), () => ({}));
      const declared = service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)!;
      assert.equal(declared.declared_by, DECLARING_PROVIDER.provider_id);
      assert.throws(() => service.update(declared.id, { name: "Mine" }), { code: "functions.declared_fixed" });
      assert.throws(() => service.delete(declared.id), { code: "functions.declared_fixed" });
      assert.deepEqual(service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY), declared, "the refused save and delete left the rule as declared");
      assert.equal(service.addSample(declared.id, { input: "A sample" }).samples.length, 1);

      const own = service.createChoice({ name: "Mine" });
      assert.equal(own.declared_by, null);
      assert.equal(service.update(own.id, { name: "Mine, renamed" }).name, "Mine, renamed");
      assert.equal(service.delete(own.id).id, own.id);
    } finally { service.close(); }
  });
});
