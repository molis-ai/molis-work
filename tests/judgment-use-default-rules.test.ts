import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { withFunctionsService, HOST_CODE_OWNERS, watchPluginManifests } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { SYSTEM_HOME_DOCK_FUNCTION_KEY } from "@molis-ai/molis-work-contracts/modules/functions";
import { SYSTEM_INBOX_ADMIT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-inbox";
import type { ActionDefinition, ActionProviderRegistration, JudgmentUse, JudgmentUseDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import { defineSubjectOffersAction, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownerFilesProbe } from "./fixtures/plugin-owner-files.js";
import { DECLARED_RULE_OPTIONS, declaredRegistration, declaredRule, declaredUse } from "./fixtures/declared-rules.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { isReadyToEvaluate } from "@molis-ai/molis-work-module-judgment-rules";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

const OPTIONS = DECLARED_RULE_OPTIONS, rule = declaredRule, use = declaredUse, registration = declaredRegistration;

/** The judgment uses the shipped plugins declare a rule for, from the built-in catalog's public export; the Home dock's is the Host's own and is checked on a started Host. */
const declared = (): JudgmentUse[] => PAGE_REGISTRATIONS.flatMap(entry => entry.manifest.judgment_uses ?? []).filter(candidate => candidate.default_rule);

test("RAC-484 the shipped Feed and Inbox judgment uses declare their rules", () => {
  const keys = declared().map(candidate => candidate.default_rule!.function_key).sort();
  assert.deepEqual(keys, [SYSTEM_INBOX_ADMIT_FUNCTION_KEY, SYSTEM_INBOX_NEXT_FUNCTION_KEY].sort());
});

test("RAC-484 a Home no judgment use has been registered into has no rule, and a started Host has the three the shipped uses declare", async t => {
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  assert.deepEqual(withFunctionsService(home.home, service => service.list(), OPTIONS), [], "nothing is written before a use registers");
  const project = await home.createProject("规则", ["feed", "inbox"].map(builtinPluginUuid));
  // The shipped uses register as the Host prepares the project's plugins.
  await home.inspect("owner", project.project_id);
  const keys = withFunctionsService(home.home, service => service.list().map(record => record.function_key), OPTIONS);
  assert.deepEqual([...keys].sort(), [SYSTEM_HOME_DOCK_FUNCTION_KEY, SYSTEM_INBOX_ADMIT_FUNCTION_KEY, SYSTEM_INBOX_NEXT_FUNCTION_KEY].sort());
  const dock = withFunctionsService(home.home, service => service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY), OPTIONS)!;
  assert.ok(Array.isArray(dock.criteria));
  assert.deepEqual(dock.criteria.map(option => option.key), [INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID]);
  for (const record of withFunctionsService(home.home, service => service.list(), OPTIONS)) {
    assert.ok(isReadyToEvaluate(record), record.function_key);
    assert.match(record.id, /^declared:/);
  }
});

test("RAC-485 a rule an installed plugin's judgment use declares is written like a shipped one, with its own words and options", async t => {
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  const registry = home.host.actionRegistry();
  const dispose = registry.registerProvider(registration("9c02db83-9fd2-4388-bb7c-330a04f47e14", [use("example.pick", rule("example_pick_next"))]));
  try {
    const written = withFunctionsService(home.home, service => service.getByKey("example_pick_next"), OPTIONS);
    assert.ok(written, "the installed plugin's rule is in the library");
    assert.equal(written.use_id, "example.pick");
    assert.ok(isReadyToEvaluate(written));
    assert.equal(written.name, "挑下一步");
    assert.ok(Array.isArray(written.criteria));
    assert.deepEqual(written.criteria.map(option => [option.key, option.description]), [["fixture.first", "第一个"], ["fixture.second", "第二个"]]);
    assert.deepEqual([...written.subject_kinds], ["fixture_item"]);
  } finally { dispose(); }
});

test("RAC-486 a rule key belongs to the plugin that declared it first: another plugin declaring it is refused, with nothing registered or written", async t => {
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  const registry = home.host.actionRegistry();
  const first = registry.registerProvider(registration("e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2", [use("example.first", rule("example_shared", { name: "先声明的" }))]));
  const before = withFunctionsService(home.home, service => service.getByKey("example_shared"), OPTIONS)!;
  try {
    for (const [plugin, name] of [["second", "后声明的"], ["third", "第三个声明的"]] as const) {
      assert.throws(() => registry.registerProvider(registration(testPluginUuid(`com.example.${plugin}`), [use(`example.${plugin}`, rule("example_shared", { name, instructions: "另一套说明" }))])),
        (error: { code?: string }) => error.code === "functions.rule_key_taken", `${plugin} is refused`);
    }
    const kept = withFunctionsService(home.home, service => service.list().filter(record => record.function_key === "example_shared"), OPTIONS);
    assert.equal(kept.length, 1);
    assert.deepEqual(kept[0], before, "the stored rule is untouched");
    assert.equal(kept[0]!.id, "declared:e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2:example_shared", "the row names who declared it");
    assert.equal(kept[0]!.use_id, "example.first");
    // The declarer registering again (its provider restarted) is no conflict.
    first();
    const again = registry.registerProvider(registration("e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2", [use("example.first", rule("example_shared", { name: "先声明的" }))]));
    again();
    assert.deepEqual(withFunctionsService(home.home, service => service.getByKey("example_shared"), OPTIONS), before);
  } finally { first(); }
});

test("RAC-501 the keys the Host's own judgment uses declare are reserved: any other plugin declaring one is refused at registration, and code that is not the key's owner is refused at install", async t => {
  const reserved = PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.judgment_uses ?? []).flatMap(candidate => candidate.default_rule ? [candidate.default_rule.function_key] : []));
  assert.ok(reserved.includes(SYSTEM_INBOX_NEXT_FUNCTION_KEY));
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  for (const key of [...reserved, SYSTEM_HOME_DOCK_FUNCTION_KEY]) {
    assert.throws(() => home.host.actionRegistry().registerProvider(registration("bdb5479f-0b64-439a-a7c7-76a3e10a82bf", [use("example.squat", rule(key))])),
      (error: { code?: string }) => error.code === "functions.rule_key_taken", key);
  }
  assert.deepEqual(withFunctionsService(home.home, service => service.list(), OPTIONS), [], "a refused registration writes nothing");

  const repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const base = ownerFilesProbe("reservedkeys", "project").withoutFiles();
  const declaring = (key: string, uuid = base.manifest.plugin_uuid): PluginDefinition => ({ ...base, manifest: { ...base.manifest, plugin_uuid: uuid,
    permissions: [...base.manifest.permissions, ...["fixture:read", "fixture:write"].map(permission => ({ permission, reason: "Judgment fixture" }))], judgment_uses: [use("reservedkeys.pick", rule(key))] } });
  assert.throws(() => runtime.install({ definition: declaring(reserved[0]!), deployment: "local", grants: [] }),
    { code: "plugin.rule_key_reserved", kind: "invalid", text_key: "workbench.plugin-runtime.error.rule-conflict", text_args: { count: 1 } });
  assert.deepEqual(repository.list(), [], "a refused install leaves no record");
  runtime.install({ definition: declaring("example_not_reserved"), deployment: "local" });
  assert.equal(repository.list().length, 1, "a key nobody owns installs");
  const owner = HOST_CODE_OWNERS.ruleKeyOwners().get(reserved[0]!)!;
  runtime.install({ definition: preinstalled(declaring(reserved[0]!, owner)), deployment: "local" });
  assert.equal(repository.list().length, 2, "the key's owner, registered by the Host's own code, installs");
});

test("RAC-487 a malformed default rule is refused with the use, and nothing is written", async t => {
  const bad: Array<[string, JudgmentUseDefaultRule]> = [
    ["one option", rule("example_one", { options: [{ key: "fixture.first", description: "只有一个" }] })],
    ["a repeated option", rule("example_repeat", { options: [{ key: "fixture.first", description: "a" }, { key: "fixture.first", description: "b" }] })],
    ["a key that is not a function key", rule("Example-Key")],
    ["an empty instruction", rule("example_blank", { instructions: "  " })],
  ];
  for (const [label, candidate] of bad) {
    assert.notDeepEqual(inspectActionDeclarations([], [use("example.bad", candidate)]), [], label);
  }
  const labelled: JudgmentUse = { ...use("example.labelled", rule("example_labelled")), options: [{ key: "fixture.first", title: "第一个" }, { key: "fixture.other", title: "别的" }] };
  assert.match(inspectActionDeclarations([], [labelled]).join("\n"), /default_rule options must be options of the use/, "an option the use does not offer");
  assert.match(inspectActionDeclarations([], [use("example.a", rule("example_twice")), use("example.b", rule("example_twice"))]).join("\n"), /Duplicate default_rule/);
  assert.deepEqual(inspectActionDeclarations([], [use("example.ok", rule("example_fine"))]), []);

  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  assert.throws(() => home.host.actionRegistry().registerProvider(registration("50cd2840-b5a9-4aa6-abaa-268755bd3892", [use("example.bad", bad[0]![1])])), { code: "actions.definition_invalid" });
  assert.equal(withFunctionsService(home.home, service => service.getByKey("example_one"), OPTIONS), null);
});

test("BL-531 a subject-offers rule takes its targets from the offers registered on the Host, and gains those a plugin registers later", async t => {
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  const registry = home.host.actionRegistry();
  const DONE = "example.done", LATER = "example.later";
  const { options: _options, ...declaredDock } = use("example.dock", rule("example_dock_pick", { options: [{ key: DONE, description: "做完了" }, { key: LATER, description: "稍后" }] }));
  const dock: JudgmentUse = { ...declaredDock, option_source: "subject-offers" };
  /** An installed plugin that offers `offerIds` on the rule's subjects, each running its own action. */
  const offering = (pluginId: string, offerIds: readonly string[]): ActionProviderRegistration => {
    const target: ActionDefinition = { capability_id: `${pluginId}.item.handle`, operation: "command", action: { title: "处理", description: "处理这一项", kind: "operation",
      effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: ["fixture_item"],
      input_schema: { type: "object", properties: {} }, output_schema: { type: "object", properties: {} } } };
    const offers = defineSubjectOffersAction(`${pluginId}.item.offers`, ["fixture_item"], "可用动作", [], offerIds.map(offer_id => ({ offer_id, title: offer_id, action: { capability_id: target.capability_id } })));
    return { provider: { provider_id: pluginId, plugin_id: pluginId, title: "已安装的插件", kind: "plugin" }, definitions: [target, offers],
      handlers: [{ ...target, handle: () => ({}) }, { ...offers, handle: () => ({ offers: [] }) }] };
  };
  const key = (pluginId: string, offer_id: string) => subjectOfferChoiceKey({ capability_id: `${pluginId}.item.offers`, provider_id: pluginId },
    { offer_id, title: offer_id, action: { capability_id: `${pluginId}.item.handle` } });
  const targets = () => ({ ...withFunctionsService(home.home, service => service.getByKey("example_dock_pick"), OPTIONS)!.option_map });
  const [first, second] = [testPluginUuid("com.example.first-offers"), testPluginUuid("com.example.second-offers")];
  const disposers = [registry.registerProvider(registration(testPluginUuid("com.example.dock"), [dock]))];
  try {
    assert.deepEqual(targets(), {}, "no plugin offers the rule's options yet");
    disposers.push(registry.registerProvider(offering(first, [DONE])));
    assert.deepEqual(targets(), { [DONE]: key(first, DONE) }, "an installed plugin registered after the rule gives it its target");
    disposers.push(registry.registerProvider(offering(second, [DONE, LATER])));
    assert.deepEqual(targets(), { [DONE]: key(first, DONE), [LATER]: key(second, LATER) }, "a target already written stays; one only the new plugin offers is added");
  } finally { for (const dispose of disposers.reverse()) dispose(); }
});

test("C2-1: hostRuleKeyOwners derives from live effective plugin manifests without a static shippedParts cache", async t => {
  const home = await openTestHome(t, { host: { functions: OPTIONS } });
  const liveOwner = testPluginUuid("com.example.live-rule-owner");
  const liveKey = "live_dynamic_owner_rule";
  assert.equal(runWithMolisWorkHome(home.home, () => HOST_CODE_OWNERS.ruleKeyOwners().get(liveKey)), undefined);
  const stop = watchPluginManifests({
    alive: () => true,
    knownPluginIds: () => [liveOwner],
    effectiveManifests: () => [{
      plugin_uuid: liveOwner,
      name: "Live rule owner",
      publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: [],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      actions: [],
      judgment_uses: [use("live.pick", rule(liveKey))],
    }],
  }, null, home.home);
  try {
    assert.equal(runWithMolisWorkHome(home.home, () => HOST_CODE_OWNERS.ruleKeyOwners().get(liveKey)), liveOwner,
      "live effective manifest immediately registers its default-rule owner");
    assert.throws(
      () => home.host.actionRegistry().registerProvider(registration(testPluginUuid("com.example.live-squatter"), [use("squat.pick", rule(liveKey))])),
      (error: { code?: string }) => error.code === "functions.rule_key_taken",
      "admitProviderRules checks live effective manifests for this Home",
    );
  } finally {
    stop();
  }
  assert.equal(runWithMolisWorkHome(home.home, () => HOST_CODE_OWNERS.ruleKeyOwners().get(liveKey)), undefined,
    "disposing live manifest view clears ownership immediately (no stale cache)");
});
