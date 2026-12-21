import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { effectivePluginManifests, memoryRuntimePolicy, memorySceneChoices, pluginMemoryScene, prologueMemoryBackend, runtimeObservationCoverage, withFunctionsService } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import { defineSubjectOffersAction } from "@molis-ai/molis-work-plugin-sdk";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { defaultPrefs } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { DECLARED_RULE_OPTIONS, declaredRegistration, declaredRule, declaredScene } from "./fixtures/declared-rules.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("an external package supplies a rule target, observation coverage and a memory scene to the running Host", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const project = h.reference.project_id, scene = "field-notes";
  const policy = memoryRuntimePolicy(() => ({
    alive: () => true, projectExists: async id => id === project, deletingProject: () => undefined,
    prefsFor: scope => defaultPrefs(scope, "reviewed"), forgettingPhase: () => ({ isForgotten: () => false, cleanupPending: () => false }),
    owners: () => [], candidateOwners: () => [],
  }), undefined, h.home);
  const root = join(h.home, "scene-test-runtime"), storageOwner = acquireStorageOwner(root);
  try {
    const adapter = await createPrologueNodeAdapter({ app: { appId: "io.molis.work", appVersion: "1.0.0" },
      permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: root, storageOwner, memory: policy,
      modelConfiguration: async () => null });
    try {
      const backend = prologueMemoryBackend(async () => adapter.memory!);
      const asPerson = (current_scene: string) => backend.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project,
        person: true, consumer: "ui", purpose: "management", current_scene });
      const binding = () => policy.callerForSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, plugin_id: PACKAGE_PLUGIN_ID, install_id: PACKAGE_PLUGIN_ID }, "field-session");
      await asPerson("common").list("project", project);
      assert.ok(!memorySceneChoices(h.home).some(row => row.scene === scene));
      const fact = PACKAGE_PLUGIN_ID + ".checked";
      const rule = declaredRule("field_review", { options: [{ key: "field.check", description: "Check the field" }, { key: "field.defer", description: "Return later" }] });
      const ruleScene = { ...declaredScene("field.review", rule), recommendation_source: "subject-offers" as const, result_type: "molis.behavior-recommendation.v1" };
      const leaveRule = h.host.actionRegistry().registerProvider(declaredRegistration("32c89bcd-13ab-4285-a009-84bf69044a74", [ruleScene]));
      t.after(leaveRule);
      const targets = () => withFunctionsService(h.home, service => service.getByKey(rule.function_key), DECLARED_RULE_OPTIONS)!.scene_map;
      assert.deepEqual({ ...targets() }, {});
      const choice = { offer_id: "field.check", title: "Check", action: { capability_id: "field.inspect" } };
      const offers = defineSubjectOffersAction("field.offers", [...ruleScene.subject_kinds], "Field actions", [], [choice]);
      await h.install(codeBundle(undefined, (files, manifest) => {
        const base = manifest.actions![0]!;
        const target = { ...base, capability_id: choice.action.capability_id, action: { ...base.action, subject_kinds: ruleScene.subject_kinds } };
        files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [target.capability_id]: "return [];", [offers.capability_id]: "return { offers: [] };" });
        return { ...manifest, actions: [target, offers], observation: { coverage: [{ fact, entries: ["plugin"], state: "complete", record_kind: "flow" }] } };
      }, { name: "Field Notes", memoryScene: scene }));
      assert.equal(targets()[choice.offer_id], subjectOfferChoiceKey({ capability_id: offers.capability_id, provider_id: PACKAGE_PLUGIN_ID }, choice));
      const coverage = runWithLocale("ja", () => runtimeObservationCoverage(h.home));
      assert.ok(coverage.extraCoverage.some(entry => entry.fact === fact && entry.owner === "plugin:" + PACKAGE_PLUGIN_ID));
      assert.ok(coverage.flowOwners.has(PACKAGE_PLUGIN_ID));
      assert.deepEqual(memorySceneChoices(h.home).find(row => row.scene === scene), { scene, name: "Field Notes" });
      assert.equal((await binding())?.current_scene, scene);
      assert.equal(pluginMemoryScene(PACKAGE_PLUGIN_ID, undefined, "unrelated-partition", h.home), "common");
      const entry = await asPerson(scene).write({ scope: "project", owner: project, text: "Record the rain at noon", origin: "person",
        operation_id: "field-rain", meta: { kind: "fact", source: "manual", approved_by: { by: "person" },
          classification: { scenes: [scene], lifecycle: "long-term" } } });
      assert.ok((await asPerson(scene).list("project", project)).some(row => row.memory_id === entry.memory_id && row.text === entry.text && row.meta.classification?.scenes.includes(scene)));

      await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
      assert.ok(!effectivePluginManifests(project, h.home).some(manifest => manifest.plugin_uuid === PACKAGE_PLUGIN_ID));
      assert.equal((await binding())?.current_scene, "common");
      assert.ok((await asPerson("common").list("project", project)).some(row => row.memory_id === entry.memory_id && row.text === entry.text));
      await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
      assert.equal((await binding())?.current_scene, scene);
      assert.ok((await asPerson(scene).list("project", project)).some(row => row.memory_id === entry.memory_id && row.text === entry.text && row.meta.classification?.scenes.includes(scene)));
      await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
      assert.ok(!memorySceneChoices(h.home).some(row => row.scene === scene));
      assert.ok(!runtimeObservationCoverage(h.home).flowOwners.has(PACKAGE_PLUGIN_ID));
    } finally { await adapter.close(); }
  } finally { storageOwner.release(); }
});
